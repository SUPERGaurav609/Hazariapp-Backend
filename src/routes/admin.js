const router = require('express').Router();
const authController = require('../controllers/adminAuthController');
const controller = require('../controllers/adminController');
const extrasController = require('../controllers/adminExtrasController');
const requireAdmin = require('../middleware/requireAdmin');

router.post('/auth/login', authController.login);
router.post('/auth/send-otp', authController.sendResetOtp);
router.post('/auth/forgot-password', authController.forgotPassword);
router.use(requireAdmin);
router.get('/profile', authController.profile);
router.patch('/profile', authController.updateProfile);
router.patch('/profile/password', authController.changePassword);
router.get('/filters', controller.filters);
router.get('/dashboard', controller.dashboard);
router.get('/contractors', controller.contractors);
router.get('/contractors/:tenantId/history', controller.contractorHistory);
router.patch('/contractors/:tenantId/plan', controller.updateContractorPlan);
router.patch('/contractors/:tenantId/freeze', controller.toggleContractorFreeze);
router.patch('/contractors/:tenantId/delete', controller.toggleContractorDelete);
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

// Push Notifications
router.get('/notifications', extrasController.listNotifications);
router.post('/notifications', extrasController.createNotification);
router.delete('/notifications/:id', extrasController.deleteNotification);

// Subscriber Count & Amount
router.get('/subscribers', extrasController.getSubscribersSummary);

// AdMob Earned Amount
router.get('/admob', extrasController.listAdMobEntries);
router.post('/admob', extrasController.createAdMobEntry);
router.delete('/admob/:id', extrasController.deleteAdMobEntry);

// Play Store Data (Rating, Count, Downloads)
router.get('/playstore', extrasController.getPlayStoreData);
router.post('/playstore', extrasController.updatePlayStoreData);

// Worker Muster Card
router.get('/workers/:tenantId/:workerId/muster-card', extrasController.getWorkerMusterCard);

module.exports = router;
