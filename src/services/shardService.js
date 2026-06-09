/**
 * SHARDING STRATEGY: Hash-based sharding on customer_id
 *
 * Why customer_id?
 * - All orders for one customer land on the same shard → fast customer queries
 * - customer_id has high cardinality → even distribution
 * - Avoids hot spots that time-based sharding can cause
 *
 * How it works:
 * 1. Hash the customer_id string using a simple djb2 algorithm
 * 2. shard_index = hash % SHARD_COUNT
 * 3. Route the INSERT / SELECT to that shard's pg.Pool
 */

const SHARD_COUNT = parseInt(process.env.SHARD_COUNT || '3', 10);

/**
 * djb2 hash — fast, good distribution, no extra deps
 * Returns a non-negative integer.
 */
function hashString(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 33) ^ str.charCodeAt(i);
  }
  return Math.abs(hash >>> 0); // convert to unsigned 32-bit int
}

/**
 * Returns shard index (0-based) for a given customer_id
 */
function getShardIndex(customerId) {
  return hashString(String(customerId)) % SHARD_COUNT;
}

module.exports = { getShardIndex, SHARD_COUNT };
