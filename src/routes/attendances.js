const router = require('express').Router();
const controller = require('../controllers/attendanceController');
const { requireAppAuth, requireContractorOrAdmin } = require('../middleware/requireAppAuth');

router.get('/', requireAppAuth, controller.listAttendances);
router.post('/sync', requireAppAuth, requireContractorOrAdmin, controller.syncAttendance);
router.delete('/:tenantId/:workerId/:date', requireAppAuth, requireContractorOrAdmin, controller.deleteAttendance);

module.exports = router;
