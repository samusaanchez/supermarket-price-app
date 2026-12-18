const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ITEMS = 250;

class ReceiptInputError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function decimal(value, decimals, max, allowZero = false) {
  if (typeof value === 'string') {
    const parts = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
    if (!parts || value.length > 20) return null;
    // Check the original fraction before Number can round away a nonzero digit.
    if ((parts[2] ?? '').replace(/0+$/, '').length > decimals) return null;
    value = Number(value);
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 ||
      (!allowZero && value === 0) || value >= max || Number(value.toFixed(decimals)) !== value) return null;
  return value;
}

function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function confirmationInput(body) {
  const { supermercado_id, fecha_compra, total_ticket, items } = body ?? {};
  if (!Number.isInteger(supermercado_id) || supermercado_id <= 0 || supermercado_id > 2147483647) {
    throw new ReceiptInputError('SUPERMERCADO_REQUERIDO', 'Elige una sucursal válida.');
  }
  if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) {
    throw new ReceiptInputError('ITEMS_REQUERIDOS', `Envía entre 1 y ${MAX_ITEMS} líneas.`);
  }
  if (fecha_compra != null && !calendarDate(fecha_compra)) {
    throw new ReceiptInputError('FECHA_INVALIDA', 'La fecha de compra no es válida.');
  }
  const total = total_ticket == null ? null : decimal(total_ticket, 2, 1e8, true);
  if (total_ticket != null && total === null) {
    throw new ReceiptInputError('TOTAL_INVALIDO', 'El total del ticket no es válido.');
  }
  const confirmed = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ReceiptInputError('LINEA_INVALIDA', 'Hay una línea inválida en el ticket.');
    }
    if (item.producto_id == null || item.producto_id === '') continue;
    if (typeof item.producto_id !== 'string' || !UUID.test(item.producto_id)) {
      throw new ReceiptInputError('PRODUCTO_INVALIDO', 'Hay una línea con un identificador de producto inválido.');
    }
    const precio = decimal(item.precio, 2, 10000);
    if (precio === null) {
      throw new ReceiptInputError('PRECIO_INVALIDO', 'Los precios deben tener hasta dos decimales y estar entre 0,01 y 9.999,99 €.');
    }
    const peso = item.peso == null ? null : decimal(item.peso, 3, 1e7);
    if (item.peso != null && peso === null ||
        item.es_peso_variable != null && typeof item.es_peso_variable !== 'boolean' ||
        item.texto_ocr != null && (typeof item.texto_ocr !== 'string' || item.texto_ocr.length > 1000 || item.texto_ocr.includes('\0'))) {
      throw new ReceiptInputError('LINEA_INVALIDA', 'Revisa el peso y el texto de las líneas del ticket.');
    }
    confirmed.push({
      producto_id: item.producto_id.toLowerCase(), precio, peso,
      texto_ocr: item.texto_ocr ?? '', es_peso_variable: item.es_peso_variable ?? false,
    });
  }
  if (!confirmed.length) {
    throw new ReceiptInputError('ITEMS_REQUERIDOS', 'Confirma al menos una línea con su producto y precio.');
  }
  return { supermercado_id, fecha_compra: fecha_compra ?? null, total_ticket: total, items: confirmed };
}

module.exports = { UUID, confirmationInput, ReceiptInputError };
