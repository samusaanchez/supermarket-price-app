const NON_PRODUCT = /\b(TOTAL|SUBTOTAL|IVA|BASE IMPONIBLE|CUOTA|TARJETA|BANCARIA|FACTURA|SIMPLIFICADA|TELEFONO|VISA|DEBIT|MASTERCARD|IMPORTE|CAMBIO|ENTREGA|EFECTIVO|CONTACTLESS|VERIFICAD|AUT|ARC|ATC)\b/i;
const DISCOUNT = /^(?:DESCUENTO|DTO\.?|CUPON|AHORRO|PROMOCION)\b/i;
const PAYMENT_LINE = /^(?:A PAGAR|PAGADO|PAGO CON|BIZUM|SU VUELTA|DEVOLUCION|SALDO|PUNTOS|N[.º°]? ARTICULOS)\b/i;
// Match only a whole settlement label followed directly by an amount.
const SETTLEMENT_AMOUNT = /^(?:PAGO (?:MOVIL|REALIZADO|RECIBIDO)|COBRADO|ENTREGADO|DINERO (?:ENTREGADO|RECIBIDO)|A DEVOLVER|PAGO EN METALICO|METALICO (?:ENTREGADO|RECIBIDO)|(?:ENTREGADO|RECIBIDO) EN METALICO|VUELTO(?: ENTREGADO| RECIBIDO)?)(?:\s*:\s*|\s+)[+\-−]?\s*\d+[.,]\d{2}\s*(?:€|EUR)?$/i;
// Short receipt labels must occupy the whole line before the amount.
const ABBREVIATED_SETTLEMENT_AMOUNT = /^(?:TARJ\.? (?:CRED(?:ITO)?|DEB(?:ITO)?)\.?|PAGO TPV|ENTR\. EFEC\.?|CAMB\.)(?:\s*:\s*|\s+)[+\-−]?\s*\d+[.,]\d{2}\s*(?:€|EUR)?$/i;
const SAVINGS_LINE = /^(?:HA AHORRADO|VALE DESCUENTO)\b/i;
const WEIGHT_DETAIL = /\b\d+(?:[.,]\d+)?\s*(?:kg|g)\b/i;
const OFFER_DETAIL = /\b(?:DTO|OFERTA|PROMOCION|\d+[aª]?\s+UNIDAD|\d+\s*[x×]\s*\d+)\b/i;
const REFERENCED_AMOUNT = /\b\d+[.,]\d{2}(?!\d)/g;
const LEADING_CURRENCY_AMOUNT = /(^|[\s:+\-−])([\p{Sc}]|EUR)\s*([+\-−]?\s*\d{1,4}[.,]\d{2})\s*(€|EUR)?$/iu;
const TERMINAL_PRICE = /\s([+\-−]?\s*\d{1,4}[.,]\d{2})\s*(?:€|EUR)?$/i;
const QUANTITY = /^\d+[.)]?\s+(?:[x×]\s+)?(?=[\p{L}])/u;
const UNIT_ONLY = /^\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|ud(?:s)?)\s*[x×@]/i;
const RATE_AFTER_AMOUNT = /(?:€|EUR)?\s*\/\s*(?:100\s*g|kg|g|l|ml|uds?)\.?$/i;
const RATE_SLASH_AT_END = /\/\s*(?:100\s*g|kg|g|l|ml|uds?)\.?$/i;
const RATE_WORD_BEFORE = /\b(?:PRECIO(?: POR)?|POR)\s+(?:100\s*G|KG|G|L|ML|UDS?)\.?$/i;
const RATE_MULTIPLIER = /(?:^|\s)\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|uds?)?\s*[x×@]$/i;
// OCR can duplicate a multiplication glyph after a measured quantity.
const REPEATED_MEASURE_MULTIPLIER = /(?:^|\s)\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|uds?)\s*[x×]\s*[x×]$/i;
const AMOUNT_BEFORE_RATE = /\b\d{1,4}[.,]\d{2}\s*(?:€|EUR)?\s*$/i;
const QUANTITY_SUFFIX = /(?:^|\s)[x×]\s*\d+$/i;
const BROKEN_DECIMAL = /(?:^|\s)(?:\d{1,4}[:;·]\d{2}|[Il]\d{0,3}[.,]\d{2}|\d{1,4}[.,]\d[Oo?])\s*(?:€|EUR)?$/;
const UNCLEAR_PRICE_WITH_CURRENCY = /(?:^|\s)(?:\d{1,4}\s+\d{2}|\d{2,6})\s*(?:€|EUR)$/i;
const CHAINS = [
  'Mercadona', 'Lidl', 'Carrefour', 'Consum', 'Alcampo', 'Aldi', 'Ahorramas', 'BM Supermercados',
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
    let line = raw.trim().replace(/\s+/g, ' ');
    if (!line) continue;
    const amounts = line.match(REFERENCED_AMOUNT) ?? [];
    function omit(motivo) {
      if (amounts.length || BROKEN_DECIMAL.test(line) || UNCLEAR_PRICE_WITH_CURRENCY.test(line)) {
        omitidas.push({ linea: indice + 1, motivo });
      }
    }
    // Move one explicit euro marker to the existing suffix format before
    // classifying payment labels or unit details. Never convert another currency.
    const leadingCurrency = LEADING_CURRENCY_AMOUNT.exec(line);
    if (leadingCurrency) {
      const [, separator, currency, amount, trailingCurrency] = leadingCurrency;
      const left = line.slice(0, leadingCurrency.index);
      const adjacentSign = /^[+\-−]$/.test(separator);
      const signBefore = adjacentSign || /[+\-−]\s*$/.test(left);
      const signAfter = /^[+\-−]/.test(amount.trimStart());
      if (!/^(?:€|EUR)$/i.test(currency) || trailingCurrency || /(?:\p{Sc}|\bEUR)\s*$/iu.test(left) ||
          (signBefore && signAfter) || (adjacentSign && !/\s$/.test(left))) {
        omit('importe_final_no_claro');
        continue;
      }
      const amountSeparator = separator === ':' || adjacentSign ? `${separator} ` : separator;
      line = left + amountSeparator + amount.trimStart() + ' €';
    }
    const normalized = normalize(line);
    if (SAVINGS_LINE.test(normalized) || DISCOUNT.test(normalized)) {
      omit('descuento');
      continue;
    }
    if (PAYMENT_LINE.test(normalized) || SETTLEMENT_AMOUNT.test(normalized) ||
        ABBREVIATED_SETTLEMENT_AMOUNT.test(normalized) ||
        NON_PRODUCT.test(normalized) || /^\d+\s*%/.test(line)) {
      omit('pago_impuesto_o_cabecera');
      continue;
    }
    if (UNIT_ONLY.test(line) || RATE_AFTER_AMOUNT.test(line)) {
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
    const rate = RATE_SLASH_AT_END.exec(prefix);
    if (RATE_WORD_BEFORE.test(normalize(prefix)) || RATE_MULTIPLIER.test(prefix) ||
        REPEATED_MEASURE_MULTIPLIER.test(prefix) || (rate && !AMOUNT_BEFORE_RATE.test(prefix.slice(0, rate.index)))) {
      omit('detalle_de_unidad');
      continue;
    }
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
    if (rate) motivos.push('precio_de_referencia');
    if (OFFER_DETAIL.test(normalize(prefix)) || QUANTITY_SUFFIX.test(prefix)) motivos.push('oferta_o_unidades');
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
const NOT_PURCHASE_DATE = /\b(?:CADUCIDAD|CADUCA|CONSUMO PREFERENTE|CONSUMIR ANTES|VENCE|LOTE|PROMOCION|OFERTA|VALE|CUPON|VALID[AO] (?:HASTA|DESDE)|DEVOLUCION(?:ES)?|PAGO|TARJETA|CAJERO)\b/i;

function calendarDay(now) {
  const parts = Object.fromEntries(MADRID_DAY.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function findDate(header, today) {
  const found = new Set();
  for (const line of header) {
    if (NOT_PURCHASE_DATE.test(normalize(line))) continue;
    // Dots can appear in codes and amounts. Accept this format only when labelled as a date.
    const dateLine = line.replace(/^(FECHA(?: DE COMPRA)?(?:\s*:\s*|\s+))(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?=\s|$)/i,
      '$1$2/$3/$4');
    const markers = dateLine.matchAll(/\b(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})([/\-])(\d{1,2})\5(\d{4}|\d{2}))\b/g);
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

const MERCHANT_VARIANTS = {
  Carrefour: '(?: MARKET| EXPRESS| CITY)?',
  Lidl: '(?: SUPERMERCADOS)?',
  Dia: '(?: MARKET| GO)?',
};
const MERCHANT_TAIL = '(?: SUPERMERCADOS?)?(?: S[ ]?A[ ]?U?| S[ ]?L[ ]?U?)?';
// The fixed, non-global patterns do not keep match state between receipts.
const MERCHANT_PATTERNS = [...CHAINS, 'Dia'].map((brand) => [brand, new RegExp(
  `^(?:(?:SUPER|HIPER)MERCADOS? )?${normalize(brand)}${MERCHANT_VARIANTS[brand] ?? ''}${MERCHANT_TAIL}$`,
)]);
const STREET = /^(?:C\s*\/\s*|(?:CALLE|AVDA|AV|AVENIDA|PLAZA|PZA|PASEO|CTRA|CARRETERA|RONDA)\.?\s+)\p{L}/u;
const HOUSE_NUMBER = /(?:^|\s)\d{1,4}(?:\s*[A-Z])?(?=\s|[,.)]|$)/;

// A separated portal suffix makes even an exact bare-number match unsafe.
const BARE_HOUSE_NUMBER_AT_END = /(?:^|\s)\d{1,4}[.,]?$/;
const POSSIBLE_PORTAL_SUFFIX = /^(?:[A-Z]|BIS|DUPLICADO)\.?(?:\s*,?\s+\d{5}\s+[A-Z]{3,}\b.*)?$/;

function findChain(lines) {
  const brands = new Set();
  for (const value of lines) {
    // Recognize a decorated standalone title, not a merchant name inside prose.
    const banner = /^(?:[A-Z]\s+)?([*\s\u2013\u2014-]+)(.*?)([*\s\u2013\u2014-]+)$/.exec(value);
    const title = banner?.[1].includes('*') && banner[3].includes('*') ? banner[2] : value;
    const signature = title.replace(/[.,]/g, ' ').trim().replace(/\s+/g, ' ');
    for (const [brand, pattern] of MERCHANT_PATTERNS) {
      if (pattern.test(signature)) brands.add(brand);
    }
  }
  return brands.size === 1 ? [...brands][0] : null;
}

function parsearCabecera(textoCrudo, now = new Date()) {
  const lines = textoCrudo.split('\n').map((s) => s.trim()).filter(Boolean);
  const header = lines.slice(0, 10);
  const plain = header.map(normalize);
  const addresses = new Map();
  for (const [index, line] of plain.entries()) {
    if (!STREET.test(line) || !HOUSE_NUMBER.test(line)) continue;
    const key = line.replace(/\s+/g, ' ');
    if (!addresses.has(key)) addresses.set(key, index);
  }
  let direccion = null;
  if (addresses.size === 1) {
    const [streetAt] = addresses.values();
    const after = streetAt + 1;
    const nextLine = plain[after] ?? '';
    if (!BARE_HOUSE_NUMBER_AT_END.test(plain[streetAt]) || !POSSIBLE_PORTAL_SUFFIX.test(nextLine)) {
      const zip = /^\d{5}\s+[A-Z]{3,}\b/.test(nextLine) ? header[after] : null;
      direccion = [header[streetAt], zip].filter(Boolean).join(', ');
    }
  }
  const today = calendarDay(now);
  let fecha = findDate(header, today);
  // A clearly labelled date beyond the header can veto, never supply, a suggestion.
  // A bare timestamp could belong to a payment slip or a return policy.
  if (fecha) {
    for (const line of lines.slice(header.length)) {
      if (!/^FECHA DE COMPRA(?:\s*:\s*|\s+)(?:\d{4}-\d{2}-\d{2}|\d{1,2}([./-])\d{1,2}\1\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/i.test(line)) continue;
      const other = findDate([line], today);
      if (other && other !== fecha) {
        fecha = null;
        break;
      }
    }
  }
  return { cadena: findChain(plain), direccion, fecha };
}

module.exports = { analizarLineas, parsearLineas, parsearCabecera };
