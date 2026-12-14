/* ══════════════════════════════════════════════════════════════════
   CIERRES DE CAJA Y REPORTE DEL DÍA — reglas y cálculos compartidos
   ══════════════════════════════════════════════════════════════════
   Mismas reglas que migracion-cierres-turno.sql (el servidor es la fuente
   de verdad del cierre; esto sirve para anticiparlo en pantalla y para
   armar el "Reporte del día").

   Todos los montos se suman en CÉNTIMOS ENTEROS (sin errores de coma
   flotante) y solo se convierten a soles al mostrarlos.

   Sin imports con alias '@/': se prueba directo en Node.
   ══════════════════════════════════════════════════════════════════ */

export const toCents   = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0 }
export const fromCents = c => (Number(c) || 0) / 100

const ANULADOS = ['anulado', 'anulada', 'cancelado', 'cancelada', 'cancelled', 'canceled']

// Zonas sin mesero: pasan de cocina "Listo" directo a Caja "Por cobrar"
export const DIRECT_TO_CASHIER_ZONES = ['Para Llevar', 'Delivery', 'Recojo en Local']

// Métodos de egreso que NO sacan efectivo del cajón
export const EGRESO_METODOS_DIGITALES = ['yape', 'plin', 'tarjeta']

export const METODOS_ORDEN = ['efectivo', 'yape', 'plin', 'tarjeta']
const METODO_LABEL = { efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin', tarjeta: 'Tarjeta', mixto: 'Mixto' }
export function metodoLabel(m) {
  const k = String(m || '')
  return METODO_LABEL[k] || (k ? k.charAt(0).toUpperCase() + k.slice(1) : 'Otro')
}

export function isPedidoAnulado(status) {
  return ANULADOS.includes(String(status ?? '').toLowerCase())
}
export function isPedidoCobrado(status) {
  const s = String(status ?? '')
  return s.startsWith('Pagado') || s === 'paid'
}
// Abierto = todavía no se cobró ni se anuló (incluye 'served': servido sin cobrar)
export function isPedidoAbierto(status) {
  const s = String(status ?? '')
  return !s.startsWith('Pagado') && s !== 'paid' && s !== 'archivado' && !isPedidoAnulado(s)
}

const STATUS_CORTO = {
  pending: 'pendiente', preparing: 'en cocina', in_progress: 'en cocina',
  ready: 'listo', served: 'servido',
}
export function statusLabelCorto(status) {
  const s = String(status ?? '')
  return STATUS_CORTO[s] || s || 'sin estado'
}

// "Mesa 4" / "Para Llevar" / "Externo"
export function pedidoLabel(o) {
  const n = Number(o?.table_number ?? o?.tableNumber ?? 0)
  return n > 0 ? `Mesa ${n}` : (o?.zone || 'Externo')
}

// Partes del pago de un pedido: un pago mixto se reparte por tramo.
export function paymentLegsCents(o) {
  const bd = Array.isArray(o?.payment_breakdown) ? o.payment_breakdown : null
  if (bd && bd.length) {
    return bd.map(leg => ({ metodo: (leg && leg.metodo) || 'efectivo', cents: toCents(leg && leg.monto) }))
  }
  return [{ metodo: o?.payment_method || o?.paymentMethod || 'efectivo', cents: toCents(o?.total) }]
}

function addPor(acc, metodo, cents) {
  acc[metodo] = (acc[metodo] || 0) + cents
  return acc
}

// Resumen de ventas de una lista de pedidos cobrados
export function summarizeSales(orders) {
  const list = Array.isArray(orders) ? orders : []
  const out = { count: 0, totalCents: 0, porMetodo: {}, efectivoCents: 0, digitalCents: 0, envasesCount: 0, envasesCents: 0 }
  for (const o of list) {
    out.count += 1
    out.totalCents += toCents(o?.total)
    for (const leg of paymentLegsCents(o)) addPor(out.porMetodo, leg.metodo, leg.cents)
    out.envasesCount += Math.max(0, Math.floor(Number(o?.packaging_count) || 0))
    out.envasesCents += toCents(o?.packaging_total)
  }
  out.efectivoCents = out.porMetodo.efectivo || 0
  out.digitalCents  = Math.max(0, out.totalCents - out.efectivoCents)
  return out
}

// Ventas tomadas del registro guardado del cierre (si sus pedidos ya no existen)
function salesFromCierre(c) {
  const porMetodo = {}
  const pm = c?.por_metodo && typeof c.por_metodo === 'object' ? c.por_metodo : {}
  for (const [k, v] of Object.entries(pm)) porMetodo[k] = toCents(v)
  const totalCents = toCents(c?.total_ventas)
  const efectivoCents = c?.efectivo_ventas != null ? toCents(c.efectivo_ventas) : (porMetodo.efectivo || 0)
  return {
    count: Number(c?.pedidos_count) || 0,
    totalCents,
    porMetodo,
    efectivoCents,
    digitalCents: c?.digital_ventas != null ? toCents(c.digital_ventas) : Math.max(0, totalCents - efectivoCents),
    envasesCount: Number(c?.envases_count) || 0,
    envasesCents: toCents(c?.envases_total),
  }
}

function mergeSales(a, b) {
  const porMetodo = { ...a.porMetodo }
  for (const [k, v] of Object.entries(b.porMetodo)) addPor(porMetodo, k, v)
  return {
    count: a.count + b.count,
    totalCents: a.totalCents + b.totalCents,
    porMetodo,
    efectivoCents: a.efectivoCents + b.efectivoCents,
    digitalCents: a.digitalCents + b.digitalCents,
    envasesCount: a.envasesCount + b.envasesCount,
    envasesCents: a.envasesCents + b.envasesCents,
  }
}

// Métodos en orden fijo (efectivo, yape, plin, tarjeta, luego el resto)
export function metodosOrdenados(porMetodo) {
  const keys = Object.keys(porMetodo || {})
  const rest = keys.filter(k => !METODOS_ORDEN.includes(k)).sort()
  return [...METODOS_ORDEN, ...rest].map(k => [k, porMetodo?.[k] || 0])
}

const egresoMetodo = e => e?.metodo_pago ?? e?.metodoPago ?? null
const esEgresoEfectivo = e => !EGRESO_METODOS_DIGITALES.includes(egresoMetodo(e))

/**
 * Arma el reporte del día a partir de lo que devuelve reporte_caja_dia
 * (o su versión sin historial). Todo en céntimos.
 *   turnos[]   → un elemento por cierre guardado (en orden de cierre)
 *   sinCierre  → cobros que no pertenecen a ningún cierre (o null)
 *   consolidado→ totales del día
 */
export function buildDayReport(raw) {
  const cierres  = (Array.isArray(raw?.cierres) ? raw.cierres : [])
    .slice().sort((a, b) => String(a?.closed_at).localeCompare(String(b?.closed_at)))
  const pedidos  = Array.isArray(raw?.pedidos) ? raw.pedidos.filter(o => !isPedidoAnulado(o?.status)) : []
  const egresos  = Array.isArray(raw?.egresos) ? raw.egresos : []
  const cierreIds = new Set(cierres.map(c => c?.id))

  const porCierre = new Map()
  const sueltos = []
  for (const o of pedidos) {
    if (o?.cierre_id && cierreIds.has(o.cierre_id)) {
      if (!porCierre.has(o.cierre_id)) porCierre.set(o.cierre_id, [])
      porCierre.get(o.cierre_id).push(o)
    } else {
      sueltos.push(o)
    }
  }

  const turnos = cierres.map((c, i) => {
    const grupo = porCierre.get(c.id) || []
    const ventas = grupo.length === 0 && Number(c?.pedidos_count) > 0 ? salesFromCierre(c) : summarizeSales(grupo)
    return {
      n: i + 1,
      id: c.id,
      openedAt: c.opened_at || null,
      closedAt: c.closed_at || null,
      openedBy: c.opened_by || '',
      closedBy: c.closed_by || '',
      ventas,
      fondoCents:      toCents(c.fondo_inicial),
      egresosCents:    toCents(c.total_egresos),
      esperadoCents:   toCents(c.efectivo_esperado),
      contadoCents:    c.efectivo_contado == null ? null : toCents(c.efectivo_contado),
      diferenciaCents: c.diferencia == null ? null : toCents(c.diferencia),
    }
  })

  const egresosActivos = egresos.filter(e => e?.archived !== true)
  const sinCierre = sueltos.length
    ? {
        ventas: summarizeSales(sueltos),
        egresosEfectivoCents: egresosActivos.filter(esEgresoEfectivo).reduce((s, e) => s + toCents(e?.monto), 0),
      }
    : null

  let total = summarizeSales([])
  for (const t of turnos) total = mergeSales(total, t.ventas)
  if (sinCierre) total = mergeSales(total, sinCierre.ventas)

  const egresosTotalCents    = egresos.reduce((s, e) => s + toCents(e?.monto), 0)
  const egresosEfectivoCents = egresos.filter(esEgresoEfectivo).reduce((s, e) => s + toCents(e?.monto), 0)
  const difs = turnos.filter(t => t.diferenciaCents != null)

  return {
    turnos,
    sinCierre,
    egresos,
    consolidado: {
      ...total,
      ticketCents: total.count ? Math.round(total.totalCents / total.count) : 0,
      egresosTotalCents,
      egresosEfectivoCents,
      egresosCount: egresos.length,
      netoCents: total.totalCents - egresosTotalCents,
      sumaDiferenciasCents: difs.reduce((s, t) => s + t.diferenciaCents, 0),
      turnosConArqueo: difs.length,
      anuladosCount: Number(raw?.anulados?.count) || 0,
      anuladosCents: toCents(raw?.anulados?.total),
    },
  }
}

// ¿El error es "esa función RPC no existe" (migración no ejecutada)?
// Solo esto habilita el cierre de respaldo; cualquier otro error NO.
export function isMissingRpcError(err, fnName) {
  if (!err) return false
  const code = String(err.code || '')
  const msg  = `${err.message || ''} ${err.details || ''} ${err.hint || ''}`
  if (code === 'PGRST202') return true
  if (/could not find the function/i.test(msg)) return !fnName || msg.includes(fnName)
  if (code === '42883') return !!fnName && msg.includes(fnName) && /does not exist/i.test(msg)
  return false
}

// Traduce un error de cerrar_turno_caja a algo que el cajero entienda
export function parseCierreError(err) {
  const msg = String(err?.message || '')
  if (msg.includes('TURNO_CON_PEDIDOS_ABIERTOS')) {
    let abiertos = []
    try { const d = JSON.parse(err?.details || '[]'); if (Array.isArray(d)) abiertos = d } catch { /* detalle opcional */ }
    const n = Number(err?.hint) || abiertos.length
    return {
      code: 'ABIERTOS', abiertos,
      message: `No se cerró la caja: hay ${n || 'pedidos'} pedido${n === 1 ? '' : 's'} sin cobrar. Cóbralos o anúlalos y vuelve a intentar. No se archivó nada.`,
    }
  }
  if (msg.includes('CIERRE_DUPLICADO')) return { code: 'DUPLICADO', abiertos: [], message: 'Este turno ya se cerró hace un momento (posible doble clic o se cerró desde otro equipo). Recarga la página para ver el estado actual.' }
  if (msg.includes('NOT_ALLOWED'))      return { code: 'NOT_ALLOWED', abiertos: [], message: 'Tu sesión no tiene permiso para cerrar caja. Vuelve a iniciar sesión.' }
  if (msg.includes('FONDO_INVALIDO'))   return { code: 'INVALIDO', abiertos: [], message: 'El fondo inicial del turno no es válido (debe estar entre S/ 0 y S/ 1 000 000).' }
  if (msg.includes('EFECTIVO_INVALIDO'))return { code: 'INVALIDO', abiertos: [], message: 'El efectivo contado no es válido (debe estar entre S/ 0 y S/ 1 000 000).' }
  return { code: 'OTRO', abiertos: [], message: 'Error al cerrar caja. Verifica la conexión e intenta nuevamente. No se archivó nada.' }
}

// Respuesta de cerrar_turno_caja → resumen que usan el modal y el PDF
export function mapCierreResumen(d) {
  const num = v => Number(v) || 0
  const porMetodo = {}
  if (d?.por_metodo && typeof d.por_metodo === 'object') {
    for (const [k, v] of Object.entries(d.por_metodo)) porMetodo[k] = num(v)
  }
  return {
    id:               d?.id || null,
    historial:        true,
    total:            num(d?.total_ventas),
    count:            num(d?.pedidos_count),
    byPayment:        porMetodo,
    fondoInicial:     num(d?.fondo_inicial),
    openedAt:         d?.opened_at || null,
    openedBy:         d?.opened_by || '',
    closedAt:         d?.closed_at || null,
    closedBy:         d?.closed_by || '',
    efectivoVentas:   num(d?.efectivo_ventas),
    digitalVentas:    num(d?.digital_ventas),
    totalEgresos:     num(d?.total_egresos),
    efectivoEsperado: num(d?.efectivo_esperado),
    efectivoReal:     d?.efectivo_contado == null ? null : num(d.efectivo_contado),
    diferencia:       d?.diferencia == null ? null : num(d.diferencia),
    envases:          { count: num(d?.envases_count), total: num(d?.envases_total) },
    pedidos:          Array.isArray(d?.pedidos) ? d.pedidos : [],
    egresos:          (Array.isArray(d?.egresos) ? d.egresos : []).map(e => ({
      id: e?.id, concepto: e?.concepto, categoria: e?.categoria,
      metodoPago: e?.metodo_pago || null, monto: num(e?.monto), fecha: e?.fecha,
    })),
  }
}
