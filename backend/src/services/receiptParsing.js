const NON_PRODUCT = /\b(TOTAL|SUBTOTAL|IVA|BASE IMPONIBLE|CUOTA|TARJETA|BANCARIA|FACTURA|SIMPLIFICADA|TELEFONO|VISA|DEBIT|MASTERCARD|IMPORTE|CAMBIO|ENTREGA|EFECTIVO|CONTACTLESS|VERIFICAD|AUT|ARC|ATC)\b/i;
const DISCOUNT = /^(?:DESCUENTO|DTO\.?|CUPON|AHORRO|PROMOCION)\b/i;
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

function parsearLineas(textoCrudo) {
  const lineas = [];
  for (const raw of textoCrudo.split('\n')) {
    const line = raw.trim().replace(/\s+/g, ' ');
    if (NON_PRODUCT.test(normalize(line)) || /^\d+\s*%/.test(line) || UNIT_ONLY.test(line)) continue;
    const found = TERMINAL_PRICE.exec(line);
    if (!found) continue;
    const precio = Number(found[1].replace(/\s+/g, '').replace('−', '-').replace(',', '.'));
    if (!(precio > 0)) continue;
    const texto = line.slice(0, found.index).replace(QUANTITY, '').trim();
    if (!/\p{L}{2}/u.test(texto) || DISCOUNT.test(normalize(texto))) continue;
    // OCR suggestions are not confirmed prices. Do not infer offer or unit-price math.
    lineas.push({ texto, precio });
  }
  return lineas;
}

function findDate(text) {
  for (const match of text.matchAll(/\b(\d{1,2})([/\-])(\d{1,2})\2(\d{4})\b/g)) {
    const [, day, , month, year] = match;
    const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const date = new Date(`${iso}T00:00:00Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso)) return iso;
  }
  return null;
}

function parsearCabecera(textoCrudo) {
  const header = textoCrudo.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 10);
  const plain = header.map(normalize);
  const streetAt = plain.findIndex((line) => /^(?:C\s*\/\s*|(?:CALLE|AVDA|AV|AVENIDA|PLAZA|PZA|PASEO|CTRA|CARRETERA|RONDA)\.?\s+)\p{L}/u.test(line));
  const zipAt = plain.findIndex((line) => /^\d{5}\s+[A-Z]{3,}\b/.test(line));
  const direccion = [streetAt, zipAt].filter((i) => i >= 0).map((i) => header[i]).join(', ') || null;
  let cadena = CHAINS.find((name) => new RegExp(`\\b${normalize(name)}\\b`).test(plain.join(' '))) || null;
  if (!cadena && plain.some((line) => /^(?:SUPERMERCADOS?\s+)?DIA(?:\s+(?:MARKET|GO))?$/.test(line))) cadena = 'Dia';
  return { cadena, direccion, fecha: findDate(textoCrudo) };
}

module.exports = { parsearLineas, parsearCabecera };
