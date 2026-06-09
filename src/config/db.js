require('dotenv').config();
const { Pool } = require('pg');
const { SHARD_COUNT } = require('../services/shardService');
const logger = require('../utils/logger');

function getEnvString(name, fallback = '') {
  const value = process.env[name];
  if (value === undefined || value === null) return fallback;
  return String(value);
}

// Build one pg.Pool per shard from environment variables
const shardPools = [];

for (let i = 0; i < SHARD_COUNT; i++) {
  const poolConfig = {
    host:     getEnvString(`DB_SHARD${i}_HOST`, 'localhost'),
    port:     parseInt(getEnvString(`DB_SHARD${i}_PORT`, '5432'), 10),
    database: getEnvString(`DB_SHARD${i}_NAME`, `orders_shard${i}`),
    user:     getEnvString(`DB_SHARD${i}_USER`, 'postgres'),
    password: getEnvString(`DB_SHARD${i}_PASSWORD`, ''),
    max: 10,              // max connections in pool per shard
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  };

  if (typeof poolConfig.password !== 'string') {
    throw new Error(`Invalid DB_SHARD${i}_PASSWORD type: ${typeof poolConfig.password}`);
  }

  const pool = new Pool(poolConfig);

  // Log any unexpected pool errors
  pool.on('error', (err) => {
    logger.error(`Unexpected error on shard ${i} pool`, { error: err.message });
  });

  shardPools.push(pool);
  logger.info(`Shard ${i} pool created`, {
    host: poolConfig.host,
    db:   poolConfig.database,
    user: poolConfig.user,
  });
}

/**
 * Returns the pg.Pool for the given shard index
 */
function getPool(shardIndex) {
  if (shardIndex < 0 || shardIndex >= shardPools.length) {
    throw new Error(`Invalid shard index: ${shardIndex}`);
  }
  return shardPools[shardIndex];
}

/**
 * Returns all pools (used for fan-out queries like GET /orders?customerId=)
 */
function getAllPools() {
  return shardPools;
}

/**
 * Gracefully close all pools (call on process exit)
 */
async function closeAll() {
  await Promise.all(shardPools.map((p) => p.end()));
  logger.info('All shard pools closed');
}

module.exports = { getPool, getAllPools, closeAll };
