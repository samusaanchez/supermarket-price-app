const express = require('express');
const controller = require('../controllers/supermercadosController');
const { authRequired } = require('../middleware/auth');

const router = express.Router();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/', authRequired, controller.list);
router.post('/', authRequired, controller.crear);
router.get('/:id', authRequired, controller.getById);

module.exports = router;
