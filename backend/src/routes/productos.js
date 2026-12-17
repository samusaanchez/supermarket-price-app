const express = require('express');
const controller = require('../controllers/productosController');
const { authRequired } = require('../middleware/auth');

const router = express.Router();

function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

router.get('/', authRequired, controller.list);
router.get('/buscar', noStore, authRequired, controller.buscar);
router.get('/barcode/:codigo', authRequired, controller.porCodigo);
router.post('/', authRequired, controller.crear);
// These responses contain the signed-in viewer's personal rating.
router.get('/:id', noStore, authRequired, controller.getById);
router.post('/:id/valoraciones', noStore, authRequired, controller.valorar);

module.exports = router;
