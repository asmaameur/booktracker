const { Router } = require('express');
const controller = require('../controllers/adminController');
const requestController = require('../controllers/requestController');
const validators = require('../middleware/validators/adminValidators');
const requestValidators = require('../middleware/validators/requestValidators');
const { validate } = require('../middleware/validate');
const { authenticate, authorize } = require('../middleware/auth');

const router = Router();

router.use(authenticate, authorize('admin'));

router.get('/stats', controller.getStats);
router.get('/users', validate(validators.usersQuery, 'query'), controller.listUsers);
router.delete('/users/:id', controller.deleteUser);
router.get('/requests', validate(requestValidators.listQuery, 'query'), requestController.listForAdmin);
router.get('/requests/:id', requestController.getRequest);
router.post('/requests/:id/decline', validate(requestValidators.decline), requestController.declineRequest);

module.exports = router;
