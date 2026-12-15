/* ══════════════════════════════════════════════════════════════════
   carta.html — CARTA DIGITAL PÚBLICA (solo lectura)
   ══════════════════════════════════════════════════════════════════
   El cliente escanea el QR (Ajustes del admin → Carta digital) y ve los
   platos, bebidas y tragos que se registran en Stock (tabla `menu_items`).

   Garantías de diseño — por qué no puede afectar al resto del sistema:
     · SOLO LEE. No hay un solo insert/update/delete en este archivo.
       Pedidos, mesas, caja y cocina no se tocan.
     · "Mi pedido" (cantidades + notas por plato) vive únicamente en el
       teléfono del cliente (localStorage). "Confirmar pedido" NO escribe
       en la base: muestra el QR que el mesero escanea (y opcionalmente
       abre WhatsApp con el texto del pedido), y el mesero o la caja lo
       registran como siempre.
     · Bajo consumo de Supabase: 2 consultas livianas (solo las columnas
       necesarias, unos pocos KB), SIN Realtime (cada cliente conectado en
       vivo agotaría el límite de conexiones del plan gratuito) y fotos con
       carga diferida (solo se descargan las que aparecen en pantalla).
     · Se mantiene al día sola: mientras la carta está abierta y visible se
       vuelve a leer cada 2,5 min (agotados, precios, nombre/dirección). Con
       la pantalla apagada o en otra app NO consulta; al volver, actualiza.
     · Copia local de la última carta: si Supabase no responde, se muestra
       la última versión vista en vez de una pantalla vacía.
══════════════════════════════════════════════════════════════════ */
import React from 'react'
import * as ReactDOM from 'react-dom/client'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_KEY } from '@/config/supabaseProject'
import {
  UtensilsCrossed, Fish, Soup, Salad, Beer, Wine, Coffee, CakeSlice, IceCreamCone,
  Pizza, Drumstick, EggFried, Sandwich, CupSoda, Martini, Flame, Beef, Shell,
  Cookie, GlassWater, Croissant, Search, X, MapPin, Plus, Minus, ShoppingBag,
  BookOpen, RefreshCw, Info, Trash2, ImageOff, ScanLine,
  CheckCircle2, MessageCircle, NotebookPen, Store, Clock, Navigation, LayoutGrid,
} from 'lucide-react'
import { encodeOrderQr } from '@/utils/orderQr'
import { normalizeVariants, hasVariants, variantLineId, baseProductId, resolveCatalogItem, priceLabel } from '@/utils/variants'

const { useState, useEffect, useMemo, useRef, useCallback } = React

const _supabase = createClient(
  SUPABASE_URL,
  SUPABASE_KEY,
  // Página pública sin login: sin sesión que persistir ni refrescar.
  { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
)

/* ── Utilidades ─────────────────────────────────────────────────── */
const BIZ_LS_KEY   = 'antojitos_negocio_cfg_v1' // misma copia que admin/mesero/cocina
const CACHE_KEY    = 'carta_cache_v1'
const SEL_KEY      = 'carta_seleccion_v1'
const DEFAULT_NAME = 'Antojitos al Paso'
const REFRESH_MS   = 150 * 1000 // 2,5 min — solo con la carta visible
const MAX_QTY      = 50

function lsGet(key) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v && typeof v === 'object' ? v : null }
  catch { return null }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)) } catch { /* modo privado / lleno — se ignora */ }
}

const fmt = n => `S/ ${(Number(n) || 0).toFixed(2)}`

// minúsculas sin tildes — búsqueda y comparación de categorías
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

// Solo URLs seguras para <img>: http(s) o data:image (fotos antiguas guardadas en la fila)
function safeImg(url) {
  const u = String(url || '').trim()
  if (/^https?:\/\//i.test(u) || /^data:image\//i.test(u)) return u
  return null
}

// "ALMUERZOS" → "Almuerzos" (si el admin la escribió toda en mayúsculas)
function prettyCat(c) {
  const s = String(c || '').trim() || 'Otros'
  if (s === s.toUpperCase() && /[A-ZÁÉÍÓÚÑ]/.test(s)) {
    return s.toLowerCase().replace(/(^|\s)(\S)/g, (_, sp, ch) => sp + ch.toUpperCase())
  }
  return s
}

// Ícono y orden de cada categoría según palabras clave (las categorías son
// texto libre en Stock). Comida primero, bebidas y tragos al final — como
// una carta impresa. Lo que no coincide queda en el medio, en orden alfabético.
const CAT_RULES = [
  { k: ['entrada', 'piqueo', 'aperitivo'],              icon: Croissant,       rank: 10 },
  { k: ['desayuno'],                                    icon: EggFried,        rank: 12 },
  { k: ['ceviche', 'marisco', 'pescado', 'tiradito'],   icon: Fish,            rank: 20 },
  { k: ['sopa', 'caldo', 'chilcano', 'aguadito'],       icon: Soup,            rank: 25 },
  { k: ['almuerzo', 'menu', 'criollo', 'segundo', 'plato'], icon: UtensilsCrossed, rank: 30 },
  { k: ['brasa', 'pollo', 'parrilla', 'anticucho'],     icon: Flame,           rank: 35 },
  { k: ['carne', 'res', 'lomo', 'bistec'],              icon: Beef,            rank: 38 },
  { k: ['alita', 'broaster', 'chicharron'],             icon: Drumstick,       rank: 40 },
  { k: ['fast', 'hamburguesa', 'sandwich', 'sanguche', 'salchipapa'], icon: Sandwich, rank: 45 },
  { k: ['pizza'],                                       icon: Pizza,           rank: 46 },
  { k: ['chifa', 'arroz', 'tallarin'],                  icon: Shell,           rank: 48 },
  { k: ['ensalada', 'vegetar', 'vegano'],               icon: Salad,           rank: 50 },
  { k: ['guarnicion', 'adicional', 'extra'],            icon: Cookie,          rank: 70 },
  { k: ['postre', 'dulce', 'torta', 'pastel'],          icon: CakeSlice,       rank: 75 },
  { k: ['helado'],                                      icon: IceCreamCone,    rank: 76 },
  { k: ['cafe', 'infusion', 'te '],                     icon: Coffee,          rank: 80 },
  { k: ['jugo', 'refresco', 'limonada', 'agua'],        icon: GlassWater,      rank: 82 },
  { k: ['bebida', 'gaseosa'],                           icon: CupSoda,         rank: 84 },
  { k: ['cerveza'],                                     icon: Beer,            rank: 88 },
  { k: ['vino'],                                        icon: Wine,            rank: 90 },
  { k: ['trago', 'coctel', 'cocktail', 'licor', 'bar'], icon: Martini,         rank: 92 },
]
function catMeta(cat) {
  const n = ` ${norm(cat)} `
  const rule = CAT_RULES.find(r => r.k.some(k => n.includes(k)))
  return rule ? { icon: rule.icon, rank: rule.rank } : { icon: UtensilsCrossed, rank: 60 }
}

// Fila SQL → plato de la carta (descarta filas sin nombre o precio inválido)
function mapRow(r) {
  if (!r || !r.id) return null
  const name = String(r.name || '').trim()
  const price = Number(r.price)
  if (!name || !isFinite(price) || price < 0) return null
  return {
    id:          String(r.id),
    name,
    cat:         String(r.cat || '').trim() || 'Otros',
    price,
    img:         safeImg(r.img_url),
    description: String(r.description || '').trim(),
    // stock 0 = agotado aunque `available` no se haya actualizado
    available:   r.available !== false && !(r.stock !== null && r.stock !== undefined && Number(r.stock) <= 0),
    // Tamaños (Fuente P./M./G.) — null si el plato tiene un solo precio
    variants:    normalizeVariants(r.variants),
  }
}

// Lee la carta. Pide la columna de tamaños; si la base aún no la tiene
// (migración pendiente), repite la consulta sin ella: la carta nunca se cae.
const MENU_COLS = 'id, name, cat, price, img_url, description, available, stock'
async function fetchMenu() {
  const q = cols => _supabase.from('menu_items').select(cols).order('created_at', { ascending: true })
  const res = await q(`${MENU_COLS}, variants`)
  if (res.error && /variants/i.test(String(res.error.message || ''))) return q(MENU_COLS)
  return res
}

/* ── Datos ──────────────────────────────────────────────────────── */
function readBiz() {
  const c = lsGet(BIZ_LS_KEY) || {}
  return {
    nombre:    String(c.nombre || '').trim() || DEFAULT_NAME,
    direccion: String(c.direccion || '').trim(),
  }
}

function useCarta() {
  const cached = useMemo(() => lsGet(CACHE_KEY), [])
  const [items, setItems]     = useState(() => Array.isArray(cached?.items) ? cached.items : null)
  const [biz, setBiz]         = useState(readBiz)
  const [loading, setLoading] = useState(!Array.isArray(cached?.items))
  const [error, setError]     = useState(false)
  const lastLoad  = useRef(0)
  const inFlight  = useRef(false)
  const lastSig   = useRef(Array.isArray(cached?.items) ? JSON.stringify(cached.items) : '')

  const load = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    lastLoad.current = Date.now()
    try {
      const [menuRes, bizRes] = await Promise.all([
        fetchMenu(),
        _supabase.from('negocio_config').select('nombre, direccion').eq('id', 1).maybeSingle(),
      ])
      if (menuRes.error) throw menuRes.error
      const list = (menuRes.data || []).map(mapRow).filter(Boolean)
      // Si nada cambió se conserva la MISMA referencia: sin re-render, sin
      // parpadeo y sin reiniciar la posición de la categoría activa.
      const sig = JSON.stringify(list)
      if (sig !== lastSig.current) {
        lastSig.current = sig
        setItems(list)
        lsSet(CACHE_KEY, { items: list, at: Date.now() })
      }
      setError(false)

      // negocio_config es opcional (migración) — si falla se queda la copia local
      if (!bizRes.error && bizRes.data) {
        const nombre    = String(bizRes.data.nombre || '').trim() || DEFAULT_NAME
        const direccion = String(bizRes.data.direccion || '').trim()
        setBiz(prev => (prev.nombre === nombre && prev.direccion === direccion) ? prev : { nombre, direccion })
      }
    } catch (e) {
      console.warn('[Carta] no se pudo cargar:', e?.message || e)
      setError(true)
    } finally {
      inFlight.current = false
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const due = () => !document.hidden && Date.now() - lastLoad.current >= REFRESH_MS
    // Revisión periódica: solo consulta si la carta está visible y ya pasó
    // el intervalo (el chequeo cada 30 s no cuesta nada; la consulta sí).
    const timer = setInterval(() => { if (due()) load() }, 30 * 1000)
    // Al volver a la pestaña / desbloquear el teléfono / recuperar internet
    const onVisible = () => { if (due()) load() }
    const onOnline  = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
    }
  }, [load])

  return { items, biz, loading, error, reload: load }
}

/* ── Texto del cliente (buscador y notas) ──────────────────────────
   React ya escapa todo lo que se muestra (sin dangerouslySetInnerHTML),
   así que el texto nunca se interpreta como HTML. Además se limpia:
   sin caracteres de control ni saltos raros y con largo máximo, para
   que una nota no rompa el diseño, el mensaje de WhatsApp ni localStorage. */
const NOTE_MAX   = 120
const SEARCH_MAX = 60
function cleanText(s, max) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .slice(0, max)
}
const cleanNote = s => cleanText(s, NOTE_MAX).trim()

// Selección del cliente { id: qty } + notas { id: texto } — solo en este teléfono
const NOTES_KEY = 'carta_notas_v1'
function useSelection() {
  const [sel, setSel] = useState(() => {
    const raw = lsGet(SEL_KEY) || {}
    const clean = {}
    for (const [id, q] of Object.entries(raw)) {
      const n = Math.floor(Number(q))
      if (n > 0) clean[id] = Math.min(n, MAX_QTY)
    }
    return clean
  })
  const [notes, setNotes] = useState(() => {
    const raw = lsGet(NOTES_KEY) || {}
    const clean = {}
    for (const [id, t] of Object.entries(raw)) {
      const n = typeof t === 'string' ? cleanNote(t) : ''
      if (n) clean[id] = n
    }
    return clean
  })
  useEffect(() => { lsSet(SEL_KEY, sel) }, [sel])
  useEffect(() => { lsSet(NOTES_KEY, notes) }, [notes])

  const setQty = useCallback((id, qty) => {
    const n = Math.max(0, Math.min(MAX_QTY, Math.floor(Number(qty) || 0)))
    setSel(prev => {
      const next = { ...prev }
      if (n === 0) delete next[id]
      else next[id] = n
      return next
    })
    // Sin unidades, la nota del plato no tiene sentido: se borra con él
    if (n === 0) setNotes(prev => { if (!(id in prev)) return prev; const { [id]: _, ...rest } = prev; return rest })
  }, [])
  const setNote = useCallback((id, text) => {
    const t = cleanNote(text)
    setNotes(prev => {
      if ((prev[id] || '') === t) return prev
      const next = { ...prev }
      if (t) next[id] = t
      else delete next[id]
      return next
    })
  }, [])
  const clear = useCallback(() => { setSel({}); setNotes({}) }, [])
  return { sel, notes, setQty, setNote, clear }
}

/* ── Componentes ────────────────────────────────────────────────── */
function Thumb({ src, alt, size = 30 }) {
  const [broken, setBroken] = useState(false)
  if (!src || broken) return <ImageOff size={size} strokeWidth={1.5} aria-hidden="true" />
  return <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setBroken(true)} />
}

function useSheetLock(open, onClose) {
  useEffect(() => {
    if (!open) return
    document.body.classList.add('lock')
    const onKey = e => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => {
      document.body.classList.remove('lock')
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])
}

function Navbar({ bizName, count, onCart, onTrack }) {
  return (
    <nav className="nav" aria-label="Principal">
      <div className="wrap nav-in">
        <a className="brand" href="#top" aria-label={`${bizName} — inicio`}>
          <img className="brand-logo" src="/img/logo/logo.png" alt="" onError={e => { e.currentTarget.style.display = 'none' }} />
          <span className="brand-name">{bizName}</span>
        </a>
        <div className="nav-links">
          <a href="#carta">Carta</a>
          <a href="#ubicacion">Ubicación</a>
          <button type="button" onClick={onTrack}>Seguir mi pedido</button>
        </div>
        <button type="button" className="cart-btn" onClick={onCart}
          aria-label={`Mi pedido, ${count} ${count === 1 ? 'producto' : 'productos'}`}>
          <ShoppingBag size={20} />
          <span className={`cart-badge${count > 0 ? ' on' : ''}`}>{count}</span>
        </button>
      </div>
    </nav>
  )
}

function Hero({ biz, heroImg }) {
  const [broken, setBroken] = useState(false)
  return (
    <header className="hero" id="top">
      {heroImg && !broken && (
        // <img> (no background-image): la URL viene de la base y en un
        // style CSS podría romper la regla; como atributo src no hay riesgo.
        <img className="hero-bg" src={heroImg} alt="" decoding="async" onError={() => setBroken(true)} />
      )}
      <div className="hero-shade" />
      <div className="wrap hero-in">
        <div className="hero-eyebrow"><BookOpen size={14} /> Carta digital</div>
        <h1 className="hero-title">{biz.nombre}</h1>
        <p className="hero-copy">Arma tu pedido desde tu celular, <strong>elige tus antojos</strong> y confírmalo en un toque.</p>
        <div className="hero-cta">
          <a className="btn btn-accent btn-lg" href="#carta"><UtensilsCrossed size={18} /> Ver la carta</a>
          {biz.direccion && <a className="btn btn-glass btn-lg" href="#ubicacion"><MapPin size={18} /> Cómo llegar</a>}
        </div>
      </div>
    </header>
  )
}

function ItemCard({ item, qty, onOpen }) {
  return (
    <article className={`card${item.available ? '' : ' off'}`}>
      <button type="button" className="card-hit" onClick={() => onOpen(item)}
        aria-label={`${item.name}, ${priceLabel(item, fmt)}${item.available ? '' : ', agotado'}`}>
        <div className="card-img">
          <Thumb src={item.img} alt={item.name} size={34} />
          {!item.available && <span className="pill pill-out">Agotado</span>}
          {item.available && qty > 0 && <span className="pill pill-qty">{qty} en tu pedido</span>}
        </div>
        <div className="card-body">
          <h3 className="card-name">{item.name}</h3>
          {item.description && <p className="card-desc">{item.description}</p>}
        </div>
      </button>
      <div className="card-foot">
        <span className="price">{priceLabel(item, fmt)}</span>
        {item.available
          ? <button type="button" className="add-btn" onClick={() => onOpen(item)} aria-label={`Agregar ${item.name}`}><Plus size={16} strokeWidth={2.6} /> Agregar</button>
          : <span className="soldout">No disponible</span>}
      </div>
    </article>
  )
}

function ItemModal({ item, sel, notes, onClose, onSave }) {
  const sizes = hasVariants(item) ? item.variants : null
  // Tamaño elegido: el que ya está en el pedido del cliente, o el primero.
  const [size, setSize] = useState(() => {
    if (!sizes) return null
    const inList = sizes.find(v => (sel[variantLineId(item.id, v.k)] || 0) > 0)
    return (inList || sizes[0]).k
  })
  const v          = sizes ? (sizes.find(x => x.k === size) || sizes[0]) : null
  const lineId     = v ? variantLineId(item.id, v.k) : item.id
  const unitPrice  = v ? v.price : item.price
  const currentQty = sel[lineId] || 0
  const [qty, setQty]   = useState(currentQty > 0 ? currentQty : 1)
  const [note, setNote] = useState(() => notes[lineId] || '')
  const [broken, setBroken] = useState(false)
  useSheetLock(true, onClose)
  const img = !broken && item.img
  function pickSize(k) {
    setSize(k)
    const id = variantLineId(item.id, k)
    const q = sel[id] || 0
    setQty(q > 0 ? q : 1)
    setNote(notes[id] || '')
  }
  return (
    <div className="modal-wrap" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={item.name} onClick={e => e.stopPropagation()}>
        <button className="x-btn" onClick={onClose} aria-label="Cerrar"><X size={18} /></button>
        <div className="modal-scroll">
          {img
            ? <img className="modal-img" src={img} alt={item.name} decoding="async" onError={() => setBroken(true)} />
            : <div className="modal-img modal-img-ph"><ImageOff size={40} strokeWidth={1.4} /></div>}
          <div className="modal-pad">
            <div className="eyebrow">{prettyCat(item.cat)}</div>
            <h2 className="modal-title">{item.name}</h2>
            {item.description && <p className="modal-desc">{item.description}</p>}
            <div className="modal-price">{fmt(unitPrice)}</div>
            {sizes && item.available && (
              <div role="radiogroup" aria-label="Tamaño" className="sizes">
                {sizes.map(s => (
                  <button key={s.k} type="button" role="radio" aria-checked={s.k === v.k}
                    className={`chip${s.k === v.k ? ' on' : ''}`} onClick={() => pickSize(s.k)}>
                    {s.label} · {fmt(s.price)}
                  </button>
                ))}
              </div>
            )}
            {item.available ? (
              <label className="note">
                <span className="note-label"><NotebookPen size={15} /> Nota para este plato (opcional)</span>
                <textarea value={note} rows={2} maxLength={NOTE_MAX}
                  onChange={e => setNote(cleanText(e.target.value, NOTE_MAX))}
                  placeholder="Ej.: sin cebolla, poco ají, bien cocido" />
                <span className="note-count">{note.length}/{NOTE_MAX}</span>
              </label>
            ) : (
              <div className="notice">
                <Info size={16} style={{ marginTop: 1 }} />
                <span>Este producto está agotado por ahora. Consulta con tu mesero por alternativas.</span>
              </div>
            )}
          </div>
        </div>
        {item.available && (
          <div className="modal-foot">
            <div className="stepper">
              <button onClick={() => setQty(q => Math.max(currentQty > 0 ? 0 : 1, q - 1))}
                disabled={qty <= (currentQty > 0 ? 0 : 1)} aria-label="Quitar uno"><Minus size={18} /></button>
              <span aria-live="polite">{qty}</span>
              <button onClick={() => setQty(q => Math.min(MAX_QTY, q + 1))}
                disabled={qty >= MAX_QTY} aria-label="Agregar uno"><Plus size={18} /></button>
            </div>
            <button className={`btn btn-block ${qty === 0 ? 'btn-ghost' : 'btn-accent'}`}
              onClick={() => { onSave(lineId, qty, note); onClose() }}>
              {qty === 0
                ? <><Trash2 size={18} /> Quitar del pedido</>
                : currentQty > 0
                  ? <>Actualizar · {fmt(unitPrice * qty)}</>
                  : <><Plus size={18} /> Agregar · {fmt(unitPrice * qty)}</>}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function CartDrawer({ lines, notes, subtotal, count, onQty, onClear, onConfirm, onClose }) {
  useSheetLock(true, onClose)
  const [confirmClear, setConfirmClear] = useState(false)
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Mi pedido">
        <div className="drawer-head">
          <div>
            <h2 className="drawer-title">Mi pedido</h2>
            <p className="drawer-sub">{count} {count === 1 ? 'producto' : 'productos'}</p>
          </div>
          <button className="x-btn static" onClick={onClose} aria-label="Cerrar"><X size={18} /></button>
        </div>
        <div className="drawer-scroll">
          {lines.map(({ item, qty }) => (
            <div className="line" key={item.id}>
              <div className="line-img"><Thumb src={item.img} alt="" size={20} /></div>
              <div className="line-info">
                <div className="line-name">{item.name}</div>
                <div className="line-price">{fmt(item.price)} c/u</div>
                {notes[item.id] && <div className="line-note"><NotebookPen size={12} /> {notes[item.id]}</div>}
              </div>
              <div className="stepper sm">
                <button onClick={() => onQty(item.id, qty - 1)} aria-label={`Quitar un ${item.name}`}>
                  {qty === 1 ? <Trash2 size={15} /> : <Minus size={15} />}
                </button>
                <span>{qty}</span>
                <button onClick={() => onQty(item.id, qty + 1)} disabled={qty >= MAX_QTY} aria-label={`Agregar un ${item.name}`}><Plus size={15} /></button>
              </div>
            </div>
          ))}
        </div>
        <div className="drawer-foot">
          <div className="sum">
            <div className="sum-row"><span>Subtotal</span><span>{fmt(subtotal)}</span></div>
            <div className="sum-row"><span>Delivery</span><span className="muted">Se coordina con el local</span></div>
            <div className="sum-row total"><span>Total</span><strong>{fmt(subtotal)}</strong></div>
          </div>
          <button className="btn btn-accent btn-block btn-lg" onClick={onConfirm}><CheckCircle2 size={19} /> Confirmar pedido</button>
          {confirmClear ? (
            <div className="clear-ask">
              <span>¿Vaciar todo el pedido?</span>
              <button className="btn btn-ghost sm" onClick={() => setConfirmClear(false)}>No</button>
              <button className="btn btn-danger sm" onClick={onClear}>Sí, vaciar</button>
            </div>
          ) : (
            <button className="btn btn-link btn-block" onClick={() => setConfirmClear(true)}><Trash2 size={16} /> Vaciar pedido</button>
          )}
          <p className="fine">Precios referenciales en soles. El monto final lo confirma el local.</p>
        </div>
      </aside>
    </>
  )
}

// QR del pedido para que el mesero lo escanee desde su app. Solo lleva
// "qué producto y cuántos" (ver src/utils/orderQr.js) — se genera en el
// teléfono del cliente: no consulta ni escribe nada en la base de datos.
function OrderQr({ lines }) {
  const [img, setImg]   = useState(null)
  const [fail, setFail] = useState(false)
  const enc = useMemo(() => encodeOrderQr(lines.map(l => ({ id: l.item.id, qty: l.qty }))), [lines])

  useEffect(() => {
    let alive = true
    setFail(false)
    if (!enc.included) { setImg(null); return }
    import('qrcode')
      .then(mod => (mod.default || mod).toDataURL(enc.text, {
        errorCorrectionLevel: enc.text.length > 400 ? 'L' : 'M', margin: 2, width: 640,
        color: { dark: '#000000', light: '#FFFFFF' },
      }))
      .then(url => { if (alive) setImg(url) })
      .catch(() => { if (alive) { setImg(null); setFail(true) } })
    return () => { alive = false }
  }, [enc])

  if (fail || !enc.included) return null
  return (
    <div className="qr-box">
      <div className="qr-frame">
        {img ? <img src={img} alt="Código QR de tu pedido" /> : <div className="skel" style={{ width: '100%', height: '100%' }} />}
      </div>
      <div className="qr-cap"><ScanLine size={16} /> Tu mesero escanea este código para tomar tu pedido</div>
      {enc.omitted > 0 && (
        <div className="qr-warn">Tu pedido es muy largo para un solo código: {enc.omitted} {enc.omitted === 1 ? 'producto no entró' : 'productos no entraron'}. El mesero los verá en la lista de abajo.</div>
      )}
    </div>
  )
}

// Texto del pedido para WhatsApp. Solo datos ya limpios (nombres de la
// carta, notas con cleanNote) y todo pasa por encodeURIComponent.
function buildWhatsappText(bizName, lines, notes, subtotal) {
  const rows = lines.map(({ item, qty }) => {
    const n = notes[item.id]
    return `• ${qty} × ${item.name} — ${fmt(item.price * qty)}${n ? `\n   Nota: ${n}` : ''}`
  })
  const text = [`Hola ${bizName}, quiero hacer este pedido:`, '', ...rows, '', `Total referencial: ${fmt(subtotal)}`].join('\n')
  return text.slice(0, 1800)
}

function ConfirmScreen({ lines, notes, subtotal, bizName, onClose, onClear }) {
  useSheetLock(true, onClose)
  const waHref = `https://wa.me/?text=${encodeURIComponent(buildWhatsappText(bizName, lines, notes, subtotal))}`
  return (
    <div className="confirm" role="dialog" aria-modal="true" aria-label="Pedido listo">
      <div className="confirm-in">
        <div className="confirm-top">
          <div className="ok-badge"><CheckCircle2 size={30} /></div>
          <h2 className="confirm-title">¡Tu pedido está listo!</h2>
          <p className="confirm-sub">Tu código de pedido es este QR: muéstralo a tu mesero o en caja para registrarlo.</p>
        </div>
        <OrderQr lines={lines} />
        <div className="confirm-list">
          {lines.map(({ item, qty }) => (
            <div className="confirm-row" key={item.id}>
              <span className="confirm-qty">{qty}×</span>
              <span className="confirm-name">
                {item.name}
                {notes[item.id] && <small>Nota: {notes[item.id]}</small>}
              </span>
              <span className="confirm-sub-t">{fmt(item.price * qty)}</span>
            </div>
          ))}
          <div className="confirm-total"><span>Total referencial</span><strong>{fmt(subtotal)}</strong></div>
        </div>
        <div className="confirm-actions">
          <a className="btn btn-wa btn-block btn-lg" href={waHref} target="_blank" rel="noopener noreferrer">
            <MessageCircle size={19} /> Avisar por WhatsApp
          </a>
          <button className="btn btn-primary btn-block btn-lg" onClick={onClose}><UtensilsCrossed size={18} /> Seguir viendo la carta</button>
          <button className="btn btn-link btn-block" onClick={onClear}><Trash2 size={16} /> Empezar un pedido nuevo</button>
        </div>
        <div className="notice"><Info size={16} style={{ marginTop: 1 }} /><span>Este pedido se guarda solo en tu celular. El precio final lo confirma el local al registrarlo.</span></div>
      </div>
    </div>
  )
}

function Visit({ biz }) {
  const mapsHref = biz.direccion
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${biz.nombre} ${biz.direccion}`)}`
    : null
  return (
    <section className="visit" id="ubicacion" aria-labelledby="visit-title">
      <div className="wrap visit-in">
        <div>
          <div className="eyebrow">Te esperamos</div>
          <h2 className="h2" id="visit-title">Visítanos</h2>
          <p className="visit-copy">Ven a disfrutar nuestros platos en el local o arma tu pedido desde esta carta.</p>
        </div>
        <div className="visit-card">
          <div className="visit-row"><Store size={20} /><div><strong>{biz.nombre}</strong><span>Restaurante</span></div></div>
          {biz.direccion
            ? <div className="visit-row"><MapPin size={20} /><div><strong>Dirección</strong><span>{biz.direccion}</span></div></div>
            : <div className="visit-row"><MapPin size={20} /><div><strong>Dirección</strong><span>Consúltala con nuestro personal</span></div></div>}
          <div className="visit-row"><Clock size={20} /><div><strong>Carta actualizada</strong><span>Precios y disponibilidad al día</span></div></div>
          {mapsHref && (
            <a className="btn btn-primary btn-block" href={mapsHref} target="_blank" rel="noopener noreferrer"><Navigation size={18} /> Cómo llegar</a>
          )}
        </div>
      </div>
    </section>
  )
}

function Skeleton() {
  return (
    <div className="grid" aria-hidden="true">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="card" style={{ boxShadow: 'none' }}>
          <div className="card-img skel" />
          <div className="card-body">
            <div className="skel" style={{ height: 16, width: '70%' }} />
            <div className="skel" style={{ height: 12, width: '90%', marginTop: 10 }} />
          </div>
          <div className="card-foot"><div className="skel" style={{ height: 18, width: 70 }} /></div>
        </div>
      ))}
    </div>
  )
}

function App() {
  const { items, biz, loading, error, reload } = useCarta()
  const { sel, notes, setQty, setNote, clear } = useSelection()
  const [query, setQueryRaw]    = useState('')
  const [activeCat, setActive]  = useState('__all')
  const [openId, setOpenId]     = useState(null)
  const [notice, setNotice]     = useState('')
  const [showCart, setShowCart] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const setQuery = v => setQueryRaw(cleanText(v, SEARCH_MAX))

  useEffect(() => { document.title = `Carta · ${biz.nombre}` }, [biz.nombre])

  // Agrupa por categoría (sin distinguir mayúsculas/tildes) y ordena
  const allSections = useMemo(() => {
    if (!items) return []
    const q = norm(query)
    const groups = new Map()
    for (const it of items) {
      if (q && !norm(`${it.name} ${it.description} ${it.cat}`).includes(q)) continue
      const key = norm(it.cat) || 'otros'
      if (!groups.has(key)) groups.set(key, { key, title: prettyCat(it.cat), ...catMeta(it.cat), items: [] })
      groups.get(key).items.push(it)
    }
    const list = [...groups.values()]
    // dentro de cada sección: disponibles primero, luego por nombre
    list.forEach(g => g.items.sort((a, b) => (b.available - a.available) || a.name.localeCompare(b.name, 'es')))
    return list.sort((a, b) => (a.rank - b.rank) || a.title.localeCompare(b.title, 'es'))
  }, [items, query])

  // Filtro por categoría. Si la elegida ya no tiene resultados (búsqueda o
  // cambio de carta), se vuelve a "Todo" en lugar de mostrar una página vacía.
  const catExists = activeCat === '__all' || allSections.some(s => s.key === activeCat)
  useEffect(() => { if (!catExists) setActive('__all') }, [catExists])
  const sections = activeCat === '__all' || !catExists ? allSections : allSections.filter(s => s.key === activeCat)

  // Foto del banner: el primer plato disponible con foto
  const heroImg = useMemo(() => (items || []).find(i => i.available && i.img)?.img || null, [items])

  // Líneas del pedido con datos vigentes (descarta lo eliminado o agotado)
  const lines = useMemo(() => {
    if (!items) return []
    // resolveCatalogItem entiende los tamaños ('<id>~m') con su precio vigente
    return Object.entries(sel)
      .map(([id, qty]) => ({ item: resolveCatalogItem(items, id), qty }))
      .filter(l => l.item && l.item.available && l.qty > 0)
  }, [items, sel])
  // Unidades en el pedido por plato (suma todos sus tamaños) — para la tarjeta
  const qtyByBase = useMemo(() => {
    const m = {}
    for (const [id, qty] of Object.entries(sel)) {
      const b = String(baseProductId(id))
      m[b] = (m[b] || 0) + (qty || 0)
    }
    return m
  }, [sel])
  const count    = lines.reduce((s, l) => s + l.qty, 0)
  const subtotal = lines.reduce((s, l) => s + l.item.price * l.qty, 0)

  // El detalle abierto se lee SIEMPRE de los datos vigentes: si el precio o
  // la disponibilidad cambian mientras el cliente lo mira, se ve al instante.
  // Si el plato se eliminó de Stock, el detalle se cierra solo.
  const openItem = useMemo(() => (items && openId ? items.find(i => i.id === openId) || null : null), [items, openId])
  useEffect(() => { if (openId && items && !openItem) setOpenId(null) }, [openId, items, openItem])

  // Limpia del pedido lo que ya no existe o se agotó — y lo AVISA
  // (no debe desaparecer del pedido del cliente sin explicación).
  useEffect(() => {
    if (!items) return
    const valid = new Set(lines.map(l => l.item.id))
    const stale = Object.keys(sel).filter(id => !valid.has(id))
    if (!stale.length) return
    const byId = new Map(items.map(i => [String(i.id), i]))
    const names = [...new Set(stale.map(id => byId.get(String(baseProductId(id)))?.name).filter(Boolean))]
    stale.forEach(id => setQty(id, 0))
    if (names.length) {
      setNotice(`${names.join(', ')} ${names.length === 1 ? 'se agotó y se quitó' : 'se agotaron y se quitaron'} de tu pedido.`)
    } else {
      setNotice('Algunos productos ya no están disponibles y se quitaron de tu pedido.')
    }
  }, [items, lines, sel, setQty])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(''), 6000)
    return () => clearTimeout(t)
  }, [notice])

  // Si el pedido queda vacío, cierra el panel y la confirmación
  useEffect(() => { if (count === 0) { setShowCart(false); setShowConfirm(false) } }, [count])

  const pickCat = key => {
    setActive(key)
    document.getElementById('carta')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const saveLine = useCallback((id, qty, note) => {
    setQty(id, qty)
    if (qty > 0) setNote(id, note)
  }, [setQty, setNote])
  const openCart = () => {
    if (count > 0) setShowCart(true)
    else setNotice('Tu pedido está vacío. Elige un plato de la carta para empezar.')
  }
  const openTrack = () => {
    if (count > 0) setShowConfirm(true)
    else setNotice('Aún no tienes un pedido. Arma uno desde la carta y confírmalo.')
  }

  const closeItem    = useCallback(() => setOpenId(null), [])
  const closeCart    = useCallback(() => setShowCart(false), [])
  const closeConfirm = useCallback(() => setShowConfirm(false), [])
  const totalItems   = items ? items.length : 0
  const anyOverlay   = showCart || showConfirm || !!openItem

  return (
    <>
      <Navbar bizName={biz.nombre} count={count} onCart={openCart} onTrack={openTrack} />
      <Hero biz={biz} heroImg={heroImg} />

      <main className="catalog" id="carta">
        <div className="wrap">
          <div className="catalog-head">
            <div className="eyebrow">Nuestra carta</div>
            <h2 className="h2">Elige tu antojo</h2>
          </div>

          <div className="tools">
            <label className="search">
              <Search size={18} aria-hidden="true" />
              <input
                type="search" value={query} onChange={e => setQuery(e.target.value)}
                placeholder="Buscar plato, bebida o trago" aria-label="Buscar en la carta"
                enterKeyHint="search" autoComplete="off" maxLength={SEARCH_MAX}
              />
              {query && <button className="search-clear" onClick={() => setQuery('')} aria-label="Borrar búsqueda"><X size={16} /></button>}
            </label>
            {allSections.length > 1 && (
              <div className="chips" role="tablist" aria-label="Categorías">
                <button role="tab" aria-selected={activeCat === '__all'}
                  className={`chip${activeCat === '__all' ? ' on' : ''}`} onClick={() => pickCat('__all')}>
                  <LayoutGrid size={16} strokeWidth={1.9} /> Todo
                </button>
                {allSections.map(s => (
                  <button key={s.key} role="tab" aria-selected={activeCat === s.key}
                    className={`chip${activeCat === s.key ? ' on' : ''}`} onClick={() => pickCat(s.key)}>
                    <s.icon size={16} strokeWidth={1.9} /> {s.title}
                  </button>
                ))}
              </div>
            )}
          </div>

          {loading && !items && <Skeleton />}

          {!loading && !items && error && (
            <div className="state">
              <div className="state-icon"><RefreshCw size={28} /></div>
              <h2>No pudimos cargar la carta</h2>
              <p>Revisa tu conexión a internet e inténtalo nuevamente.</p>
              <button className="btn btn-primary" style={{ marginTop: 18 }} onClick={reload}><RefreshCw size={18} /> Reintentar</button>
            </div>
          )}

          {items && totalItems === 0 && (
            <div className="state">
              <div className="state-icon"><UtensilsCrossed size={28} /></div>
              <h2>Estamos preparando nuestra carta</h2>
              <p>Pronto verás aquí nuestros platos, bebidas y tragos.</p>
            </div>
          )}

          {items && totalItems > 0 && allSections.length === 0 && (
            <div className="state">
              <div className="state-icon"><Search size={28} /></div>
              <h2>Sin resultados</h2>
              <p>No encontramos “{query}”. Prueba con otra palabra.</p>
              <button className="btn btn-ghost" style={{ marginTop: 18 }} onClick={() => setQuery('')}>Ver toda la carta</button>
            </div>
          )}

          {sections.map(s => (
            <section key={s.key} className="section" aria-labelledby={`sec-${s.key}`}>
              <div className="section-head">
                <div className="section-icon"><s.icon size={20} strokeWidth={1.9} /></div>
                <div style={{ minWidth: 0 }}>
                  <h3 className="section-title" id={`sec-${s.key}`}>{s.title}</h3>
                  <div className="section-count">{s.items.length} {s.items.length === 1 ? 'opción' : 'opciones'}</div>
                </div>
                <div className="section-rule" />
              </div>
              <div className="grid">
                {s.items.map(it => <ItemCard key={it.id} item={it} qty={qtyByBase[String(it.id)] || 0} onOpen={i => setOpenId(i.id)} />)}
              </div>
            </section>
          ))}
        </div>
      </main>

      <Visit biz={biz} />

      <footer className="site">
        <div><strong>{biz.nombre}</strong> · Carta digital</div>
        <div style={{ marginTop: 4 }}>Precios en soles (S/) · sujetos a disponibilidad</div>
        {error && items && <div style={{ marginTop: 8 }}>Mostrando la última carta guardada · sin conexión</div>}
      </footer>

      {count > 0 && !anyOverlay && (
        <div className="dock">
          <button className="dock-btn" onClick={() => setShowCart(true)}>
            <ShoppingBag size={20} />
            <span className="dock-label">Ver mi pedido</span>
            <span className="dock-count">{count}</span>
            <span className="dock-total">{fmt(subtotal)}</span>
          </button>
        </div>
      )}

      {notice && (
        <div className="toast" role="status" aria-live="polite">
          <Info size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{notice}</span>
          <button onClick={() => setNotice('')} aria-label="Cerrar aviso"><X size={16} /></button>
        </div>
      )}

      {openItem && (
        <ItemModal key={openItem.id} item={openItem} sel={sel} notes={notes}
          onClose={closeItem} onSave={saveLine} />
      )}
      {showCart && count > 0 && (
        <CartDrawer lines={lines} notes={notes} subtotal={subtotal} count={count} onQty={setQty}
          onClear={() => { clear(); setShowCart(false) }}
          onConfirm={() => { setShowCart(false); setShowConfirm(true) }}
          onClose={closeCart} />
      )}
      {showConfirm && count > 0 && (
        <ConfirmScreen lines={lines} notes={notes} subtotal={subtotal} bizName={biz.nombre}
          onClose={closeConfirm} onClear={() => { clear(); setShowConfirm(false) }} />
      )}
    </>
  )
}

/* ── Error boundary: nunca una pantalla en blanco ───────────────── */
class ErrorBoundary extends React.Component {
  constructor(p) { super(p); this.state = { err: null } }
  static getDerivedStateFromError(err) { return { err } }
  componentDidCatch(err) { console.error('[Carta]', err) }
  render() {
    if (!this.state.err) return this.props.children
    return (
      <div className="state">
        <div className="state-icon"><RefreshCw size={28} /></div>
        <h2>Algo salió mal</h2>
        <p>Recarga la página para ver la carta.</p>
        <button className="btn btn-primary" style={{ marginTop: 18 }} onClick={() => window.location.reload()}>Recargar</button>
      </div>
    )
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <ErrorBoundary><App /></ErrorBoundary>
)
