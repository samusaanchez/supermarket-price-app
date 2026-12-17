const express = require('express');
const controller = require('../controllers/fotosController');
const { authRequired } = require('../middleware/auth');
const { oneCatalogPhoto } = require('../middleware/upload');

const router = express.Router();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.use(authRequired);

router.post('/', oneCatalogPhoto, controller.crear);
router.get('/', controller.listar);
router.post('/:id/votos', controller.votar);
router.delete('/:id', controller.eliminar);

module.exports = router;
