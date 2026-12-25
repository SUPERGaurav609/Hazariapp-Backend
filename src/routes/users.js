const router = require('express').Router();
const controller = require('../controllers/userController');
const { requireAppAuth, optionalAppAuth } = require('../middleware/requireAppAuth');

router.get('/find', requireAppAuth, controller.findContractor);
router.get('/', requireAppAuth, controller.listUsers);
router.post('/sync', optionalAppAuth, controller.syncUser);
router.post('/login', controller.loginContractor);
router.post('/reset-password', controller.resetContractorPassword);

module.exports = router;
