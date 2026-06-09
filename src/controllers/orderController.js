const { uploadToGCS } = require('../services/fileService');
const { parseCSVInBatches } = require('../services/parseService');
const { getShardIndex } = require('../services/shardService');
const { getPool, getAllPools } = require('../config/db');
const logger = require('../utils/logger');

// ─── Batch insert helpers ─────────────────────────────────────────────────────

/**
 * Inserts a batch of valid order records into the correct shards.
 * Groups records by shard to minimize round trips.
 */
async function batchInsertOrders(records) {
  // Group records by shard index
  const shardGroups = {};
  for (const record of records) {
    const idx = getShardIndex(record.customer_id);
    if (!shardGroups[idx]) shardGroups[idx] = [];
    shardGroups[idx].push(record);
  }

  // Insert each group in a single transaction per shard
  const insertPromises = Object.entries(shardGroups).map(async ([shardIdx, rows]) => {
    const pool = getPool(parseInt(shardIdx, 10));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Build a single multi-row INSERT
      // VALUES ($1,$2,...), ($6,$7,...), ...
      const colCount = 6; // order_id, customer_id, order_date, order_amount, status, raw_data
      const valuePlaceholders = rows.map(
        (_, i) =>
          `($${i * colCount + 1}, $${i * colCount + 2}, $${i * colCount + 3}, ` +
          `$${i * colCount + 4}, $${i * colCount + 5}, $${i * colCount + 6})`
      );

      const flatValues = rows.flatMap((r) => [
        r.order_id,
        r.customer_id,
        r.order_date,
        r.order_amount,
        r.status,
        r.raw_data ? JSON.stringify(r.raw_data) : null,
      ]);

      const query = `
        INSERT INTO orders (order_id, customer_id, order_date, order_amount, status, raw_data)
        VALUES ${valuePlaceholders.join(', ')}
        ON CONFLICT (order_id) DO NOTHING
      `;

      await client.query(query, flatValues);
      await client.query('COMMIT');

      logger.info(`Inserted ${rows.length} records into shard ${shardIdx}`);
    } catch (err) {
      await client.query('ROLLBACK');
      logger.error(`Batch insert failed on shard ${shardIdx}`, { error: err.message });
      throw err;
    } finally {
      client.release();
    }
  });

  await Promise.all(insertPromises);
}

/**
 * Inserts failed/invalid rows into the failed_records table.
 * Uses shard 0 as the single store for failed records (they have no customer_id to shard on).
 */
async function batchInsertFailed(failedRows) {
  if (!failedRows.length) return;
  const pool = getPool(0);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const values = failedRows
      .map((_, i) => `($${i * 2 + 1}::jsonb, $${i * 2 + 2})`)
      .join(', ');
    const flat = failedRows.flatMap((r) => [JSON.stringify(r.raw_row), r.reason]);
    await client.query(
      `INSERT INTO failed_records (raw_row, reason) VALUES ${values}`,
      flat
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error('Failed records insert error', { error: err.message });
  } finally {
    client.release();
  }
}

// ─── Controller functions ─────────────────────────────────────────────────────

/**
 * POST /upload-orders
 */
async function uploadOrders(req, res) {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded. Send a CSV as multipart/form-data.' });
  }

  const startTime = Date.now();
  logger.info('Upload started', { filename: req.file.originalname, size: req.file.size });

  let gcsUri;
  try {
    gcsUri = await uploadToGCS(req.file.buffer, req.file.originalname);
  } catch (err) {
    // GCS failure is non-fatal — log and continue so DB insert still runs.
    // In production with a real bucket this would not occur.
    logger.warn('GCS upload error (non-fatal)', { error: err.message });
    gcsUri = 'gcs-upload-failed';
  }

  // Stream-parse and batch-insert
  let totalInserted = 0;
  let totalFailed = 0;

  try {
    for await (const { validBatch, failedBatch } of parseCSVInBatches(req.file.buffer, 500)) {
      await Promise.all([
        validBatch.length  ? batchInsertOrders(validBatch)  : Promise.resolve(),
        failedBatch.length ? batchInsertFailed(failedBatch) : Promise.resolve(),
      ]);
      totalInserted += validBatch.length;
      totalFailed   += failedBatch.length;
    }
  } catch (err) {
    logger.error('Processing error', { error: err.message });
    return res.status(500).json({ error: 'Processing failed', detail: err.message });
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
  logger.info('Upload complete', { totalInserted, totalFailed, elapsed: `${elapsed}s` });

  return res.status(200).json({
    status: 'success',
    gcsUri,
    totalInserted,
    totalFailed,
    processingTimeSeconds: parseFloat(elapsed),
  });
}

/**
 * GET /orders/:orderId
 * Fan-out to all shards (we don't know which shard without customer_id)
 */
async function getOrderById(req, res) {
  const { orderId } = req.params;
  const pools = getAllPools();

  // Query all shards in parallel and return first match
  const results = await Promise.all(
    pools.map((pool) =>
      pool
        .query('SELECT * FROM orders WHERE order_id = $1 LIMIT 1', [orderId])
        .then((r) => r.rows[0] || null)
        .catch(() => null)
    )
  );

  const order = results.find((r) => r !== null);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  return res.json(order);
}

/**
 * GET /orders?customerId=xxx
 * We can target the exact shard since we have customer_id
 */
async function getOrdersByCustomer(req, res) {
  const { customerId } = req.query;
  if (!customerId) return res.status(400).json({ error: 'customerId query param required' });

  const shardIdx = getShardIndex(customerId);
  const pool = getPool(shardIdx);

  const { rows } = await pool.query(
    'SELECT * FROM orders WHERE customer_id = $1 ORDER BY order_date DESC',
    [customerId]
  );

  return res.json({ customerId, shard: shardIdx, count: rows.length, orders: rows });
}

/**
 * GET /health
 */
async function healthCheck(req, res) {
  const pools = getAllPools();
  const shardStatus = await Promise.all(
    pools.map(async (pool, i) => {
      try {
        await pool.query('SELECT 1');
        return { shard: i, status: 'ok' };
      } catch {
        return { shard: i, status: 'unreachable' };
      }
    })
  );
  return res.json({ status: 'ok', shards: shardStatus, uptime: process.uptime() });
}

module.exports = { uploadOrders, getOrderById, getOrdersByCustomer, healthCheck };
