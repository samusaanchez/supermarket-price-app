const express = require('express');
const controller = require('../controllers/ticketsController');
const { authRequired } = require('../middleware/auth');
const { oneTicketPhoto } = require('../middleware/upload');
const { getReceiptPhoto } = require('../services/receiptPhotos');

const router = express.Router();

router.use((_req, res, next) => {
  // Receipts include personal purchase details, even when there is no photo.
  res.set('Cache-Control', 'no-store');
  next();
});
router.use(authRequired);

// El campo del formulario con la imagen debe llamarse "foto".
router.post('/', oneTicketPhoto, controller.create);
router.get('/', controller.list);
router.post('/emparejar', controller.emparejar);
router.get('/:id', controller.getById);
router.get('/:id/foto', getReceiptPhoto);
router.post('/:id/ocr', controller.ocr);
router.post('/:id/confirmar', controller.confirmar);

router.use((error, _req, res, next) => {
  // Provider errors can contain file paths or row details. Do not echo or log them.
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? error.code : 'ERROR_INTERNO';
  console.error('Error en ruta de tickets:', code);
  if (res.headersSent) return next(new Error('No se pudo completar la respuesta del ticket'));
  return res.status(500).json({ error: { code: 'ERROR_INTERNO', message: 'No se pudo completar la solicitud del ticket.' } });
});

module.exports = router;
