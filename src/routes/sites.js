const router = require('express').Router();
const controller = require('../controllers/siteController');
const { requireAppAuth, requireContractorOrAdmin } = require('../middleware/requireAppAuth');

router.get('/', requireAppAuth, controller.listSites);
router.post('/sync', requireAppAuth, requireContractorOrAdmin, controller.syncSite);
router.delete('/:tenantId/:id', requireAppAuth, requireContractorOrAdmin, controller.deleteSite);

module.exports = router;
