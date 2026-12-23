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

test('OCR excludes labeled discount sign variants without changing adjacent product amounts', () => {
  const discountRows = [
    'DTO. SOCIO −0,30', 'DTO. SOCIO -0,30', 'DTO. SOCIO \u2014 0,30',
    'DTO. SOCIO 0,30 -', 'DTO. SOCIO 0,30−', 'DTO. SOCIO 0,30',
    'CUPÓN CLIENTE €0,30', 'DESCUENTO SOCIO -€0,30', 'PROMOCIÓN SOCIO 0,30',
  ];
  for (const discount of discountRows) {
    const text = ['YOGUR NATURAL 1,80', discount, 'TÉ NEGRO-LIMÓN 3,20',
      'AVENA PACK AHORRO 2,40', 'TOTAL 7,10'].join('\n');
    assert.deepEqual(analizarLineas(text), {
      lineas: [
        { texto: 'YOGUR NATURAL', precio: 1.80 },
        { texto: 'TÉ NEGRO-LIMÓN', precio: 3.20 },
        { texto: 'AVENA PACK AHORRO', precio: 2.40 },
      ],
      revision: { dudas: [], omitidas: [
        { linea: 2, motivo: 'descuento' }, { linea: 5, motivo: 'pago_impuesto_o_cabecera' },
      ] },
    }, discount);
  }
});

test('OCR keeps printed purchase amounts separate from returns, discounts and reference prices', () => {
  const cases = [
    ['DEVOLUCIÓN PAN -1,20', 'DTO. SOCIO -0,30'],
    ['DEVOLUCION PAN −1,20', 'CUPÓN SOCIO €0,30'],
    ['DEVOLUCIÓN PAN 1,20 -', 'DESCUENTO SOCIO 0,30−'],
    ['DEVOLUCIÓN PAN (€1,20)', 'DTO. SOCIO 0,30'],
  ];
  const ordinary = 'PAN MOLDE 1,75';
  const weighted = 'PLÁTANO 0,842 kg x 1,99 €/kg 1,66';
  for (const [returned, discount] of cases) {
    // The printed 1,66 is read as-is, even though the reference rate and weight
    // would give 1,68 rounded to cents. The receipt total is not a product price.
    const rows = [ordinary, returned, weighted, discount, 'TOTAL 1,91'];
    for (const order of [rows, [weighted, discount, ordinary, returned, rows[4]]]) {
      const result = analizarLineas(order.join('\n'));
      const ordinaryLine = { texto: 'PAN MOLDE', precio: 1.75 };
      const weightLine = { texto: 'PLÁTANO 0,842 kg x 1,99 €/kg', precio: 1.66 };
      const weightFirst = order[0] === weighted;
      assert.deepEqual(result.lineas, weightFirst ? [weightLine, ordinaryLine] : [ordinaryLine, weightLine]);
      assert.deepEqual(result.revision.dudas, [
        { indice: weightFirst ? 0 : 1, motivos: ['peso', 'varios_importes', 'precio_de_referencia'] },
      ]);
      assert.equal(result.revision.omitidas.length, 3);
      assert.ok(result.revision.omitidas.some(({ linea, motivo }) =>
        linea === order.indexOf(discount) + 1 && motivo === 'descuento'));
    }
  }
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
  const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
  const text = await recognizeReceipt(path.join(__dirname, 'ticket-synthetic.png'));
  assert.deepEqual(parsearLineas(text), [
    { texto: 'LECHE ENTERA', precio: 1.29 },
    { texto: 'ARROZ REDONDO', precio: 2.15 },
  ]);
});


test('OCR omits cash tendered only when it is a whole settlement label', () => {
  const { lineas, revision } = analizarLineas([
    'GALLETA AVENA 2,35', 'METÁLICO ENTREGADO 5,00', 'METALICO ENTREGADO: 8,00 EUR',
    'ESTUCHE METÁLICO 3,45',
  ].join('\n'));
  assert.deepEqual(lineas, [
    { texto: 'GALLETA AVENA', precio: 2.35 },
    { texto: 'ESTUCHE METÁLICO', precio: 3.45 },
  ]);
  assert.deepEqual(revision.omitidas, [2, 3].map((linea) => ({ linea, motivo: 'pago_impuesto_o_cabecera' })));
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


test('Tesseract recognizes products but does not turn printed settlement lines into prices', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15000,
}, async () => {
  const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
  const text = await recognizeReceipt(path.join(__dirname, 'ticket-settlement-synthetic.png'));
  const { lineas, revision } = analizarLineas(text);
  assert.deepEqual(lineas, [
    { texto: 'CAFÉ MOLIDO', precio: 1.29 },
    { texto: 'CAFÉ MÓVIL', precio: 0.95 },
  ]);
  assert.equal(revision.omitidas.filter((line) => line.motivo === 'pago_impuesto_o_cabecera').length, 4);
});

test('OCR handles a single euro marker before an amount without reclassifying tender or unit rates', () => {
  const result = analizarLineas([
    'AVENA LUNA € 1,34', 'ZUMO LUNA €1,45', 'PAN LUNA EUR 1,20',
    'DINERO RECIBIDO € 2,00', 'PAGO REALIZADO:€1,34', 'ENTR. EFEC. EUR 5,00',
    'NARANJAS 250 G X € 2,00', 'NARANJAS € 2,00 / KG',
    'AVENA LUNA € 1,34 EUR', 'AVENA LUNA $ 1,34', 'AVENA LUNA $ € 1,34',
    'AVENA LUNA € 1;34', 'AVENA LUNA -€ 1,34', 'AVENA LUNA € -1,34',
    'AVENA LUNA -€ +1,34', 'AVENA LUNA - € +1,34', 'AVENA LUNA € EUR 1,34',
  ].join('\n'));
  assert.deepEqual(result.lineas, [
    { texto: 'AVENA LUNA', precio: 1.34 }, { texto: 'ZUMO LUNA', precio: 1.45 },
    { texto: 'PAN LUNA', precio: 1.20 },
  ]);
  const reasons = Object.fromEntries(result.revision.omitidas.map(({ linea, motivo }) => [linea, motivo]));
  for (const line of [4, 5, 6]) assert.equal(reasons[line], 'pago_impuesto_o_cabecera');
  for (const line of [7, 8]) assert.equal(reasons[line], 'detalle_de_unidad');
  for (const line of [9, 10, 11, 15, 16, 17]) assert.equal(reasons[line], 'importe_final_no_claro');
  for (const line of [13, 14]) assert.equal(reasons[line], 'importe_no_positivo');
});

test('OCR classifies complete settled-payment and cash-received fields without matching prefixes', () => {
  const { lineas, revision } = analizarLineas([
    'LECHE LUNA 1,29', 'PAGO REALIZADO 1,29', 'PAGO RECIBIDO:1,29 EUR',
    'DINERO ENTREGADO 5,00 €', 'DINERO RECIBIDO: 5,00',
    'DINERO RECIBIDO JUEGO 3,20', 'PAGO REALIZADO PEGATINA 1,00',
    'PAGO RECIBIDO 1;29',
  ].join('\n'));
  assert.deepEqual(lineas, [{ texto: 'LECHE LUNA', precio: 1.29 },
    { texto: 'DINERO RECIBIDO JUEGO', precio: 3.20 }, { texto: 'PAGO REALIZADO PEGATINA', precio: 1.00 }]);
  assert.deepEqual(revision.omitidas, [2, 3, 4, 5].map((linea) => ({ linea, motivo: 'pago_impuesto_o_cabecera' }))
    .concat({ linea: 8, motivo: 'importe_final_no_claro' }));
});

test('OCR keeps paid, tendered and change labels out of products across layouts', () => {
  const { lineas, revision } = analizarLineas([
    'AVENA TOSTADA 2,35', 'PAGO EN METALICO: 2,35', 'RECIBIDO EN METÁLICO 10,00',
    'METÁLICO RECIBIDO: 10,00 EUR', 'VUELTO ENTREGADO 7,65',
    'VUELTO DE CACAO 1,40', 'ESTUCHE METALICO 3,45', 'PAGO MÓVIL SABOR MENTA 1,30',
  ].join('\n'));
  assert.deepEqual(lineas, [
    { texto: 'AVENA TOSTADA', precio: 2.35 },
    { texto: 'VUELTO DE CACAO', precio: 1.40 },
    { texto: 'ESTUCHE METALICO', precio: 3.45 },
    { texto: 'PAGO MÓVIL SABOR MENTA', precio: 1.30 },
  ]);
  assert.deepEqual(revision.omitidas, [2, 3, 4, 5].map((linea) => ({ linea, motivo: 'pago_impuesto_o_cabecera' })));
});

test('OCR accepts decorated standalone merchant labels without guessing from prose', () => {
  assert.equal(parsearCabecera('* * LIDL SUPERMERCADOS * *').cadena, 'Lidl');
  assert.equal(parsearCabecera('Z ** - CARREFOUR MARKET - ***').cadena, 'Carrefour');
  assert.equal(parsearCabecera('** DIA GO **\n** CARREFOUR MARKET **').cadena, null);
  assert.equal(parsearCabecera('** PROMOCION CARREFOUR MARKET **').cadena, null);
  assert.equal(parsearCabecera('Z CARREFOUR MARKET').cadena, null);
});

test('OCR only accepts a dotted date when explicitly labelled with a full year', () => {
  const now = new Date('2026-08-20T11:00:00Z');
  const date = (value) => parsearCabecera(value, now).fecha;
  assert.equal(date('TIENDA FICTICIA\nFECHA DE COMPRA: 3.08.2026 10:15'), '2026-08-03');
  assert.equal(date('TIENDA FICTICIA\n3.08.2026'), null);
  assert.equal(date('FECHA: 3.08.26'), null);
  assert.equal(date('FECHA:3.08.26\n4/08/2026'), null);
  assert.equal(date('FECHA:3.08.2026'), '2026-08-03');
  assert.equal(date('FECHA: 31.02.2026'), null);
  assert.equal(date('FECHA: 21.08.2026'), null);
  assert.equal(date('FECHA: 3.08.2026\n4/08/2026'), null);
  assert.equal(date('CUPON VALIDO HASTA FECHA: 3.08.2026'), null);
});

test('OCR omits whole abbreviated settlement labels without matching product text', () => {
  const { lineas, revision } = analizarLineas([
    'TARJ. CRÉD. 4,17', 'TARJ DEBITO: 4,17 EUR', 'PAGO TPV 4,17',
    'ENTR. EFEC. 10,00 €', 'CAMB. 5,83', 'CAMB. 5;83',
    'PAGO TPV JUGUETE 7,20', 'FUNDA TARJ. CRED. 3,40', 'CAMB. MARCHA 2,20',
  ].join('\n'));
  assert.deepEqual(lineas, [
    { texto: 'PAGO TPV JUGUETE', precio: 7.20 },
    { texto: 'FUNDA TARJ. CRED.', precio: 3.40 },
    { texto: 'CAMB. MARCHA', precio: 2.20 },
  ]);
  assert.deepEqual(revision.omitidas, [1, 2, 3, 4, 5].map((linea) => ({ linea, motivo: 'pago_impuesto_o_cabecera' }))
    .concat({ linea: 6, motivo: 'importe_final_no_claro' }));
});

test('OCR leaves the store address unset when a civic suffix may be on the next line', () => {
  const header = (address) => parsearCabecera(`DIA\n${address}`);
  assert.deepEqual(header('CALLE MUESTRA 42\nB\n28000 MADRID'), { cadena: 'Dia', direccion: null, fecha: null });
  assert.equal(header('CALLE MUESTRA 42\nBIS\n28000 MADRID').direccion, null);
  assert.equal(header('CALLE MUESTRA 42\nB, 28000 MADRID').direccion, null);
  assert.equal(header('CALLE MUESTRA 42\nA.').direccion, null);
  assert.equal(header('CALLE MUESTRA\n42 B\n28000 MADRID').direccion, null);
  assert.equal(header('CALLE MUESTRA 42\n28000 MADRID').direccion, 'CALLE MUESTRA 42, 28000 MADRID');
  assert.equal(header('CALLE MUESTRA 42 B\n28000 MADRID').direccion, 'CALLE MUESTRA 42 B, 28000 MADRID');
  assert.equal(header('CALLE MUESTRA 42\nPAN MOLDE 1,35').direccion, 'CALLE MUESTRA 42');
});

test('OCR does not suggest bare settlement amounts as product prices', () => {
  const { lineas, revision } = analizarLineas([
    'CAFÉ MOLIDO 1,29', 'PAGO MÓVIL: 1,29 EUR', 'ENTREGADO 5,00',
    'A DEVOLVER: 3,71 €', 'COBRADO 1,29', 'CAFÉ MÓVIL 0,95',
  ].join('\n'));
  assert.deepEqual(lineas, [{ texto: 'CAFÉ MOLIDO', precio: 1.29 }, { texto: 'CAFÉ MÓVIL', precio: 0.95 }]);
  assert.deepEqual(revision.omitidas, [2, 3, 4, 5].map((linea) => ({ linea, motivo: 'pago_impuesto_o_cabecera' })));
});


test('OCR only suggests an unambiguous header date and uses the Madrid day', () => {
  const midnightMadrid = new Date('2026-12-16T23:05:00Z');
  const date = (text) => parsearCabecera(text, midnightMadrid).fecha;
  assert.equal(date('TIENDA FICTICIA\n17/12/2026 00:01\nFECHA 2026-12-17'), '2026-12-17');
  assert.equal(date('TIENDA FICTICIA\n17/12/2026\n16/12/2026'), null);
  assert.equal(date('TIENDA FICTICIA\nFECHA 17/12/2026\nCADUCIDAD 29/12/2026\nVALE HASTA 30/12/2026'), '2026-12-17');
  assert.equal(date('TIENDA FICTICIA\n18/12/2026'), null);
  assert.equal(date('TIENDA FICTICIA\nFECHA CADUCIDAD 16/12/2026'), null);
  assert.equal(date('TIENDA FICTICIA\nPAGO TARJETA 16/12/2026'), null);
  assert.equal(date('TIENDA FICTICIA\n16/12/2026\n31/02/2026'), null);
  assert.equal(date('TIENDA FICTICIA\n16/12/26\n17/12/2026'), null);
  const noHeaderDate = ['TIENDA FICTICIA', ...Array(10).fill('LINEA SIN FECHA'), '16/12/2026'];
  assert.equal(date(noHeaderDate.join('\n')), null);
});


test('OCR excludes singular and plural return dates without hiding the purchase date', () => {
  const now = new Date('2026-12-17T12:00:00Z');
  const header = (...lines) => ['TIENDA FICTICIA', ...lines, 'AVENA LUNA 1,20'].join('\n');
  const read = (...lines) => parsearCabecera(header(...lines), now).fecha;
  for (const label of ['FECHA DE DEVOLUCIÓN:', 'DEVOLUCION', 'FECHA DE DEVOLUCIONES:']) {
    const returnLine = `${label} 12/12/2026`;
    assert.equal(read(returnLine), null, label);
    assert.equal(read('FECHA DE COMPRA: 09/12/2026', returnLine), '2026-12-09', label);
    assert.deepEqual(parsearLineas(header(returnLine)), [{ texto: 'AVENA LUNA', precio: 1.2 }]);
  }
});


test('OCR vetoes a header date only on clear conflicting purchase-date evidence outside the header', () => {
  const now = new Date('2026-12-17T10:00:00Z');
  const products = Array.from({ length: 15 }, (_, i) => `ZUMO NUBE-${String.fromCharCode(65 + i)} 1,94`);
  const receipt = (header, ...footer) => ['TIENDA FICTICIA', header, ...products, 'TOTAL 29,10', ...footer].join('\n');
  const proposals = (text) => parsearLineas(text);
  const date = (text) => parsearCabecera(text, now).fecha;
  const header = 'FECHA DE COMPRA: 05/12/2026 23:58';
  const conflicting = receipt(header, 'FECHA DE COMPRA: 06/12/2026 00:03');
  assert.equal(date(receipt(header)), '2026-12-05');
  assert.equal(date(receipt(header, 'VÁLIDO HASTA 06/12/2026', 'FECHA DE DEVOLUCIÓN 06/12/2026')), '2026-12-05');
  assert.equal(date(receipt(header, '06/12/2026 00:03')), '2026-12-05');
  assert.equal(date(receipt(header, 'FECHA DE COMPRA: 06/12/2026 PARA DEVOLUCIÓN')), '2026-12-05');
  assert.equal(date(receipt(header, 'FECHA DE COMPRA: 06/12/26')), '2026-12-05');
  assert.equal(date(receipt(header, 'FECHA DE COMPRA: 5.12.2026')), '2026-12-05');
  assert.equal(date(receipt('SIN FECHA', 'FECHA DE COMPRA: 05/12/2026')), null);
  assert.equal(date(conflicting), null);
  assert.deepEqual(proposals(conflicting), proposals(receipt(header)));
  assert.equal(proposals(conflicting).length, 15);
});


test('OCR flips the suggested day at Madrid midnight in summer and winter', () => {
  const cases = [
    ['2026-07-15', '2026-07-14T21:59:59.999Z', '2026-07-14T22:00:00.000Z'],
    ['2026-12-17', '2026-12-16T22:59:59.999Z', '2026-12-16T23:00:00.000Z'],
  ];
  for (const [localDay, before, after] of cases) {
    const fakeHeader = `TIENDA FICTICIA\nFECHA ${localDay}`;
    assert.equal(parsearCabecera(fakeHeader, new Date(before)).fecha, null, before);
    assert.equal(parsearCabecera(fakeHeader, new Date(after)).fecha, localDay, after);
  }
});


test('OCR suggests a store only from a clear merchant and unambiguous street header', () => {
  const extract = (text) => parsearCabecera(text);
  assert.deepEqual(extract('AHORRAMÁS, S.A.\nC/ DEL EJEMPLO 16\n28000 MADRID'), {
    cadena: 'Ahorramas', direccion: 'C/ DEL EJEMPLO 16, 28000 MADRID', fecha: null,
  });
  assert.equal(extract('BM SUPERMERCADOS\nCALLE EJEMPLO 7').cadena, 'BM Supermercados');
  assert.equal(extract('BM\nCALLE EJEMPLO 7').cadena, null);
  assert.equal(extract('OFERTAS DEL DIA\nCALLE EJEMPLO 7').cadena, null);
  assert.equal(extract('CARREFOUR MARKET\nLIDL SUPERMERCADOS\nC/ EJEMPLO 7').cadena, null);
  assert.equal(extract('MERCADONA S.A.\nCALLE EJEMPLO 7\nCALLE OFICINA 3').direccion, null);
  assert.equal(extract('DIA\nCALLE EJEMPLO').direccion, null);
});


test('OCR does not substitute explicitly marked reference prices for line prices', () => {
  const { lineas, revision } = analizarLineas([
    'PLÁTANO €/KG 1,99', 'PRECIO KG 1,99', 'TOMATE 1,79 EUR/kg',
    'PERA 0,452 kg x 1,99', 'NARANJA 1,99 EUR / KG 0,90',
    'YOGUR NATURAL x2 2,40', '7UP LIMA 1,20',
  ].join('\n'));
  assert.deepEqual(lineas, [
    { texto: 'NARANJA 1,99 EUR / KG', precio: 0.90 },
    { texto: 'YOGUR NATURAL x2', precio: 2.40 },
    { texto: '7UP LIMA', precio: 1.20 },
  ]);
  assert.deepEqual(revision.omitidas, [1, 2, 3, 4].map((linea) => ({ linea, motivo: 'detalle_de_unidad' })));
  assert.deepEqual(revision.dudas, [
    { indice: 0, motivos: ['varios_importes', 'precio_de_referencia'] },
    { indice: 1, motivos: ['oferta_o_unidades'] },
  ]);
});

test('OCR distinguishes a rate per 100 g from a package weight and final amount', () => {
  const { lineas, revision } = analizarLineas([
    'PRECIO POR 100 G 2,49', 'JAMÓN DE PRUEBA €/100G 2,49',
    'JAMÓN DE PRUEBA 3,74 2,49 EUR / 100 G', 'QUESO TIERNO 100 G 2,49',
    'JAMÓN DE PRUEBA 150 G 2,49 €/100 G 3,74',
  ].join('\n'));
  assert.deepEqual(lineas, [{ texto: 'QUESO TIERNO 100 G', precio: 2.49 },
    { texto: 'JAMÓN DE PRUEBA 150 G 2,49 €/100 G', precio: 3.74 }]);
  assert.deepEqual(revision.omitidas, [1, 2, 3].map((linea) => ({ linea, motivo: 'detalle_de_unidad' })));
  assert.ok(revision.dudas.find(({ indice }) => indice === 1).motivos.includes('precio_de_referencia'));
});

test('OCR does not promote a reference price after a duplicated measurement multiplier', () => {
  const { lineas, revision } = analizarLineas([
    'PERA 0,452 kG Xx 1,99', 'MANZANA 0,500 kg X × 2,50',
    'CEREAL XX 0,95', 'NARANJA 0,452 kg xx 1,99 0,90',
  ].join('\n'));
  assert.deepEqual(lineas, [
    { texto: 'CEREAL XX', precio: 0.95 },
    { texto: 'NARANJA 0,452 kg xx 1,99', precio: 0.90 },
  ]);
  assert.deepEqual(revision.omitidas, [1, 2].map((linea) => ({ linea, motivo: 'detalle_de_unidad' })));
  assert.ok(revision.dudas[0].motivos.includes('varios_importes'));
});

test('OCR diagnostics distinguish source line numbers from kept-item indices', () => {
  const result = analizarLineas([
    '', ' IVA 0,34', '', 'CAFE MOLIDO 1,29', '   ', 'ARROZ LARGO 2,1O',
    'PLATANO 0,450 kg 0,90', '', 'TOTAL 2,19', '',
  ].join('\r\n'));
  assert.deepEqual(result.lineas, [
    { texto: 'CAFE MOLIDO', precio: 1.29 }, { texto: 'PLATANO 0,450 kg', precio: 0.90 },
  ]);
  assert.deepEqual(result.revision, { dudas: [{ indice: 1, motivos: ['peso'] }], omitidas: [
    { linea: 2, motivo: 'pago_impuesto_o_cabecera' },
    { linea: 6, motivo: 'importe_final_no_claro' },
    { linea: 9, motivo: 'pago_impuesto_o_cabecera' },
  ] });
});

test('OCR notes clearly unreadable amounts without guessing or treating IDs as prices', () => {
  const { lineas, revision } = analizarLineas([
    'PAN 1 29 €', 'YOGUR 1;20', 'LECHE l,20 EUR', 'QUESO 1,2O',
    'TICKET 00120', 'MANGO 1,90', 'DTO. MANGO -0,20',
  ].join('\n'));
  assert.deepEqual(lineas, [{ texto: 'MANGO', precio: 1.90 }]);
  assert.deepEqual(revision.omitidas, [1, 2, 3, 4].map((linea) => ({ linea, motivo: 'importe_final_no_claro' }))
    .concat({ linea: 7, motivo: 'descuento' }));
});

test('OCR reports question-mark and middle-dot damage without fixing text or prices', () => {
  const { lineas, revision } = analizarLineas([
    'NUBE REF 204 ZUMO 1,9?', 'NUBE REF 2O4 ZUMO 1,9O', 'NUBE REF 204 ZUMO 1·94',
    'NUBE REF 2O4 ZUMO 1,94', 'BOLSA AZUL·CLARA 0,50', 'REFERENCIA 204?',
  ].join('\n'));
  assert.deepEqual(lineas, [
    { texto: 'NUBE REF 2O4 ZUMO', precio: 1.94 }, { texto: 'BOLSA AZUL·CLARA', precio: 0.50 },
  ]);
  assert.deepEqual(revision.omitidas, [1, 2, 3].map((linea) => ({ linea, motivo: 'importe_final_no_claro' })));
  assert.deepEqual(revision.dudas, []);
});

test('Tesseract and the parser distinguish price lines in a printed synthetic receipt', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15000,
}, async () => {
  const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
  const text = await recognizeReceipt(path.join(__dirname, 'ticket-rates-synthetic.png'));
  const { lineas, revision } = analizarLineas(text);
  assert.deepEqual(lineas.map((line) => line.precio), [1.29, 0.90]);
  assert.match(lineas[0].texto, /^LECHE ENTERA$/);
  assert.match(lineas[1].texto, /^NARANJA\b/);
  assert.ok(revision.dudas[0].motivos.includes('precio_de_referencia'));
  assert.equal(revision.omitidas.filter((line) => line.motivo === 'detalle_de_unidad').length, 3);
  assert.ok(revision.omitidas.some((line) => line.motivo === 'importe_final_no_claro'));
});

test('Spanish Tesseract separates purchases and tender in a synthetic perspective JPEG', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15000,
}, async () => {
  const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
  const text = await recognizeReceipt(path.join(__dirname, 'ticket-perspective-synthetic.jpg'));
  const { lineas, revision } = analizarLineas(text);
  assert.deepEqual(lineas, [
    { texto: 'COPOS DE AVENA', precio: 1.47 },
    { texto: 'JABÓN NEUTRO', precio: 2.36 },
  ]);
  assert.equal(revision.omitidas.filter(({ motivo }) => motivo === 'pago_impuesto_o_cabecera').length, 4);
});

test('Spanish Tesseract reads leading euros without confusing payment or unit rates', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15000,
}, async () => {
  const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
  const text = await recognizeReceipt(path.join(__dirname, 'ticket-euro-prefix-synthetic.png'));
  const { lineas, revision } = analizarLineas(text);
  assert.deepEqual(lineas, [{ texto: 'AVENA LUNA', precio: 1.34 }, { texto: 'ZUMO LUNA', precio: 1.45 }]);
  assert.deepEqual(revision.omitidas.map(({ motivo }) => motivo), [
    'detalle_de_unidad', 'pago_impuesto_o_cabecera', 'pago_impuesto_o_cabecera',
  ]);
});

test('Spanish Tesseract keeps products while the parser withholds a split portal address', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15000,
}, async () => {
  const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
  for (const [kind, direccion] of [
    ['intact', 'CALLE ENSAYO FICTICIO 67 B, 28000 MADRID'], ['split', null],
  ]) {
    const text = await recognizeReceipt(path.join(__dirname, `ticket-portal-${kind}-synthetic.png`));
    assert.deepEqual(parsearCabecera(text), { cadena: 'Dia', direccion, fecha: null }, kind);
    assert.deepEqual(parsearLineas(text), [{ texto: 'LEGUMBRES COCIDAS', precio: 2.39 }], kind);
  }
});

test('standalone merchant signatures stay independent across receipt reads', () => {
  const now = new Date('2026-12-19T03:00:00Z');
  const inputs = [
    ['CARREFOUR EXPRESS S.L.\nCALLE FICTICIA 12', 'Carrefour'],
    ['*** DÍA MARKET ***\nCALLE FICTICIA 12', 'Dia'],
    ['LIDL SUPERMERCADOS\nLIDL', 'Lidl'],
    ['DÍA MARKET\nCARREFOUR CITY', null],
    ['PAGO EN CARREFOUR EXPRESS', null],
  ];
  for (let pass = 0; pass < 3; pass++) {
    for (const [header, expected] of inputs) assert.equal(parsearCabecera(header, now).cadena, expected, header);
  }
});

test('OCR omits RECIBIDO only as a complete amount label without reconstructing a missing product price', () => {
  for (const label of ['RECIBIDO 5,00', 'RECIBIDO: 5.00 EUR', 'RECIBIDO: EUR 5,00', 'RECIBIDO € 5,00']) {
    const { lineas, revision } = analizarLineas([
      'PAN INTEGRAL 1,25', 'YOGUR NATURAL', 'TOTAL 2,50', label, 'CAMBIO 2,50',
      'RECIBIDO ESPECIAL 2,25', 'QUESO RECIBIDO 3,10',
    ].join('\n'));
    assert.deepEqual(lineas, [
      { texto: 'PAN INTEGRAL', precio: 1.25 },
      { texto: 'RECIBIDO ESPECIAL', precio: 2.25 },
      { texto: 'QUESO RECIBIDO', precio: 3.10 },
    ], label);
    assert.deepEqual(revision.omitidas, [3, 4, 5].map((linea) => ({ linea, motivo: 'pago_impuesto_o_cabecera' })));
  }
});

test('Spanish Tesseract reads a standalone received amount without turning it into a product', {
  skip: process.env.RECEIPT_OCR_SMOKE !== '1' && 'Configura RECEIPT_OCR_SMOKE=1 para probar el motor',
  timeout: 15000,
}, async () => {
  const { recognizeReceipt } = require('../src/services/ocrWorkerClient');
  const text = await recognizeReceipt(path.join(__dirname, 'ticket-cash-received-synthetic.png'));
  assert.match(text, /^RECIBIDO\s*:\s*EUR\s*5,00\s*$/im);
  assert.deepEqual(parsearLineas(text), [{ texto: 'PAN INTEGRAL', precio: 1.25 }]);
});
