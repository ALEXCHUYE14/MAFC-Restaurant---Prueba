// ── Zonas del local ───────────────────────────────────────────────────────────
// Cada mesa trae el nombre de su zona en `mesas.zona` y su identidad fija en
// `mesas.zona_id` (migracion-zonas-mesas.sql). Una mesa sin zona guardada usa
// la de siempre por rango (1-12 Salón Principal, 13-22 Terraza, 23-30 Privados).
// mesero.html aplica la misma regla (src-apps/mesero/main.jsx → defaultZoneOf).

export const MAX_ZONE_NAME = 30

// Zona de una mesa que NO trae `zona` guardada
export function defaultZoneOf(n) {
  if (n <= 12) return 'Salón Principal'
  if (n <= 22) return 'Terraza'
  if (n <= 30) return 'Privados'
  return 'Salón Principal' // mesa nueva sin zona (no debería pasar: Ajustes siempre la pide)
}

// [{ id, name, tables: [números] }] — ordenadas por su mesa más baja, así una
// zona no cambia de lugar al renombrarla. Una zona sin mesas no se lista.
export function groupTablesByZone(tables) {
  const byZone = new Map()
  for (const t of tables || []) {
    const name = (t.zone || defaultZoneOf(t.number)).trim() || 'Salón Principal'
    if (!byZone.has(name)) byZone.set(name, { id: t.zoneId || null, name, tables: [] })
    byZone.get(name).tables.push(t.number)
  }
  const zones = [...byZone.values()]
  zones.forEach(z => z.tables.sort((a, b) => a - b))
  return zones.sort((a, b) => a.tables[0] - b.tables[0])
}

// Espacios normalizados (la base repite esta limpieza)
export const cleanZoneName = s => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim()

// Para comparar: sin mayúsculas ni tildes (la ñ sí distingue, igual que en la base)
const zoneKey = s => cleanZoneName(s).replace(/[áéíóúüÁÉÍÓÚÜ]/g, c => c.normalize('NFD')[0]).toLowerCase()

// Caja y cocina tratan estos nombres como pedidos sin mesa
const RESERVED = ['para llevar', 'delivery', 'recojo en local']

// Devuelve el mensaje de error, o '' si el nombre sirve. `others` = nombres ya usados.
export function zoneNameError(raw, others = []) {
  const name = cleanZoneName(raw)
  if (!name) return 'Escribe el nombre de la zona'
  if (name.length > MAX_ZONE_NAME) return `El nombre es muy largo (máx. ${MAX_ZONE_NAME} caracteres)`
  if (/[<>"`{}\\\p{Cc}\p{Cf}]/u.test(name)) return 'El nombre tiene caracteres no permitidos'
  if (RESERVED.includes(zoneKey(name))) return `“${name}” está reservado para pedidos sin mesa. Usa otro nombre.`
  if (others.some(o => zoneKey(o) === zoneKey(name))) return `Ya existe una zona llamada “${name}”`
  return ''
}
