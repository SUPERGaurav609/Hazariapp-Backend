const router = require('express').Router();
const controller = require('../controllers/userController');

router.get('/find', controller.findContractor);
router.get('/', controller.listUsers);
router.post('/sync', controller.syncUser);
router.post('/login', controller.loginContractor);

module.exports = router;
