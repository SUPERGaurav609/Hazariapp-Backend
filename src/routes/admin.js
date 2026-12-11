const router = require('express').Router();
const authController = require('../controllers/adminAuthController');
const controller = require('../controllers/adminController');
const requireAdmin = require('../middleware/requireAdmin');

router.post('/auth/login', authController.login);
router.use(requireAdmin);
router.get('/dashboard', controller.dashboard);
router.get('/contractors', controller.contractors);
router.get('/contractors/:tenantId/history', controller.contractorHistory);
router.patch('/contractors/:tenantId/plan', controller.updateContractorPlan);
router.get('/workers', controller.workers);
router.patch('/workers/:tenantId/:id/toggle-delete', controller.toggleWorkerDelete);
router.get('/sites', controller.sites);
router.delete('/sites/:tenantId/:id', controller.deleteSite);
router.get('/attendance', controller.attendances);
router.delete('/attendance/:tenantId/:workerId/:date', controller.deleteAttendance);
router.get('/advances', controller.advances);
router.delete('/advances/:tenantId/:id', controller.deleteAdvance);
router.get('/reports', controller.reports);
router.get('/settings', controller.settings);
router.get('/plans', controller.plans);
router.post('/plans', controller.createPlan);
router.patch('/plans/:id', controller.updatePlan);
router.delete('/plans/:id', controller.deletePlan);

module.exports = router;
