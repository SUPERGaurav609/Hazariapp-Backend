const router = require('express').Router();
const controller = require('../controllers/workerController');

router.get('/', controller.listWorkers);
router.get('/find', controller.findWorker);
router.post('/login', controller.loginWorker);
router.post('/sync', controller.syncWorker);
router.patch('/:id/delete', controller.softDeleteWorker);
router.patch('/:id/restore', controller.restoreWorker);

module.exports = router;
