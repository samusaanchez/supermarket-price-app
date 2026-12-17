require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { corsOrigins } = require('./services/corsOrigins');
const { getCatalogPhoto } = require('./services/receiptPhotos');
const authRoutes = require('./routes/auth');
const supermercadosRoutes = require('./routes/supermercados');

const app = express();
const PORT = process.env.PORT || 3000;
const categoriasRoutes = require('./routes/categorias');
const productosRoutes = require('./routes/productos');
const listasRoutes = require('./routes/listas');
const ticketsRoutes = require('./routes/tickets');
const fotosRoutes = require('./routes/fotos');
const reclamacionesRoutes = require('./routes/reclamaciones');

app.use((req, res, next) => {
  res.vary('Origin');
  next();
});
app.use(cors({
  origin: corsOrigins(),
  methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Authorization', 'Content-Type'],
  exposedHeaders: ['Retry-After'],
}));
app.use(express.json());

// Serve registered catalog photos, not the shared upload directory.
app.get('/uploads/:filename', getCatalogPhoto);

app.get('/api/v1/ping', (req, res) => {
  res.json({ message: 'pong' });
});

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/supermercados', supermercadosRoutes);

app.use('/api/v1/categorias', categoriasRoutes);
app.use('/api/v1/productos', productosRoutes);
app.use('/api/v1/listas', listasRoutes);
app.use('/api/v1/tickets', ticketsRoutes);
app.use('/api/v1/fotos', fotosRoutes);
app.use('/api/v1/reclamaciones', reclamacionesRoutes);

app.use((err, _req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    const status = err.type === 'entity.too.large' ? 413 : 400;
    return res.set('Cache-Control', 'no-store').status(status).json({
      error: { code: 'DATOS_INVALIDOS', message: status === 413 ? 'La solicitud es demasiado grande' : 'JSON no válido' },
    });
  }
  next(err);
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`API escuchando en http://localhost:${PORT}`));
}

module.exports = app;
