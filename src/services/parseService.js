const csv = require('csv-parser');
const { Readable } = require('stream');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');

const VALID_STATUSES = ['pending', 'processing', 'completed', 'cancelled', 'failed'];

/**
 * Validates a single row from the CSV.
 * Returns { valid: true, record } or { valid: false, reason }
 */
function validateRow(row) {
  const errors = [];

  // order_id — generate one if missing
  const order_id = row.order_id || row.orderId || uuidv4();

  // customer_id — required
  const customer_id = row.customer_id || row.customerId;
  if (!customer_id || String(customer_id).trim() === '') {
    errors.push('missing customer_id');
  }

  // order_date — must be parseable
  const order_date = row.order_date || row.orderDate;
  const parsedDate = new Date(order_date);
  if (!order_date || isNaN(parsedDate.getTime())) {
    errors.push('invalid or missing order_date');
  }

  // order_amount — must be a non-negative number
  const raw_amount = row.order_amount || row.orderAmount || row.amount;
  const order_amount = parseFloat(raw_amount);
  if (isNaN(order_amount) || order_amount < 0) {
    errors.push('invalid or missing order_amount');
  }

  // status — default to 'pending' if missing/unknown
  let status = (row.status || 'pending').toLowerCase().trim();
  if (!VALID_STATUSES.includes(status)) {
    status = 'pending'; // coerce rather than reject
  }

  if (errors.length > 0) {
    return { valid: false, reason: errors.join('; '), raw: row };
  }

  // Collect any extra columns into raw_data
  const knownFields = ['order_id','orderId','customer_id','customerId',
                       'order_date','orderDate','order_amount','orderAmount',
                       'amount','status'];
  const extra = {};
  for (const key of Object.keys(row)) {
    if (!knownFields.includes(key)) extra[key] = row[key];
  }

  return {
    valid: true,
    record: {
      order_id:     String(order_id).trim(),
      customer_id:  String(customer_id).trim(),
      order_date:   parsedDate.toISOString(),
      order_amount: order_amount,
      status,
      raw_data:     Object.keys(extra).length ? extra : null,
    },
  };
}

/**
 * Parses a CSV buffer using streams.
 * Does NOT load all rows into memory — yields them in batches.
 *
 * @param {Buffer} buffer
 * @param {number} batchSize
 * @returns {AsyncGenerator<{validBatch, failedBatch}>}
 */
async function* parseCSVInBatches(buffer, batchSize = 500) {
  const readable = Readable.from(buffer);
  const parser = readable.pipe(csv());

  let validBatch = [];
  let failedBatch = [];
  let totalRows = 0;

  for await (const row of parser) {
    totalRows++;
    const result = validateRow(row);

    if (result.valid) {
      validBatch.push(result.record);
    } else {
      failedBatch.push({ raw_row: result.raw, reason: result.reason });
      logger.warn('Row validation failed', { row: totalRows, reason: result.reason });
    }

    // Yield when either batch is full
    if (validBatch.length >= batchSize || failedBatch.length >= batchSize) {
      yield { validBatch, failedBatch };
      validBatch = [];
      failedBatch = [];
    }
  }

  // Yield remaining rows
  if (validBatch.length > 0 || failedBatch.length > 0) {
    yield { validBatch, failedBatch };
  }

  logger.info('CSV parsing complete', { totalRows });
}

module.exports = { parseCSVInBatches };
