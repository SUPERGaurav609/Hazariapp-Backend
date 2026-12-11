const router = require('express').Router();
const controller = require('../controllers/attendanceController');

router.get('/', controller.listAttendances);
router.post('/sync', controller.syncAttendance);
router.delete('/:tenantId/:workerId/:date', controller.deleteAttendance);

module.exports = router;
