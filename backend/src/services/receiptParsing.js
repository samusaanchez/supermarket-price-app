const NON_PRODUCT = /\b(TOTAL|SUBTOTAL|IVA|BASE IMPONIBLE|CUOTA|TARJETA|BANCARIA|FACTURA|SIMPLIFICADA|TELEFONO|VISA|DEBIT|MASTERCARD|IMPORTE|CAMBIO|ENTREGA|EFECTIVO|CONTACTLESS|VERIFICAD|AUT|ARC|ATC)\b/i;
const DISCOUNT = /^(?:DESCUENTO|DTO\.?|CUPON|AHORRO|PROMOCION)\b/i;
const PAYMENT_LINE = /^(?:A PAGAR|PAGADO|PAGO CON|BIZUM|SU VUELTA|DEVOLUCION|SALDO|PUNTOS|N[.º°]? ARTICULOS)\b/i;
const SAVINGS_LINE = /^(?:HA AHORRADO|VALE DESCUENTO)\b/i;
const WEIGHT_DETAIL = /\b\d+(?:[.,]\d+)?\s*(?:kg|g)\b/i;
const OFFER_DETAIL = /\b(?:DTO|OFERTA|PROMOCION|\d+[aª]?\s+UNIDAD|\d+\s*[x×]\s*\d+)\b/i;
const REFERENCED_AMOUNT = /\b\d+[.,]\d{2}(?!\d)/g;
const TERMINAL_PRICE = /\s([+\-−]?\s*\d{1,4}[.,]\d{2})\s*(?:€|EUR)?$/i;
const QUANTITY = /^\d+[.)]?\s+(?:[x×]\s+)?(?=[\p{L}])/u;
const UNIT_ONLY = /^\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|ud(?:s)?)\s*[x×@]/i;
const CHAINS = [
  'Mercadona', 'Lidl', 'Carrefour', 'Consum', 'Alcampo', 'Aldi',
  'Eroski', 'Hipercor', 'Supercor', 'Spar', 'Coviran', 'Froiz',
];

function normalize(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
}

function analizarLineas(textoCrudo) {
  const lineas = [];
  const dudas = [];
  const omitidas = [];
  for (const [indice, raw] of textoCrudo.split('\n').entries()) {
    const line = raw.trim().replace(/\s+/g, ' ');
    if (!line) continue;
    const normalized = normalize(line);
    const amounts = line.match(REFERENCED_AMOUNT) ?? [];
    function omit(motivo) {
      if (amounts.length) omitidas.push({ linea: indice + 1, motivo });
    }
    if (SAVINGS_LINE.test(normalized) || DISCOUNT.test(normalized)) {
      omit('descuento');
      continue;
    }
    if (PAYMENT_LINE.test(normalized) || NON_PRODUCT.test(normalized) || /^\d+\s*%/.test(line)) {
      omit('pago_impuesto_o_cabecera');
      continue;
    }
    if (UNIT_ONLY.test(line)) {
      omit('detalle_de_unidad');
      continue;
    }
    const found = TERMINAL_PRICE.exec(line);
    if (!found) {
      omit('importe_final_no_claro');
      continue;
    }
    const precio = Number(found[1].replace(/\s+/g, '').replace('−', '-').replace(',', '.'));
    if (!(precio > 0)) {
      omit('importe_no_positivo');
      continue;
    }
    const prefix = line.slice(0, found.index);
    const texto = prefix.replace(QUANTITY, '').trim();
    if (!/\p{L}{2}/u.test(texto) || DISCOUNT.test(normalize(texto))) {
      omit('sin_nombre_de_producto');
      continue;
    }
    const motivos = [];
    const quantity = prefix.match(QUANTITY)?.[0].match(/^\d+/)?.[0];
    if (Number(quantity) > 1) motivos.push('varias_unidades');
    if (WEIGHT_DETAIL.test(prefix)) motivos.push('peso');
    if (amounts.length > 1) motivos.push('varios_importes');
    if (OFFER_DETAIL.test(normalize(prefix))) motivos.push('oferta_o_unidades');
    if (motivos.length) dudas.push({ indice: lineas.length, motivos });
    // These are read amounts. Do not infer unit prices, discounts or conversions.
    lineas.push({ texto, precio });
  }
  return { lineas, revision: { dudas, omitidas } };
}

function parsearLineas(textoCrudo) {
  return analizarLineas(textoCrudo).lineas;
}

const MADRID_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
});
const NOT_PURCHASE_DATE = /\b(?:CADUCIDAD|CADUCA|CONSUMO PREFERENTE|CONSUMIR ANTES|VENCE|LOTE|PROMOCION|OFERTA|VALE|CUPON|VALID[AO] (?:HASTA|DESDE)|DEVOLUCIONES?|PAGO|TARJETA|CAJERO)\b/i;

function calendarDay(now) {
  const parts = Object.fromEntries(MADRID_DAY.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function findDate(header, today) {
  const found = new Set();
  for (const line of header) {
    if (NOT_PURCHASE_DATE.test(normalize(line))) continue;
    const markers = line.matchAll(/\b(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})([/\-])(\d{1,2})\5(\d{4}|\d{2}))\b/g);
    for (const [, isoYear, isoMonth, isoDay, day, , month, year] of markers) {
      if (year?.length === 2) return null;
      const date = `${isoYear ?? year}-${(isoMonth ?? month).padStart(2, '0')}-${(isoDay ?? day).padStart(2, '0')}`;
      const utc = new Date(`${date}T00:00:00Z`);
      if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date || date.startsWith('0000-') || date > today) return null;
      found.add(date);
    }
  }
  if (found.size !== 1) return null;
  return [...found][0];
}

function parsearCabecera(textoCrudo, now = new Date()) {
  const header = textoCrudo.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 10);
  const plain = header.map(normalize);
  const streetAt = plain.findIndex((line) => /^(?:C\s*\/\s*|(?:CALLE|AVDA|AV|AVENIDA|PLAZA|PZA|PASEO|CTRA|CARRETERA|RONDA)\.?\s+)\p{L}/u.test(line));
  const zipAt = plain.findIndex((line) => /^\d{5}\s+[A-Z]{3,}\b/.test(line));
  const direccion = [streetAt, zipAt].filter((i) => i >= 0).map((i) => header[i]).join(', ') || null;
  let cadena = CHAINS.find((name) => new RegExp(`\\b${normalize(name)}\\b`).test(plain.join(' '))) || null;
  if (!cadena && plain.some((line) => /^(?:SUPERMERCADOS?\s+)?DIA(?:\s+(?:MARKET|GO))?$/.test(line))) cadena = 'Dia';
  return { cadena, direccion, fecha: findDate(header, calendarDay(now)) };
}

module.exports = { analizarLineas, parsearLineas, parsearCabecera };
