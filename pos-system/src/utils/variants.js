/* ══════════════════════════════════════════════════════════════════
   TAMAÑOS DE PLATO (Fuente P. / Fuente M. / Fuente G. / Personal…)
   ══════════════════════════════════════════════════════════════════
   Funciones puras compartidas por el panel admin, la app del mesero y la
   carta digital, para que las tres apliquen EXACTAMENTE las mismas reglas.

   En la base de datos, un plato con tamaños guarda en menu_items.variants:
     [{ k: 'p', label: 'Fuente P.', price: 20 }, { k: 'm', … }, …]
   y su `price` normal queda como el precio MÁS BAJO (así todo lo que ya
   muestra o suma `price` sigue funcionando).

   Al agregarlo al pedido, cada tamaño se convierte en una "línea" propia:
     id    = '<id del plato>~<k>'        (p. ej. 'b3c1…~m')
     name  = 'Seco de Chavelo (Fuente M.)'
     price = precio de ese tamaño
   Cocina, tickets, caja y reportes ven el nombre con el tamaño. El stock y
   los insumos se descuentan del plato base (lo que va antes de '~').
   ══════════════════════════════════════════════════════════════════ */

export const VARIANT_SEP = '~'
export const MAX_VARIANTS = 4

// Tamaños que se ofrecen por defecto al editar un plato (la etiqueta se
// puede cambiar, p. ej. "Personal" o "Jarra").
export const DEFAULT_VARIANT_SLOTS = [
  { k: 'p', label: 'Fuente P.' },
  { k: 'm', label: 'Fuente M.' },
  { k: 'g', label: 'Fuente G.' },
]

/* Tipos de tamaño que ofrece el formulario de Stock. Ambos usan EXACTAMENTE
   la misma estructura {k, label, price} (misma columna `variants`, mismo
   máximo de 4): solo cambian las etiquetas sugeridas, que el admin puede
   editar. Por eso venta, comanda, tickets, caja, stock y recetas no
   distinguen entre "Fuente M." y "1 L". Las claves k se reparten igual
   (p, m, g, x) en los dos tipos. */
export const SIZE_PRESETS = {
  plato:  { name: 'Platos (fuentes)', labels: ['Fuente P.', 'Fuente M.', 'Fuente G.', ''] },
  litros: { name: 'Bebidas (litros)', labels: ['500 ml', '1 L', '1.5 L', '2 L'] },
}
export const SIZE_SLOT_KEYS = ['p', 'm', 'g', 'x']

// "1 L", "1.5 L", "500 ml", "2 litros", "1/2 Lt" → es un tamaño por volumen
const VOLUME_RE = /\d\s*(ml|l|lt|lts|litros?)\b/i
export function isVolumeLabel(label) {
  return VOLUME_RE.test(String(label || ''))
}

/* Tipo de tamaño de un plato ya guardado (para abrir el formulario igual) */
export function detectSizePreset(variants) {
  return Array.isArray(variants) && variants.some(v => isVolumeLabel(v?.label)) ? 'litros' : 'plato'
}

// Categorías que suelen venderse por volumen (solo para SUGERIR el tipo)
const DRINK_CAT_RE = /bebida|gaseosa|cerveza|jugo|refresco|chicha|limonada|agua|trago|coctel|licor|vino|infusion|cafe/i
export function isDrinkCategory(cat) {
  return DRINK_CAT_RE.test(String(cat || '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
}

const KEY_RE = /^[a-z]$/

/* Limpia lo que venga de la base de datos (o de un formulario).
   Devuelve un arreglo válido o null si el plato no tiene tamaños. */
export function normalizeVariants(raw) {
  if (!Array.isArray(raw)) return null
  const out = []
  const seen = new Set()
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue
    const k     = String(v.k ?? '').trim().toLowerCase()
    const label = String(v.label ?? '').trim().slice(0, 24)
    const price = Number(v.price)
    if (!KEY_RE.test(k) || seen.has(k) || !label) continue
    if (!Number.isFinite(price) || price < 0 || price > 100000) continue
    seen.add(k)
    out.push({ k, label, price: Math.round(price * 100) / 100 })
    if (out.length >= MAX_VARIANTS) break
  }
  return out.length ? out : null
}

export function hasVariants(item) {
  return Array.isArray(item?.variants) && item.variants.length > 0
}

export function variantLineId(baseId, k) {
  return `${baseId}${VARIANT_SEP}${k}`
}

/* Id del plato base. Si el id no tiene tamaño se devuelve TAL CUAL (mismo
   tipo), para no romper comparaciones con ids numéricos del menú fijo. */
export function baseProductId(id) {
  if (typeof id !== 'string') return id
  const i = id.indexOf(VARIANT_SEP)
  return i === -1 ? id : id.slice(0, i)
}

export function variantKeyOf(id) {
  if (typeof id !== 'string') return null
  const i = id.indexOf(VARIANT_SEP)
  if (i === -1) return null
  const k = id.slice(i + 1)
  return KEY_RE.test(k) ? k : null
}

/* Plato + tamaño elegido → producto listo para agregar al pedido. */
export function makeVariantItem(item, v) {
  // eslint-disable-next-line no-unused-vars
  const { variants, ...rest } = item
  return {
    ...rest,
    id:           variantLineId(item.id, v.k),
    baseId:       item.id,
    variantKey:   v.k,
    variantLabel: v.label,
    name:         `${item.name} (${v.label})`,
    price:        v.price,
  }
}

/* Busca en el catálogo vigente el producto de una línea (con o sin
   tamaño). null si ya no existe, si ese tamaño se quitó, o si es una línea
   sin tamaño de un plato que ahora SÍ tiene tamaños (precio ambiguo). */
export function resolveCatalogItem(catalog, id) {
  if (!Array.isArray(catalog)) return null
  const base = baseProductId(id)
  const item = catalog.find(i => String(i.id) === String(base))
  if (!item) return null
  const k = variantKeyOf(id)
  if (!k) return hasVariants(item) ? null : item
  if (!hasVariants(item)) return null
  const v = item.variants.find(x => x.k === k)
  return v ? makeVariantItem(item, v) : null
}

export function variantPriceRange(item) {
  if (!hasVariants(item)) {
    const p = Number(item?.price) || 0
    return { min: p, max: p }
  }
  const prices = item.variants.map(v => v.price)
  return { min: Math.min(...prices), max: Math.max(...prices) }
}

/* Texto de precio para tarjetas: "S/20.00" o "S/20.00 – S/30.00". */
export function priceLabel(item, fmt = n => `S/${Number(n).toFixed(2)}`) {
  const { min, max } = variantPriceRange(item)
  return min === max ? fmt(min) : `${fmt(min)} – ${fmt(max)}`
}
