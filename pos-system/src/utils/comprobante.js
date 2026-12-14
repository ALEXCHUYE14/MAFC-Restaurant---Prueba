/* Comprobantes electrónicos (Nubefact) — reglas PURAS del lado de la app.
   Son las MISMAS que valida el servidor (fe_preparar_comprobante en
   migracion-facturacion-nubefact.sql): aquí solo sirven para avisar antes
   de enviar. La fuente de verdad es siempre el servidor.
   Probado en tests/comprobante.unit.spec.js. */

export const DOC_TIPOS = [
  { value: '-', label: 'Sin documento (clientes varios)' },
  { value: '1', label: 'DNI' },
  { value: '4', label: 'Carnet de extranjería' },
  { value: '7', label: 'Pasaporte' },
  { value: '6', label: 'RUC' },
]

export const BOLETA_LIMITE_SIN_DNI = 700 // S/ — desde este monto SUNAT exige identificar al cliente

const clean = (v, max) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

// Normaliza lo que se envía (nunca montos: esos los arma el servidor)
export function normalizarCliente(c) {
  return {
    tipo_doc:  clean(c?.tipo_doc, 2) || '-',
    num_doc:   clean(c?.num_doc, 15).toUpperCase(),
    nombre:    clean(c?.nombre, 200),
    direccion: clean(c?.direccion, 250),
  }
}

// → null si está bien, o el mensaje a mostrar
export function validarCliente(tipo, cliente, totalSoles) {
  const c = normalizarCliente(cliente)
  const total = Number(totalSoles) || 0
  if (tipo === 'factura') {
    if (c.tipo_doc !== '6') return 'La factura requiere RUC'
    if (!/^(10|15|16|17|20)\d{9}$/.test(c.num_doc)) return 'RUC inválido (11 dígitos, empieza con 10, 15, 16, 17 o 20)'
    if (c.nombre.length < 2) return 'Escribe la razón social'
    return null
  }
  if (tipo !== 'boleta') return 'Tipo de comprobante inválido'
  if (c.tipo_doc === '-') {
    return total >= BOLETA_LIMITE_SIN_DNI
      ? `Desde S/ ${BOLETA_LIMITE_SIN_DNI} la boleta debe llevar DNI u otro documento del cliente`
      : null
  }
  if (c.tipo_doc === '1' && !/^\d{8}$/.test(c.num_doc)) return 'DNI inválido (8 dígitos)'
  if ((c.tipo_doc === '4' || c.tipo_doc === '7') && !/^[A-Z0-9]{4,15}$/.test(c.num_doc)) return 'Número de documento inválido'
  if (!['1', '4', '7'].includes(c.tipo_doc)) return 'Para RUC emite una factura'
  if (c.nombre.length < 2) return 'Escribe el nombre del cliente'
  return null
}

// Pedido cobrado (mismo criterio que el servidor)
export function pedidoFacturable(order) {
  const s = String(order?.status ?? '')
  return s.startsWith('Pagado') || s === 'paid' || (s === 'archivado' && !!order?.paid_at)
}

const ERRORES = {
  FACTURACION_INACTIVA:   'La facturación electrónica está desactivada (Ajustes → Facturación electrónica).',
  PEDIDO_NO_COBRADO:      'Primero cobra el pedido.',
  PEDIDO_NO_EXISTE:       'El pedido no existe.',
  YA_TIENE_COMPROBANTE:   'Este pedido ya tiene un comprobante.',
  PEDIDO_SIN_IMPORTE:     'El pedido no tiene importe para facturar.',
  TOTAL_NO_CUADRA:        'El total del pedido no cuadra con sus platos; revisa el pedido antes de emitir.',
  RUC_INVALIDO:           'RUC inválido.',
  RAZON_SOCIAL_REQUERIDA: 'Escribe la razón social.',
  BOLETA_REQUIERE_DNI:    `Desde S/ ${BOLETA_LIMITE_SIN_DNI} la boleta debe llevar el documento del cliente.`,
  DNI_INVALIDO:           'DNI inválido (8 dígitos).',
  DOCUMENTO_INVALIDO:     'Documento inválido.',
  NOMBRE_REQUERIDO:       'Escribe el nombre del cliente.',
  DEMASIADOS_INTENTOS:    'Demasiados intentos seguidos. Espera un minuto.',
  MOTIVO_REQUERIDO:       'Escribe el motivo (mínimo 3 letras).',
  NO_SE_PUEDE_ANULAR:     'Este comprobante no se puede anular.',
}

export function mensajeErrorComprobante(raw) {
  const s = String(raw ?? '')
  for (const [code, msg] of Object.entries(ERRORES)) if (s.includes(code)) return msg
  return s || 'No se pudo emitir el comprobante'
}

export const ESTADO_COMPROBANTE = {
  pendiente: { label: 'Sin confirmar', color: '#B7791F' },
  enviado:   { label: 'Enviado (SUNAT procesando)', color: '#5B7A99' },
  aceptado:  { label: 'Aceptado por SUNAT', color: '#2E8556' },
  rechazado: { label: 'Rechazado por SUNAT', color: '#C0392B' },
  error:     { label: 'No emitido (datos)', color: '#C0392B' },
  anulado:   { label: 'Anulado', color: '#7F8C8D' },
}

// Solo se abren enlaces https (el PDF lo entrega Nubefact)
export function enlaceSeguro(url) {
  try { const u = new URL(String(url)); return u.protocol === 'https:' ? u.href : null } catch { return null }
}

// Ajustes → Facturación electrónica (mismas reglas que el CHECK de la tabla)
export function validarConfigFacturacion(f) {
  const sb = String(f.serie_boleta || '').toUpperCase().trim()
  const sf = String(f.serie_factura || '').toUpperCase().trim()
  if (!/^B[A-Z0-9]{3}$/.test(sb)) return 'Serie de boleta inválida (ej. B001)'
  if (!/^F[A-Z0-9]{3}$/.test(sf)) return 'Serie de factura inválida (ej. F001)'
  for (const k of ['boleta_inicial', 'factura_inicial']) {
    const n = Number(f[k])
    if (!Number.isInteger(n) || n < 1 || n > 99999999) return 'El número inicial debe ser un entero desde 1'
  }
  const igv = Number(String(f.porcentaje_igv).replace(',', '.'))
  if (!Number.isFinite(igv) || igv < 0 || igv > 18) return 'El IGV debe estar entre 0 y 18 %'
  if (!['TICKET', 'A4', 'A5'].includes(f.formato_pdf)) return 'Formato de PDF inválido'
  return null
}
