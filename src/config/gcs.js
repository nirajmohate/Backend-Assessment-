require('dotenv').config();
const { Storage } = require('@google-cloud/storage');

// Authentication is handled via Application Default Credentials (ADC).
// No key files are used or committed.
// To authenticate locally: gcloud auth application-default login
//
// GCS_BUCKET_NAME is optional for local development.
// If not set, the upload step is skipped gracefully.

let storage = null;
let bucket = null;
const bucketName = process.env.GCS_BUCKET_NAME || null;

if (bucketName) {
  storage = new Storage(); // picks up ADC automatically
  bucket = storage.bucket(bucketName);
}

module.exports = { storage, bucket, bucketName };
