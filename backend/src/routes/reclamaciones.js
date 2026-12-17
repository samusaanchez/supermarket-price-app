const express = require('express');
const controller = require('../controllers/reclamacionesController');
const { authRequired } = require('../middleware/auth');

const router = express.Router();

router.use((_req, res, next) => {
  // Claim text and status belong to the signed-in account.
  res.set('Cache-Control', 'no-store');
  next();
});
router.use(authRequired);

router.post('/', controller.crear);
router.get('/', controller.listMias);

module.exports = router;
