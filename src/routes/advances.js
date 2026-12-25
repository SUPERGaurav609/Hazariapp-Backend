const router = require('express').Router();
const controller = require('../controllers/advanceController');
const { requireAppAuth, requireContractorOrAdmin } = require('../middleware/requireAppAuth');

router.get('/', requireAppAuth, controller.listAdvances);
router.post('/sync', requireAppAuth, requireContractorOrAdmin, controller.syncAdvance);
router.delete('/:tenantId/:id', requireAppAuth, requireContractorOrAdmin, controller.deleteAdvance);

module.exports = router;
