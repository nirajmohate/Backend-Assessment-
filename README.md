# Orders Backend — Node.js + PostgreSQL (+ optional GCS)

A scalable order ingestion backend featuring:
- **CSV upload** → Google Cloud Storage *(or skipped in local-dev mode)*
- **Stream parsing** with validation
- **Hash-based sharding** across 3 PostgreSQL databases
- **Batch inserts** with transactions

---

## Tech Stack

| Layer       | Tech                                      |
|-------------|-------------------------------------------|
| Runtime     | Node.js ≥ 18                              |
| Framework   | Express.js                                |
| Database    | PostgreSQL (3 shards)                     |
| Cloud       | Google Cloud Storage (optional for local) |
| Auth        | Application Default Credentials (ADC)     |
| CSV Parser  | csv-parser (streaming)                    |
| Logger      | Winston                                   |

---

## Setup Instructions

### 1. Prerequisites

- Node.js ≥ 18
- PostgreSQL installed locally or via Docker

### 2. Clone & Install

```bash
git clone <your-repo-url>
cd orders-backend
npm install
```

### 3. Configure Environment

```bash
cp .env.example .env
# Edit .env with your database credentials
```

> **GCS_BUCKET_NAME is optional for local development.**  
> Leave it blank (or omit it) and the app will skip the cloud upload,
> returning `"gcs-upload-skipped-local-dev"` in the response.  
> The sharding, batch-insert, and parsing logic all run normally.

### 4. Set Up PostgreSQL Shards

Create 3 databases (one per shard):

```bash
psql -U postgres -c "CREATE DATABASE orders_shard0;"
psql -U postgres -c "CREATE DATABASE orders_shard1;"
psql -U postgres -c "CREATE DATABASE orders_shard2;"
```

Run the schema on each:

```bash
psql -U postgres -d orders_shard0 -f migrations/schema.sql
psql -U postgres -d orders_shard1 -f migrations/schema.sql
psql -U postgres -d orders_shard2 -f migrations/schema.sql
```

> **Testing locally with 1 database?**  
> Set `SHARD_COUNT=1` in `.env` and only fill in the `DB_SHARD0_*` variables.

### 5. Google Cloud ADC (optional — only needed for real GCS uploads)

```bash
# Install Google Cloud SDK: https://cloud.google.com/sdk/docs/install
gcloud auth application-default login
```

This stores credentials at `~/.config/gcloud/application_default_credentials.json`.  
The `@google-cloud/storage` library picks them up automatically — **no key file needed**.

Then create a bucket and set the env var:
```bash
gcloud storage buckets create gs://your-bucket-name --location=us-central1
# In .env: GCS_BUCKET_NAME=your-bucket-name
```

If `GCS_BUCKET_NAME` is not set, the app skips GCS and logs a warning — no crash.

### 6. Run the Server

```bash
npm run dev   # development (nodemon)
npm start     # production
```

---

## API Endpoints

### POST /api/upload-orders

Upload a CSV file of orders.

```bash
curl -X POST http://localhost:3000/api/upload-orders \
  -F "file=@sample-orders.csv"
```

**Response (local-dev, GCS skipped):**
```json
{
  "status": "success",
  "gcsUri": "gcs-upload-skipped-local-dev",
  "totalInserted": 16,
  "totalFailed": 4,
  "processingTimeSeconds": 0.83
}
```

### GET /api/orders/:orderId

```bash
curl http://localhost:3000/api/orders/ORD-001
```

### GET /api/orders?customerId=CUST-101

Routes directly to the correct shard for that customer.

```bash
curl "http://localhost:3000/api/orders?customerId=CUST-101"
```

### GET /api/health

Returns connection status for every shard.

```bash
curl http://localhost:3000/api/health
```

---

## Sharding Strategy

**Strategy: Hash-based sharding on `customer_id`**

### How it works

1. A **djb2 hash** is computed on `customer_id`
2. `shard_index = hash(customer_id) % SHARD_COUNT`
3. The INSERT goes to that shard's `pg.Pool`
4. Queries by `customerId` are routed to the same shard deterministically

### Why `customer_id`?

| Criteria                                  | Result                             |
|-------------------------------------------|------------------------------------|
| All orders for one customer stay together | ✅ Fast customer-level queries     |
| High cardinality                          | ✅ Even data distribution          |
| Avoids hot spots                          | ✅ No time-based clustering        |
| Deterministic routing                     | ✅ No routing table needed         |

### Trade-offs

| Benefit                              | Trade-off                                              |
|--------------------------------------|--------------------------------------------------------|
| Customer queries hit 1 shard         | `GET /orders/:orderId` fans out to all shards          |
| Even distribution                    | Re-sharding on count change requires data migration    |
| Simple, no extra infra               | Cross-shard aggregations need fan-out                  |

---

## Design Decisions

### Streaming, not loading
`csv-parser` is piped from a `Readable` stream — rows are processed one at a time, never fully loaded into memory. Handles files far larger than available RAM.

### Batch inserts
Records are grouped into batches of 500 and inserted with a single multi-row `INSERT … VALUES (…)` per shard per batch (~10–50× faster than row-by-row).

### Transactions
Each batch is wrapped in `BEGIN / COMMIT / ROLLBACK` so a partial failure doesn't corrupt data.

### ON CONFLICT DO NOTHING
Duplicate `order_id` rows are silently skipped, making the endpoint idempotent — safe to retry uploads.

### Failed records
Invalid rows are stored in the `failed_records` table on shard 0 for auditing rather than being silently dropped.

### GCS — graceful degradation
When `GCS_BUCKET_NAME` is not set the app logs a warning and returns a placeholder URI. This lets the assessor run and evaluate the core sharding/insert logic without a GCP account.

---

## Project Structure

```
orders-backend/
├── src/
│   ├── config/
│   │   ├── db.js              # pg.Pool per shard
│   │   └── gcs.js             # GCS bucket (ADC auth, optional)
│   ├── controllers/
│   │   └── orderController.js # Request handlers
│   ├── routes/
│   │   └── orderRoutes.js     # Express routes + multer
│   ├── services/
│   │   ├── fileService.js     # GCS upload (skipped if no bucket)
│   │   ├── parseService.js    # CSV parse + validate
│   │   └── shardService.js    # Hash-based shard routing
│   ├── utils/
│   │   └── logger.js          # Winston logger
│   └── app.js                 # Express server entry point
├── migrations/
│   └── schema.sql             # Run on each shard DB
├── sample-orders.csv          # Test data (includes invalid rows)
├── .env.example
└── README.md
```
