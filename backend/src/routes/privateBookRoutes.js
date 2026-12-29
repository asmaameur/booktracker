const { Router } = require('express');
const controller = require('../controllers/privateBookController');
const validators = require('../middleware/validators/bookValidators');
const { validate } = require('../middleware/validate');
const { authenticate, authorize } = require('../middleware/auth');

const router = Router();

// Readers' own uploads. Admins answer suggestions through /api/admin/suggestions.
router.use(authenticate, authorize('user'));

router.get('/', controller.listMyBooks);
router.post('/', validate(validators.privateBook, 'query'), controller.uploadMyBook);
router.put('/:id', validate(validators.privateBook), controller.updateMyBook);
router.delete('/:id', controller.deleteMyBook);
router.put('/:id/suggestion', controller.suggestMyBook);
router.delete('/:id/suggestion', controller.withdrawSuggestion);

module.exports = router;
