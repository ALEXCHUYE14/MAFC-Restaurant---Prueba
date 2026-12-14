/* Tiempos de cocina — reglas PURAS (sin red ni navegador), compartidas por
   cocina.html (alerta de demora) y el admin (Ajustes / Reportes).

   - Umbral de alerta configurable en Ajustes (negocio_config.cocina_alerta_min,
     migracion-cocina-alertas.sql). Sin la migración se usa 20 min (= el valor
     fijo que tenía cocina antes).
   - Tiempo de preparación por plato: desde que la ronda llegó a cocina
     (round.sentAt) hasta que el plato quedó listo (item.readyAt si cocina lo
     marcó plato por plato, si no round.readyAt). Solo pedidos de salón con
     rondas: los externos no guardan hora de "listo". */

export const ALERTA_MIN_DEFAULT = 20
export const ALERTA_MIN_MIN = 5
export const ALERTA_MIN_MAX = 120

// Valor de Ajustes → entero dentro del rango (cualquier basura → 20)
export function clampAlertaMin(v) {
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n) || n <= 0) return ALERTA_MIN_DEFAULT
  return Math.min(ALERTA_MIN_MAX, Math.max(ALERTA_MIN_MIN, n))
}

// Nivel de urgencia según minutos de espera: aviso a la mitad del umbral,
// crítico (alerta sonora) al llegar al umbral.
export function urgencyLevel(mins, alertaMin) {
  const x = clampAlertaMin(alertaMin)
  const m = Number(mins)
  if (!Number.isFinite(m) || m < 0) return 'normal'
  if (m >= x) return 'critical'
  if (m >= Math.ceil(x / 2)) return 'warning'
  return 'normal'
}

const MAX_PREP_MIN = 6 * 60 // más de 6 h = dato roto (ronda olvidada), se ignora

function ts(v) {
  if (!v || typeof v !== 'string') return NaN
  return new Date(v).getTime()
}

// orders: filas con `rounds` → [{ name, avgMin, maxMin, n }] (n = platos medidos),
// ordenado por promedio descendente (los más lentos primero).
export function prepTimesByDish(orders) {
  const acc = new Map()
  for (const o of Array.isArray(orders) ? orders : []) {
    if (!o || o.status === 'anulado' || !Array.isArray(o.rounds)) continue
    for (const r of o.rounds) {
      if (!r || typeof r !== 'object') continue
      const sent = ts(r.sentAt)
      if (!Number.isFinite(sent)) continue
      for (const it of Array.isArray(r.items) ? r.items : []) {
        if (!it || typeof it !== 'object') continue
        const name = String(it.name ?? '').trim()
        if (!name) continue
        const ready = Number.isFinite(ts(it.readyAt)) ? ts(it.readyAt) : (r.status === 'listo' ? ts(r.readyAt) : NaN)
        if (!Number.isFinite(ready)) continue
        const min = (ready - sent) / 60000
        if (!(min >= 0) || min > MAX_PREP_MIN) continue
        const qty = Math.min(999, Math.max(1, Math.floor(Number(it.qty ?? it.quantity) || 1)))
        const key = name.toLowerCase()
        const a = acc.get(key) || { name, sum: 0, n: 0, maxMin: 0 }
        a.sum += min * qty
        a.n += qty
        a.maxMin = Math.max(a.maxMin, min)
        acc.set(key, a)
      }
    }
  }
  return [...acc.values()]
    .map(a => ({ name: a.name, avgMin: Math.round((a.sum / a.n) * 10) / 10, maxMin: Math.round(a.maxMin * 10) / 10, n: a.n }))
    .sort((x, y) => y.avgMin - x.avgMin || x.name.localeCompare(y.name))
}

// Claves de alerta sonora: una por pedido+momento de envío, para sonar una
// vez al cruzar el umbral y luego cada `repeatMin` mientras siga demorado.
export function overdueToAlert(items, alertedAt, now, repeatMin = 5) {
  const out = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !it.key || it.level !== 'critical') continue
    const last = alertedAt.get(it.key)
    if (last == null || now - last >= repeatMin * 60000) out.push(it.key)
  }
  return out
}
