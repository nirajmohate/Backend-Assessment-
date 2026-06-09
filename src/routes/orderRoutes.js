const express = require('express');
const multer = require('multer');
const { uploadOrders, getOrderById, getOrdersByCustomer, healthCheck } = require('../controllers/orderController');

const router = express.Router();

// Store file in memory buffer (we stream it ourselves)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB max
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'text/csv' || file.originalname.endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV files are accepted'));
    }
  },
});

// ─── Required endpoint ────────────────────────────────────────────────────────
router.post('/upload-orders', upload.single('file'), uploadOrders);

// ─── Bonus endpoints ──────────────────────────────────────────────────────────
router.get('/orders/:orderId', getOrderById);
router.get('/orders', getOrdersByCustomer);

// ─── Health check ─────────────────────────────────────────────────────────────
router.get('/health', healthCheck);

module.exports = router;
