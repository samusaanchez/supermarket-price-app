require('dotenv').config();
const express = require('express');
const cors = require('cors');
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

app.use(cors());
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

if (require.main === module) {
  app.listen(PORT, () => console.log(`API escuchando en http://localhost:${PORT}`));
}

module.exports = app;
