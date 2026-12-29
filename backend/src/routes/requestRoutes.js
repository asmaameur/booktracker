const { Router } = require('express');
const controller = require('../controllers/requestController');
const validators = require('../middleware/validators/requestValidators');
const { validate } = require('../middleware/validate');
const { authenticate, authorize } = require('../middleware/auth');

const router = Router();

// Readers ask for books; admins answer through /api/admin/requests.
router.use(authenticate, authorize('user'));

router.get('/', controller.listForReader);
router.post('/', validate(validators.bookRequest), controller.createRequest);
router.put('/:id/support', controller.supportRequest);
router.delete('/:id/support', controller.withdrawSupport);

module.exports = router;
