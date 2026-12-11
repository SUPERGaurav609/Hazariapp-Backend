const router = require('express').Router();
const controller = require('../controllers/advanceController');

router.get('/', controller.listAdvances);
router.post('/sync', controller.syncAdvance);
router.delete('/:tenantId/:id', controller.deleteAdvance);

module.exports = router;
