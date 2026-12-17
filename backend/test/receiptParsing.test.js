const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { analizarLineas, parsearLineas, parsearCabecera } = require('../src/services/receiptParsing');

const LINES = [
  'LECHE ENTERA 1,29 €', '2 ARROZ REDONDO 2.15 EUR', 'PLÁTANO 0,835 kg 2,45',
  '0,835 kg x 2,94', 'DTO. CESTA -0,15', 'CUPÓN AHORRO 0,50', 'LECHE -0,99 €', 'QUESO - 0,45', 'PAN − 0,20 EUR',
  'TOTAL 5,89', 'IVA 0,48', '4% 0,48', 'PAGO CON TARJETA 5,89', '1 BOTELLA 0,00',
].join('\n');

test('OCR: propone importes de producto y descarta líneas de pago, IVA y descuentos', () => {
  assert.deepEqual(parsearLineas(LINES), [
    { texto: 'LECHE ENTERA', precio: 1.29 },
    { texto: 'ARROZ REDONDO', precio: 2.15 },
    { texto: 'PLÁTANO 0,835 kg', precio: 2.45 },
  ]);
});

test('OCR: las coincidencias parciales no asignan cadena, calle o fecha', () => {
  assert.deepEqual(parsearCabecera('ALIMENTACIÓN MEDIANA\nAVENA Y FRUTOS SECOS\n31/02/2026'), {
    cadena: null, direccion: null, fecha: null,
  });
  assert.deepEqual(parsearCabecera('SUPERMERCADOS DÍA\nC/ DEL EJEMPLO 2\n28000 MADRID\n1/2/2026'), {
    cadena: 'Dia', direccion: 'C/ DEL EJEMPLO 2, 28000 MADRID', fecha: '2026-02-01',
  });
  assert.equal(parsearCabecera('LIDL\n29-02-2024').fecha, '2024-02-29');
});

test('OCR: Tesseract lee un ticket sintético en español', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15000,
}, async () => {
  const { recognize } = require('tesseract.js');
  const { data } = await recognize(path.join(__dirname, 'ticket-synthetic.png'), 'spa', { cacheMethod: 'none' });
  assert.deepEqual(parsearLineas(data.text), [
    { texto: 'LECHE ENTERA', precio: 1.29 },
    { texto: 'ARROZ REDONDO', precio: 2.15 },
  ]);
});


test('OCR separates payment lines and reports ambiguity without rewriting amounts', () => {
  const { lineas, revision } = analizarLineas([
    '7UP LIMA 1,20', '2 LECHE 0,95 1,90', 'PLATANO 0,452 kg 0,90', 'PAN 1,35 A',
    'A PAGAR 10,90', 'BIZUM 10,90', 'HA AHORRADO 0,50',
  ].join('\n'));
  assert.deepEqual(lineas, [
    { texto: '7UP LIMA', precio: 1.20 },
    { texto: 'LECHE 0,95', precio: 1.90 },
    { texto: 'PLATANO 0,452 kg', precio: 0.90 },
  ]);
  assert.deepEqual(revision.dudas, [
    { indice: 1, motivos: ['varias_unidades', 'varios_importes'] },
    { indice: 2, motivos: ['peso'] },
  ]);
  assert.deepEqual(revision.omitidas, [
    { linea: 4, motivo: 'importe_final_no_claro' },
    { linea: 5, motivo: 'pago_impuesto_o_cabecera' },
    { linea: 6, motivo: 'pago_impuesto_o_cabecera' },
    { linea: 7, motivo: 'descuento' },
  ]);
});
