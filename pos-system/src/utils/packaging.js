/* ══════════════════════════════════════════════════════════════════
   ENVASES DESCARTABLES (para llevar) — reglas compartidas
   ══════════════════════════════════════════════════════════════════
   Un contador en el carrito: N envases × precio fijo por envase (Ajustes →
   Datos del negocio). Se guarda en el pedido como:
     packaging_count  (entero 0–200)
     packaging_unit   (precio por envase con el que se cobró)
     packaging_total  (count × unit)
   y el total del pedido = platos + packaging_total.

   · NO es un producto: no toca el stock ni la ficha de los platos.
   · La base de datos (migracion-mejoras-local.sql) RECALCULA y valida estos
     montos al guardar: un cliente no puede mandar un precio o un total
     inventado.
   · El precio por envase queda "congelado" en cada pedido: si el dueño lo
     cambia a media jornada, las cuentas ya abiertas no cambian.
   ══════════════════════════════════════════════════════════════════ */

export const MAX_PACKAGING   = 200
export const DEFAULT_PK_UNIT = 1

const round2 = n => Math.round((Number(n) || 0) * 100) / 100

// Cantidad válida: entero entre 0 y MAX_PACKAGING
export function clampPackagingCount(n) {
  const c = Math.floor(Number(n) || 0)
  return Math.max(0, Math.min(MAX_PACKAGING, c))
}

// Precio por envase válido (0 a 100 soles); si no, el valor por defecto
export function normalizePackagingUnit(v) {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 && n <= 100 ? round2(n) : DEFAULT_PK_UNIT
}

export function packagingTotal(count, unit) {
  return round2(clampPackagingCount(count) * normalizePackagingUnit(unit))
}

// Suma de platos (precio × cantidad), redondeada a céntimos
export function itemsTotal(items) {
  return round2((Array.isArray(items) ? items : []).reduce(
    (s, i) => s + (Number(i?.price) || 0) * (Number(i?.qty) || 0), 0))
}

// Campos a guardar en `orders`. Si no hay envases devuelve {} (así un pedido
// normal se guarda igual aunque la migración no se haya ejecutado).
export function packagingFields(count, unit) {
  const c = clampPackagingCount(count)
  if (c <= 0) return {}
  const u = normalizePackagingUnit(unit)
  return { packaging_count: c, packaging_unit: u, packaging_total: round2(c * u) }
}

// ¿El error de Supabase es porque faltan las columnas de envases?
export function isPackagingColumnError(error) {
  const msg = String(error?.message || error?.details || '')
  return (error?.code === '42703' || error?.code === 'PGRST204') && /packaging_/.test(msg)
}
