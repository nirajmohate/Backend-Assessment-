const { bucket, bucketName } = require('../config/gcs');
const logger = require('../utils/logger');

/**
 * Uploads a file buffer to Google Cloud Storage using ADC.
 *
 * Authentication: Application Default Credentials (no key file needed).
 * Run once before starting the server:
 *   gcloud auth application-default login
 *
 * If GCS_BUCKET_NAME is not set (local dev), the upload is skipped
 * and a placeholder URI is returned so the rest of the pipeline runs normally.
 *
 * @param {Buffer} fileBuffer   - File contents
 * @param {string} originalName - Original filename
 * @returns {Promise<string>}   - GCS URI  e.g. gs://bucket/orders/123-file.csv
 */
async function uploadToGCS(fileBuffer, originalName) {
  // ── Local dev: no bucket configured ────────────────────────────────────────
  if (!bucketName || !bucket) {
    logger.warn('GCS_BUCKET_NAME not set — skipping GCS upload (local dev mode)');
    return 'gcs-upload-skipped-local-dev';
  }

  // ── Production: upload via ADC ──────────────────────────────────────────────
  const timestamp = Date.now();
  const gcsFileName = `orders/${timestamp}-${originalName}`;
  const file = bucket.file(gcsFileName);

  logger.info('GCS upload started', { file: gcsFileName, bucket: bucketName });

  return new Promise((resolve, reject) => {
    const stream = file.createWriteStream({
      resumable: false,         // suitable for files under ~10 MB
      contentType: 'text/csv',
      metadata: { cacheControl: 'no-cache' },
    });

    stream.on('error', (err) => {
      logger.error('GCS upload failed', { error: err.message });
      reject(new Error(`GCS upload failed: ${err.message}`));
    });

    stream.on('finish', () => {
      const gcsUri = `gs://${bucketName}/${gcsFileName}`;
      logger.info('GCS upload finished', { uri: gcsUri });
      resolve(gcsUri);
    });

    stream.end(fileBuffer);
  });
}

module.exports = { uploadToGCS };
