-- Run this script on EACH shard database
-- e.g. psql -d orders_shard0 -f schema.sql
--      psql -d orders_shard1 -f schema.sql
--      psql -d orders_shard2 -f schema.sql

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─── Orders table ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS orders (
    id            SERIAL PRIMARY KEY,
    order_id      VARCHAR(100)   NOT NULL UNIQUE,  -- UUID from source data
    customer_id   VARCHAR(100)   NOT NULL,
    order_date    TIMESTAMPTZ    NOT NULL,
    order_amount  DECIMAL(12, 2) NOT NULL CHECK (order_amount >= 0),
    status        VARCHAR(50)    NOT NULL DEFAULT 'pending',
    raw_data      JSONB,                            -- store extra fields flexibly
    created_at    TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

-- ─── Indexes ───────────────────────────────────────────────────────────────────
-- Fast lookup by order_id
CREATE INDEX IF NOT EXISTS idx_orders_order_id     ON orders (order_id);

-- Fast lookup by customer (for GET /orders?customerId=)
CREATE INDEX IF NOT EXISTS idx_orders_customer_id  ON orders (customer_id);

-- Fast range queries by date
CREATE INDEX IF NOT EXISTS idx_orders_order_date   ON orders (order_date DESC);

-- Status filtering
CREATE INDEX IF NOT EXISTS idx_orders_status       ON orders (status);

-- ─── Failed / invalid records table ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS failed_records (
    id          SERIAL PRIMARY KEY,
    raw_row     JSONB          NOT NULL,
    reason      TEXT           NOT NULL,
    created_at  TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);
