export function tsToDate(ts) {
  if (!ts) return new Date()
  if (ts instanceof Date) return ts
  if (typeof ts.toDate === 'function') return ts.toDate()
  return new Date(ts)
}

export function formatTime(ts) {
  const d = tsToDate(ts)
  return d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function formatDate(ts) {
  const d = tsToDate(ts)
  const now = new Date()
  const isToday = d.toDateString() === now.toDateString()
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday = d.toDateString() === yesterday.toDateString()
  const time = formatTime(d)
  if (isToday) return `Hoy ${time}`
  if (isYesterday) return `Ayer ${time}`
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short' }) + ' ' + time
}

export function formatFullDate(ts) {
  const d = tsToDate(ts)
  return d.toLocaleDateString('es-PE', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
  })
}

export function startOfDay(date = new Date()) {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}

export function endOfDay(date = new Date()) {
  const d = new Date(date)
  d.setHours(23, 59, 59, 999)
  return d
}

// ── Día calendario de Lima (America/Lima) ─────────────────────────────────────
// Perú está en UTC−5 todo el año (no usa horario de verano), así que el día de
// Lima es [05:00 UTC, 05:00 UTC del día siguiente). Estas funciones NO usan la
// zona horaria del navegador: dan el mismo resultado en cualquier equipo.
const LIMA_OFFSET_MS = 5 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

// 'YYYY-MM-DD' del día de Lima al que pertenece un instante (o null si no es válido)
export function limaDateKey(ts = new Date()) {
  const d = ts instanceof Date ? ts : new Date(ts)
  const t = d.getTime()
  if (!Number.isFinite(t)) return null
  return new Date(t - LIMA_OFFSET_MS).toISOString().slice(0, 10)
}

// Rango UTC [desde, hasta) del día de Lima 'YYYY-MM-DD'. null si la fecha no existe.
export function limaDayRange(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''))
  if (!m) return null
  const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + LIMA_OFFSET_MS
  if (!Number.isFinite(start) || limaDateKey(new Date(start)) !== dateKey) return null // ej. 2026-02-30
  return { desde: new Date(start).toISOString(), hasta: new Date(start + DAY_MS).toISOString() }
}

// Inicio (00:00 hora Lima) del día de Lima de `ts`, como Date
export function limaStartOfDay(ts = new Date()) {
  const range = limaDayRange(limaDateKey(ts))
  return range ? new Date(range.desde) : startOfDay(ts)
}

// Suma/resta días a una clave 'YYYY-MM-DD'
export function addDaysToKey(dateKey, days) {
  const range = limaDayRange(dateKey)
  if (!range) return null
  return limaDateKey(new Date(new Date(range.desde).getTime() + days * DAY_MS))
}

// Hora "HH:MM" en hora de Lima (o '--:--')
export function formatLimaTime(ts) {
  if (!ts) return '--:--'
  const d = new Date(ts)
  if (!Number.isFinite(d.getTime())) return '--:--'
  return d.toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false })
}

// "sábado, 14 de noviembre de 2026" para una clave 'YYYY-MM-DD'
export function formatLimaDateKey(dateKey) {
  const range = limaDayRange(dateKey)
  if (!range) return String(dateKey || '')
  return new Date(range.desde).toLocaleDateString('es-PE', {
    timeZone: 'America/Lima', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  })
}

export function msElapsed(ts) {
  return Date.now() - tsToDate(ts).getTime()
}

export function minutesElapsed(ts) {
  return Math.floor(msElapsed(ts) / 60000)
}
