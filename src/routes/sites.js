const router = require('express').Router();
const controller = require('../controllers/siteController');

router.get('/', controller.listSites);
router.post('/sync', controller.syncSite);
router.delete('/:tenantId/:id', controller.deleteSite);

module.exports = router;
