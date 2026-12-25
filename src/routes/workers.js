const router = require('express').Router();
const controller = require('../controllers/workerController');
const { requireAppAuth, requireContractorOrAdmin } = require('../middleware/requireAppAuth');

router.get('/', requireAppAuth, controller.listWorkers);
router.get('/find', requireAppAuth, controller.findWorker);
router.post('/login', controller.loginWorker);
router.post('/reset-pin', controller.resetWorkerPin);
router.post('/sync', requireAppAuth, requireContractorOrAdmin, controller.syncWorker);
router.patch('/:id/delete', requireAppAuth, requireContractorOrAdmin, controller.softDeleteWorker);
router.patch('/:id/restore', requireAppAuth, requireContractorOrAdmin, controller.restoreWorker);

module.exports = router;
