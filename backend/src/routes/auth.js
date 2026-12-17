const express = require('express');
const authController = require('../controllers/authController');
const { authRequired } = require('../middleware/auth');
const { authAttempts } = require('../middleware/authAttempts');

const router = express.Router();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const passwordAttempts = authAttempts({ limit: 12 });
const refreshAttempts = authAttempts({ limit: 60 });
router.post('/register', passwordAttempts, authController.register);
router.post('/login', passwordAttempts, authController.login);
router.post('/refresh', refreshAttempts, authController.refresh);
router.get('/me', authRequired, authController.getMe);

module.exports = router;
