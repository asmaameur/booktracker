const { Router } = require('express');
const { query } = require('../config/db');

const router = Router();

router.get('/health', async (req, res) => {
  try {
    await query('SELECT 1');
    res.json({ status: 'ok', database: 'connected' });
  } catch {
    res.status(503).json({ status: 'error', database: 'unreachable' });
  }
});

router.use('/auth', require('./authRoutes'));
router.use('/profile', require('./profileRoutes'));
router.use('/books', require('./bookRoutes'));
router.get('/covers/:key', require('../controllers/coverController').sendCover);
router.use('/my-books', require('./privateBookRoutes'));
router.use('/library', require('./libraryRoutes'));
router.use('/admin', require('./adminRoutes'));
router.use('/reviews', require('./reviewRoutes'));
router.use('/notifications', require('./notificationRoutes'));
router.use('/requests', require('./requestRoutes'));
router.use('/uploads', require('./uploadRoutes'));
router.use('/stats', require('./statsRoutes'));
router.use('/', require('./genreRoutes'));

module.exports = router;
