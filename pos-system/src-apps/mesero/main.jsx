/* ══════════════════════════════════════════════════════════════════
   mesero.html — ahora servido vía el build de Vite en vez de
   Babel-Standalone transpilando en el navegador en cada carga.
   ══════════════════════════════════════════════════════════════════
   Todo lo que sigue después de este preámbulo es EXACTAMENTE el mismo
   código que corría inline en public/mesero.html — se extrajo línea
   por línea, sin reescribir nada, para no arriesgar ningún cambio de
   comportamiento en la app de la que depende toda la operación diaria
   del local. Los únicos cambios reales están en este preámbulo:
     - React/ReactDOM/supabase-js ahora se importan como paquetes npm
       (compilados/minificados en el build) en vez de cargarse desde
       un CDN + Babel-Standalone en cada visita.
     - Se quitó el guard "si el CDN de Supabase no cargó" — ya no
       aplica: el cliente de Supabase ahora es un import, no un script
       que pueda fallar en cargar por separado.
══════════════════════════════════════════════════════════════════ */
import React from 'react'
import * as ReactDOM from 'react-dom/client'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_KEY } from '@/config/supabaseProject'
import {
  Flame, Sandwich, CupSoda, Martini, UtensilsCrossed,
  Banknote, CreditCard, Smartphone, Printer, Trash2, Plus, PlusCircle,
  Check, CheckCircle2, X, XCircle, Zap, Lock, Star, Loader2, ShoppingCart,
  Armchair, Ruler, NotebookPen, ChefHat, AlertTriangle, Ban, Moon, Sun,
  Bike, Store, MapPin, ShoppingBag, BarChart3, RotateCw, Share2, Copy, KeyRound, Split, Bluetooth,
  Bell, ScanLine, CameraOff, ImagePlus, Settings,
} from 'lucide-react'
import { decodeOrderQr } from '@/utils/orderQr'
import { normalizeVariants, hasVariants, makeVariantItem, variantLineId, priceLabel, resolveCatalogItem } from '@/utils/variants'
import { clampPackagingCount, normalizePackagingUnit, packagingTotal, itemsTotal, packagingFields, isPackagingColumnError } from '@/utils/packaging'
import { deviceAuthOptions, openWaiterSession, currentDeviceSession, closeDeviceSession, currentAccessToken } from '@/services/deviceSession'

const { useState, useEffect, useRef, useCallback, useMemo } = React;

/* ══════════════════════════════════════════════
   ERROR BOUNDARY — nunca dejar la pantalla en negro
   ══════════════════════════════════════════════
   Este archivo no tenía ningún Error Boundary — una excepción sin
   capturar durante el render tumbaba TODO el árbol de React y dejaba
   solo el fondo de <body> visible (pantalla negra en modo oscuro).
   Envuelve <App/> al final del archivo: si algo se rompe, el mesero
   ve un aviso con el error real y un botón para recargar — nunca una
   pantalla vacía sin ninguna pista de qué pasó. */
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) {
    console.error('[ErrorBoundary]', this.props.label || '', error, info && info.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{
          padding: 20, margin: 10, borderRadius: 12,
          background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)',
          color: '#DC2626', fontSize: 13, lineHeight: 1.6,
        }}>
          <strong>⚠️ {this.props.label || 'Algo salió mal'}</strong>
          <div style={{ marginTop: 6, fontFamily: 'var(--mono)', fontSize: 11, opacity: .85, wordBreak: 'break-word' }}>
            {String((this.state.error && this.state.error.message) || this.state.error)}
          </div>
          <button
            onClick={() => window.location.reload()}
            style={{ marginTop: 10, padding: '8px 18px', borderRadius: 8, border: 'none', background: '#DC2626', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: 13 }}
          >Recargar página</button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ── Placeholder de imagen — se usa cuando una foto de plato (URL rota,
   data-URI corrupto, sin conexión) falla al cargar, para nunca dejar un
   hueco roto en el diseño del menú. ── */
const IMG_PLACEHOLDER = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
  '<rect width="100" height="100" fill="#334155"/>' +
  '<g fill="none" stroke="#94A3B8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
  '<circle cx="50" cy="40" r="16"/><path d="M22 82c0-15 12-27 28-27s28 12 28 27"/></g></svg>'
);
function imgFallback(e) {
  const el = e && (e.currentTarget || e.target);
  if (!el || el.src === IMG_PLACEHOLDER) return;
  el.src = IMG_PLACEHOLDER;
}

/* ══════════════════════════════════════════════
   SUPABASE — cliente y funciones de pedidos
══════════════════════════════════════════════ */
const _supabase = createClient(
  SUPABASE_URL,
  SUPABASE_KEY,
  {
    // mesero.html NUNCA usa sesiones de Supabase Auth — el login es propio
    // (PIN por mesero, ver Login/verifyMeseroPinOrFallback), toda operación
    // real pasa siempre con la misma anon key. Sin esto, el cliente igual
    // levanta internamente un GoTrueClient que coordina pestañas vía
    // navigator.locks sobre "sb-...-auth-token" — si la app queda abierta
    // en más de una pestaña/ventana del mismo dispositivo, ese lock puede
    // ser "robado" entre pestañas y cualquier request falla con "Lock ...
    // was released because another request stole it" (el mismo bug
    // reportado y corregido en cocina.html). Desactivar sesión/autorefresh
    // apaga ese mecanismo por completo — no hay nada que coordinar entre
    // pestañas si no hay sesión que persistir. Cero impacto funcional.
    // ACTUALIZACIÓN (migracion-seguridad-fase-a-sesiones.sql): ahora cada
    // equipo tiene identidad propia (anonymous sign-in) y el PIN se valida en
    // el servidor, que ata el equipo al mesero. La sesión se guarda con su
    // propia clave y SIN navigator.locks (lock no-op) — así no reaparece el
    // error de "lock robado" entre pestañas descrito arriba.
    auth: deviceAuthOptions('mafc-mesero-auth'),
  }
);

/* ══════════════════════════════════════════════
   DATOS DEL NEGOCIO — se editan en AdminDashboard → Ajustes
   ══════════════════════════════════════════════
   Nombre, RUC/DNI, dirección y datos de Yape (número, titular, QR) ya no
   están escritos a mano: viven en la fila única `negocio_config` (mismo
   patrón que `caja_estado`) y el admin los cambia desde Ajustes.
   BIZ arranca con EXACTAMENTE los valores que estaban fijos en este
   archivo (y con la copia local que guarde el dispositivo); si la tabla
   no existe o Supabase no responde, todo sale como siempre — nada se
   bloquea. Las funciones de ticket leen BIZ en el momento de imprimir;
   los modales usan useBiz() para refrescarse si el admin cambia algo. */
const BIZ_LS_KEY = 'antojitos_negocio_cfg_v1'; // misma clave que usa el panel admin (mismo origen)
const BIZ_DEFAULT = {
  nombre: 'Antojitos al Paso', tipoDocumento: 'RUC', documento: '10456789012',
  direccion: 'Jr. Zepita #349 - Catacaos', yapeNumero: '982 936 262',
  yapeTitular: 'Leonidas Juarez S.', yapeQrUrl: null,
  envasePrecio: 1,            // precio por envase descartable (Ajustes del admin)
  envasesDisponibles: false,  // true si la base ya tiene la columna (migración ejecutada)
};
let BIZ = (() => {
  try {
    const c = JSON.parse(localStorage.getItem(BIZ_LS_KEY) || 'null');
    return { ...BIZ_DEFAULT, ...(c && typeof c === 'object' ? c : {}) };
  } catch (_) { return { ...BIZ_DEFAULT }; }
})();
const _bizListeners = new Set();

// Fila SQL (o parche parcial de Realtime) → BIZ. Solo toca las claves presentes:
// un UPDATE de Realtime puede omitir columnas grandes sin cambios (el QR) y no
// debe borrarlas del estado local.
function applyBizRow(r) {
  if (!r) return;
  const p = {};
  if ('nombre'         in r) p.nombre        = (r.nombre || '').trim() || BIZ_DEFAULT.nombre;
  if ('tipo_documento' in r) p.tipoDocumento = r.tipo_documento === 'DNI' ? 'DNI' : 'RUC';
  if ('documento'      in r) p.documento     = r.documento || '';
  if ('direccion'      in r) p.direccion     = r.direccion || '';
  if ('yape_numero'    in r) p.yapeNumero    = r.yape_numero || '';
  if ('yape_titular'   in r) p.yapeTitular   = r.yape_titular || '';
  if ('yape_qr_url'    in r) p.yapeQrUrl     = r.yape_qr_url || null;
  if ('envase_precio'  in r) { p.envasePrecio = normalizePackagingUnit(r.envase_precio); p.envasesDisponibles = true; }
  // Modo solo tiquetera (Ajustes): la cocina no tiene pantalla → el ticket es su único aviso
  if ('solo_tiquetera' in r) p.soloTiquetera = r.solo_tiquetera === true;
  BIZ = { ...BIZ, ...p };
  try { localStorage.setItem(BIZ_LS_KEY, JSON.stringify(BIZ)); } catch (_) {}
  _bizListeners.forEach(fn => { try { fn(BIZ); } catch (_) {} });
}
/* `orders.notes` → objeto. Nunca lanza ni devuelve null: notas vacías, texto
   suelto o un JSON que no es objeto ("null", "3", "[...]") salen como {}. */
function parseOrderNotes(notes) {
  try {
    const v = JSON.parse(notes || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
}

/* ¿Hay que callar el aviso "pedido listo" de un externo (Para Llevar /
   Delivery / Recojo)? Sí en modo SOLO TIQUETERA: ahí el pedido nace con
   kitchen_status='ready' (no hay pantalla de cocina que lo marque), así que
   el UPDATE del COBRO coincide con el filtro de "listo" aunque la comida
   aún se esté preparando — el mesero iría a recoger algo que no está.
   Se calla si el pedido se creó en ese modo (marca en notes, la pone el
   panel admin) o si el modo está activo ahora (pedidos creados antes de la
   marca). Solo `=== true` cuenta: null / undefined / config sin cargar →
   se avisa como siempre (modo Pantalla de cocina + ticket). */
function skipExternalReadyAlert(info) {
  return (info && info.soloTiquetera === true) || (BIZ && BIZ.soloTiquetera === true);
}

function useBiz() {
  const [b, setB] = useState(BIZ);
  useEffect(() => {
    _bizListeners.add(setB);
    setB(BIZ); // por si cambió entre el primer render y el montaje
    return () => { _bizListeners.delete(setB); };
  }, []);
  return b;
}
// Nombre visible del negocio — nunca vacío (si el admin lo deja en blanco o la
// copia local está corrupta, cae al valor por defecto).
const bizName = (b = BIZ) => String((b && b.nombre) || '').trim() || BIZ_DEFAULT.nombre;
// Dirección / localidad / ciudad desde Ajustes, para los textos cortos de pantalla.
// MISMA regla que businessLocality() en src/services/businessConfig.js:
//   "Jr. Zepita #349 - Catacaos, Piura" → localidad "Catacaos, Piura", ciudad "Catacaos"
//   sin " - " ni coma / vacía → '' (la parte se omite; nunca se muestra la calle como ciudad)
const bizAddress  = (b = BIZ) => String((b && b.direccion) || '').trim();
const bizLocality = (b = BIZ) => {
  const dir = bizAddress(b);
  if (!dir) return '';
  const parts = dir.split(/\s+[-–—]\s+/);
  if (parts.length > 1) return parts[parts.length - 1].trim();
  const comma = dir.indexOf(',');
  return comma >= 0 ? dir.slice(comma + 1).trim() : '';
};
const bizCity = (b = BIZ) => bizLocality(b).split(',')[0].trim();
// "RUC: 1045…" / "DNI: …" — vacío si no hay documento cargado (el ticket omite la línea)
const bizDocLine = () => {
  const d = (BIZ.documento || '').trim();
  return d ? `${BIZ.tipoDocumento === 'DNI' ? 'DNI' : 'RUC'}: ${d}` : '';
};

/* ══════════════════════════════════════════════
   MÉTODOS DE PAGO — Tarjeta/Plin + Pago Mixto (cobro dividido)
   ══════════════════════════════════════════════
   Mismas reglas que el panel admin (src/utils/payments.js) — duplicadas
   aquí porque mesero.html es un bundle de Vite independiente que no puede
   importar de src/ (ver "DATOS DEL NEGOCIO" más arriba, mismo motivo).
   Mantener ambas copias en sync si se cambia algo acá.
   'mixto' se guarda en orders.payment_breakdown (jsonb) — ver
   migracion-pago-mixto.sql, que además valida la suma en el SERVIDOR con
   un trigger: aunque este código tuviera un bug, Postgres rechaza un
   desglose que no cuadre con el total. */
const PAYMENT_METHODS_M = [
  { key: 'efectivo', icon: '💵', label: 'Efectivo', color: '#2ecc71' },
  { key: 'tarjeta',  icon: '💳', label: 'Tarjeta',  color: '#3b9eff' },
  { key: 'yape',     icon: '📱', label: 'Yape',     color: '#742eff' },
  { key: 'plin',     icon: '📱', label: 'Plin',     color: '#0ea5e9' },
];
// El campo `icon` (emoji) de arriba sigue usándose en texto plano (toasts,
// reportes de turno, tickets impresos — una impresora térmica no entiende
// SVG). Este mapa es SOLO para los botones/tarjetas visuales (JSX).
// Rediseño v21: Efectivo, Yape y Plin usan sus imágenes reales (img/pagos/);
// Tarjeta sigue con el ícono de línea. Misma interfaz que un ícono de
// lucide-react (size, style; color/strokeWidth se ignoran en las imágenes)
// para que todos los lugares que ya lo usaban funcionen igual.
const payImgIcon = (src, alt, kind) => function PayImgIcon({ size = 16, style }) {
  return <img className={`pay-icon ${kind}`} src={src} alt={alt} width={size} height={size} style={style} draggable={false}/>;
};
const PAYMENT_ICON_SVG = {
  efectivo: payImgIcon('img/pagos/efectivo.png', '', 'mono'),
  tarjeta:  CreditCard,
  yape:     payImgIcon('img/pagos/yape.png', '', 'brand'),
  plin:     payImgIcon('img/pagos/plin.png', '', 'brand'),
};

/* Resumen de las ventas del turno por método de pago — TODOS los métodos.
   Antes las pantallas Turno/Estado solo mostraban Efectivo y Yape: lo cobrado
   con Tarjeta o Plin sí entraba al TOTAL pero no aparecía en ningún recuadro,
   así que el desglose nunca cuadraba con el total. Efectivo y Yape se muestran
   siempre; Tarjeta/Plin solo si hubo ventas con ellos; un método desconocido
   (dato antiguo) se agrupa en "Otros" para que nada quede fuera de la suma. */
function resumenMetodosTurno(ventas) {
  const list  = Array.isArray(ventas) ? ventas : [];
  const sum   = arr => Math.round(arr.reduce((s, v) => s + (Number(v.total) || 0), 0) * 100) / 100;
  const known = new Set(PAYMENT_METHODS_M.map(m => m.key));
  const res = PAYMENT_METHODS_M
    .map(m => { const vs = list.filter(v => v.metodo_pago === m.key); return { ...m, total: sum(vs), count: vs.length }; })
    .filter(m => m.count > 0 || m.key === 'efectivo' || m.key === 'yape');
  const otros = list.filter(v => !known.has(v.metodo_pago));
  if (otros.length) res.push({ key: 'otros', icon: '💰', label: 'Otros', color: '#94a3b8', total: sum(otros), count: otros.length });
  return res;
}

function buildPayStatusM(method) {
  if (method === 'mixto') return 'Pagado - Mixto';
  const found = PAYMENT_METHODS_M.find(m => m.key === method);
  return `Pagado - ${found ? found.label : 'Efectivo'}`;
}

function validateBreakdownM(legs, total) {
  const cents = v => Math.round((Number(v) || 0) * 100);
  const clean = (legs || []).filter(l => l && l.metodo && Number(l.monto) > 0);
  if (clean.length === 0) return { ok: false, message: 'Ingresa al menos un monto' };
  if (clean.length === 1) return { ok: false, message: 'Un pago dividido necesita al menos 2 métodos' };
  const usados = new Set(clean.map(l => l.metodo));
  if (usados.size !== clean.length) return { ok: false, message: 'No repitas el mismo método de pago' };
  const suma = clean.reduce((s, l) => s + cents(l.monto), 0);
  const totalCents = cents(total);
  if (suma !== totalCents) {
    return {
      ok: false,
      message: suma < totalCents
        ? `Falta S/ ${((totalCents - suma) / 100).toFixed(2)} para completar el total`
        : `Te pasaste por S/ ${((suma - totalCents) / 100).toFixed(2)} del total`,
    };
  }
  return { ok: true, message: '', legs: clean };
}

// opts.status (opcional): estado inicial del pedido. Por defecto 'pending'
// (comanda nueva para cocina). handlePayment usa 'ready' cuando tiene que
// registrar al cobrar un pedido cuyo guardado original nunca llegó a la base:
// así la cocina no lo recibe como una comanda nueva por preparar.
async function saveOrderToSupabase(mesa, items, waiter, zone, round1, pk = null, opts = {}) {
  const pkF   = pk ? packagingFields(pk.count, pk.unit) : {};
  const total = itemsTotal(items) + (pkF.packaging_total || 0);
  const baseItems = items.map(i => ({
    id: i.id, name: i.name, price: i.price,
    qty: i.qty, note: i.note || '', portionTag: i.portionTag,
    sentQty: i.qty, // primer envío: todo el carrito queda marcado como enviado a cocina
  }));
  const payload = {
    table_number:  mesa,
    zone:          zone,
    waiter_id:     waiter.id,
    waiter_name:   waiter.name,
    items: baseItems,
    status:  opts.status === 'ready' ? 'ready' : 'pending',
    total:   parseFloat(total.toFixed(2)),
    payment_method: null,
    // rounds = historial de envíos a cocina — el primero es la RONDA 1 / NUEVA COMANDA.
    rounds: [round1],
    created_at: opts.createdAt || new Date().toISOString(),
    ...pkF, // envases descartables (la base recalcula y valida los montos)
  };
  // ID generado en el teléfono (opcional): si la respuesta se pierde y se
  // vuelve a intentar con el MISMO id, la base lo rechaza como duplicado en
  // vez de crear un segundo pedido para la misma mesa.
  if (opts.id) payload.id = opts.id;
  let { data, error, status } = await _supabase.from('orders').insert(payload).select().single();
  if (error && isPackagingColumnError(error)) {
    // Migración de envases aún no aplicada — se guarda el pedido sin envases.
    const { packaging_count, packaging_unit, packaging_total, ...rest } = payload;
    ({ data, error, status } = await _supabase.from('orders').insert({ ...rest, total: parseFloat(itemsTotal(items).toFixed(2)) }).select().single());
  }
  if (error && /rounds/i.test(error.message || '')) {
    // Migración de la columna `rounds` aún no aplicada en Supabase —
    // reintenta sin esa columna para no romper el envío de pedidos.
    const { rounds, ...fallback } = payload;
    ({ data, error, status } = await _supabase.from('orders').insert(fallback).select().single());
  }
  // Ese mismo id ya estaba guardado (el intento anterior sí llegó): es el pedido.
  if (error && opts.id && error.code === '23505') {
    return opts.detailed ? { id: opts.id } : opts.id;
  }
  if (error) {
    console.warn('Supabase insert error:', error.message);
    if (opts.detailed) return isNetworkErr(error, status) ? { net: false } : { error: error.message || 'error' };
    return null;
  }
  const newId = data?.id || null;
  return opts.detailed ? (newId ? { id: newId } : { error: 'sin id' }) : newId;
}

/* ══════════════════════════════════════════════
   IMPRESIÓN POR RED (Wi-Fi / LAN) — migracion-mejoras-local.sql
   ══════════════════════════════════════════════
   El teléfono NO habla con la tiketera: encola un trabajo en la nube con la
   referencia al pedido real, y el agente del local (print-agent.js) lo
   imprime. Si no hay impresoras de red activas o el agente no da señal, se
   imprime por Bluetooth / navegador como siempre (nunca se pierde una
   comanda por esto). */
let _netPrintActive = false;
let _netPrintMissing = false; // la función no existe (migración pendiente): no volver a preguntar
async function refreshNetPrint() {
  if (_netPrintMissing) return (_netPrintActive = false);
  try {
    const { data, error } = await _supabase.rpc('impresion_red_activa');
    if (error && isMissingRpc(error)) _netPrintMissing = true;
    _netPrintActive = !error && data === true;
  } catch (_) { _netPrintActive = false; }
  return _netPrintActive;
}
async function enqueueNetPrint(orderId, tipo, roundN = null) {
  if (!orderId) return { ok: false, reason: 'SIN_PEDIDO' };
  try {
    const { data, error } = await _supabase.rpc('encolar_impresion', {
      p_order_id: orderId, p_tipo: tipo, p_round_n: roundN,
    });
    if (error) return { ok: false, reason: String(error.message || '') };
    return { ok: true, count: Number(data) || 0 };
  } catch (e) { return { ok: false, reason: e?.message || 'error' }; }
}
async function netPrintStatus(orderId, tipo, roundN = null) {
  try {
    const { data, error } = await _supabase.rpc('estado_impresion', {
      p_order_id: orderId, p_tipo: tipo, p_round_n: roundN,
    });
    return error ? null : data;
  } catch (_) { return null; }
}

function isPaidStatus(status) {
  return status && (status.startsWith('Pagado') || status === 'paid' || status === 'served' || status === 'archivado');
}

/* modifyOrderInSupabase — AMPLIACIÓN de un pedido ya enviado.
   `newRound` es SOLO la ronda nueva (número provisional — se recalcula
   abajo). El historial previo de rondas se lee de Supabase en este mismo
   momento (no del estado local del mesero, que puede estar desactualizado
   si la pestaña estuvo en segundo plano) y la ronda nueva se le agrega —
   así nunca se pisa un avance que cocina ya haya guardado (p.ej. una ronda
   que el cocinero ya marcó "Lista" mientras el mesero no tenía foco).
   El pedido puede ampliarse en CUALQUIER estado de cocina (pendiente, en
   preparación o incluso ya "Listo para servir") — solo se bloquea si ya
   fue PAGADO/cerrado. Devuelve {prevStatus, roundN} — roundN es el número
   real que quedó asignado a la ronda (por si el local estaba desactualizado). */
// ¿El error indica que la función RPC aún no existe (migración pendiente)?
// En ese caso se usa el método anterior — la app nunca se rompe por esto.
function isMissingRpc(error) {
  const msg = String((error && (error.message || error.details)) || '');
  return !!error && (error.code === 'PGRST202' || error.code === '42883' ||
    /could not find the function|function .* does not exist/i.test(msg));
}

/* Descuenta del Stock lo enviado en UNA ronda (migracion-descuento-stock.sql).
   La base de datos descuenta lo que quedó GUARDADO en esa ronda del pedido,
   una sola vez aunque se reintente, y de forma atómica (20 meseros vendiendo
   a la vez no se pisan). Nunca bloquea el envío a cocina: si falla o la
   migración aún no se ejecutó, el pedido sigue normal (como antes).
   Devuelve los nombres de productos que se agotaron con esta ronda. */
async function deductRoundStock(orderId, roundN) {
  if (!orderId || !roundN) return [];
  try {
    const { data, error } = await _supabase.rpc('deduct_order_round_stock', { p_order_id: orderId, p_round_n: roundN });
    if (error) {
      if (!isMissingRpc(error)) console.warn('[Stock] descuento de ronda falló:', error.message);
      return [];
    }
    const items = (data && Array.isArray(data.items)) ? data.items : [];
    return items.filter(i => i && Number(i.stock) === 0).map(i => i.name).filter(Boolean);
  } catch (e) {
    console.warn('[Stock] descuento de ronda falló:', e?.message);
    return [];
  }
}

/* ¿El admin anuló este pedido? Se consulta justo antes de cobrar o de enviar
   otra ronda (por si el teléfono no recibió el aviso en tiempo real, p. ej.
   estaba sin señal). Si la consulta falla, devuelve false y todo sigue como
   antes — nunca bloquea al mesero por un problema de red. */
async function fetchOrderAnulado(orderId) {
  if (!orderId) return false;
  try {
    const { data, error } = await _supabase.from('orders').select('status').eq('id', orderId).maybeSingle();
    if (error || !data) return false;
    return data.status === 'anulado';
  } catch (_) {
    return false;
  }
}

/* Estado actual de un pedido, para decidir antes de cobrar.
   { ok:true, status }       → el pedido existe
   { ok:true, missing:true } → el pedido ya no existe en la base
   { ok:false }              → no se pudo consultar (sin red): el cobro sigue
                               y updateOrderPayment informará si falla. */
async function fetchOrderStatusM(orderId) {
  if (!orderId) return { ok: true, missing: true };
  try {
    const { data, error } = await _supabase.from('orders').select('status').eq('id', orderId).maybeSingle();
    if (error) return { ok: false };
    if (!data) return { ok: true, missing: true };
    return { ok: true, status: data.status || '' };
  } catch (_) {
    return { ok: false };
  }
}

// ¿El pedido ya está COBRADO? ('served' = servido, aún sin cobrar → no cuenta)
function isOrderCharged(status) {
  return typeof status === 'string' && (status.startsWith('Pagado') || status === 'paid' || status === 'archivado');
}

/* Pedido ABIERTO de esta mesa, de este mesero, creado desde que se abrió la
   mesa. Cubre el caso en que el INSERT del pedido SÍ llegó a la base pero la
   respuesta se perdió (señal débil): así el cobro marca ESE pedido como pagado
   en lugar de crear uno duplicado. Devuelve el id, null si no hay ninguno,
   o undefined si no se pudo consultar (sin red: no hay que crear otro). */
async function findOpenOrderForTable(waiterId, mesa, openAtMs) {
  if (!waiterId || mesa == null) return null;
  try {
    const base  = Number(openAtMs) > 0 ? Number(openAtMs) : Date.now() - 12 * 3_600_000;
    const since = new Date(base - 5 * 60_000).toISOString(); // margen por reloj desfasado del teléfono
    const { data, error } = await _supabase
      .from('orders')
      .select('id')
      .eq('waiter_id', waiterId)
      .eq('table_number', mesa)
      .in('status', ['pending', 'preparing', 'ready', 'served'])
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) return undefined;
    if (!data || !data.length) return null;
    return data[0].id || null;
  } catch (_) {
    return undefined;
  }
}

async function modifyOrderInSupabase(orderId, items, newRound) {
  // Carrito COMPLETO acumulado (histórico + nuevo), todo marcado como enviado.
  const cleanItems = items.map(i => ({
    id: i.id, name: i.name, price: i.price,
    qty: i.qty, note: i.note || '', portionTag: i.portionTag,
    sentQty: i.qty,
  }));

  // Camino principal (migracion-rondas-atomicas.sql): la base de datos agrega
  // la ronda en UN solo paso con el pedido bloqueado — si cocina cambia otra
  // ronda en el mismo instante, ninguna de las dos se pierde.
  const { data: rpcData, error: rpcError } = await _supabase.rpc('append_order_round', {
    p_order_id: orderId,
    p_items:    cleanItems,
    p_round:    { ...newRound, n: undefined },
  });
  if (!rpcError && rpcData && rpcData.round) {
    return { prevStatus: rpcData.prev_status, round: rpcData.round };
  }
  if (rpcError && !isMissingRpc(rpcError)) {
    const m = String(rpcError.message || '');
    if (/ORDER_PAID/.test(m))      throw new Error('El pedido ya fue PAGADO/cerrado y no puede modificarse.');
    if (/ORDER_CANCELLED/.test(m)) throw new Error('El administrador ANULÓ este pedido. Vuelve a tomar el pedido desde una mesa libre.');
    if (/ORDER_NOT_FOUND/.test(m)) throw new Error('El pedido ya no existe en el sistema.');
    throw new Error('Error al modificar el pedido: ' + m);
  }

  // Respaldo: método anterior (solo si la migración aún no se ejecutó)
  return modifyOrderLegacy(orderId, items, newRound);
}

async function modifyOrderLegacy(orderId, items, newRound) {
  let { data: orderData, error: fetchError } = await _supabase
    .from('orders')
    .select('status, rounds')
    .eq('id', orderId)
    .single();
  if (fetchError && /rounds/i.test(fetchError.message || '')) {
    // Migración de la columna `rounds` aún no aplicada — reintenta sin ella.
    ({ data: orderData, error: fetchError } = await _supabase
      .from('orders').select('status').eq('id', orderId).single());
  }
  if (fetchError) throw new Error('Error al verificar el pedido: ' + fetchError.message);
  const currentStatus = orderData?.status;
  if (isPaidStatus(currentStatus)) {
    throw new Error('El pedido ya fue PAGADO/cerrado y no puede modificarse.');
  }
  // Base de verdad = rondas ya guardadas en Supabase (no el estado local del
  // mesero). Si la columna no existe aún (migración pendiente), se parte de [].
  const serverRounds = Array.isArray(orderData?.rounds) ? orderData.rounds : [];
  const round = { ...newRound, n: serverRounds.length + 1 };
  const allRounds = [...serverRounds, round];

  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  const payload = {
    // items = carrito COMPLETO acumulado (histórico + nuevo) — se conserva íntegro
    // para que AdminDashboard/Caja/pre-cuenta sigan viendo el total real de la mesa.
    items: items.map(i => ({
      id: i.id, name: i.name, price: i.price,
      qty: i.qty, note: i.note || '', portionTag: i.portionTag,
      sentQty: i.qty, // se marca todo como ya enviado a cocina tras esta ampliación
    })),
    total:       parseFloat(total.toFixed(2)),
    is_modified: true,
    rounds:      allRounds,
    // El estado agregado se recalcula desde las rondas — si la mesa amplía
    // un pedido que ya estaba "Listo", vuelve a 'pending' para que cocina
    // reciba la nueva ronda como pendiente de preparar.
    status:      aggregateRoundsStatus(allRounds),
    updated_at:  new Date().toISOString(),
  };
  let { error } = await _supabase.from('orders').update(payload).eq('id', orderId);
  if (error && /rounds/i.test(error.message || '')) {
    // Migración aún no aplicada — reintenta sin esa columna (degrada a mostrar
    // el pedido completo en cocina, pero no rompe el guardado de la ampliación).
    const { rounds, ...fallback } = payload;
    ({ error } = await _supabase.from('orders').update(fallback).eq('id', orderId));
  }
  if (error) throw new Error('Error al modificar el pedido: ' + error.message);
  return { prevStatus: currentStatus, round };
}

// paymentBreakdown (opcional): [{metodo, monto}, ...] de un cobro dividido —
// el trigger de la base (migracion-pago-mixto.sql) revalida la suma contra
// `total` y, si pasa, fuerza payment_method='mixto' por su cuenta.
// finalItems / finalTotal (opcionales): el carrito tal como se COBRÓ. Si el
// mesero quitó platos ya enviados a cocina, el pedido guardado aún tenía la
// cantidad vieja; al guardarlo aquí, el total del pedido coincide con lo
// cobrado (y con el desglose del pago mixto) y la base de datos devuelve
// los insumos de lo que se quitó (migracion-insumos-recetas.sql).
async function updateOrderPayment(orderId, paymentMethod, paymentBreakdown = null, finalItems = null, finalTotal = null, pk = null) {
  if (!orderId) return;
  const statusLabel = buildPayStatusM(paymentMethod);
  const payload = {
    status:             statusLabel,
    payment_method:     paymentMethod,
    payment_breakdown:  paymentBreakdown,
    paid_at:            new Date().toISOString(),
    updated_at:         new Date().toISOString(),
  };
  if (Array.isArray(finalItems) && finalItems.length && Number.isFinite(finalTotal) && finalTotal > 0) {
    payload.items = finalItems.map(i => ({
      id: i.id, name: i.name, price: i.price,
      qty: i.qty, note: i.note || '', portionTag: i.portionTag,
      sentQty: i.qty,
    }));
    payload.total = parseFloat(finalTotal.toFixed(2));
  }
  // Envases: se guardan si hay, o si había y se quitaron (la base recalcula
  // packaging_total y el total del pedido con el precio validado).
  if (pk && (clampPackagingCount(pk.count) > 0 || clampPackagingCount(pk.saved) > 0)) {
    payload.packaging_count = clampPackagingCount(pk.count);
    payload.packaging_unit  = normalizePackagingUnit(pk.unit);
  }
  let { error } = await _supabase
    .from('orders')
    .update(payload)
    .eq('id', orderId)
    .abortSignal(timeoutSignal(PAY_TIMEOUT_MS));
  if (error && isPackagingColumnError(error)) {
    const { packaging_count, packaging_unit, ...rest } = payload;
    ({ error } = await _supabase.from('orders').update(rest).eq('id', orderId));
  }
  if (error) console.warn('Supabase update error:', error.message);
  return error ? (error.message || 'error') : null;
}

/* Guarda los envases de un pedido ya enviado (cuando cambian entre rondas).
   Devuelve true si quedó guardado. La base recalcula el total. */
async function savePackaging(orderId, pk) {
  if (!orderId || !pk) return false;
  try {
    const { error } = await _supabase.from('orders').update({
      packaging_count: clampPackagingCount(pk.count),
      packaging_unit:  normalizePackagingUnit(pk.unit),
      updated_at:      new Date().toISOString(),
    }).eq('id', orderId);
    if (error) { if (!isPackagingColumnError(error)) console.warn('[Envases] no se guardaron:', error.message); return false; }
    return true;
  } catch (e) { console.warn('[Envases] no se guardaron:', e?.message); return false; }
}

async function saveVentaMesero(meseroId, meseroNombre, mesaNro, total, metodoPago, zona, items) {
  try {
    const { error } = await _supabase.from('ventas_meseros').insert({
      mesero_id:     meseroId,
      mesero_nombre: meseroNombre,
      mesa_nro:      mesaNro,
      total:         parseFloat(total.toFixed(2)),
      metodo_pago:   metodoPago,
      zona:          zona || 'General',
      fecha_hora:    new Date().toISOString(), // forzado explícito — no depender del default de DB
      items: items.map(i => ({ id: i.id, name: i.name, price: i.price, qty: i.qty })),
    });
    if (error) console.warn('saveVentaMesero DB error:', error.message);
  } catch(e) { console.warn('saveVentaMesero:', e.message); }
}

async function updateMesaEstado(numeroMesa, estado, extra = {}) {
  try {
    await _supabase
      .from('mesas')
      .update({ estado, ultima_actualizacion: new Date().toISOString(), ...extra })
      .eq('numero_mesa', numeroMesa);
  } catch(e) { console.warn('updateMesaEstado:', e.message); }
}

/* ══════════════════════════════════════════════
   COBROS SIN SEÑAL — cola local + cobro idempotente (migracion-cobro-offline.sql)
   ══════════════════════════════════════════════
   Si la señal falla EN PLENO COBRO (efectivo, Yape, Plin, tarjeta o pago
   dividido), el cobro ya no se pierde ni obliga al mesero a "volver a
   cobrar": se guarda en el teléfono (localStorage, sobrevive a recargas y
   a cerrar la app) y se envía solo cuando vuelve la conexión.

   Cada cobro lleva un ID único generado aquí. La función de la base
   registrar_cobro_mesero() lo procesa en UNA transacción (pedido pagado +
   venta del mesero + mesa libre) y, si recibe el mismo ID otra vez, no lo
   duplica. Por eso es seguro reintentar cuantas veces haga falta, aunque
   el primer intento sí hubiera llegado y solo se perdiera la respuesta. */
const COBROS_KEY      = 'mafc_cobros_pendientes_v1';
const PAY_TIMEOUT_MS  = 15000; // espera máxima por respuesta en el cobro (señal débil)

function newUUID() {
  try { if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID(); } catch (_) {}
  // Respaldo RFC 4122 v4 (navegadores antiguos / contexto no seguro)
  const b = new Uint8Array(16);
  try { crypto.getRandomValues(b); } catch (_) { for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256); }
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}

function timeoutSignal(ms) {
  try { if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms); } catch (_) {}
  if (typeof AbortController === 'undefined') return undefined;
  const c = new AbortController();
  setTimeout(() => { try { c.abort(); } catch (_) {} }, ms);
  return c.signal;
}

/* ¿El error es de CONEXIÓN (sin señal, tiempo agotado, servidor caído)?
   Esos se reintentan. Un rechazo real de la base (dato inválido, pedido
   anulado…) NO es de conexión: reintentarlo daría el mismo error. */
function isNetworkErr(error, status) {
  if (!error) return false;
  if (status === 0) return true;
  if (typeof status === 'number' && status >= 500 && !error.code) return true;
  if (error.code) return false;
  const msg = `${error.name || ''} ${error.message || ''}`;
  return /AbortError|TimeoutError|FetchError|Failed to fetch|NetworkError|Load failed|network|timed? ?out/i.test(msg);
}

function loadCobrosPendientes() {
  try {
    const raw = localStorage.getItem(COBROS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(c => c && c.id && c.waiterId) : [];
  } catch (_) { return []; }
}
function saveCobrosPendientes(list) {
  try { localStorage.setItem(COBROS_KEY, JSON.stringify(list || [])); return true; }
  catch (e) { console.warn('[Cobros] no se pudo guardar la cola local:', e?.message); return false; }
}
function upsertCobroPendiente(cobro) {
  const list = loadCobrosPendientes().filter(c => c.id !== cobro.id);
  list.push(cobro);
  return saveCobrosPendientes(list);
}
function patchCobroPendiente(id, patch) {
  saveCobrosPendientes(loadCobrosPendientes().map(c => c.id === id ? { ...c, ...patch } : c));
}
function removeCobroPendiente(id) {
  saveCobrosPendientes(loadCobrosPendientes().filter(c => c.id !== id));
}
/* ¿Hay un cobro guardado sin señal para ESTA mesa/pedido? Evita cobrar dos
   veces la misma cuenta y que la recarga de mesas "reabra" una mesa ya
   cobrada mientras su cobro espera señal. Con orderId se compara el pedido;
   sin él (pedido aún sin id), la misma mesa abierta a la misma hora. */
function mesaConCobroPendiente(mesa) {
  return loadCobrosPendientes().some(c => c.mesa === mesa);
}
function cobroPendienteDeMesa(mesa, orderId, openAt) {
  return loadCobrosPendientes().find(c => {
    if (c.mesa !== mesa) return false;
    if (orderId && (c.orderId === orderId || c.candidateOrderId === orderId)) return true;
    if (openAt && c.openAt === openAt) return true;
    return false;
  }) || null;
}

/* Traduce el error de la base a un mensaje para el mesero. */
function cobroErrorMsg(error) {
  const m = String(error?.message || error || '');
  if (/ORDER_CANCELLED/.test(m))   return 'el administrador ANULÓ este pedido';
  if (/ORDER_NOT_FOUND/.test(m))   return 'el pedido ya no existe en el sistema';
  if (/DESGLOSE_INVALIDO|desglose de pago/i.test(m)) return 'el desglose del pago dividido no coincide con el total';
  if (/TOTAL_INVALIDO/.test(m))    return 'el total del cobro no es válido';
  if (/METODO_INVALIDO/.test(m))   return 'método de pago no válido';
  return m || 'error desconocido';
}

/* Envía UN cobro a la base. Devuelve:
   { ok:true, resultado:'ok'|'ya_cobrado', repetido }
   { ok:false, network:true }            → sin señal: reintentar luego
   { ok:false, missing:true }            → falta la migración: usar método anterior
   { ok:false, error:'mensaje' }         → rechazo real de la base */
async function registrarCobroRPC(c, liberarMesa = true) {
  try {
    const { data, error, status } = await _supabase.rpc('registrar_cobro_mesero', {
      p_cobro_id:        c.id,
      p_order_id:        c.orderId,
      p_waiter_id:       String(c.waiterId),
      p_waiter_name:     c.waiterName || '',
      p_mesa:            c.mesa,
      p_zona:            c.zona || 'General',
      p_metodo:          c.method,
      p_breakdown:       c.method === 'mixto' ? c.legs : null,
      p_items:           c.items,
      p_total:           c.total,
      p_packaging_count: c.pk ? c.pk.count : null,
      p_packaging_unit:  c.pk ? c.pk.unit  : null,
      p_paid_at:         c.paidAt,
      p_liberar_mesa:    !!liberarMesa,
    }).abortSignal(timeoutSignal(PAY_TIMEOUT_MS));
    if (error) {
      if (isMissingRpc(error))           return { ok: false, missing: true };
      if (isNetworkErr(error, status))   return { ok: false, network: true };
      return { ok: false, error: cobroErrorMsg(error), raw: String(error.message || '') };
    }
    return { ok: true, resultado: data?.resultado || 'ok', repetido: !!data?.repetido };
  } catch (e) {
    return { ok: false, network: true };
  }
}

/* Reenvío de un cobro guardado cuando la base aún NO tiene
   registrar_cobro_mesero() (migración pendiente): pasos separados, como antes. */
async function reenviarCobroLegacy(c, liberar) {
  const st = await fetchOrderStatusNet(c.orderId);
  if (st.net === false) return { ok: false, network: true };
  if (!st.exists) return { ok: false, error: 'el pedido ya no existe en el sistema' };
  if (/^(anulad|cancel)/i.test(st.status || '')) return { ok: false, error: cobroErrorMsg('ORDER_CANCELLED') };
  if (isOrderCharged(st.status)) return { ok: true, resultado: 'ya_cobrado' };
  const err = await updateOrderPayment(c.orderId, c.method, c.method === 'mixto' ? c.legs : null, c.items, c.total, c.pk)
    .catch(e => e?.message || 'error');
  if (err) {
    return /fetch|network|abort|load failed|timeout/i.test(String(err))
      ? { ok: false, network: true }
      : { ok: false, error: cobroErrorMsg(err) };
  }
  if (liberar) await updateMesaEstado(c.mesa, 'libre', { mesero_nombre: null, mesero_color: null });
  const legs = c.method === 'mixto' ? (c.legs || []) : [{ metodo: c.method, monto: c.total }];
  await Promise.all(legs.map(l =>
    saveVentaMesero(c.waiterId, c.waiterName, c.mesa, Number(l.monto), l.metodo, c.zona, c.items).catch(() => {})));
  return { ok: true, resultado: 'ok' };
}

/* Estado de un pedido con detección de "sin señal".
   { net:false } sin conexión · { exists:false } · { exists:true, status } */
async function fetchOrderStatusNet(orderId) {
  if (!orderId) return { exists: false };
  try {
    const { data, error, status } = await _supabase.from('orders').select('status')
      .eq('id', orderId).maybeSingle().abortSignal(timeoutSignal(PAY_TIMEOUT_MS));
    if (error) return isNetworkErr(error, status) ? { net: false } : { net: false, error: true };
    if (!data) return { exists: false };
    return { exists: true, status: data.status || '' };
  } catch (_) { return { net: false }; }
}

/* Resuelve el pedido de un cobro guardado sin señal (al reenviarlo):
   1) el id conocido · 2) el id que el teléfono intentó crear · 3) el pedido
   abierto de esa mesa/mesero en la ventana de tiempo del cobro · 4) si nunca
   llegó a la base, lo crea con el id ya reservado (si el guardado original
   llegara tarde, choca con ese mismo id y no se duplica).
   Devuelve { orderId } | { net:false } | { error } */
async function resolverPedidoCobro(c) {
  for (const id of [c.orderId, c.candidateOrderId]) {
    if (!id) continue;
    const st = await fetchOrderStatusNet(id);
    if (st.net === false) return { net: false };
    if (st.exists) return { orderId: id };
  }
  // Pedido abierto de la mesa, entre la apertura y el momento del cobro
  try {
    const base  = Number(c.openAt) > 0 ? Number(c.openAt) : (Date.parse(c.paidAt) || Date.now()) - 12 * 3_600_000;
    const since = new Date(base - 5 * 60_000).toISOString();
    const until = new Date((Date.parse(c.paidAt) || Date.now()) + 2 * 60_000).toISOString();
    const { data, error, status } = await _supabase.from('orders').select('id')
      .eq('waiter_id', c.waiterId).eq('table_number', c.mesa)
      .in('status', ['pending', 'preparing', 'ready', 'served'])
      .gte('created_at', since).lte('created_at', until)
      .order('created_at', { ascending: false }).limit(1)
      .abortSignal(timeoutSignal(PAY_TIMEOUT_MS));
    if (error) return isNetworkErr(error, status) ? { net: false } : { error: error.message || 'error' };
    if (data && data.length && data[0].id) return { orderId: data[0].id };
  } catch (_) { return { net: false }; }
  // Nunca llegó: se crea ya servido (cocina no lo recibe como comanda nueva)
  const id = c.candidateOrderId || newUUID();
  const nowISO = c.paidAt || new Date().toISOString();
  const round = { n: 1, items: c.roundItems || [], status: 'listo', sentAt: nowISO, startedAt: nowISO, readyAt: nowISO };
  const r = await saveOrderToSupabase(c.mesa, c.items, { id: c.waiterId, name: c.waiterName }, c.zona, round,
    c.pk, { status: 'ready', id, createdAt: c.openAt ? new Date(Number(c.openAt)).toISOString() : undefined, detailed: true })
    .catch(() => ({ net: false }));
  if (r && r.id) return { orderId: r.id, created: true };
  if (r && r.net === false) return { net: false };
  return { error: (r && r.error) || 'no se pudo crear el pedido' };
}

/* ══════════════════════════════════════════════
   SEGURIDAD — PIN individual por mesero + bitácora
   ══════════════════════════════════════════════
   Antes, TODOS los meseros compartían el mismo PIN "1414" (hardcodeado
   en el código fuente) tanto para iniciar turno como para cerrarlo — sin
   validación en servidor y sin registro de quién entró/salió y cuándo.

   Ahora el PIN se valida contra Postgres vía la función RPC
   verify_mesero_pin() (definida en migracion-seguridad-pines-sesiones.sql):
   el cliente nunca ve el hash guardado, solo recibe true/false.

   IMPORTANTE — degradación segura: si la migración aún no se corrió (la
   función RPC no existe todavía en Supabase), verifyMeseroPinOrFallback
   nunca bloquea el acceso — cae de vuelta al PIN compartido histórico
   para que ningún mesero se quede afuera por una migración pendiente. */
/* Inicio de sesión del mesero: valida el PIN EN EL SERVIDOR y ata este
   equipo al mesero (sesión de dispositivo). Si el proyecto aún no tiene la
   migración o no activó "anonymous sign-ins", usa el método anterior.
   Devuelve true / false / null (null = no se pudo verificar; ver pinErrorMessage). */
let _deviceSessionMode = false; // true = este equipo opera con sesión de dispositivo
let _avisoEstrictoMostrado = false;
async function loginMeseroConSesion(waiterId, pin) {
  const r = await openWaiterSession(_supabase, waiterId, pin);
  if (r.status === 'ok')  { _deviceSessionMode = true; return true; }
  if (r.status === 'bad') return false;
  if (r.status === 'blocked' || r.status === 'error') { _lastPinErrorMsg = r.message || ''; return null; }
  _deviceSessionMode = false;
  const okLegacy = await verifyMeseroPinOrFallback(waiterId, pin); // 'legacy'
  // Modo estricto (fase B) activo pero este equipo no pudo crear su sesión
  // (p.ej. "Allow anonymous sign-ins" apagado): con el método anterior la base
  // rechazaría TODO pedido y cobro. Se avisa aquí en vez de dejar entrar.
  if (okLegacy === true && await anonBloqueadoPorModoEstricto()) {
    _lastPinErrorMsg = MSG_MODO_ESTRICTO_SIN_SESION;
    return null;
  }
  return okLegacy;
}

const MSG_MODO_ESTRICTO_SIN_SESION =
  'Este equipo no pudo abrir su sesión segura y el sistema está en modo estricto: ' +
  'no se podrían guardar pedidos. El administrador debe activar "Allow anonymous sign-ins" ' +
  'en Supabase (Authentication → Sign In / Providers).';

// true SOLO si el servidor confirma que la clave pública ya no puede operar
// (modo estricto). Ante error o sin conexión devuelve false: nunca bloquea
// por una duda.
async function anonBloqueadoPorModoEstricto() {
  try {
    const { data, error } = await _supabase.rpc('_puede_operar');
    return !error && data === false;
  } catch (_) { return false; }
}

async function verifyMeseroPinOrFallback(waiterId, pin) {
  try {
    // Paso 1 — ¿este mesero YA tiene un PIN individual asignado? Permite un
    // rollout incremental: mientras un mesero no tenga PIN propio, sigue
    // aceptando el PIN compartido histórico SOLO para él — nadie se queda
    // afuera por una migración parcialmente aplicada.
    const { data: configured, error: cfgError } = await _supabase.rpc('mesero_pin_configured', { p_waiter_id: waiterId });
    if (cfgError) throw cfgError;
    if (!configured) return pin === '1414';

    // Paso 2 — tiene PIN propio: se valida SOLO contra ese PIN (el
    // compartido "1414" deja de funcionar para este mesero).
    const { data, error } = await _supabase.rpc('verify_mesero_pin', { p_waiter_id: waiterId, p_pin: pin });
    if (error) throw error;
    return !!data;
  } catch(e) {
    // SOLO si la migración no está aplicada (las funciones RPC no existen)
    // se usa el PIN compartido de respaldo. Ante cualquier otro error (red
    // caída, timeout…) se RECHAZA: antes, un corte de red dejaba entrar con
    // "1414" incluso a un mesero que ya tenía su PIN propio.
    if (isMissingRpc(e)) {
      console.warn('[PIN] Funciones de PIN no instaladas — usando PIN compartido de respaldo.');
      return pin === '1414';
    }
    _setPinError(e);
    console.warn('[PIN] No se pudo verificar el PIN:', e?.message);
    return null; // null = no se pudo verificar (falsy: nunca deja pasar)
  }
}

/* Mensaje para el mesero cuando verifyMeseroPinOrFallback devuelve null:
   bloqueo temporal por demasiados intentos (migracion-seguridad-auditoria.sql)
   o falta de conexión. */
let _lastPinErrorMsg = '';
function pinErrorMessage() {
  return _lastPinErrorMsg || 'Sin conexión — no se pudo verificar el PIN. Intenta de nuevo.';
}
function _setPinError(e) {
  _lastPinErrorMsg = /PIN_BLOQUEADO/.test(String(e?.message || ''))
    ? 'Demasiados intentos fallidos. Espera 5 minutos o pide al administrador que restablezca tu PIN.'
    : '';
}

// Registra el inicio de turno en la bitácora — no bloquea el login si falla
// (la tabla puede no existir aún si la migración no se corrió).
async function logMeseroSesionInicio(waiter) {
  try {
    const { error } = await _supabase.from('mesero_sesiones').insert({
      waiter_id:   waiter.id,
      waiter_name: waiter.name,
      device:      (navigator.userAgent || '').slice(0, 180),
    });
    if (error) throw error;
  } catch(e) { console.warn('[bitácora] No se pudo registrar inicio de turno:', e.message); }
}

// Cierra cualquier sesión abierta de este mesero (logout_at null) al
// cerrar turno — de forma best-effort, nunca bloquea el cierre.
async function logMeseroSesionFin(waiterId) {
  try {
    const { error } = await _supabase.from('mesero_sesiones')
      .update({ logout_at: new Date().toISOString() })
      .eq('waiter_id', waiterId)
      .is('logout_at', null);
    if (error) throw error;
  } catch(e) { console.warn('[bitácora] No se pudo registrar cierre de turno:', e.message); }
}

/* ══════════════════════════════════════════════
   KITCHEN ALERTS — audio y voz para el mesero
══════════════════════════════════════════════ */
function playKitchenBell() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    // 3 campanadas consecutivas con fundamental + 2 armónicos cada una
    [0, 0.65, 1.30].forEach(ringStart => {
      [[880, 0.55, 1.8], [1108, 0.32, 1.4], [1320, 0.18, 1.0]].forEach(([freq, g, dur]) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.type = 'sine'; osc.frequency.value = freq;
        const t = ctx.currentTime + ringStart;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(g, t + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.start(t); osc.stop(t + dur);
      });
    });
  } catch(e) { console.warn('kitchenBell:', e.message); }
  // Vibración de hardware — funciona aunque el teléfono esté en silencio.
  // Patrón fuerte a propósito: la alerta de "pedido listo" no debe pasar
  // desapercibida en un salón ruidoso.
  try { if ('vibrate' in navigator) navigator.vibrate([500, 200, 500, 200, 800]); } catch(_) {}
}

function speakKitchenReady(mesa, waiterName) {
  try {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const nombre = waiterName ? `${waiterName}, ` : '';
    const utt = new SpeechSynthesisUtterance(
      `${nombre}el pedido de la mesa ${mesa} ya está listo, puedes venir a recoger.`
    );
    utt.lang = 'es-ES'; utt.rate = 0.82; utt.volume = 1; utt.pitch = 1;
    window.speechSynthesis.speak(utt);
  } catch(e) {}
}

/* ── Desbloqueo de audio/voz ──────────────────────────────────────────────
   Chrome y Safari suspenden un AudioContext nuevo (y a veces silencian la
   PRIMERA llamada a speechSynthesis.speak()) si no ocurren dentro de un
   gesto real del usuario (tap/click). La alerta de "pedido listo" llega
   minutos después disparada por Supabase Realtime — NO es un gesto — así
   que sin este desbloqueo previo, la primera campanada/voz de la sesión
   podría no sonar en algunos navegadores. Se llama UNA vez, en el mismo
   gesto de login donde ya se pide permiso de notificaciones. No reproduce
   nada audible: solo "despierta" el motor de audio/voz del origen para que
   las alertas reales, que llegan después, sí suenen. Si algo de esto no
   está disponible o falla, no rompe nada — el login sigue igual. */
function unlockAudioAndVoice() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    setTimeout(() => { try { ctx.close(); } catch(_) {} }, 200);
  } catch(_) {}
  try {
    if (window.speechSynthesis) {
      const warm = new SpeechSynthesisUtterance(' ');
      warm.volume = 0; // inaudible — solo habilita el motor de voz para después
      window.speechSynthesis.speak(warm);
    }
  } catch(_) {}
}

function speakTakeawayReady(customerName) {
  try {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const nombre = customerName ? customerName : 'cliente';
    const utt = new SpeechSynthesisUtterance(
      `Atención. El pedido para llevar de ${nombre} ya está listo. Favor de recoger y entregar.`
    );
    utt.lang = 'es-ES'; utt.rate = 0.82; utt.volume = 1; utt.pitch = 1;
    window.speechSynthesis.speak(utt);
  } catch(e) {}
}

function speakExternalReady(customerName, zone) {
  try {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const nombre = customerName || 'cliente';
    const tipo   = zone === 'Delivery' ? 'delivery' : 'recojo en local';
    const utt    = new SpeechSynthesisUtterance(
      `Atención. El pedido de ${tipo} para ${nombre} ya está listo para entregar.`
    );
    utt.lang = 'es-ES'; utt.rate = 0.82; utt.volume = 1; utt.pitch = 1;
    window.speechSynthesis.speak(utt);
  } catch(e) {}
}

/* ══════════════════════════════════════════════
   MESEROS — perfiles del login (se crean en AdminDashboard → Ajustes)
   ══════════════════════════════════════════════
   Antes era una constante de 4 perfiles. Ahora WAITERS es la lista viva de
   la tabla `meseros` (el admin crea/edita/desactiva perfiles en Ajustes y
   llegan aquí por Realtime). Arranca con los MISMOS 4 de siempre (y con la
   copia local que guarde el dispositivo), así que si la tabla no existe o
   Supabase no responde, el login funciona exactamente como antes.
   El login solo muestra los activos; los inactivos se conservan en la lista
   porque sus mesas/ventas anteriores siguen resolviendo su color y nombre. */
const WAITERS_LS_KEY = 'antojitos_meseros_v1';
const WAITERS_DEFAULT = [
  { id:'w1', name:'Carlos', color:'#f5a623', initial:'C', active:true },
  { id:'w2', name:'María',  color:'#e63946', initial:'M', active:true },
  { id:'w3', name:'Pedro',  color:'#3b9eff', initial:'P', active:true },
  { id:'w4', name:'Carmen', color:'#2ecc71', initial:'K', active:true },
];
// #RRGGBB → fondo translúcido del avatar (mismos valores que tenían los 4 originales)
const waiterBg = c => {
  const m = /^#([0-9a-f]{6})$/i.exec(String(c || ''));
  if (!m) return 'rgba(245,166,35,0.15)';
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.15)`;
};
const normWaiter = r => {
  const name  = String(r.name || '').trim();
  const color = /^#[0-9a-f]{6}$/i.test(r.color || '') ? r.color : '#f5a623';
  return {
    id: String(r.id), name, color, bg: waiterBg(color),
    initial: String(r.initial || name.charAt(0) || '?').toUpperCase().slice(0, 1),
    active: r.active !== false,
  };
};
let WAITERS = (() => {
  try {
    const c = JSON.parse(localStorage.getItem(WAITERS_LS_KEY) || 'null');
    if (Array.isArray(c) && c.length) {
      const list = c.filter(x => x && x.id && String(x.name || '').trim()).map(normWaiter);
      if (list.length) return list;
    }
  } catch (_) {}
  return WAITERS_DEFAULT.map(normWaiter);
})();
let _waitersVersion = 0;
const _waitersListeners = new Set();
// Filas de la tabla `meseros` (o el respaldo local) → WAITERS. Si no hay filas
// válidas NO se toca nada (nunca dejar el login vacío por una lectura fallida).
function applyWaiterRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return;
  const list = rows.filter(r => r && r.id && String(r.name || '').trim()).map(normWaiter);
  if (!list.length || JSON.stringify(list) === JSON.stringify(WAITERS)) return;
  WAITERS = list;
  try { localStorage.setItem(WAITERS_LS_KEY, JSON.stringify(list)); } catch (_) {}
  _waitersVersion += 1;
  _waitersListeners.forEach(fn => { try { fn(_waitersVersion); } catch (_) {} });
}
// Re-renderiza App cuando cambian los perfiles (los componentes leen WAITERS al renderizar)
function useWaitersVersion() {
  const [v, setV] = useState(_waitersVersion);
  useEffect(() => {
    _waitersListeners.add(setV);
    setV(_waitersVersion);
    return () => { _waitersListeners.delete(setV); };
  }, []);
  return v;
}

/* ══════════════════════════════════════════════
   MENÚ FIJO — vacío a propósito
   ══════════════════════════════════════════════
   Los 17 platos originales (Brasas/Fast Food/Bebidas) se retiraron a
   pedido — sus fotos en img/ ya no existen en el repo (se borraron en
   el commit "Restaurante Mejoras", 9f6b5b2) y se decidió no reemplazar
   estas fichas fijas por unas sin foto.
   El menú real ahora vive 100% en el catálogo dinámico (tabla
   `menu_items`, administrado desde AdminDashboard → Stock → "Agregar
   plato", con imagen subida a Supabase Storage) — `customItems` más
   abajo. MenuScreen ya combina MENU (ahora vacío) con `customItems`
   sin ningún cambio adicional: basta con agregar platos nuevos desde
   el panel admin para que aparezcan aquí en tiempo real.
   Si en el futuro se quiere volver a un catálogo fijo con fotos,
   agregar objetos aquí con el mismo shape que antes (id, cat, img,
   name, price, portionTag, portionDesc, equivalence, portionDetails). */
const MENU = [];
// CATS ya no es una constante fija: MenuScreen la recalcula incluyendo las
// categorías nuevas que el admin haya creado (ver useMemo en MenuScreen).

/* ══════════════════════════════════════════════
   MESAS Y ZONAS — las define el admin en Ajustes
   ══════════════════════════════════════════════
   Las 30 mesas originales arrancan repartidas por rango (1-12 Salón Principal,
   13-22 Terraza, 23-30 Privados). La tabla `mesas` manda: puede agregar mesas,
   cambiar el nombre de su `zona` o quitarlas (`activa` = false), y llega por
   Realtime. TABLE_LAYOUT es la
   lista de mesas vigente y ZONES la agrupación por zona; arrancan con las 30
   de siempre (o con la copia local del dispositivo), así que sin la migración
   o sin conexión el mapa es idéntico al de antes. La regla de zona por
   defecto es la misma de src/data/zones.js (defaultZoneOf). */
const LAYOUT_LS_KEY = 'antojitos_mesas_layout_v1';
const REMOVED_LS_KEY = 'antojitos_mesas_quitadas_v1'; // números quitados en Ajustes
const defaultZoneOf = n => n <= 12 ? 'Salón Principal' : n <= 22 ? 'Terraza' : n <= 30 ? 'Privados' : 'Salón Principal';
const DEFAULT_LAYOUT = Array.from({length:30}, (_,i) => ({ n:i+1, zona:defaultZoneOf(i+1) }));
const buildZones = layout => {
  const by = new Map();
  layout.forEach(({n, zona}) => { if (!by.has(zona)) by.set(zona, []); by.get(zona).push(n); });
  // Por su mesa más baja: una zona no cambia de lugar al renombrarla (= zones.js)
  return [...by].map(([name, nums]) => ({ name, tables: nums.sort((a,b) => a-b) }))
    .sort((a,b) => a.tables[0] - b.tables[0]);
};
// Las 30 mesas base forman parte del mapa aunque no existan como fila en la tabla
// `mesas` (el esquema base solo siembra 1-15; el resto vivía solo en el código). Las
// mesas extra (31+) llegan de la base. Solo se omiten las que el admin quitó. Misma regla que el panel admin (mergeTables).
const withBaseTables = (extra, removed) => {
  const byN = new Map(DEFAULT_LAYOUT.map(x => [x.n, x]));
  (extra || []).forEach(x => { if (x && Number.isInteger(x.n) && x.n > 0 && typeof x.zona === 'string') byN.set(x.n, x); });
  (removed || []).forEach(n => byN.delete(n));
  return [...byN.values()].sort((a,b) => a.n - b.n);
};
let TABLE_LAYOUT = (() => {
  try {
    const c = JSON.parse(localStorage.getItem(LAYOUT_LS_KEY) || 'null');
    if (Array.isArray(c) && c.length) {
      const q = JSON.parse(localStorage.getItem(REMOVED_LS_KEY) || '[]');
      return withBaseTables(c, Array.isArray(q) ? q : []);
    }
  } catch (_) {}
  return DEFAULT_LAYOUT;
})();
let ZONES = buildZones(TABLE_LAYOUT);
let _layoutVersion = 0;
const _layoutListeners = new Set();
// Filas de `mesas` ({numero_mesa, zona}) → distribución vigente = las 30 base + las
// filas de la base (mesas agregadas desde Ajustes, o la zona guardada de una base).
// Una base con solo 15 filas ya NO recorta el mapa a 15. Si no llega ninguna fila
// válida no se toca nada (una lectura vacía nunca debe vaciar el mapa).
function applyMesasRows(rows) {
  if (!Array.isArray(rows)) return;
  const removed = rows.filter(r => r.activa === false).map(r => r.numero_mesa);
  const fromDb = rows
    .filter(r => r.activa !== false)
    .map(r => ({ n: r.numero_mesa, zona: String(r.zona || '').trim() || defaultZoneOf(r.numero_mesa) }))
    .filter(x => Number.isInteger(x.n) && x.n > 0);
  if (!fromDb.length) return;
  const layout = withBaseTables(fromDb, removed);
  try { localStorage.setItem(REMOVED_LS_KEY, JSON.stringify(removed)); } catch (_) {}
  if (JSON.stringify(layout) === JSON.stringify(TABLE_LAYOUT)) return;
  TABLE_LAYOUT = layout;
  ZONES = buildZones(layout);
  try { localStorage.setItem(LAYOUT_LS_KEY, JSON.stringify(layout)); } catch (_) {}
  _layoutVersion += 1;
  _layoutListeners.forEach(fn => { try { fn(_layoutVersion); } catch (_) {} });
}
// Re-renderiza App cuando cambia la distribución de mesas
function useMesasLayoutVersion() {
  const [v, setV] = useState(_layoutVersion);
  useEffect(() => {
    _layoutListeners.add(setV);
    setV(_layoutVersion);
    return () => { _layoutListeners.delete(setV); };
  }, []);
  return v;
}

const mkTable = n => ({
  id: n, occupied: false, items: [], waiterId: null,
  waiterName: null, waiterColor: null, openAt: null, supabaseOrderId: null, candidateOrderId: null,
  rounds: [], // historial de rondas enviadas a cocina — [{n,status,items,sentAt,readyAt}]
  unidaA: null, // número de la mesa PRINCIPAL si esta mesa está unida a otra (familias grandes)
  // Envases descartables (utils/packaging.js): cantidad, precio por envase
  // congelado al agregar el primero, y cantidad ya guardada en el pedido.
  pkCount: 0, pkUnit: null, pkSaved: 0,
});
const mkTables = () => TABLE_LAYOUT.map(x => mkTable(x.n));

/* ── Rondas: helpers compartidos ─────────────────────────────────
   Cada ronda = {n, items:[...], status:'pendiente'|'en_cocina'|'listo', sentAt, startedAt, readyAt}.
   El estado agregado del pedido (columna `status` en Supabase, la que ya
   consume todo el sistema — urgencias, badges, isPaid, AdminDashboard)
   se deriva SIEMPRE de las rondas: así una mesa puede seguir sumando
   rondas nuevas aunque las anteriores ya estén "Listas". */
const aggregateRoundsStatus = rounds => {
  if (!Array.isArray(rounds) || !rounds.length) return 'pending';
  if (rounds.some(r => r.status === 'pendiente')) return 'pending';
  if (rounds.some(r => r.status === 'en_cocina')) return 'preparing';
  return 'ready'; // todas las rondas están 'listo'
};

/* ══════════════════════════════════════════════
   UTILS
══════════════════════════════════════════════ */
const fmt     = n => `S/ ${(+n||0).toFixed(2)}`;
const fmtS    = n => `S/${(+n||0).toFixed(2)}`;
const nowT    = () => {
  const d = new Date(), h = d.getHours(), m = String(d.getMinutes()).padStart(2,'0');
  return `${(h%12)||12}:${m} ${h<12?'AM':'PM'}`;
};
const elapsed = d => { if(!d) return ''; const m = Math.floor((Date.now()-d)/60000); if(m<1) return '<1m'; if(m<60) return `${m}m`; return `${Math.floor(m/60)}h ${m%60}m`; };

/* Convierte texto a ASCII puro para impresoras térmicas básicas:
   elimina tildes/diacríticos y caracteres Unicode (fracciones ¼½⅛ etc.) */
const toThermal = s => String(s||'')
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')    // quita diacríticos combinados (tildes, ñ → n, etc.)
  .replace(/[^\x00-\x7F]/g, '')        // elimina cualquier no-ASCII restante (¼ ½ ⅛ …)
  .trim();

/* COMANDA WEB PRINT — fallback cuando no hay impresora física disponible.
   Usa UTF-8 completo (tildes y fracciones se renderizan bien en HTML). */
const printComandaWeb = (mesa, items, waiter, zone, isModification = false, roundN = null, stationLabel = null, packagingCount = 0) => {
  const esc = s => String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const up  = s => String(s||'').toUpperCase();
  const now = new Date();
  const h   = now.getHours(), mm = String(now.getMinutes()).padStart(2,'0');
  const timeStr = `${(h%12)||12}:${mm} ${h<12?'AM':'PM'}`;

  const itemsCopy = items.slice(); // captura inmutable antes de cualquier re-render
  const rows = itemsCopy.map(it => {
    const tag = it.portionTag
      ? `<span class="portion-tag">${esc(it.portionTag)}</span>`
      : '';
    return `<div class="item-row">
      <div class="item-line">
        <span class="qty-badge">${it.qty||1}&times;</span>
        ${tag}
        <span class="name">${esc(up(it.name||'?'))}</span>
      </div>
      ${it.note ? `<div class="nota">&#9733; NOTA: ${esc(up(it.note))}</div>` : ''}
    </div>`;
  }).join('');

  const totalItems = itemsCopy.reduce((s,i)=>s+(i.qty||1),0);

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Comanda</title>
  <style>
    @page { size: 80mm auto; margin: 3mm 2mm; }
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:'Courier New',Courier,monospace; font-size:14px; width:76mm; color:#000; background:#fff; }
    .hdr { text-align:center; padding:6px 4px 4px; font-size:14px; font-weight:900; letter-spacing:1px; border-bottom:2px solid #000; }
    .hdr-title { font-size:17px; font-weight:900; display:block; }
    .meta { font-size:13px; color:#000; padding:5px 6px; border-bottom:2px solid #000; line-height:1.6; }
    .meta strong { font-weight:900; }
    .items-section { border-bottom:2px solid #000; }
    .item-row { padding:7px 6px 5px; border-bottom:1px dashed #000; page-break-inside:avoid; }
    .item-line { display:flex; align-items:flex-start; gap:5px; }
    .qty-badge { font-size:18px; font-weight:900; white-space:nowrap; min-width:40px; flex-shrink:0; }
    .portion-tag { font-size:13px; font-weight:900; color:#000; border:1px solid #000;
                   padding:1px 4px; white-space:nowrap; flex-shrink:0; }
    .name { font-weight:900; font-size:16px; text-transform:uppercase;
            word-break:break-word; line-height:1.4; }
    .nota { font-size:13px; color:#000; font-weight:700; margin-top:3px;
            padding:2px 4px; border-left:3px solid #000; }
    .ftr { text-align:center; font-size:12px; padding:5px 4px 8px; font-weight:700; }
    @media print {
      * { -webkit-print-color-adjust:exact !important; print-color-adjust:exact !important; }
      body { width:100%; }
      @page { margin:2mm 1mm; }
    }
  </style></head><body>
  <div class="hdr" style="color:#000;">
    <span class="hdr-title">${isModification ? `** AMPLIACIÓN — RONDA ${roundN||'?'} **` : '** NUEVA COMANDA — RONDA 1 **'}</span>
    ${esc(up(BIZ.nombre))}
  </div>
  ${stationLabel ? `<div style="text-align:center;font-weight:900;font-size:15px;padding:4px;border-bottom:2px solid #000;letter-spacing:1px;">&gt;&gt;&gt; ${esc(up(stationLabel))} &lt;&lt;&lt;</div>` : ''}
  <div class="meta">
    <div><strong>MESA:</strong> ${esc(String(mesa).padStart(2,'0'))} &nbsp;&nbsp;
         <strong>ZONA:</strong> ${esc(up(zone||'SALON'))}</div>
    <div><strong>MESERO:</strong> ${esc(up(typeof waiter==='object'?waiter.name:waiter))}</div>
    <div><strong>HORA:</strong> ${esc(timeStr)} &nbsp;&nbsp; ${esc(now.toLocaleDateString('es-PE'))}</div>
    ${isModification ? '<div style="font-weight:900;">⚠ SOLO ÍTEMS NUEVOS DE ESTA RONDA</div>' : ''}
  </div>
  <div class="items-section">${rows}</div>
  ${clampPackagingCount(packagingCount) > 0 ? `<div style="text-align:center;font-weight:900;font-size:15px;padding:5px;border-bottom:2px solid #000;color:#000;">PARA LLEVAR: ${clampPackagingCount(packagingCount)} ENVASE${clampPackagingCount(packagingCount)!==1?'S':''}</div>` : ''}
  <div class="ftr">TOTAL: ${totalItems} ITEM${totalItems!==1?'S':''}</div>
  <script>
    (function(){
      var attempts = 0;
      function tryPrint(){
        if(document.readyState === 'complete'){
          setTimeout(function(){ window.print(); window.onafterprint = function(){ window.close(); }; }, 100);
        } else if(attempts < 10){
          attempts++;
          setTimeout(tryPrint, 150);
        }
      }
      window.onload = tryPrint;
      tryPrint();
    })();
  <\/script>
  </body></html>`;
  const win = window.open('','_blank','width=380,height=600,toolbar=0');
  if(win){ win.document.write(html); win.document.close(); }
  else { alert('⚠ El navegador bloqueó la ventana de impresión.\nPor favor permite ventanas emergentes (pop-ups) para este sitio e intenta de nuevo.'); }
};

/* TICKET TEXT WEB PRINT — para texto preformateado (ticket de pre-cuenta) */
const printTextWeb = (text, title = 'Ticket') => {
  const esc = s => String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(title)}</title>
  <style>
    @page { size: auto; margin: 2mm 1mm; }
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:'Courier New',monospace; font-size:14px; font-weight:600; width:100%; max-width:80mm; color:#000; white-space:pre-wrap; word-break:break-word; }
    @media print { button { display:none; } * { -webkit-print-color-adjust:exact !important; print-color-adjust:exact !important; } }
  </style></head><body>${esc(text)}
  <script>window.onload=()=>{window.print();window.onafterprint=()=>window.close();}<\/script>
  </body></html>`;
  const win = window.open('','_blank','width=380,height=500,toolbar=0');
  if(win){ win.document.write(html); win.document.close(); }
};

/* COMANDA STRING — formato 58mm (32 ch) / 80mm (48 ch) para impresora térmica.
   Usa toThermal() para ASCII puro. Incluye portionTag para que cocina sepa la porción. */
const buildComandaStr = (mesa, items, waiter, zone, cols = 32, isModification = false, roundN = null, stationLabel = null, packagingCount = 0) => {
  const W    = Math.max(32, cols); // mínimo 32 columnas para evitar líneas vacías
  const line = '='.repeat(W);
  const sep  = '-'.repeat(W);
  const up   = str => toThermal(String(str||'').toUpperCase());
  let s = '';
  s += line + '\n';
  s += isModification
    ? `\x1b\x45\x01  ** AMPLIACION - RONDA ${roundN||'?'} **\x1b\x45\x00\n`
    : `\x1b\x45\x01  ** NUEVA COMANDA - RONDA 1 **\x1b\x45\x00\n`;
  // Solo aparece cuando hay 2+ impresoras repartiendo la comanda por estación
  if (stationLabel) s += `\x1b\x45\x01  >>> ${up(stationLabel)} <<<\x1b\x45\x00\n`;
  s += line + '\n';
  s += `ZONA: ${up(zone||'SALON PRINCIPAL').substring(0,10).padEnd(11)}MESA: ${String(mesa).padStart(2,'0')}\n`;
  s += `MESERO: ${up(waiter).substring(0,14).padEnd(14)} ${nowT()}\n`;
  if (isModification) s += `\x1b\x45\x01  SOLO ITEMS NUEVOS DE ESTA RONDA\x1b\x45\x00\n`;
  s += sep + '\n';

  if (!Array.isArray(items) || items.length === 0) {
    s += '  (SIN PRODUCTOS)\n';
  } else {
    items.forEach((it, idx) => {
      const qty  = String(it.qty || 1);
      const name = up(it.name || '?').substring(0, W - qty.length - 6);
      // ESC E 1 = bold ON, ESC E 0 = bold OFF — resalta nombre del plato
      s += `\x1b\x45\x01${qty} UNI. ${name}\x1b\x45\x00\n`;
      if (it.portionTag) {
        const pt = toThermal(String(it.portionTag)).substring(0, W - 5);
        if (pt) s += `  >> ${pt}\n`;
      }
      if (it.note) s += `\x1b\x45\x01  * NOTA: ${up(it.note).substring(0, W - 9)}\x1b\x45\x00\n`;
      if (idx < items.length - 1) s += ' '.repeat(W) + '\n'; // separador visual entre ítems
    });
  }

  s += sep + '\n';
  const pkc = clampPackagingCount(packagingCount);
  if (pkc > 0) s += `\x1b\x45\x01*** PARA LLEVAR: ${pkc} ENVASE${pkc !== 1 ? 'S' : ''} ***\x1b\x45\x00\n`;
  s += `TOTAL ITEMS: ${(items||[]).reduce((a,i) => a + (i.qty||1), 0)}\n`;
  s += line + '\n';
  return s;
};

/* Quita los comandos ESC/POS (negrita, tamaño) de un texto de ticket, para
   mostrarlo en pantalla o imprimirlo por el navegador, donde esos códigos
   aparecerían como letras sueltas ("!E"). Todos los que usa este ticket
   miden 3 bytes: ESC E n y GS ! n. */
const stripEscPos = str => String(str || '').replace(/[\x1b\x1d][\x20-\x7e][\x00-\xff]/g, '');

/* Nombre del ítem para el ticket del cliente: quita lo que va entre
   paréntesis (porciones/gramos) PERO conserva el tamaño de los platos con
   tamaños ('<id>~m'): "Jalea (Fuente M.)" → "Jalea Fuente M.". */
const ticketItemName = it => {
  const raw = String((it && it.name) || '?');
  if (it && typeof it.id === 'string' && it.id.includes('~')) {
    const m = /^(.*)\(([^()]*)\)\s*$/.exec(raw);
    if (m) {
      const base = m[1].replace(/\s*\(.*?\)/g, '').trim();
      return `${base} ${m[2].trim()}`.trim() || '?';
    }
  }
  return raw.replace(/\s*\(.*?\)/g, '').trim() || '?';
};

/* opts.plain = true → mismo ticket SIN comandos de impresora y con el
   título centrado en letra normal (vista previa / impresión por navegador). */
const buildTicketStr = (mesa, items, waiter, zone, cols = 32, opts = {}) => {
  const plain = !!(opts && opts.plain);
  const pkC   = opts && opts.packaging ? clampPackagingCount(opts.packaging.count) : 0;
  const pkU   = opts && opts.packaging ? normalizePackagingUnit(opts.packaging.unit) : 0;
  const pkT   = packagingTotal(pkC, pkU);
  const platosT = items.reduce((a,i) => a + (i.price||0)*(i.qty||1), 0);
  const total   = Math.round((platosT + pkT) * 100) / 100;
  const subtotal = total / 1.18;
  const igv     = total - subtotal;
  const W = cols;
  const line  = '='.repeat(W);
  const dline = '-'.repeat(W);
  // toThermal strips accents/non-ASCII so the printer never sees multi-byte UTF-8
  const trunc = (str, max) => toThermal(String(str||'')).substring(0, max);
  // Centra y ajusta a varias líneas si el texto no cabe en el ancho del papel
  // (un nombre/dirección más largos que antes ya no se cortan a media palabra).
  const centerLines = str => {
    const out = []; let cur = '';
    for (const word of toThermal(String(str||'')).split(/\s+/).filter(Boolean)) {
      const w = word.slice(0, W);
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= W) cur += ' ' + w;
      else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out.map(l => ' '.repeat(Math.max(0, Math.floor((W - l.length) / 2))) + l + '\n').join('');
  };
  // GS ! n — tamaño de letra. Bits 4-6 = ANCHO, bits 0-2 = ALTO:
  //   0x11 = doble ancho + doble alto (nombre del negocio y TOTAL), 0x00 = normal.
  // Antes se usaba 0x10 creyendo que era "solo alto", pero 0x10 es DOBLE
  // ANCHO: el nombre se centraba contando columnas normales y, al imprimirse
  // al doble de ancho, salía corrido a la derecha. En letra doble cada
  // carácter (también los espacios) ocupa 2 columnas, así que el centrado
  // se calcula sobre la MITAD del ancho del papel.
  const SIZE_BIG = '\x1d\x21\x11', SIZE_NORMAL = '\x1d\x21\x00';
  const BOLD_ON  = '\x1b\x45\x01', BOLD_OFF    = '\x1b\x45\x00';
  const HALF = Math.floor(W / 2);
  const centerBig = str => {
    const out = []; let cur = '';
    for (const word of toThermal(String(str||'')).split(/\s+/).filter(Boolean)) {
      const w = word.slice(0, HALF);
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= HALF) cur += ' ' + w;
      else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out.map(l => ' '.repeat(Math.max(0, Math.floor((HALF - l.length) / 2))) + l + '\n').join('');
  };
  // Etiqueta a la izquierda y monto pegado a la derecha, en `width` columnas.
  const lr = (label, value, width = W) => `${label}${' '.repeat(Math.max(1, width - label.length - value.length))}${value}`;
  let s = line + '\n';
  // Datos del negocio: salen de Ajustes del admin (BIZ) — ver "DATOS DEL NEGOCIO" arriba
  const bizName = (BIZ.nombre || '').toUpperCase();
  s += plain
    ? centerLines(bizName)
    : `${SIZE_BIG}${BOLD_ON}${centerBig(bizName)}${BOLD_OFF}${SIZE_NORMAL}`;
  s += centerLines(BIZ.direccion);
  s += centerLines(bizDocLine());
  s += line + '\n';
  s += `${trunc(zone||'Salon',12)}  Mesa:${mesa}  ${trunc(waiter,8)}\n`;
  s += `${new Date().toLocaleDateString('es-PE')}  ${nowT()}\n`;
  s += dline + '\n';
  items.forEach(it => {
    const pr  = `S/${((it.price||0)*(it.qty||1)).toFixed(2)}`;
    // Nombre limpio: sin porciones/gramos entre paréntesis, pero CON el
    // tamaño si el plato lo tiene. "Mollejitas (250g)" → "Mollejitas";
    // "Jalea (Fuente M.)" → "Jalea Fuente M."
    const cleanName = ticketItemName(it);
    // Formato: [CANTIDAD] UNI. [NOMBRE] ... S/[PRECIO]
    // El presupuesto de truncado se calcula a partir del largo REAL del
    // prefijo "N UNI. " (antes era un -7 fijo, que asumía cantidades de 1
    // dígito — con 10+ unidades de un plato el prefijo mide más y la línea
    // se pasaba del ancho del papel) y reserva 1 carácter para el espacio
    // mínimo garantizado de abajo, para que la línea nunca supere W.
    const qtyPrefix = `${it.qty||1} UNI. `;
    const lbl = `${qtyPrefix}${trunc(cleanName, W - pr.length - qtyPrefix.length - 1)}`;
    const sp  = Math.max(1, W - lbl.length - pr.length);
    const row = `${lbl}${' '.repeat(sp)}${pr}`;
    s += plain ? `${row}\n` : `${BOLD_ON}${row}${BOLD_OFF}\n`;
    // Nota del ítem (si existe) — las porciones/portionTag NO se muestran al cliente
    if(it.note) s += `   *${trunc(it.note, W-4)}\n`;
  });
  // Envases descartables (para llevar): línea propia + desglose platos/envases
  if (pkC > 0) {
    const pr = `S/${pkT.toFixed(2)}`;
    s += lr(`${pkC} ENVASE${pkC !== 1 ? 'S' : ''} x S/${pkU.toFixed(2)}`, pr) + '\n';
    s += dline + '\n';
    s += lr('Platos:', `S/${platosT.toFixed(2)}`) + '\n';
    s += lr(`Envases (${pkC}):`, pr) + '\n';
  }
  s += dline + '\n';
  s += lr('Subtotal:', `S/${subtotal.toFixed(2)}`) + '\n';
  s += lr('IGV 18%:',  `S/${igv.toFixed(2)}`) + '\n';
  s += line + '\n';
  // TOTAL: en letra doble si entra en media línea (ancho doble); si el monto
  // es muy largo, en letra normal para que nunca se corte ni se descuadre.
  const totStr = `S/${total.toFixed(2)}`;
  if (plain)                                  s += lr('TOTAL:', totStr) + '\n';
  else if ('TOTAL:'.length + 1 + totStr.length <= HALF)
                                              s += `${SIZE_BIG}${BOLD_ON}${lr('TOTAL:', totStr, HALF)}${BOLD_OFF}${SIZE_NORMAL}\n`;
  else                                        s += `${BOLD_ON}${lr('TOTAL:', totStr)}${BOLD_OFF}\n`;
  s += line + '\n';
  s += centerLines('Gracias! Vuelva pronto!');
  return s;
};

/* ══════════════════════════════════════════════
   BLUETOOTH
══════════════════════════════════════════════ */
/* ══════════════════════════════════════════════
   IMPRESORAS BLUETOOTH — registro de 1 o más
   ══════════════════════════════════════════════
   Reemplaza al BTService de una sola impresora: ahora se pueden emparejar
   varias (ej. "Cocina" + "Barra") y cada una se queda con las categorías
   del menú que le toca imprimir (ver PrintersModal). La impresora marcada
   "predeterminada" recibe todo lo que ninguna otra reclame — así, con 1
   sola impresora configurada (el caso de siempre hasta ahora), el
   comportamiento es IDÉNTICO a antes: todo va a esa única impresora.

   La conexión GATT (device/server/char) es por sesión, igual que antes —
   Web Bluetooth exige un gesto del usuario, así que al recargar la página
   hay que tocar "Conectar" de nuevo por cada impresora (el BTService
   anterior tampoco recordaba la conexión entre recargas). Lo que SÍ se
   recuerda entre sesiones es la configuración (nombre, categorías
   asignadas, cuál es la predeterminada) — localStorage.
══════════════════════════════════════════════ */
/* ── Alertas "pedido listo" ya aceptadas (una sola vez por pedido/ronda) ──
   Se guardan en este dispositivo para que, al salir y volver a entrar al
   perfil, NO reaparezcan avisos ya confirmados. La clave incluye el número
   de rondas: si el mismo pedido recibe una ronda nueva y cocina la marca
   lista, ESA sí vuelve a avisar (es un aviso nuevo). */
const READY_ACK_LS_KEY = 'mesero_alertas_listas_vistas_v1';
const READY_ACK_TTL_MS = 48 * 60 * 60 * 1000; // se olvidan solas a las 48 h
function readyAckKey(ord) {
  const n = Array.isArray(ord?.rounds) ? ord.rounds.length : 0;
  return `${ord?.id}:${n}`;
}
function loadReadyAcks() {
  try {
    const o = JSON.parse(localStorage.getItem(READY_ACK_LS_KEY) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch (_) { return {}; }
}
function isReadyAcked(key) { return !!loadReadyAcks()[key]; }
function markReadyAcked(key) {
  if (!key) return;
  try {
    const now = Date.now();
    const acks = loadReadyAcks();
    acks[key] = now;
    const fresh = Object.entries(acks)
      .filter(([, ts]) => typeof ts === 'number' && now - ts < READY_ACK_TTL_MS)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 400);
    localStorage.setItem(READY_ACK_LS_KEY, JSON.stringify(Object.fromEntries(fresh)));
  } catch (_) { /* almacenamiento bloqueado — no es crítico */ }
}
function ackedReadyOrderIds() {
  return [...new Set(Object.keys(loadReadyAcks()).map(k => k.split(':')[0]).filter(Boolean))];
}

const PRINTERS_LS_KEY = 'antojitos_impresoras_v1';
const BT_SERVICES = ['000018f0-0000-1000-8000-00805f9b34fb','00001101-0000-1000-8000-00805f9b34fb'];

// Ancho del papel por impresora: 'auto' (se deduce del nombre), '58' (32 col) o '80' (48 col)
function normPaper(v) { return v === '58' || v === '80' ? v : 'auto'; }
function loadPrinterConfigs() {
  try {
    const arr = JSON.parse(localStorage.getItem(PRINTERS_LS_KEY) || 'null');
    if (Array.isArray(arr) && arr.length) {
      return arr.map(p => ({
        id: p.id, label: p.label || 'Impresora',
        categories: Array.isArray(p.categories) ? p.categories : [],
        isDefault: !!p.isDefault,
        // Impresora Bluetooth elegida para esta ranura (para reconectar sola)
        deviceId:   typeof p.deviceId === 'string' ? p.deviceId : null,
        deviceName: typeof p.deviceName === 'string' ? p.deviceName : '',
        paper:      normPaper(p.paper),
      }));
    }
  } catch (_) { /* localStorage bloqueado — se usa la impresora única de siempre */ }
  return null;
}
function savePrinterConfigs() {
  try {
    localStorage.setItem(PRINTERS_LS_KEY, JSON.stringify(
      _printers.map(p => ({ id: p.id, label: p.label, categories: p.categories, isDefault: p.isDefault, deviceId: p.deviceId || null, deviceName: p.deviceName || '', paper: normPaper(p.paper) }))
    ));
  } catch (_) { /* no es crítico */ }
}

// Una impresora = una conexión GATT independiente (mismo protocolo ESC/POS
// que el BTService original, ahora instanciado una vez por impresora).
function createPrinterSlot(id, label, categories, isDefault, deviceId = null, deviceName = '', paper = 'auto') {
  return {
    id, label, categories, isDefault,
    deviceId, deviceName, // impresora recordada en este dispositivo
    paper: normPaper(paper), // ancho elegido a mano (si 'auto', se deduce del nombre)
    device: null, server: null, _char: null, _canAck: false,
    _discDev: null, _onDisc: null,

    get cols() {
      if (this.paper === '58') return 32;
      if (this.paper === '80') return 48;
      const n = this.device?.name || this.deviceName || '';
      return /80\s*mm|76\s*mm|\b80\b|PT-280|GP-80|XP-80|BTP-80|PRT-80/i.test(n) ? 48 : 32;
    },
    get connected() { return !!this.server?.connected; },

    async _acquireChar() {
      const svcs = await this.server.getPrimaryServices();
      for (const svc of svcs) {
        let chars;
        try { chars = await svc.getCharacteristics(); } catch { continue; }
        for (const ch of chars) {
          if (ch.properties.write || ch.properties.writeWithoutResponse) {
            this._char   = ch;
            this._canAck = !!ch.properties.write;
            return;
          }
        }
      }
      throw new Error('Sin característica de escritura en impresora');
    },

    async connect(cb) {
      if (!navigator.bluetooth) { cb('error','BT no disponible en este browser'); return false; }
      try {
        cb('searching','Buscando impresora...');
        const dev = await navigator.bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: BT_SERVICES,
        });
        cb('searching',`Conectando a ${dev.name||'Impresora'}...`);
        const srv = await dev.gatt.connect();
        await this._bind(dev, srv, cb);
        return true;
      } catch(e) {
        cb('error', e.message?.includes('cancel')?'Cancelado':e.message||'Error de conexión');
        return false;
      }
    },

    // Deja la ranura conectada a `dev` y RECUERDA la impresora en este
    // dispositivo, para reconectarla sola al volver a entrar a la app.
    async _bind(dev, srv, cb) {
      // Un solo listener de desconexión por dispositivo (evita duplicados al reconectar)
      if (this._discDev && this._onDisc) {
        try { this._discDev.removeEventListener('gattserverdisconnected', this._onDisc); } catch (_) {}
      }
      this._onDisc = () => {
        this.device = null; this.server = null; this._char = null;
        cb('disconnected','Desconectada');
      };
      this._discDev = dev;
      dev.addEventListener('gattserverdisconnected', this._onDisc);
      this.device = dev; this.server = srv; this._char = null;
      this.deviceId = dev.id || null;
      this.deviceName = dev.name || '';
      savePrinterConfigs();
      /* Cache characteristic immediately so first print is instant */
      try { await this._acquireChar(); } catch { /* will retry on first print */ }
      cb('connected',`✓ ${dev.name||'Impresora'}`);
    },

    // Reconexión SIN abrir el selector, a la impresora ya autorizada (misma
    // técnica que el panel admin: navigator.bluetooth.getDevices()). No
    // necesita un toque del usuario. Best-effort: si falla, devuelve false y
    // todo sigue como antes (botón "Conectar" / ventana de impresión).
    async reconnect(cb) {
      if (this.connected) return true;
      if (!this.deviceId || !navigator.bluetooth || typeof navigator.bluetooth.getDevices !== 'function') return false;
      let dev = null;
      try {
        const devices = await navigator.bluetooth.getDevices();
        dev = devices.find(d => d.id === this.deviceId) || null;
        if (!dev) return false; // el navegador ya no la tiene autorizada
        cb('searching',`Reconectando a ${dev.name||'Impresora'}...`);
        // gatt.connect() puede quedarse esperando si la impresora está apagada
        const srv = await Promise.race([
          dev.gatt.connect(),
          new Promise((_, rej) => setTimeout(() => rej(new Error('La impresora no respondió')), 8000)),
        ]);
        await this._bind(dev, srv, cb);
        return true;
      } catch (e) {
        try { if (dev && dev.gatt && dev.gatt.connected && dev !== this.device) dev.gatt.disconnect(); } catch (_) {}
        cb('disconnected', e?.message || 'No se pudo reconectar');
        return false;
      }
    },

    async print(text) {
      if (!this.server?.connected) throw new Error('Impresora no conectada');
      /* Re-acquire characteristic if not cached (e.g. first print after error) */
      if (!this._char) await this._acquireChar();

      /* Strip non-ASCII so printer never sees multi-byte UTF-8 sequences.
         Transliterate common Latin chars rather than dropping them entirely. */
      const LATIN = {'á':'a','à':'a','â':'a','ä':'a','ã':'a','å':'a',
                     'é':'e','è':'e','ê':'e','ë':'e',
                     'í':'i','ì':'i','î':'i','ï':'i',
                     'ó':'o','ò':'o','ô':'o','ö':'o','õ':'o',
                     'ú':'u','ù':'u','û':'u','ü':'u',
                     'ñ':'n','ç':'c','ý':'y',
                     'Á':'A','À':'A','Â':'A','Ä':'A','Ã':'A',
                     'É':'E','È':'E','Ê':'E','Ë':'E',
                     'Í':'I','Ì':'I','Î':'I','Ï':'I',
                     'Ó':'O','Ò':'O','Ô':'O','Ö':'O','Õ':'O',
                     'Ú':'U','Ù':'U','Û':'U','Ü':'U',
                     'Ñ':'N','Ç':'C'};
      const safe = text.replace(/[^\x00-\x7F]/g, c => LATIN[c] ?? '?');

      /* Build full ESC/POS frame:
         ESC @ = printer init | 0x00 = warm-up NUL | ESC a 0 = left-align
         ESC M 0 = Font A (12×24 dot matrix, larger/clearer than Font B)
         body | 3×LF + GS V A 3 = paper feed + partial cut */
      const enc  = new TextEncoder();
      const init = new Uint8Array([0x1B,0x40, 0x00, 0x1B,0x61,0x00, 0x1B,0x4D,0x00]);
      const body = enc.encode(safe);
      const tail = new Uint8Array([0x0A,0x0A,0x0A, 0x1D,0x56,0x41,0x03]);
      const full = new Uint8Array(init.length + body.length + tail.length);
      full.set(init, 0);
      full.set(body, init.length);
      full.set(tail, init.length + body.length);

      /* Chunk strategy: 20 bytes para todos los modos con pausa entre cada chunk.
         Las impresoras térmicas BLE baratas tienen buffers ESC/POS de ~128-160 bytes;
         enviar 512 bytes de golpe hace que procesen solo la cabecera y descarten
         los ítems. Chunks de 20 bytes + pausa = máxima compatibilidad. */
      const canAck = this._canAck;
      const CHUNK  = 20;
      const GAP    = canAck ? 25 : 50; // ms — ACK confirma recepción pero la impresora aún necesita tiempo
      const delay  = ms => new Promise(r => setTimeout(r, ms));

      /* Espera a que la impresora procese ESC @ antes de enviar datos.
         350ms para impresoras lentas de 58mm. */
      await delay(350);

      for (let i = 0; i < full.length; i += CHUNK) {
        const slice = full.slice(i, i + CHUNK);
        try {
          if (canAck) {
            await this._char.writeValue(slice);
          } else {
            await this._char.writeValueWithoutResponse(slice);
            if (GAP) await delay(GAP);
          }
        } catch {
          /* One automatic retry: re-acquire characteristic and resend the same slice */
          this._char = null;
          await this._acquireChar();
          if (this._canAck) {
            await this._char.writeValue(slice);
          } else {
            await this._char.writeValueWithoutResponse(slice);
            if (GAP) await delay(GAP);
          }
        }
      }
      return true;
    },

    disconnect() {
      this._char = null;
      this.device?.gatt?.disconnect();
    },
  };
}

let _printers = (loadPrinterConfigs() || [{ id: 'p1', label: 'Impresora', categories: [], isDefault: true }])
  .map(c => createPrinterSlot(c.id, c.label, c.categories, c.isDefault, c.deviceId || null, c.deviceName || '', c.paper));
if (_printers.length && !_printers.some(p => p.isDefault)) _printers[0].isDefault = true;

let _printersVersion = 0;
const _printersListeners = new Set();
function _notifyPrinters() {
  _printersVersion += 1;
  _printersListeners.forEach(fn => { try { fn(_printersVersion); } catch (_) {} });
}
// Re-renderiza quien la use cuando cambia algo del registro de impresoras
function usePrintersVersion() {
  const [v, setV] = useState(_printersVersion);
  useEffect(() => {
    _printersListeners.add(setV);
    setV(_printersVersion);
    return () => { _printersListeners.delete(setV); };
  }, []);
  return v;
}

const PrinterRegistry = {
  list()         { return _printers; },
  getDefault()   { return _printers.find(p => p.isDefault) || _printers[0]; },
  anyConnected() { return _printers.some(p => p.connected); },

  addSlot(label) {
    const id = 'p' + Date.now().toString(36);
    const slot = createPrinterSlot(id, label || `Impresora ${_printers.length + 1}`, [], _printers.length === 0);
    _printers = [..._printers, slot];
    savePrinterConfigs();
    _notifyPrinters();
    return slot;
  },
  removeSlot(id) {
    if (_printers.length <= 1) return; // siempre debe quedar al menos una impresora configurada
    const target = _printers.find(p => p.id === id);
    if (!target) return;
    if (target.connected) target.disconnect();
    const wasDefault = target.isDefault;
    _printers = _printers.filter(p => p.id !== id);
    if (wasDefault && _printers.length) _printers[0].isDefault = true;
    savePrinterConfigs();
    _notifyPrinters();
  },
  rename(id, label) {
    const target = _printers.find(p => p.id === id);
    if (!target) return;
    target.label = (label || '').trim() || target.label;
    savePrinterConfigs();
    _notifyPrinters();
  },
  setCategories(id, categories) {
    const target = _printers.find(p => p.id === id);
    if (!target) return;
    target.categories = categories;
    savePrinterConfigs();
    _notifyPrinters();
  },
  setPaper(id, paper) {
    const target = _printers.find(p => p.id === id);
    if (!target) return;
    target.paper = normPaper(paper);
    savePrinterConfigs();
    _notifyPrinters();
  },
  setDefault(id) {
    _printers.forEach(p => { p.isDefault = p.id === id; });
    savePrinterConfigs();
    _notifyPrinters();
  },
  async connectSlot(id, cb) {
    const target = _printers.find(p => p.id === id);
    if (!target) return false;
    target._manualOff = false;
    const ok = await target.connect((status, msg) => { _notifyPrinters(); cb?.(status, msg); });
    _notifyPrinters();
    return ok;
  },
  disconnectSlot(id) {
    const target = _printers.find(p => p.id === id);
    if (target) target._manualOff = true; // la desconectó a propósito: no reconectar sola en esta sesión
    target?.disconnect();
    _notifyPrinters();
  },

  // ¿Este navegador permite reconectar sin abrir el selector?
  supportsAutoReconnect() {
    return !!(navigator.bluetooth && typeof navigator.bluetooth.getDevices === 'function');
  },
  // Conectar: si la ranura ya tiene una impresora recordada, primero intenta
  // reconectarla en silencio; si no se puede, abre el selector como siempre.
  async connectOrReconnectSlot(id, cb) {
    const target = _printers.find(p => p.id === id);
    if (!target) return false;
    target._manualOff = false;
    const notify = (status, msg) => { _notifyPrinters(); cb?.(status, msg); };
    if (target.deviceId && await target.reconnect(notify)) { _notifyPrinters(); return true; }
    const ok = await target.connect(notify);
    _notifyPrinters();
    return ok;
  },
  // Reconecta en silencio TODAS las impresoras recordadas que estén
  // desconectadas (al entrar a la app y al volver a ella). Una sola pasada a
  // la vez; nunca lanza error.
  async autoReconnectAll() {
    if (_autoReconnecting || !this.supportsAutoReconnect()) return;
    _autoReconnecting = true;
    try {
      for (const p of _printers) {
        if (p.connected || !p.deviceId || p._manualOff) continue;
        try { await p.reconnect(() => _notifyPrinters()); } catch (_) {}
        _notifyPrinters();
      }
    } finally {
      _autoReconnecting = false;
    }
  },
};
let _autoReconnecting = false;

// Reparte los ítems de una comanda entre las impresoras configuradas según
// categoría — ej. los ítems de categoría "Tragos" van a la impresora que
// tenga esa categoría asignada; el resto va a la predeterminada. Con 1 sola
// impresora configurada (que siempre es la predeterminada), esto devuelve
// un único grupo con TODOS los ítems — comportamiento idéntico a antes.
function splitItemsForStations(items) {
  const printers = PrinterRegistry.list();
  const def = PrinterRegistry.getDefault();
  const groups = new Map(); // printerId -> { printer, items }
  for (const it of (items || [])) {
    const match = printers.find(p => p.id !== def.id && p.categories.includes(it.cat));
    const target = match || def;
    if (!groups.has(target.id)) groups.set(target.id, { printer: target, items: [] });
    groups.get(target.id).items.push(it);
  }
  return [...groups.values()];
}

// Imprime una comanda repartida entre estaciones: 1 ticket por impresora que
// tenga ítems que le correspondan (una estación sin ítems de los suyos no
// imprime nada). Si una impresora no está conectada, o falla al imprimir,
// esos ítems caen a la ventana de impresión del navegador — el mismo
// respaldo de siempre, ahora aplicado por estación.
function printComandaToStations({ mesa, items, waiter, zone, isModification, roundN, packagingCount = 0 }) {
  const groups = splitItemsForStations(items);
  const multi = groups.length > 1;
  for (const { printer, items: groupItems } of groups) {
    const stationLabel = multi ? printer.label : null;
    if (printer.connected) {
      const cmd = buildComandaStr(mesa, groupItems, waiter.name, zone, printer.cols, isModification, roundN, stationLabel, packagingCount);
      printer.print(cmd).catch(() => {
        printComandaWeb(mesa, groupItems, waiter, zone, isModification, roundN, stationLabel, packagingCount);
      });
    } else {
      printComandaWeb(mesa, groupItems, waiter, zone, isModification, roundN, stationLabel, packagingCount);
    }
  }
}

/* ══════════════════════════════════════════════
   IMPRESORA DE RED — Wi-Fi / IP
   Envía ESC/POS vía HTTP POST a un gateway
   local (print-gateway.js) que abre TCP 9100.
══════════════════════════════════════════════ */
const NetPrinterService = (() => {
  const STORE_KEY = 'antojitos_net_printer';
  let _cfg = null;

  const _load = () => {
    try { const r = localStorage.getItem(STORE_KEY); _cfg = r ? JSON.parse(r) : null; }
    catch(e) { _cfg = null; }
  };

  _load(); // inicializar al arrancar

  return {
    get isConfigured() { return !!((_cfg||{}).url); },
    get url()          { return (_cfg||{}).url || ''; },

    configure(url) {
      _cfg = url ? { url } : null;
      try {
        if (url) localStorage.setItem(STORE_KEY, JSON.stringify({ url }));
        else     localStorage.removeItem(STORE_KEY);
      } catch(e) {}
    },

    async print(text) {
      if (!_cfg?.url) throw new Error('Impresora de red no configurada');

      // Payload ESC/POS: init + warm-up NUL + texto ASCII + feed & cut
      // El byte 0x00 (NUL) tras ESC @ da tiempo a la impresora para completar el reset
      // antes de recibir el primer byte de texto, evitando que el primer ítem aparezca truncado.
      const enc    = new TextEncoder();
      const init   = new Uint8Array([0x1B, 0x40, 0x00, 0x1B, 0x4D, 0x00]); // ESC @ + NUL + Font A (más nítida)
      const body   = enc.encode(text);
      const feed   = new Uint8Array([0x0A,0x0A,0x0A,0x1D,0x56,0x41,0x03]); // feed + corte parcial

      const full = new Uint8Array(init.length + body.length + feed.length);
      full.set(init, 0);
      full.set(body, init.length);
      full.set(feed, init.length + body.length);

      const ctrl = new AbortController();
      const tid  = setTimeout(() => ctrl.abort(), 7000); // timeout 7s
      try {
        const res = await fetch(_cfg.url, {
          method:  'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body:    full,
          signal:  ctrl.signal,
        });
        clearTimeout(tid);
        if (!res.ok) throw new Error(`Gateway devolvió HTTP ${res.status}`);
        return true;
      } catch(e) {
        clearTimeout(tid);
        if (e.name === 'AbortError') throw new Error('Sin respuesta del gateway (timeout 7s)');
        throw e;
      }
    },
  };
})();

/* ══════════════════════════════════════════════
   MODAL: CONFIG IMPRESORA DE RED
══════════════════════════════════════════════ */
function PrinterConfigModal({ onClose }) {
  const [url,     setUrl]     = React.useState(NetPrinterService.url);
  const [testing, setTesting] = React.useState(false);
  const [result,  setResult]  = React.useState(null);

  const handleSave = () => {
    NetPrinterService.configure(url.trim());
    onClose(!!url.trim());
  };

  const handleTest = async () => {
    if (!url.trim()) return;
    setTesting(true); setResult(null);
    // Configurar temporalmente para la prueba
    NetPrinterService.configure(url.trim());
    try {
      await NetPrinterService.print(
        '================================\n' +
        '   TEST IMPRESORA — RED OK\n' +
        `   ${toThermal((BIZ.nombre || '').toUpperCase())}\n` +
        '================================\n'
      );
      setResult({ ok: true, msg: '✓ Impresora respondió correctamente' });
    } catch(e) {
      setResult({ ok: false, msg: '✗ ' + e.message });
    }
    setTesting(false);
  };

  const overlay = {
    position:'fixed',inset:0,background:'rgba(0,0,0,.75)',display:'flex',
    alignItems:'flex-end',justifyContent:'center',zIndex:1000,
  };
  const box = {
    background:'#FFFFFF',borderRadius:'18px 18px 0 0',width:'100%',
    maxWidth:480,padding:'24px 20px 40px',
    boxShadow:'0 -4px 24px rgba(0,0,0,0.08)',border:'1px solid var(--line)',
  };
  const inp = {
    width:'100%',background:'var(--ink3)',border:'1.5px solid var(--line)',borderRadius:8,
    padding:'10px 12px',color:'var(--snow)',fontSize:12,fontFamily:'monospace',
    marginBottom:12,boxSizing:'border-box',
  };
  const btnRow = { display:'flex',gap:8,marginBottom:8 };

  return (
    <div style={overlay} onClick={()=>onClose(NetPrinterService.isConfigured)}>
      <div style={box} onClick={e=>e.stopPropagation()}>
        <div style={{fontSize:18,fontWeight:900,color:'var(--amber)',marginBottom:4,fontFamily:'var(--display)'}}>
          🖨️ Impresora de Red (Wi-Fi)
        </div>
        <div style={{fontSize:11,color:'var(--mist)',marginBottom:18,lineHeight:1.5}}>
          Introduce la URL del <strong style={{color:'var(--snow)'}}>gateway local</strong>{' '}
          (ejecuta <code style={{color:'var(--amber)'}}>print-gateway.js</code> en la PC de cocina).
          Ejemplo: <code style={{color:'#3b9eff'}}>http://192.168.1.100:8008/print</code>
        </div>

        <label style={{fontSize:11,color:'var(--fog)',display:'block',marginBottom:6}}>
          URL del gateway de impresión
        </label>
        <input
          value={url}
          onChange={e=>setUrl(e.target.value)}
          placeholder="http://192.168.1.xxx:8008/print"
          style={inp}
        />

        {result && (
          <div style={{
            padding:'8px 12px',borderRadius:8,marginBottom:12,fontSize:12,fontWeight:700,
            background: result.ok ? 'rgba(46,204,113,.15)' : 'rgba(230,57,70,.15)',
            color:      result.ok ? '#2ecc71'              : '#e63946',
          }}>{result.msg}</div>
        )}

        <div style={btnRow}>
          <button
            onClick={handleTest}
            disabled={testing || !url.trim()}
            style={{
              flex:1,padding:'10px 0',borderRadius:8,border:'1px solid #444',
              background:'transparent',color:'var(--snow)',fontSize:13,
              fontWeight:700,cursor:'pointer',opacity: (!url.trim()||testing) ? 0.5 : 1,
            }}
          >{testing ? '⏳ Probando...' : 'Probar conexión'}</button>
          <button
            onClick={handleSave}
            style={{
              flex:2,padding:'10px 0',borderRadius:8,border:'none',
              background:'var(--brand-ink)',
              color:'var(--on-brand)',fontSize:13,fontWeight:600,cursor:'pointer',
            }}
          >Guardar</button>
        </div>
        <button
          onClick={()=>{ NetPrinterService.configure(''); onClose(false); }}
          style={{
            width:'100%',padding:'8px 0',borderRadius:8,border:'none',
            background:'transparent',color:'var(--fog)',fontSize:12,cursor:'pointer',
          }}
        >Quitar impresora de red</button>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   CLOCK
══════════════════════════════════════════════ */
function Clock() {
  const [t,setT] = useState(nowT());
  useEffect(()=>{ const i=setInterval(()=>setT(nowT()),1000); return()=>clearInterval(i); },[]);
  return <span className="clock-chip">{t}</span>;
}

/* ══════════════════════════════════════════════
   TOASTS
══════════════════════════════════════════════ */
function Toasts({list,remove}) {
  const icons = { ok:CheckCircle2, err:XCircle, info:Zap };
  return (
    <div className="toast-wrap">
      {list.map(t => {
        const Icon = icons[t.type] || Zap;
        return (
          <div key={t.id} className={`toast ${t.type}`} onClick={()=>remove(t.id)}>
            <Icon size={15} style={{verticalAlign:'-3px', marginRight:4, flexShrink:0}} /> {t.msg}
          </div>
        );
      })}
    </div>
  );
}

/* ══════════════════════════════════════════════
   SPLASH
══════════════════════════════════════════════ */
function Splash({onDone}) {
  const biz = useBiz(); // nombre del negocio (Ajustes del admin) — se actualiza en vivo
  const [pct,setPct] = useState(0);
  const [msg,setMsg] = useState('Iniciando sistema...');
  const msgs = ['Cargando menú...','Sincronizando mesas...','Calibrando impresora...','¡Listo!'];
  useEffect(()=>{
    const steps = [
      [300,  20, 'Cargando menú...'],
      [700,  55, 'Sincronizando mesas...'],
      [1100, 80, 'Calibrando sistema...'],
      [1600, 100,'¡Listo para servir!'],
    ];
    steps.forEach(([t,p,m]) => setTimeout(()=>{ setPct(p); setMsg(m); }, t));
    setTimeout(onDone, 2100);
  },[]);
  return (
    <div className="splash">
      <div className="splash-orb"><img src="img/logo/la-previa.png" alt={bizName(biz)}/></div>
      <div className="splash-name">{bizName(biz).toUpperCase()}</div>
      <div className="splash-tagline">{['APP MESERO PRO', bizCity(biz).toUpperCase()].filter(Boolean).join(' · ')}</div>
      <div className="splash-bar-wrap">
        <div className="splash-bar" style={{width:`${pct}%`}}/>
      </div>
      <div className="splash-status">{msg}</div>
      <div className="splash-v">{[bizLocality(biz).toUpperCase(), `${WAITERS.filter(w => w.active).length} MESEROS`, `${TABLE_LAYOUT.length} MESAS`].filter(Boolean).join(' · ')}</div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   LOGIN — SPLIT SCREEN
══════════════════════════════════════════════ */
function Login({onLogin}) {
  const biz = useBiz(); // dirección del pie del login (Ajustes del admin)
  const [sel,setSel] = useState(null);
  const [pin,setPin] = useState('');
  const [err,setErr] = useState('');
  const [checking,setChecking] = useState(false);

  const handleLogin = async () => {
    if(!sel) { setErr('Selecciona tu perfil'); return; }
    if(checking) return;
    setChecking(true);
    const ok = await loginMeseroConSesion(sel.id, pin);
    setChecking(false);
    if(ok === null) { setErr(pinErrorMessage()); return; }
    if(!ok) { setErr('PIN incorrecto'); return; }
    // Solicitar permiso de notificaciones al iniciar sesión (gesto de usuario)
    if('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
    // Desbloquea AudioContext/speechSynthesis en este mismo gesto — ver
    // unlockAudioAndVoice() para el porqué.
    unlockAudioAndVoice();
    onLogin(sel);
  };

  return (
    <div className="login-wrap">

      {/* ── Panel derecho: Formulario ── */}
      <div className="login-right">
        <div className="login-right-inner">

          {/* Logo compacto — solo móvil */}
          <div className="login-mobile-brand">
            <img src="img/logo/la-previa.png" alt={bizName(biz)}/>
            <div style={{fontSize:13,fontWeight:500,color:'var(--mist)',textAlign:'center'}}>
              {[bizName(biz), bizCity(biz)].filter(Boolean).join(' · ')}
            </div>
          </div>

          <div className="login-card">
            <div className="login-title">Iniciar turno</div>
            <div className="login-sub">Elige tu perfil e ingresa tu PIN.</div>

            <div className="login-label" id="lbl-perfil">Tu perfil</div>
            <div className="login-waiter-grid" role="group" aria-labelledby="lbl-perfil">
              {(WAITERS.some(w => w.active) ? WAITERS.filter(w => w.active) : WAITERS).map(w => (
                <button type="button" key={w.id}
                  className={`waiter-option ${sel?.id===w.id?'selected':''}`}
                  aria-pressed={sel?.id===w.id}
                  onClick={()=>{setSel(w);setErr('');}}>
                  <div className="waiter-avatar-sm" style={{background:w.bg,color:w.color}}>{w.initial}</div>
                  <div className="waiter-name-sm">{w.name}</div>
                </button>
              ))}
            </div>

            <form autoComplete="off" onSubmit={e=>{e.preventDefault();handleLogin();}}>
              <label className="login-label" htmlFor="pin-mesero">PIN de acceso</label>
              <input
                id="pin-mesero"
                className="login-input" type="password" maxLength={4}
                placeholder="• • • •" value={pin} inputMode="numeric"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="off"
                onChange={e=>{ setPin(e.target.value); setErr(''); }}
              />
              {err && (
                <div role="alert" style={{fontSize:13,color:'var(--crimson2)',marginBottom:10,
                  background:'var(--err-soft)',
                  borderRadius:10,padding:'9px 12px',display:'flex',alignItems:'center',gap:6}}>
                  <AlertTriangle size={14}/> {err}
                </div>
              )}
              <button type="submit" className="login-btn" disabled={checking} style={checking?{opacity:.7,cursor:'wait'}:undefined}>
                {checking ? 'Verificando…' : 'Iniciar turno →'}
              </button>
            </form>
            {bizAddress(biz) && <div className="login-footer">{bizAddress(biz)}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   NOTE MODAL
══════════════════════════════════════════════ */
const NOTE_PRESETS = [
  'Sin ensalada','Extra salsa','Sin cebolla','Bien cocido','Papas extra',
  'Sin picante','Sin limón','Al término medio','Poco ají','Sin ají',
];

function NoteModal({item,onSave,onClose}) {
  const [note,setNote] = useState(item.note||'');
  const [active,setActive] = useState([]);
  const togglePreset = p => {
    if(active.includes(p)) {
      const nw = active.filter(x=>x!==p);
      setActive(nw);
      setNote(nw.join(', '));
    } else {
      const nw=[...active,p];
      setActive(nw);
      setNote(nw.join(', '));
    }
  };
  return (
    <div className="quick-modal" onClick={onClose}>
      <div className="quick-box" onClick={e=>e.stopPropagation()}>
        <div style={{width:36,height:3,background:'var(--line2)',borderRadius:2,margin:'0 auto 16px'}}/>
        <div className="quick-title"><NotebookPen size={16} style={{verticalAlign:-3,marginRight:5}} /> Nota — {item.name}</div>
        {(item.portionTag || item.equivalence) && (
          <div className="quick-sub">{[item.portionTag, item.equivalence].filter(Boolean).join(' · ')}</div>
        )}
        <div className="note-presets">
          {NOTE_PRESETS.map(p => (
            <div key={p} className={`note-preset ${active.includes(p)?'active':''}`} onClick={()=>togglePreset(p)}>{p}</div>
          ))}
        </div>
        <textarea
          className="note-textarea"
          placeholder="Escribe una nota personalizada..."
          value={note}
          onChange={e=>setNote(e.target.value)}
          maxLength={200}
        />
        <button className="note-btn" onClick={()=>onSave(note)}>
          Guardar Nota
        </button>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   COMANDA PREVIEW — visual ticket de cocina
══════════════════════════════════════════════ */
function ComandaModal({mesa,items,waiter,zone,btConnected,onSend,onClose,isModification,roundN,packagingCount=0}) {
  const total = items.reduce((a,i)=>a+i.price*i.qty,0);
  return (
    <div className="comanda-modal" onClick={onClose}>
      <div className="comanda-box" onClick={e=>e.stopPropagation()}>
        <div className="comanda-title" style={{display:'flex',alignItems:'center',gap:6}}>
          {isModification ? <PlusCircle size={17} /> : <ChefHat size={17} />}
          {isModification ? `Ampliación — Ronda ${roundN}` : 'Vista Previa Comanda — Ronda 1'}
        </div>
        <div className="comanda-sub">Mesa {mesa} · {waiter.name} · {zone}</div>
        {isModification && (
          <div style={{
            background:'rgba(184,137,46,0.14)', border:'1px solid rgba(184,137,46,0.5)',
            borderRadius:8, padding:'9px 13px', marginBottom:8,
            fontSize:12, color:'var(--amber)', fontWeight:700,
            display:'flex', alignItems:'center', gap:8,
          }}>
            <PlusCircle size={16} style={{flexShrink:0}} />
            Solo estos ítems NUEVOS se enviarán a cocina — el resto del pedido ya fue notificado y sigue igual (aunque ya esté "Listo").
          </div>
        )}

        <div className="comanda-ticket">
          <div className="comanda-ticket-hdr">
            ◉ {isModification ? `AMPLIACIÓN — RONDA ${roundN} — COCINA` : 'NUEVA COMANDA — RONDA 1 — COCINA'} · {(BIZ.nombre || '').toUpperCase()} ◉
          </div>
          <div className="comanda-ticket-body">
            <div className="comanda-meta">
              <div><strong>Mesa:</strong> {String(mesa).padStart(2,'0')} &nbsp;|&nbsp; <strong>Zona:</strong> {zone}</div>
              <div><strong>Mesero:</strong> {waiter.name} &nbsp;|&nbsp; <strong>Hora:</strong> {nowT()}</div>
              {clampPackagingCount(packagingCount) > 0 && (
                <div style={{marginTop:4,fontWeight:900,color:'#7C3AED'}}>🥡 PARA LLEVAR: {clampPackagingCount(packagingCount)} envase(s)</div>
              )}
            </div>

            {items.map((it,idx) => (
              <div key={it.id} className="comanda-line">
                <div className="comanda-product-row">
                  <div className="comanda-qty">{it.qty}</div>
                  <div style={{flex:1}}>
                    <div>{it.name}</div>
                  </div>
                </div>

                {/* Portion detail box — solo aplica a platos del menú fijo
                    (traen portionTag/equivalence/portionDetails). Los platos
                    nuevos del catálogo dinámico (Stock → "Agregar plato") no
                    tienen esta info — no hay nada que mostrar aquí para ellos. */}
                {it.portionTag && (
                <div className="comanda-portion-box">
                  <div className="comanda-portion-title">Detalle de Porción</div>
                  <div className="comanda-portion-detail">
                    <span className="comanda-equiv">{it.portionTag}</span>
                    {it.equivalence}
                  </div>
                  {it.portionDetails && it.portionDetails.length > 0 && (
                    <div style={{marginTop:4,borderTop:'1px dashed #ddd',paddingTop:4}}>
                      {it.portionDetails.map(pd => (
                        <div key={pd.label} style={{fontSize:10,color:'#555',display:'flex',gap:6}}>
                          <span style={{minWidth:60,color:'#888'}}>{pd.label}:</span>
                          <span style={{fontWeight:700}}>{pd.value}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {it.qty > 1 && (
                    <div style={{marginTop:4,paddingTop:4,borderTop:'1px dashed #ddd',fontSize:10,color:'#333',fontWeight:700}}>
                      TOTAL: {it.qty} × {it.portionTag} = {it.qty} {it.portionTag.includes('1/2')?'mitades':it.portionTag.includes('1/4')?'cuartos':it.portionTag.includes('1/8')?'octavos':'unidades'}
                    </div>
                  )}
                </div>
                )}
                {it.note && (
                  <div className="comanda-note">
                    <AlertTriangle size={13} style={{verticalAlign:-2,marginRight:4,flexShrink:0}} /><span><strong>NOTA:</strong> {it.note}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="comanda-ticket-ftr">
            <span>{items.reduce((s,i)=>s+i.qty,0)} ítems</span>
            <span className="comanda-total">S/ {total.toFixed(2)}</span>
          </div>
        </div>

        <button className="cm-btn confirm" onClick={onSend} style={{display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
          {isModification
            ? (btConnected ? <><Printer size={16}/> Imprimir y Enviar Ampliación</> : <><PlusCircle size={16}/> Confirmar Ampliación en Cocina</>)
            : (btConnected ? <><Printer size={16}/> Imprimir y Enviar a Cocina</> : <><Flame size={16}/> Enviar a Cocina</>)
          }
        </button>
        <button className="cm-btn secondary" onClick={onClose}>Regresar y Editar</button>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   CART SHEET
══════════════════════════════════════════════ */
function CartSheet({mesa,items,waiter,zone,btConnected,onClose,onQty,onNote,onSendKitchen,onPrintTicket,onCloseTable,existingOrderId,cajaAbierta=true,rounds=[],packaging=null,onPackaging}) {
  const [noteTarget,setNoteTarget] = useState(null);
  const [showComanda,setShowComanda] = useState(false);
  const platos  = itemsTotal(items);
  const pkTot   = packaging ? packagingTotal(packaging.count, packaging.unit) : 0;
  const total   = Math.round((platos + pkTot) * 100) / 100;
  const cartCount = items.reduce((s,i)=>s+i.qty,0);
  // Ítems (o cantidades) que aún no se han enviado a cocina — solo estos
  // viajan en la próxima comanda/ampliación.
  const pendingItems = useMemo(() => items
    .map(it => ({ ...it, qty: it.qty - (it.sentQty || 0) }))
    .filter(it => it.qty > 0), [items]);
  const pendingCount = pendingItems.reduce((s,i)=>s+i.qty,0);
  const isModification = !!existingOrderId;
  const nothingPendingToSend = isModification && pendingCount === 0;
  const nextRoundN = (rounds?.length || 0) + 1;
  const ROUND_LABEL = { pendiente:'Pendiente', en_cocina:'En cocina', listo:'Lista ✓' };
  const ROUND_COLOR = { pendiente:'#D97706', en_cocina:'#1D4ED8', listo:'#047857' };

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose}/>
      <div className="cart-sheet">
        <div className="sheet-handle"/>
        <div className="sheet-hdr">
          <div className="sheet-hdr-row">
            <div className="sheet-title">Pedido</div>
            <div className="sheet-mesa">Mesa {mesa}</div>
          </div>
          <div className="sheet-waiter">
            <span style={{color:waiter.color}}>●</span> {waiter.name} · {zone} · {cartCount} ítem{cartCount!==1?'s':''}
          </div>
          {/* Indicativo de rondas — permite ver de un vistazo qué ya está
              Listo y qué sigue en cocina, sin perder el historial. */}
          {rounds.length > 0 && (
            <div style={{display:'flex', flexWrap:'wrap', gap:6, marginTop:8}}>
              {rounds.map(r => (
                <div key={r.n} style={{
                  fontSize:10, fontWeight:800, padding:'3px 9px', borderRadius:20,
                  color:ROUND_COLOR[r.status]||'#666',
                  background:'#fff', border:`1px solid ${ROUND_COLOR[r.status]||'#ccc'}55`,
                }}>
                  Ronda {r.n} · {ROUND_LABEL[r.status]||r.status}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="sheet-body">
          {items.length === 0 ? (
            <div className="cart-empty">
              <ShoppingCart size={44} strokeWidth={1.5} style={{opacity:.5,marginBottom:12}} />
              <p>Agrega productos desde el menú</p>
            </div>
          ) : items.map(it => (
            <div key={it.id} className="cart-item">
              <div className="ci-left">
                <div className="ci-qty-controls">
                  <div className="ci-btn minus" onClick={()=>onQty(it.id,-1)}>−</div>
                  <div className="ci-qty">{it.qty}</div>
                  <div className="ci-btn plus"  onClick={()=>onQty(it.id,+1)}>+</div>
                </div>
              </div>
              <div className="ci-info">
                <div className="ci-name">
                  {it.name}
                  {isModification && (it.qty - (it.sentQty||0)) > 0 && (
                    <span style={{
                      marginLeft:6, fontSize:9, fontWeight:800, color:'var(--amber)',
                      border:'1px solid rgba(184,137,46,0.5)', borderRadius:20,
                      padding:'1px 6px', verticalAlign:'middle',
                    }}>
                      +{it.qty - (it.sentQty||0)} NUEVO
                    </span>
                  )}
                </div>
                {/* Portion pill */}
                <div className="ci-portion">
                  <Ruler size={11} style={{verticalAlign:-1,marginRight:2}} />{it.portionTag}
                  {it.qty > 1 && <span style={{color:'var(--mist)',fontWeight:400}}>× {it.qty}</span>}
                </div>
                {/* Equivalence detail */}
                <span className="ci-portion-desc">{it.equivalence}</span>
                {/* Note */}
                {it.note ? (
                  <div className="ci-note-btn" onClick={()=>setNoteTarget(it)}>
                    <NotebookPen size={11} style={{verticalAlign:-1,marginRight:3}} /> {it.note}
                  </div>
                ) : (
                  <div className="ci-note-btn" onClick={()=>setNoteTarget(it)}>
                    + Añadir nota
                  </div>
                )}
              </div>
              <div className="ci-price">{fmtS(it.price*it.qty)}</div>
            </div>
          ))}
        </div>

        <div className="sheet-foot">
          {packaging && items.length > 0 && (
            <div style={{display:'flex',alignItems:'center',gap:8,padding:'8px 10px',marginBottom:8,borderRadius:10,
              border:`1px dashed ${packaging.count > 0 ? '#7C3AED' : 'var(--line2)'}`,
              background: packaging.count > 0 ? 'rgba(124,58,237,.08)' : 'transparent'}}>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontSize:13,fontWeight:800,color:'var(--snow)'}}>🥡 Envases para llevar</div>
                <div style={{fontSize:11,color:'var(--fog)'}}>{packaging.count} × {fmt(packaging.unit)} = <strong style={{color: packaging.count > 0 ? '#7C3AED' : 'var(--fog)'}}>{fmt(pkTot)}</strong></div>
              </div>
              <button aria-label="Quitar un envase" disabled={packaging.count <= 0}
                onClick={()=>onPackaging && onPackaging(packaging.count - 1)}
                style={{width:36,height:36,borderRadius:10,border:'1px solid var(--line2)',background:'var(--ink2)',color:'#DC2626',fontSize:20,fontWeight:900,cursor:'pointer',opacity: packaging.count <= 0 ? .4 : 1}}>−</button>
              <span style={{minWidth:22,textAlign:'center',fontSize:16,fontWeight:900,color:'var(--amber)'}}>{packaging.count}</span>
              <button aria-label="Agregar un envase"
                onClick={()=>onPackaging && onPackaging(packaging.count + 1)}
                style={{width:36,height:36,borderRadius:10,border:'1px solid var(--line2)',background:'var(--ink2)',color:'#16A34A',fontSize:20,fontWeight:900,cursor:'pointer'}}>+</button>
            </div>
          )}
          <div className="total-row">
            <div>
              <div className="total-label">Total</div>
              <div className="total-items">
                {items.reduce((s,i)=>s+i.qty,0)} ítems · IGV incl.
                {pkTot > 0 && <> · platos {fmt(platos)} + envases {fmt(pkTot)}</>}
              </div>
            </div>
            <div className="total-amount">{fmt(total)}</div>
          </div>
          {!cajaAbierta && items.length > 0 && (
            <div className="caja-cerrada-banner" style={{display:'flex',alignItems:'center',gap:6}}>
              <Lock size={13} style={{flexShrink:0}} /> Caja Cerrada — para enviar el pedido a cocina se requiere abrir la caja
            </div>
          )}
          {items.length > 0 && (
            <div className="foot-actions">
              <button
                className="btn-kitchen"
                onClick={()=>{ if (cajaAbierta && !nothingPendingToSend) setShowComanda(true); }}
                disabled={!cajaAbierta || nothingPendingToSend}
                style={(!cajaAbierta || nothingPendingToSend) ? {opacity:.5, cursor:'not-allowed'} : undefined}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
                {!cajaAbierta ? 'Caja Cerrada'
                  : nothingPendingToSend ? 'Sin ítems nuevos'
                  : isModification ? `Enviar Ronda ${nextRoundN} (+${pendingCount})`
                  : 'Ver y Enviar Cocina'}
              </button>
              <button className="btn-ticket" onClick={onPrintTicket}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
              </button>
            </div>
          )}
          {items.length > 0 && (
            <button className="btn-close-table" onClick={onCloseTable} style={{display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
              <Check size={15}/> Cerrar Mesa {mesa}
            </button>
          )}
        </div>
      </div>

      {/* Note modal */}
      {noteTarget && (
        <NoteModal
          item={noteTarget}
          onSave={note=>{ onNote(noteTarget.id, note); setNoteTarget(null); }}
          onClose={()=>setNoteTarget(null)}
        />
      )}

      {/* Comanda preview */}
      {showComanda && (
        <ComandaModal
          mesa={mesa} items={isModification ? pendingItems : items} waiter={waiter} zone={zone}
          btConnected={btConnected}
          isModification={isModification}
          roundN={nextRoundN}
          packagingCount={packaging ? packaging.count : 0}
          onSend={()=>{ setShowComanda(false); onSendKitchen(); }}
          onClose={()=>setShowComanda(false)}
        />
      )}
    </>
  );
}

/* ══════════════════════════════════════════════
   SCREEN: MESAS
══════════════════════════════════════════════ */
function MesasScreen({tables,waiter,onSelectTable,selectedTable,orderStatuses}) {
  const occupied = tables.filter(t=>t.occupied).length;
  const mine = tables.filter(t=>t.waiterId===waiter.id).length;
  const myTotal = tables.filter(t=>t.waiterId===waiter.id).reduce((s,t)=>s+t.items.reduce((ss,i)=>ss+i.price*i.qty,0),0);

  // Mesa quitada en Ajustes mientras este teléfono tenía un carrito sin enviar:
  // sigue a la vista para terminarla (al enviar el pedido, la mesa se reactiva).
  const quitadas = tables.filter(t => !TABLE_LAYOUT.some(x => x.n === t.id)).map(t => t.id);
  const zonas = quitadas.length ? [...ZONES, { name: 'Mesas quitadas con pedido', tables: quitadas }] : ZONES;

  // Resuelve info del mesero desde el estado de la mesa (soporta meseros externos vía Realtime)
  const waiterInfoOf = t => {
    if (!t.occupied) return null;
    if (t.waiterName) return { name: t.waiterName, color: t.waiterColor || '#f5a623' };
    const local = WAITERS.find(w => w.id === t.waiterId);
    return local ? { name: local.name, color: local.color } : null;
  };

  return (
    <div className="screen anim-fadeUp">
      {/* Waiter stats bar */}
      <div className="waiter-bar">
        <div className="waiter-bar-avatar" style={{background:waiter.bg,color:waiter.color}}>
          {waiter.initial}
        </div>
        <div className="waiter-bar-info">
          <div className="waiter-bar-name">{waiter.name}</div>
          <div className="waiter-bar-status">
            <span className="live-dot"/>
            {mine} mesa{mine!==1?'s':''} a mi cargo · {occupied}/{tables.length} ocupadas
          </div>
        </div>
        <div className="stat-pill">
          <div className="stat-pill-val">{fmt(myTotal)}</div>
          <div className="stat-pill-lbl">Mi turno</div>
        </div>
      </div>

      {/* Zones */}
      {zonas.map(zone => (
        <div key={zone.name}>
          <div className="zone-label">{zone.name} · {zone.tables.length} mesas</div>
          <div className="tables-grid">
            {zone.tables.map(tid => {
              const t = tables.find(x=>x.id===tid);
              // Una mesa recién agregada por el admin puede figurar en la distribución un
              // instante antes de estar en el estado local — se omite ese render, no se rompe.
              if (!t) return null;
              const isSelected = selectedTable===tid;
              const isMine = t.waiterId===waiter.id;
              const tw = waiterInfoOf(t);
              const tTotal = t.items.reduce((s,i)=>s+i.price*i.qty,0);
              const tItems = t.items.reduce((s,i)=>s+i.qty,0);
              // Urgencia por tiempo: warn ≥25min, alert ≥45min (solo mis mesas)
              const elMin = isMine && t.occupied && t.openAt ? Math.floor((Date.now()-t.openAt)/60000) : 0;
              const urgCls = elMin>=45?'alert-time':elMin>=25?'warn-time':'';
              // Estado del pedido en cocina
              const ordId = t.supabaseOrderId;
              const ordSt = ordId ? (orderStatuses[ordId]||null) : null;
              return (
                <div
                  key={tid}
                  className={`tbl ${t.occupied?(isMine?'mine':'occupied'):''} ${isSelected?'selected':''} ${urgCls}`}
                  onClick={()=>onSelectTable(tid)}
                >
                  {t.occupied && tw && (
                    <div className="tbl-waiter-dot" style={{background:tw.color}} title={tw.name}/>
                  )}
                  <div className="tbl-num">{tid}</div>
                  <div className={`tbl-status ${t.occupied?(isMine?'mine':'busy'):'free'}`}>
                    {t.unidaA ? `↪ Unida a ${t.unidaA}` : t.occupied ? (isMine ? '● Mía' : `● ${tw?.name || 'Ocupada'}`) : '○ Libre'}
                  </div>
                  {t.occupied && (
                    <>
                      {isMine
                        ? <div className="tbl-detail">{tItems} ítem{tItems!==1?'s':''} · {elapsed(t.openAt)}</div>
                        : <div className="tbl-detail" style={{color:'var(--mist)'}}>En atención</div>
                      }
                      {isMine && <div className="tbl-price">{fmtS(tTotal)}</div>}
                      {/* Badge de estado del pedido en cocina */}
                      {isMine && ordSt && (ordSt==='preparing'||ordSt==='ready') && (
                        <div className="ord-status-badge" style={{
                          background: ordSt==='ready'?'rgba(46,204,113,0.2)':'rgba(184,137,46,0.2)',
                          color:      ordSt==='ready'?'var(--emerald)':'var(--flame)',
                          border:     `1px solid ${ordSt==='ready'?'rgba(46,204,113,0.3)':'rgba(184,137,46,0.3)'}`,
                          display:'flex', alignItems:'center', gap:3,
                        }}>
                          {ordSt==='ready' ? <><CheckCircle2 size={11}/> LISTO</> : <><Flame size={11}/> PREP.</>}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      <div style={{height:80}}/>
    </div>
  );
}

/* ══════════════════════════════════════════════
   SCREEN: MENÚ
══════════════════════════════════════════════ */
/* Combina el catálogo estático (con las anulaciones de precio/imagen/
   disponible/oculto que edita el admin en Stock) con el catálogo dinámico
   (platos/bebidas creados desde AdminDashboard → Stock → "Agregar plato").
   Función única: la usan el menú Y el escáner de pedidos del cliente, así
   ambos ven exactamente los mismos productos, precios y disponibilidad. */
function combineMenu(invMap, customItems) {
  const im = invMap || {};
  const staticItems = MENU
    .map(m=>{
      const ov = im[m.id];
      if (ov && ov.hidden) return null; // "eliminado" desde Stock
      return ov
        ? { ...m, price: ov.price ?? m.price, img: ov.img || m.img, available: ov.available !== false }
        : { ...m, available: true };
    })
    .filter(Boolean);

  const custom = (customItems || []).map(ci => ({
    id: ci.id, cat: ci.cat, name: ci.name, price: ci.price,
    img: ci.img || IMG_PLACEHOLDER, portionTag: null, portionDesc: ci.description || '',
    available: ci.available !== false,
    variants: ci.variants || null, // tamaños (Fuente P./M./G.) — ver src/utils/variants.js
  }));

  return [...staticItems, ...custom];
}

function MenuScreen({selectedTable,tables,waiter,onAddItem,invMap,customItems,onScanOrder,onJoinTables}) {
  const [cat,setCat] = useState('Todos');
  const [q,setQ] = useState('');
  // Plato con tamaños (Fuente P./M./G.) cuyo selector está abierto
  const [sizeFor,setSizeFor] = useState(null);

  const allItems = useMemo(()=>combineMenu(invMap, customItems),[invMap,customItems]);

  const CATS = useMemo(()=>['Todos', ...new Set(allItems.map(i=>i.cat))],[allItems]);

  useEffect(()=>{ if(!CATS.includes(cat)) setCat('Todos'); },[CATS,cat]);

  const filtered = useMemo(()=>
    allItems.filter(m=>(cat==='Todos'||m.cat===cat)&&(!q||m.name.toLowerCase().includes(q.toLowerCase())))
  ,[allItems,cat,q]);

  if(!selectedTable) {
    return (
      <div className="screen anim-fadeUp" style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:12,padding:30}}>
        <Armchair size={52} strokeWidth={1.5} style={{opacity:.3}} />
        <div style={{fontSize:14,color:'var(--fog)',textAlign:'center'}}>Selecciona una mesa en la pestaña<br/><strong style={{color:'var(--amber)'}}>Mesas</strong> para agregar productos</div>
      </div>
    );
  }

  const zone = ZONES.find(z=>z.tables.includes(selectedTable))?.name || 'General';

  return (
    <div className="screen anim-fadeUp" style={{display:'flex',flexDirection:'column',overflow:'hidden'}}>
      {/* Selected table bar */}
      <div style={{
        background:'var(--ink2)',borderBottom:'1px solid var(--line)',
        padding:'10px 12px 10px 14px',display:'flex',alignItems:'center',gap:8,flexShrink:0
      }}>
        <div style={{display:'flex',flexDirection:'column',flex:1,minWidth:0}}>
          <div style={{fontSize:16,fontWeight:600,color:'var(--snow)',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>
            Mesa {selectedTable}{(() => { const u = tables.filter(t => t.unidaA === selectedTable).map(t => t.id); return u.length ? ` +${u.join(' +')}` : ''; })()}
          </div>
          <div style={{fontSize:12,color:'var(--mist)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{zone} · {waiter.name}</div>
        </div>
        {onJoinTables && (
          <button
            type="button"
            onClick={onJoinTables}
            title="Unir mesas para un grupo grande (una sola cuenta)"
            style={{
              display:'inline-flex',alignItems:'center',gap:4,flexShrink:0,
              minHeight:38,padding:'0 11px',borderRadius:10,cursor:'pointer',
              border:'1px solid var(--line2)',background:'var(--ink2)',
              color:'var(--snow)',fontSize:13,fontWeight:500,
            }}
          >Unir</button>
        )}
        {onScanOrder && (
          <button
            type="button"
            onClick={onScanOrder}
            title="Escanear el QR del pedido del cliente (carta digital)"
            style={{
              display:'inline-flex',alignItems:'center',gap:5,flexShrink:0,
              minHeight:38,padding:'0 11px',borderRadius:10,cursor:'pointer',
              border:'1px solid var(--line2)',background:'var(--ink2)',
              color:'var(--snow)',fontSize:13,fontWeight:500,
            }}
          ><ScanLine size={15}/> Escanear</button>
        )}
        <div style={{fontSize:14,color:'var(--snow)',fontWeight:600,flexShrink:0}}>
          {fmt((tables.find(t=>t.id===selectedTable)?.items||[]).reduce((s,i)=>s+i.price*i.qty,0))}
        </div>
      </div>

      {/* Search */}
      <div className="search-wrap" style={{paddingTop:8}}>
        <div className="search-bar">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
          <input placeholder="Buscar producto..." value={q} onChange={e=>setQ(e.target.value)}/>
          {q && <span style={{color:'var(--fog)',cursor:'pointer'}} onClick={()=>setQ('')}>×</span>}
        </div>
      </div>

      {/* Categories */}
      <div className="cats-scroll">
        {CATS.map(c=>(
          <div key={c} className={`cat-chip ${cat===c?'active':''}`} onClick={()=>setCat(c)}>
            {(() => {
              const Icon = c==='Brasas' ? Flame : c==='Fast Food' ? Sandwich : c==='Bebidas' ? CupSoda : c==='Tragos' ? Martini : UtensilsCrossed;
              return <Icon size={14} strokeWidth={2.25} style={{verticalAlign:'-2px', marginRight:4}} />;
            })()} {c}
          </div>
        ))}
      </div>

      {/* Items */}
      <div style={{flex:1,overflowY:'auto'}}>
        {filtered.length === 0 ? (
          <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:12,padding:'50px 20px'}}>
            <UtensilsCrossed size={52} strokeWidth={1.5} style={{opacity:.3}} />
            <div style={{fontSize:14,color:'var(--fog)',textAlign:'center'}}>
              {q || cat!=='Todos'
                ? <>Sin resultados para esta búsqueda</>
                : <>Aún no hay platos en el catálogo<br/><span style={{fontSize:12}}>Agrégalos desde el panel admin → Stock → "Agregar plato"</span></>
              }
            </div>
          </div>
        ) : (
        <div className="menu-list">
          {filtered.map(item=>{
            const disabled = item.available === false;
            return (
              <div
                key={item.id}
                className={`menu-item${disabled ? ' menu-item-disabled' : ''}`}
                onClick={()=>{ if(disabled) return; if(hasVariants(item)) setSizeFor(item.id); else onAddItem(item); }}
              >
                <div className="mi-emoji-wrap">
                  <img
                    src={item.img || IMG_PLACEHOLDER} alt={item.name} onError={imgFallback}
                    loading="lazy" decoding="async"
                    style={{width:'100%',height:'100%',objectFit:'cover',borderRadius:11, filter: disabled ? 'grayscale(75%)' : 'none', opacity: disabled ? .55 : 1}}
                  />
                  {item.portionTag && <div className="mi-portion-tag">{item.portionTag}</div>}
                  {disabled && <div className="mi-agotado-badge">AGOTADO</div>}
                </div>
                <div className="mi-info">
                  <div className="mi-name">{item.name}</div>
                  {item.portionDesc && <div className="mi-portion-desc">{item.portionDesc}</div>}
                  <div className="mi-cat">{item.cat}</div>
                </div>
                <div className="mi-right">
                  <div className="mi-price" style={hasVariants(item) ? {fontSize:12} : undefined}>{priceLabel(item, fmt)}</div>
                  <div className="mi-add">{disabled ? <X size={16} strokeWidth={3}/> : <Plus size={18} strokeWidth={3}/>}</div>
                </div>
              </div>
            );
          })}
          <div style={{height:80}}/>
        </div>
        )}
      </div>
      {(() => {
        const it = sizeFor ? allItems.find(x => x.id === sizeFor) : null;
        if (!it || !hasVariants(it)) return null;
        const tItems = tables.find(t=>t.id===selectedTable)?.items || [];
        return (
          <>
            <div className="sheet-backdrop" onClick={()=>setSizeFor(null)}/>
            <div className="cart-sheet" role="dialog" aria-modal="true" aria-label={`Tamaño de ${it.name}`}>
              <div className="sheet-handle"/>
              <div style={{padding:'14px 16px 6px'}}>
                <div style={{fontSize:16,fontWeight:800,color:'var(--snow)'}}>{it.name}</div>
                <div style={{fontSize:12,color:'var(--fog)',marginTop:2}}>Elige el tamaño</div>
              </div>
              <div style={{padding:'8px 16px 22px',display:'flex',flexDirection:'column',gap:8}}>
                {it.variants.map(v => {
                  const inCart = tItems.find(i => i.id === variantLineId(it.id, v.k))?.qty || 0;
                  return (
                    <button key={v.k}
                      onClick={()=>{ onAddItem(makeVariantItem(it, v)); setSizeFor(null); }}
                      style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,
                        padding:'14px 14px',borderRadius:12,cursor:'pointer',textAlign:'left',
                        border:`1px solid ${inCart ? 'var(--amber)' : 'var(--line2)'}`,
                        background:'var(--ink2)',color:'var(--snow)',fontSize:15,fontWeight:700}}>
                      <span>{v.label}{inCart>0 && <span style={{fontSize:11,color:'var(--amber)',marginLeft:6}}>×{inCart} en la mesa</span>}</span>
                      <span style={{color:'var(--amber)',fontWeight:800}}>{fmt(v.price)}</span>
                    </button>
                  );
                })}
                <button onClick={()=>setSizeFor(null)} style={{marginTop:4,padding:'12px',borderRadius:12,border:'1px solid var(--line2)',background:'transparent',color:'var(--fog)',fontSize:14,fontWeight:700,cursor:'pointer'}}>Cancelar</button>
              </div>
            </div>
          </>
        );
      })()}
    </div>
  );
}

/* ══════════════════════════════════════════════
   SCREEN: STATUS (mis mesas activas)
══════════════════════════════════════════════ */
/* ══════════════════════════════════════════════
   MODAL: UNIR MESAS (familias grandes)
   ══════════════════════════════════════════════
   La mesa seleccionada es la PRINCIPAL: ahí vive el pedido y la cuenta.
   Las mesas unidas quedan ocupadas ("Unida a 5") para todos los meseros y
   se liberan solas al cobrar la principal (migracion-mejoras-local.sql). */
function JoinTablesModal({ principal, tables, waiter, onJoin, onSeparate, onClose }) {
  const [sel, setSel]   = useState([]);
  const [busy, setBusy] = useState(false);
  const p = tables.find(t => t.id === principal);
  const unidas = tables.filter(t => t.unidaA === principal).map(t => t.id).sort((a, b) => a - b);
  const deOtro = p && p.occupied && p.waiterId && p.waiterId !== waiter.id;
  const esUnida = !!(p && p.unidaA);
  const libres = id => {
    const t = tables.find(x => x.id === id);
    return t && t.id !== principal && !t.occupied && !t.unidaA;
  };
  const toggle = id => setSel(prev => prev.includes(id) ? prev.filter(x => x !== id) : (prev.length >= 6 ? prev : [...prev, id]));
  const confirmar = async () => {
    if (busy || !sel.length) return;
    setBusy(true);
    const ok = await onJoin(sel);
    setBusy(false);
    if (ok) onClose();
  };
  const separar = async id => {
    if (busy) return;
    setBusy(true);
    await onSeparate(id);
    setBusy(false);
  };
  return (
    <>
      <div className="sheet-backdrop" onClick={() => !busy && onClose()}/>
      <div className="cart-sheet" role="dialog" aria-modal="true" aria-label="Unir mesas">
        <div className="sheet-handle"/>
        <div style={{padding:'14px 16px 6px'}}>
          <div style={{fontSize:16,fontWeight:800,color:'var(--snow)'}}>Unir mesas a la Mesa {principal}</div>
          <div style={{fontSize:12,color:'var(--fog)',marginTop:2,lineHeight:1.5}}>
            Una sola cuenta en la Mesa {principal}. Las mesas unidas se ven ocupadas para todos y se liberan solas al cobrar.
          </div>
        </div>
        <div style={{padding:'6px 16px 18px',overflowY:'auto'}}>
          {esUnida ? (
            <div style={{fontSize:13,color:'#DC2626',fontWeight:700}}>Esta mesa ya está unida a la Mesa {p.unidaA}. Ábrela desde allí.</div>
          ) : deOtro ? (
            <div style={{fontSize:13,color:'#DC2626',fontWeight:700}}>Esta mesa la atiende otro mesero.</div>
          ) : (
            <>
              {unidas.length > 0 && (
                <div style={{marginBottom:12}}>
                  <div style={{fontSize:11,fontWeight:800,color:'var(--fog)',letterSpacing:1,marginBottom:6}}>UNIDAS AHORA</div>
                  <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
                    {unidas.map(id => (
                      <button key={id} disabled={busy} onClick={() => separar(id)}
                        style={{padding:'8px 12px',borderRadius:10,border:'1px solid var(--line2)',background:'var(--ink2)',color:'var(--snow)',fontSize:13,fontWeight:700,cursor:'pointer'}}>
                        Mesa {id} · <span style={{color:'#DC2626'}}>Separar</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div style={{fontSize:11,fontWeight:800,color:'var(--fog)',letterSpacing:1,marginBottom:6}}>MESAS LIBRES PARA UNIR (máx. 6)</div>
              {ZONES.map(z => {
                const ids = z.tables.filter(libres);
                if (!ids.length) return null;
                return (
                  <div key={z.name} style={{marginBottom:10}}>
                    <div style={{fontSize:11,color:'var(--mist)',marginBottom:4}}>{z.name}</div>
                    <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
                      {ids.map(id => {
                        const on = sel.includes(id);
                        return (
                          <button key={id} onClick={() => toggle(id)}
                            style={{minWidth:52,padding:'10px 12px',borderRadius:10,cursor:'pointer',fontSize:14,fontWeight:800,
                              border:`2px solid ${on ? 'var(--amber)' : 'var(--line2)'}`,
                              background: on ? 'rgba(184,137,46,.15)' : 'var(--ink2)', color:'var(--snow)'}}>
                            {on ? '✓ ' : ''}{id}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              {!ZONES.some(z => z.tables.some(libres)) && (
                <div style={{fontSize:13,color:'var(--fog)'}}>No hay mesas libres para unir.</div>
              )}
            </>
          )}
          <div style={{display:'flex',gap:8,marginTop:14}}>
            <button onClick={onClose} disabled={busy}
              style={{flex:1,padding:12,borderRadius:12,border:'1px solid var(--line2)',background:'transparent',color:'var(--fog)',fontSize:14,fontWeight:700,cursor:'pointer'}}>Cerrar</button>
            {!esUnida && !deOtro && (
              <button onClick={confirmar} disabled={busy || !sel.length}
                style={{flex:2,padding:12,borderRadius:12,border:'none',fontSize:14,fontWeight:800,cursor: sel.length ? 'pointer' : 'not-allowed',
                  background: sel.length ? 'var(--brand-ink)' : 'var(--ink3)', color: sel.length ? 'var(--on-brand)' : 'var(--fog)'}}>
                {busy ? 'Uniendo…' : sel.length ? `Unir ${sel.length} mesa${sel.length > 1 ? 's' : ''}` : 'Elige mesas'}
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function StatusScreen({tables, waiter, ventasTurno, onGoToTable}) {
  const allOcc = tables.filter(t=>t.occupied && !t.unidaA); // las mesas unidas van con su principal
  const mine   = allOcc.filter(t=>t.waiterId===waiter.id);
  const others = allOcc.filter(t=>t.waiterId!==waiter.id);
  const myTotal= mine.reduce((s,t)=>s+t.items.reduce((ss,i)=>ss+i.price*i.qty,0),0);

  const waiterOf = wid => WAITERS.find(w=>w.id===wid);
  const getZone  = tid => ZONES.find(z=>z.tables.includes(tid))?.name || 'General';

  // Métricas del turno — derivadas del estado elevado en App (sin fetch propio)
  const turnoTotalVentas    = (ventasTurno||[]).reduce((s,v) => s + (v.total||0), 0);
  const turnoMesasAtendidas = new Set((ventasTurno||[]).map(v => v.mesa_nro)).size;
  const turnoMetodos        = resumenMetodosTurno(ventasTurno);

  return (
    <div className="screen anim-fadeUp">
      <div className="status-screen">

        {/* ── Panel de turno personal ── */}
        <div style={{
          background:'var(--ink2)',
          border:'1px solid var(--line)', borderRadius:'var(--r)',
          padding:'14px', marginBottom:10,
        }}>
          <div style={{fontSize:15,fontWeight:600,color:'var(--snow)',marginBottom:10}}>
            Mi turno actual
          </div>
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:8}}>
            <div style={{textAlign:'center',background:'var(--ink3)',border:'1px solid var(--line)',borderRadius:'var(--r2)',padding:'10px 4px'}}>
              <div style={{fontSize:20,fontWeight:600,color:'var(--snow)',lineHeight:1.1}}>
                {turnoMesasAtendidas}
              </div>
              <div style={{fontSize:12,color:'var(--mist)',marginTop:4}}>
                Mesas atendidas
              </div>
            </div>
            <div style={{textAlign:'center',background:'var(--ink3)',border:'1px solid var(--line)',borderRadius:'var(--r2)',padding:'10px 4px'}}>
              <div style={{fontSize:16,fontWeight:600,color:'var(--snow)',lineHeight:1.1,marginTop:3}}>
                {fmt(turnoTotalVentas)}
              </div>
              <div style={{fontSize:12,color:'var(--mist)',marginTop:4}}>
                Ventas del turno
              </div>
            </div>
            <div style={{textAlign:'center',background:'var(--ink3)',border:'1px solid var(--line)',borderRadius:'var(--r2)',padding:'10px 4px'}}>
              <div style={{fontSize:20,fontWeight:600,color:'var(--snow)',lineHeight:1.1}}>
                {mine.length}
              </div>
              <div style={{fontSize:12,color:'var(--mist)',marginTop:4}}>
                Mesas abiertas
              </div>
            </div>
          </div>
          {/* Desglose por método de pago */}
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,marginTop:8}}>
            {turnoMetodos.map(m => {
              const Icon = PAYMENT_ICON_SVG[m.key] || Banknote;
              return (
                <div key={m.key} style={{
                  display:'flex',alignItems:'center',gap:10,
                  background:'var(--ink3)',border:'1px solid var(--line)',
                  borderRadius:'var(--r2)',padding:'8px 10px',
                }}>
                  <Icon size={24} color="var(--snow)" />
                  <div style={{minWidth:0}}>
                    <div style={{fontSize:14,fontWeight:600,color:'var(--snow)'}}>
                      {fmt(m.total)}
                    </div>
                    <div style={{fontSize:12,color:'var(--mist)'}}>{m.label}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Stats del salón */}
        <div className="status-grid">
          <div className="status-card">
            <div className="status-card-val amber">{mine.length}</div>
            <div className="status-card-lbl">Mis mesas</div>
          </div>
          <div className="status-card">
            <div className="status-card-val amber">{fmt(myTotal)}</div>
            <div className="status-card-lbl">Consumo activo</div>
          </div>
          <div className="status-card">
            <div className="status-card-val crimson">{allOcc.length}</div>
            <div className="status-card-lbl">Salón ocupado</div>
          </div>
          <div className="status-card">
            <div className="status-card-val emerald">{30-allOcc.length}</div>
            <div className="status-card-lbl">Mesas libres</div>
          </div>
        </div>

        {/* My tables */}
        {mine.length > 0 && (
          <>
            <div className="zone-label" style={{marginLeft:0}}>Mis Mesas Activas</div>
            <div className="active-table-list" style={{marginBottom:16}}>
              {mine.map(t=>{
                const tTotal = t.items.reduce((s,i)=>s+i.price*i.qty,0);
                const tItems = t.items.reduce((s,i)=>s+i.qty,0);
                return (
                  <div key={t.id} className="active-table-card mine" onClick={()=>onGoToTable(t.id)}>
                    <div className="atc-num">{t.id}</div>
                    <div className="atc-info">
                      <div className="atc-name">Mesa {t.id} — {getZone(t.id)}</div>
                      <div className="atc-detail">{tItems} ítem{tItems!==1?'s':''} · abierta hace {elapsed(t.openAt)}</div>
                    </div>
                    <div className="atc-total">{fmt(tTotal)}</div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {mine.length === 0 && (
          <div style={{textAlign:'center',padding:'30px 20px',color:'var(--fog)',fontSize:12}}>
            <Armchair size={36} strokeWidth={1.5} style={{marginBottom:8,opacity:.4}} />
            Sin mesas activas a tu cargo
          </div>
        )}

        {/* Others */}
        {others.length > 0 && (
          <>
            <div className="zone-label" style={{marginLeft:0}}>Otros Meseros</div>
            <div className="active-table-list">
              {others.map(t=>{
                const tw = waiterOf(t.waiterId);
                const tTotal = t.items.reduce((s,i)=>s+i.price*i.qty,0);
                const tItems = t.items.reduce((s,i)=>s+i.qty,0);
                return (
                  <div key={t.id} className="active-table-card" onClick={()=>onGoToTable(t.id)}>
                    <div className="atc-num" style={{color:tw?.color||'var(--mist)'}}>{t.id}</div>
                    <div className="atc-info">
                      <div className="atc-name">Mesa {t.id} <span style={{color:tw?.color,fontSize:11}}>· {tw?.name}</span></div>
                      <div className="atc-detail">{tItems} ítems · {elapsed(t.openAt)}</div>
                    </div>
                    <div className="atc-total">{fmt(tTotal)}</div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div style={{height:20}}/>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   ACCESS DENIED MODAL
   Se muestra cuando el mesero intenta cerrar
   una mesa que no le pertenece.
══════════════════════════════════════════════ */
function AccessDeniedModal({mesa, owner, onClose}) {
  return (
    <div
      onClick={onClose}
      style={{
        position:'fixed', inset:0, zIndex:910,
        display:'flex', alignItems:'center', justifyContent:'center', padding:20,
        background:'rgba(0,0,0,.82)', backdropFilter:'blur(6px)',
        WebkitBackdropFilter:'blur(6px)',
        animation:'fadeIn .2s ease',
      }}
    >
      <div
        onClick={e=>e.stopPropagation()}
        style={{
          background:'var(--ink2)',
          border:'1px solid rgba(230,57,70,0.45)',
          borderRadius:20, padding:'30px 24px',
          width:'100%', maxWidth:320, textAlign:'center',
          animation:'scaleIn .25s var(--ease)',
        }}
      >
        <Ban size={50} strokeWidth={1.5} color="var(--crimson)" style={{marginBottom:12}} />
        <div style={{fontFamily:'var(--display)',fontSize:22,color:'var(--crimson)',
          marginBottom:6,letterSpacing:1}}>
          Acceso Denegado
        </div>
        <div style={{fontSize:14,color:'var(--snow)',marginBottom:12,fontWeight:700}}>
          Mesa {mesa}
        </div>
        <div style={{
          fontSize:12, color:'var(--mist)', lineHeight:1.7,
          background:'rgba(230,57,70,0.07)',
          border:'1px solid rgba(230,57,70,0.18)',
          borderRadius:10, padding:'12px 14px', marginBottom:22,
        }}>
          Esta mesa está siendo atendida por<br/>
          <strong style={{color:'var(--snow)',fontSize:14}}>{owner}</strong>.<br/>
          Solo el mesero responsable puede cerrarla.
        </div>
        <button
          onClick={onClose}
          style={{
            width:'100%', padding:'13px', borderRadius:10, border:'none',
            background:'linear-gradient(135deg,var(--crimson2),var(--crimson))',
            color:'#fff', fontWeight:800, fontSize:14, cursor:'pointer',
            boxShadow:'0 4px 16px rgba(230,57,70,0.3)',
          }}
        >
          Entendido
        </button>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   ESCANEAR PEDIDO — QR generado por el cliente en la carta digital
   ══════════════════════════════════════════════
   El QR solo trae "qué producto y cuántos" (src/utils/orderQr.js). Los
   nombres, precios y disponibilidad salen de `catalog` (combineMenu, lo
   mismo que ve el menú): un QR viejo o fabricado no puede cambiar un
   precio ni agregar algo que no exista o esté agotado. Nada entra al
   carrito sin que el mesero confirme la vista previa, y entra por la misma
   lógica que tocar un plato (handleAddScanned en App): rondas, envío a
   cocina, caja cerrada y cobro funcionan exactamente igual que siempre.
   La cámara se apaga SIEMPRE al cerrar, al leer un pedido o si algo falla. */
const SCAN_OLD_MS = 3 * 60 * 60 * 1000; // pedido generado hace más de 3 h → aviso

function ScanOrderModal({ mesa, table, waiter, catalog, onConfirm, onClose }) {
  const [phase, setPhase]   = useState('camera'); // camera | preview | error
  const [error, setError]   = useState('');
  const [hint, setHint]     = useState('');
  const [result, setResult] = useState(null);     // decodeOrderQr ok
  const videoRef  = useRef(null);
  const streamRef = useRef(null);
  const rafRef    = useRef(0);
  const fileRef   = useRef(null);
  const aliveRef  = useRef(true);
  const jsQRRef   = useRef(null);

  const stopCamera = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    const st = streamRef.current;
    streamRef.current = null;
    if (st) st.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
    if (videoRef.current) { try { videoRef.current.srcObject = null; } catch (_) {} }
  }, []);

  // El lector de QR se descarga solo al abrir el escáner (no pesa en la app)
  const loadDecoder = useCallback(async () => {
    if (!jsQRRef.current) {
      const mod = await import('jsqr');
      jsQRRef.current = mod.default || mod;
    }
    return jsQRRef.current;
  }, []);

  // Texto leído → vista previa, o aviso sin cerrar la cámara si no es válido
  const handleText = useCallback(text => {
    const r = decodeOrderQr(text);
    if (!r.ok) {
      setHint(r.reason === 'not-order'
        ? 'Ese código no es un pedido de la carta digital.'
        : 'No se pudo leer el pedido. Acerca o aleja un poco el celular.');
      return false;
    }
    stopCamera();
    setHint('');
    setResult(r);
    setPhase('preview');
    return true;
  }, [stopCamera]);

  // Cámara en vivo: se abre en la fase "camera" y se cierra al salir de ella
  useEffect(() => {
    aliveRef.current = true;
    if (phase !== 'camera') return;
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError(window.isSecureContext === false
          ? 'La cámara solo funciona con conexión segura (https). Abre la app desde el enlace publicado, o usa "Usar foto".'
          : 'Este navegador no permite usar la cámara. Usa la opción "Usar foto".');
        setPhase('error');
        return;
      }
      try {
        const jsQR = await loadDecoder();
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled || !aliveRef.current) { stream.getTracks().forEach(t => t.stop()); return; }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) { stopCamera(); return; }
        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        video.muted = true;
        await video.play().catch(() => {});

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        let last = 0;
        const tick = ts => {
          if (cancelled || !streamRef.current) return;
          rafRef.current = requestAnimationFrame(tick);
          if (ts - last < 140) return; // ~7 lecturas/s: fluido sin calentar el celular
          last = ts;
          const vw = video.videoWidth, vh = video.videoHeight;
          if (!vw || !vh || !ctx) return;
          const scale = Math.min(1, 720 / Math.max(vw, vh));
          const w = Math.round(vw * scale), h = Math.round(vh * scale);
          if (canvas.width !== w) canvas.width = w;
          if (canvas.height !== h) canvas.height = h;
          ctx.drawImage(video, 0, 0, w, h);
          let code = null;
          try { code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' }); }
          catch (_) { code = null; }
          if (code && code.data) handleText(code.data);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (e) {
        if (cancelled) return;
        stopCamera();
        const name = e && e.name;
        setError(
          name === 'NotAllowedError' || name === 'SecurityError'
            ? 'No hay permiso para usar la cámara. Actívalo en los ajustes del navegador (ícono junto a la dirección) o usa "Usar foto".'
            : name === 'NotFoundError' || name === 'OverconstrainedError'
              ? 'No se encontró una cámara en este dispositivo. Usa "Usar foto".'
              : name === 'NotReadableError'
                ? 'La cámara está siendo usada por otra app. Ciérrala e inténtalo de nuevo.'
                : 'No se pudo abrir la cámara. Usa "Usar foto".'
        );
        setPhase('error');
      }
    })();
    return () => { cancelled = true; stopCamera(); };
  }, [phase, loadDecoder, handleText, stopCamera]);

  // Al desmontar el modal (por cualquier vía) la cámara queda apagada
  useEffect(() => () => { aliveRef.current = false; stopCamera(); }, [stopCamera]);

  // Respaldo: leer el QR desde una foto (si la cámara en vivo no está disponible)
  const handleFile = async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let url = null;
    try {
      const jsQR = await loadDecoder();
      url = URL.createObjectURL(file);
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const scale = Math.min(1, 1200 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
      if (!code || !code.data) { setHint('No se encontró un código QR en la foto. Intenta con otra más nítida.'); return; }
      handleText(code.data);
    } catch (_) {
      setHint('No se pudo leer la foto. Intenta de nuevo.');
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  const retry = () => { setResult(null); setHint(''); setError(''); setPhase('camera'); };
  const close = () => { stopCamera(); onClose(); };

  // Vista previa: cruza el QR con el catálogo vigente del mesero
  const preview = useMemo(() => {
    if (!result) return null;
    // resolveCatalogItem entiende los tamaños ('<id>~m' → "Plato (Fuente M.)"
    // con el precio vigente de ese tamaño, nunca el que diga el QR).
    const rows = result.lines.map(l => {
      const prod = resolveCatalogItem(catalog || [], String(l.id));
      if (!prod) return { key: l.id, qty: l.qty, status: 'missing' };
      if (prod.available === false) return { key: l.id, qty: l.qty, prod, status: 'out' };
      return { key: l.id, qty: l.qty, prod, status: 'ok' };
    });
    const ok = rows.filter(r => r.status === 'ok');
    return {
      rows, ok,
      units: ok.reduce((s, r) => s + r.qty, 0),
      total: ok.reduce((s, r) => s + (Number(r.prod.price) || 0) * r.qty, 0),
      old: !!result.createdAt && Date.now() - result.createdAt > SCAN_OLD_MS,
    };
  }, [result, catalog]);

  const otherOwner = table && table.occupied && waiter && table.waiterId && table.waiterId !== waiter.id
    ? (table.waiterName || 'otro mesero') : null;

  const btn = (bg, color, border) => ({
    flex:1, padding:'13px', borderRadius:12, border: border || 'none', background:bg, color,
    fontWeight:800, fontSize:14, cursor:'pointer', display:'inline-flex', alignItems:'center', justifyContent:'center', gap:6,
  });
  const canAdd = !!(preview && preview.ok.length);

  return (
    <div onClick={close} style={{
      position:'fixed', inset:0, zIndex:920, display:'flex', alignItems:'center', justifyContent:'center',
      padding:16, background:'rgba(0,0,0,.82)', backdropFilter:'blur(6px)', WebkitBackdropFilter:'blur(6px)',
      animation:'fadeIn .2s ease',
    }}>
      <div onClick={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Escanear pedido" style={{
        background:'var(--ink2)', border:'1px solid var(--line2)', borderRadius:20,
        width:'100%', maxWidth:400, maxHeight:'92vh', display:'flex', flexDirection:'column', overflow:'hidden',
        animation:'scaleIn .25s var(--ease)',
      }}>
        <div style={{display:'flex',alignItems:'center',gap:10,padding:'14px 16px',borderBottom:'1px solid var(--line)'}}>
          <ScanLine size={20} color="var(--amber2)"/>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontFamily:'var(--display)',fontSize:20,letterSpacing:1,color:'var(--snow)',lineHeight:1}}>Escanear pedido</div>
            <div style={{fontSize:11,color:'var(--fog)',marginTop:2}}>Mesa {mesa} · QR de la carta digital del cliente</div>
          </div>
          <button onClick={close} aria-label="Cerrar" style={{background:'none',border:'none',cursor:'pointer',color:'var(--fog)',display:'grid',placeItems:'center',padding:4}}><X size={20}/></button>
        </div>

        <div style={{overflowY:'auto',flex:1}}>
          {phase === 'camera' && (
            <div style={{padding:16}}>
              <div style={{position:'relative',width:'100%',aspectRatio:'1',borderRadius:16,overflow:'hidden',background:'#000'}}>
                <video ref={videoRef} playsInline muted style={{width:'100%',height:'100%',objectFit:'cover'}}/>
                <div style={{position:'absolute',inset:'14%',border:'3px solid rgba(184,137,46,.95)',borderRadius:18,boxShadow:'0 0 0 9999px rgba(0,0,0,.35)'}}/>
              </div>
              <div style={{fontSize:12.5,color:'var(--mist)',textAlign:'center',marginTop:12,lineHeight:1.5}}>
                Apunta al código QR que el cliente muestra en <strong>"Mostrar al mesero"</strong>.
              </div>
              {hint && <div style={{fontSize:12,color:'var(--crimson2)',textAlign:'center',marginTop:8}}>{hint}</div>}
            </div>
          )}

          {phase === 'error' && (
            <div style={{padding:'26px 20px',textAlign:'center'}}>
              <CameraOff size={44} strokeWidth={1.5} color="var(--fog)" style={{marginBottom:10}}/>
              <div style={{fontSize:13,color:'var(--mist)',lineHeight:1.6}}>{error}</div>
              {hint && <div style={{fontSize:12,color:'var(--crimson2)',marginTop:8}}>{hint}</div>}
            </div>
          )}

          {phase === 'preview' && preview && (
            <div style={{padding:'12px 16px 4px'}}>
              {preview.old && (
                <div style={{display:'flex',gap:8,alignItems:'flex-start',fontSize:12,color:'var(--amber3)',background:'rgba(184,137,46,.1)',border:'1px solid rgba(184,137,46,.3)',borderRadius:10,padding:'8px 10px',marginBottom:10}}>
                  <AlertTriangle size={14} style={{flexShrink:0,marginTop:1}}/> Este pedido se generó hace más de 3 horas. Confírmalo con el cliente.
                </div>
              )}
              {otherOwner && (
                <div style={{display:'flex',gap:8,alignItems:'flex-start',fontSize:12,color:'var(--crimson2)',background:'rgba(239,68,68,.08)',border:'1px solid rgba(239,68,68,.25)',borderRadius:10,padding:'8px 10px',marginBottom:10}}>
                  <AlertTriangle size={14} style={{flexShrink:0,marginTop:1}}/> La Mesa {mesa} está a cargo de {otherOwner}. Verifica que sea la mesa correcta.
                </div>
              )}
              {preview.rows.map(r => (
                <div key={r.key} style={{display:'flex',alignItems:'center',gap:10,padding:'10px 0',borderBottom:'1px solid var(--line)',opacity:r.status==='ok'?1:.6}}>
                  <div style={{fontFamily:'var(--mono)',fontWeight:700,color:'var(--amber2)',minWidth:30}}>{r.qty}×</div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:13.5,fontWeight:700,color:'var(--snow)',overflowWrap:'anywhere'}}>
                      {r.prod ? r.prod.name : 'Producto que ya no existe'}
                    </div>
                    {r.status === 'out' && <div style={{fontSize:11,color:'var(--crimson2)',fontWeight:700}}>Agotado · no se agregará</div>}
                    {r.status === 'missing' && <div style={{fontSize:11,color:'var(--crimson2)',fontWeight:700}}>Fue retirado de la carta · no se agregará</div>}
                  </div>
                  {r.status === 'ok' && (
                    <div style={{fontFamily:'var(--mono)',fontSize:12.5,color:'var(--mist)',whiteSpace:'nowrap'}}>{fmt((Number(r.prod.price)||0) * r.qty)}</div>
                  )}
                </div>
              ))}
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',padding:'12px 0 6px'}}>
                <span style={{fontSize:13,fontWeight:700,color:'var(--mist)'}}>{preview.units} {preview.units===1?'producto':'productos'} a agregar</span>
                <span style={{fontFamily:'var(--mono)',fontSize:17,fontWeight:800,color:'var(--amber2)'}}>{fmt(preview.total)}</span>
              </div>
              <div style={{fontSize:11,color:'var(--fog)',paddingBottom:8,lineHeight:1.5}}>
                Precios actuales de la carta. Se agregan al carrito de la Mesa {mesa}; luego lo envías a cocina como siempre.
              </div>
            </div>
          )}
        </div>

        <div style={{display:'flex',gap:8,padding:'12px 16px calc(12px + env(safe-area-inset-bottom))',borderTop:'1px solid var(--line)'}}>
          <input ref={fileRef} type="file" accept="image/*" onChange={handleFile} style={{display:'none'}}/>
          {phase === 'preview' ? (
            <>
              <button onClick={retry} style={btn('transparent','var(--snow)','1px solid var(--line2)')}><ScanLine size={16}/> Otro</button>
              <button
                onClick={() => { if (canAdd) onConfirm(mesa, preview.ok.map(r => ({ prod: r.prod, qty: r.qty }))); }}
                disabled={!canAdd}
                style={{...btn('var(--brand-ink)','var(--on-brand)'), opacity: canAdd ? 1 : .5, flex:2}}
              ><Check size={16}/> Agregar al carrito</button>
            </>
          ) : (
            <>
              <button onClick={() => fileRef.current && fileRef.current.click()} style={btn('transparent','var(--snow)','1px solid var(--line2)')}><ImagePlus size={16}/> Usar foto</button>
              {phase === 'error'
                ? <button onClick={retry} style={btn('var(--brand-ink)','var(--on-brand)')}><RotateCw size={16}/> Reintentar</button>
                : <button onClick={close} style={btn('transparent','var(--fog)','1px solid var(--line2)')}>Cancelar</button>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   PAYMENT MODAL — Efectivo / Yape
══════════════════════════════════════════════ */
// onConfirm recibe: un string (pago simple, igual que siempre) o
// { mixto:true, legs:[{metodo,monto}] } (pago dividido — ver PAYMENT_METHODS_M
// y migracion-pago-mixto.sql arriba).
function PaymentModal({mesa, items, waiter, zone, onConfirm, onClose, packaging = null}) {
  const [method,  setMethod]  = useState(null);
  const [loading, setLoading] = useState(false);
  const [split,   setSplit]   = useState(false);
  const [legAmounts, setLegAmounts] = useState({});
  const [splitError, setSplitError] = useState('');
  const pkTotalPay = packaging ? packagingTotal(packaging.count, packaging.unit) : 0;
  const total = Math.round((itemsTotal(items) + pkTotalPay) * 100) / 100;

  const legs = Object.entries(legAmounts)
    .filter(([, v]) => v !== '' && v != null)
    .map(([metodo, monto]) => ({ metodo, monto: Number(monto) }));
  const splitSum   = legs.reduce((s, l) => s + (Number(l.monto) || 0), 0);
  const splitCheck = legs.length ? validateBreakdownM(legs, total) : { ok: false, message: '' };

  const toggleSplit = () => { setSplit(s => !s); setMethod(null); setSplitError(''); };

  const handleConfirm = async () => {
    if (split) {
      const check = validateBreakdownM(legs, total);
      if (!check.ok) { setSplitError(check.message); return; }
      setLoading(true);
      await onConfirm({ mixto: true, legs: check.legs });
      setLoading(false);
      return;
    }
    if (!method) return;
    setLoading(true);
    await onConfirm(method);
    setLoading(false);
  };

  const biz        = useBiz(); // número/titular/QR de Yape — se editan en Ajustes del admin

  return (
    <div className="ticket-modal" onClick={onClose}>
      <div className="ticket-box" onClick={e => e.stopPropagation()} style={{maxWidth:320}}>

        {/* Header */}
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,marginBottom:2}}>
          <div style={{fontSize:20,fontWeight:600,letterSpacing:'-0.01em',color:'var(--snow)'}}>
            Cobrar Mesa {mesa}
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar"
            style={{width:40,height:40,borderRadius:12,border:'none',background:'var(--ink4)',color:'var(--snow)',
              display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer',flexShrink:0}}>
            <X size={18}/>
          </button>
        </div>
        <div style={{fontSize:13,color:'var(--mist)',marginBottom:14}}>
          {zone} · {waiter.name}
        </div>

        {/* Total */}
        <div style={{
          background:'var(--ink4)', borderRadius:'var(--r)', padding:'14px 16px', marginBottom:16,
          display:'flex', flexDirection:'column', gap:2,
        }}>
          <span style={{fontSize:13,color:'var(--mist)'}}>Total a cobrar</span>
          <span style={{fontSize:32,fontWeight:600,letterSpacing:'-0.02em',color:'var(--snow)',lineHeight:1.15}}>
            S/ {total.toFixed(2)}
          </span>
          {pkTotalPay > 0 && <span style={{fontSize:12,color:'var(--mist)'}}>Incluye {clampPackagingCount(packaging.count)} envase(s): S/ {pkTotalPay.toFixed(2)}</span>}
        </div>

        {/* Selección de método */}
        {!split && (
          <>
            <div style={{fontSize:13,fontWeight:600,color:'var(--mist)',marginBottom:8}}>
              Método de pago
            </div>
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,marginBottom:12}}>
              {PAYMENT_METHODS_M.map(m => {
                const sel = method === m.key;
                return (
                  <button
                    type="button"
                    key={m.key}
                    onClick={() => setMethod(m.key)}
                    aria-pressed={sel}
                    style={{
                      minHeight:58, padding:'10px 12px', borderRadius:'var(--r2)', cursor:'pointer',
                      display:'flex', alignItems:'center', gap:10, textAlign:'left',
                      border: sel ? '2px solid var(--brand-ink)' : '1px solid var(--line2)',
                      background:'var(--ink2)', color:'var(--snow)',
                      fontSize:15, fontWeight: sel ? 600 : 500,
                    }}>
                    {(() => { const MIcon = PAYMENT_ICON_SVG[m.key]; return <MIcon size={28} strokeWidth={1.75} color="var(--snow)" />; })()}
                    <span style={{flex:1}}>{m.label}</span>
                    {sel && <Check size={18} strokeWidth={2.4} aria-hidden="true"/>}
                  </button>
                );
              })}
            </div>
          </>
        )}

        <button
          type="button"
          onClick={toggleSplit}
          style={{
            display:'flex', alignItems:'center', gap:8,
            width:'100%', minHeight:44, padding:'0 2px', marginBottom:12, borderRadius:10,
            border:'none', background:'transparent',
            color: split ? 'var(--snow)' : 'var(--amber)', fontSize:14, fontWeight:600, cursor:'pointer',
          }}
        >{split ? <><X size={16}/> Cancelar pago dividido</> : <><Split size={16}/> Dividir entre varios métodos</>}</button>

        {split && (
          <div style={{marginBottom:16}}>
            <div style={{display:'flex',flexDirection:'column',gap:8}}>
              {PAYMENT_METHODS_M.map(m => (
                <div key={m.key} style={{display:'flex',alignItems:'center',gap:10}}>
                  <span style={{width:104,fontSize:14,fontWeight:500,color:'var(--snow)',display:'flex',alignItems:'center',gap:8}}>
                    {(() => { const MIcon = PAYMENT_ICON_SVG[m.key]; return <MIcon size={22} strokeWidth={2} />; })()} {m.label}
                  </span>
                  <span style={{color:'var(--mist)',fontSize:14}}>S/</span>
                  <input
                    type="number" min="0" step="0.10" inputMode="decimal"
                    aria-label={`Monto en ${m.label}`}
                    value={legAmounts[m.key] ?? ''}
                    onChange={e => { setLegAmounts(prev => ({...prev, [m.key]: e.target.value})); setSplitError(''); }}
                    placeholder="0.00"
                    style={{
                      flex:1, minWidth:0, background:'var(--ink2)', border:'1px solid var(--line2)', borderRadius:10,
                      padding:'10px 12px', color:'var(--snow)', fontSize:15, outline:'none', boxSizing:'border-box',
                    }}
                  />
                </div>
              ))}
            </div>
            <div style={{
              display:'flex', justifyContent:'space-between', marginTop:10, padding:'10px 12px',
              borderRadius:10, fontSize:14, fontWeight:600,
              background: splitCheck.ok ? 'var(--ok-soft)' : 'var(--ink4)',
              color: splitCheck.ok ? 'var(--emerald2)' : 'var(--mist)',
            }}>
              <span>Suma: S/ {splitSum.toFixed(2)}</span>
              <span>Total: S/ {total.toFixed(2)}</span>
            </div>
            {(splitError || (legs.length > 0 && !splitCheck.ok)) && (
              <div role="alert" style={{marginTop:8,fontSize:13,color:'var(--crimson2)',display:'flex',alignItems:'center',gap:6}}><AlertTriangle size={14}/> {splitError || splitCheck.message}</div>
            )}
          </div>
        )}

        {/* Detalle Yape */}
        {!split && method === 'yape' && (
          <div style={{
            background:'var(--ink3)', border:'1px solid var(--line)',
            borderRadius:'var(--r)', padding:16, marginBottom:16, textAlign:'center',
            animation:'scaleIn .22s var(--ease)',
          }}>
            {/* QR real subido por el admin (Ajustes → Datos del Negocio y Yape);
                si aún no hay uno cargado se mantiene el dibujo de relleno de siempre. */}
            {biz.yapeQrUrl ? (
              <div style={{
                width:210, height:210, maxWidth:'100%', margin:'0 auto 12px',
                background:'#fff', borderRadius:10, padding:8,
                display:'flex', alignItems:'center', justifyContent:'center',
                boxShadow:'0 4px 20px rgba(116,46,255,0.25)',
              }}>
                <img
                  src={biz.yapeQrUrl} alt="QR de Yape" onError={imgFallback}
                  style={{maxWidth:'100%', maxHeight:'100%', objectFit:'contain'}}
                />
              </div>
            ) : (
            <div style={{
              width:150, height:150, margin:'0 auto 12px',
              background:'#fff', borderRadius:10, padding:8,
              display:'flex', alignItems:'center', justifyContent:'center',
              boxShadow:'0 4px 20px rgba(116,46,255,0.25)',
            }}>
              <svg viewBox="0 0 100 100" width="134" height="134" xmlns="http://www.w3.org/2000/svg">
                {/* QR placeholder pattern */}
                <rect width="100" height="100" fill="white"/>
                <rect x="5"  y="5"  width="35" height="35" rx="3" fill="none" stroke="#742eff" strokeWidth="4"/>
                <rect x="13" y="13" width="19" height="19" rx="1" fill="#742eff"/>
                <rect x="60" y="5"  width="35" height="35" rx="3" fill="none" stroke="#742eff" strokeWidth="4"/>
                <rect x="68" y="13" width="19" height="19" rx="1" fill="#742eff"/>
                <rect x="5"  y="60" width="35" height="35" rx="3" fill="none" stroke="#742eff" strokeWidth="4"/>
                <rect x="13" y="68" width="19" height="19" rx="1" fill="#742eff"/>
                <rect x="60" y="60" width="8"  height="8"  fill="#742eff"/>
                <rect x="72" y="60" width="8"  height="8"  fill="#742eff"/>
                <rect x="84" y="60" width="8"  height="8"  fill="#742eff"/>
                <rect x="60" y="72" width="8"  height="8"  fill="#742eff"/>
                <rect x="84" y="72" width="8"  height="8"  fill="#742eff"/>
                <rect x="60" y="84" width="8"  height="8"  fill="#742eff"/>
                <rect x="72" y="84" width="8"  height="8"  fill="#742eff"/>
                <rect x="84" y="84" width="8"  height="8"  fill="#742eff"/>
                <rect x="44" y="5"  width="8"  height="8"  fill="#742eff"/>
                <rect x="44" y="17" width="8"  height="8"  fill="#742eff"/>
                <rect x="44" y="29" width="8"  height="8"  fill="#742eff"/>
                <rect x="5"  y="44" width="8"  height="8"  fill="#742eff"/>
                <rect x="17" y="44" width="8"  height="8"  fill="#742eff"/>
                <rect x="29" y="44" width="8"  height="8"  fill="#742eff"/>
                <rect x="44" y="44" width="8"  height="8"  fill="#742eff"/>
                <rect x="56" y="44" width="8"  height="8"  fill="#742eff"/>
              </svg>
            </div>
            )}
            <div style={{fontSize:13,color:'var(--mist)',marginBottom:6,display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
              <img className="pay-icon brand" src="img/pagos/yape.png" alt="" width={18} height={18}/> Escanea con Yape
            </div>
            {biz.yapeNumero && (
              <div style={{fontSize:22,color:'var(--snow)',fontWeight:600,letterSpacing:'0.04em',display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
                {biz.yapeNumero}
              </div>
            )}
            {biz.yapeTitular && (
              <div style={{fontSize:12,color:'var(--mist)',marginTop:4}}>
                Titular: <strong style={{color:'var(--snow)'}}>{biz.yapeTitular}</strong>
              </div>
            )}
            <div style={{
              marginTop:10, fontSize:26, fontWeight:600, color:'var(--snow)',
              letterSpacing:'-0.02em',
            }}>
              S/ {total.toFixed(2)}
            </div>
          </div>
        )}

        {/* Botón confirmar */}
        {(split ? legs.length > 0 : !!method) && (
          <button
            onClick={handleConfirm}
            disabled={loading || (split && !splitCheck.ok)}
            style={{
              width:'100%', minHeight:52, padding:'14px 0', borderRadius:'var(--r2)', border:'none',
              fontWeight:600, fontSize:16,
              cursor: (loading || (split && !splitCheck.ok)) ? 'not-allowed' : 'pointer',
              marginBottom:8, transition:'all .2s',
              opacity: loading ? .7 : (split && !splitCheck.ok) ? .5 : 1,
              background: 'var(--brand-ink)',
              color: 'var(--on-brand)',
              display:'flex', alignItems:'center', justifyContent:'center', gap:7,
            }}>
            {loading
              ? <><Loader2 size={16} style={{animation:'spin .8s linear infinite'}}/> Procesando...</>
              : split
                ? <><Check size={16}/> Confirmar pago dividido (S/ {splitSum.toFixed(2)})</>
                : method === 'yape'
                  ? <><Check size={16}/> Pago por Yape realizado con éxito</>
                  : method === 'efectivo'
                    ? <><Check size={16}/> Confirmar pago en Efectivo</>
                    : <><Check size={16}/> Confirmar pago en {PAYMENT_METHODS_M.find(m => m.key === method)?.label}</>
            }
          </button>
        )}

        <button className="cm-btn secondary" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   PANEL DE IMPRESORAS — 1 o más, por estación
   ══════════════════════════════════════════════
   Cada impresora se empareja por Bluetooth (igual que siempre) y se le
   puede asignar una o más categorías del menú (ej. "Tragos" → Barra). La
   que esté marcada ★ predeterminada recibe todo lo que ninguna otra
   reclame. Con 1 sola impresora (el caso de siempre) no hace falta tocar
   nada aquí — sigue recibiendo todo, exactamente como antes.
══════════════════════════════════════════════ */
function PrintersModal({ categories, onClose }) {
  usePrintersVersion(); // re-renderiza este modal cuando cambia cualquier impresora
  const [newLabel, setNewLabel] = useState('');
  const [busyId, setBusyId] = useState(null);
  const printers = PrinterRegistry.list();

  async function handleConnect(id) {
    setBusyId(id);
    await PrinterRegistry.connectOrReconnectSlot(id, () => {});
    setBusyId(null);
  }
  // Elegir OTRA impresora para esta ranura (abre siempre el selector)
  async function handleChange(id) {
    setBusyId(id);
    await PrinterRegistry.connectSlot(id, () => {});
    setBusyId(null);
  }
  const autoOk = PrinterRegistry.supportsAutoReconnect();

  async function handleAdd() {
    const label = newLabel.trim() || `Impresora ${printers.length + 1}`;
    const slot = PrinterRegistry.addSlot(label);
    setNewLabel('');
    setBusyId(slot.id);
    await PrinterRegistry.connectSlot(slot.id, () => {});
    setBusyId(null);
  }

  function toggleCategory(printerId, cat) {
    const p = printers.find(x => x.id === printerId);
    if (!p) return;
    const has = p.categories.includes(cat);
    PrinterRegistry.setCategories(printerId, has ? p.categories.filter(c => c !== cat) : [...p.categories, cat]);
  }

  return (
    <div
      onClick={onClose}
      style={{
        position:'fixed', inset:0, zIndex:920,
        display:'flex', alignItems:'center', justifyContent:'center', padding:16,
        background:'rgba(0,0,0,.82)', backdropFilter:'blur(6px)', WebkitBackdropFilter:'blur(6px)',
        animation:'fadeIn .2s ease',
      }}
    >
      <div
        onClick={e=>e.stopPropagation()}
        style={{
          background:'var(--ink2)', border:'1px solid var(--line2)', borderRadius:18,
          padding:'22px 18px', width:'100%', maxWidth:420, maxHeight:'85vh', overflowY:'auto',
          animation:'scaleIn .25s var(--ease)',
        }}
      >
        <div style={{fontFamily:'var(--display)',fontSize:19,color:'var(--amber)',marginBottom:4,display:'flex',alignItems:'center',gap:7}}><Settings size={18}/> Ajustes · Impresoras</div>
        <div style={{
          fontSize:11, lineHeight:1.5, marginBottom:12, padding:'8px 10px', borderRadius:10,
          border:`1px solid ${autoOk ? 'rgba(22,163,74,.35)' : 'rgba(217,119,6,.35)'}`,
          background: autoOk ? 'rgba(22,163,74,.08)' : 'rgba(217,119,6,.08)',
          color: autoOk ? '#16A34A' : 'var(--amber)',
        }}>
          {autoOk
            ? '✓ La impresora queda guardada en este celular: al salir y volver a entrar se reconecta sola (debe estar encendida y cerca).'
            : 'Este navegador no permite reconectar solo: al volver a entrar toca "Conectar" una vez (ya no hace falta buscarla de nuevo si el navegador la recuerda). Usa Chrome actualizado.'}
        </div>
        <div style={{fontSize:11,color:'var(--mist)',marginBottom:14,lineHeight:1.5}}>
          Cada impresora puede encargarse de una o más categorías del menú (ej. "Tragos" → Barra).
          La marcada ★ predeterminada recibe todo lo que ninguna otra reclame.
        </div>

        {printers.map(p => (
          <div key={p.id} style={{
            background:'var(--ink3)', border:`1px solid ${p.connected?'rgba(22,163,74,.45)':'var(--line2)'}`,
            borderRadius:12, padding:'12px 12px', marginBottom:10,
          }}>
            <div style={{display:'flex', alignItems:'center', gap:8, marginBottom:8}}>
              <input
                value={p.label}
                onChange={e => PrinterRegistry.rename(p.id, e.target.value)}
                style={{
                  flex:1, background:'transparent', border:'none', outline:'none',
                  color:'var(--snow)', fontSize:14, fontWeight:700,
                }}
              />
              <button
                onClick={() => PrinterRegistry.setDefault(p.id)}
                title={p.isDefault ? 'Predeterminada' : 'Marcar como predeterminada'}
                style={{
                  width:26, height:26, borderRadius:8, border:'1px solid var(--line2)',
                  background: p.isDefault ? 'rgba(217,119,6,.18)' : 'var(--ink2)',
                  color: p.isDefault ? 'var(--amber)' : 'var(--fog)', cursor:'pointer',
                  display:'flex', alignItems:'center', justifyContent:'center',
                }}
              ><Star size={14} fill={p.isDefault ? 'currentColor' : 'none'} /></button>
            </div>

            <div style={{display:'flex', flexWrap:'wrap', gap:6, marginBottom:10}}>
              {categories.length === 0 && (
                <span style={{fontSize:10,color:'var(--ghost)'}}>Sin categorías en el menú todavía</span>
              )}
              {categories.map(cat => {
                const active = p.categories.includes(cat);
                return (
                  <span
                    key={cat}
                    onClick={() => toggleCategory(p.id, cat)}
                    style={{
                      fontSize:10, fontWeight:700, padding:'4px 9px', borderRadius:12, cursor:'pointer',
                      border:`1px solid ${active?'var(--amber)':'var(--line2)'}`,
                      background: active ? 'rgba(217,119,6,.14)' : 'transparent',
                      color: active ? 'var(--amber)' : 'var(--fog)',
                    }}
                  >{cat}</span>
                );
              })}
            </div>

            <div style={{display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, marginBottom:10}}>
              <span style={{fontSize:11, color:'var(--fog)', fontWeight:700}}>Ancho del papel</span>
              <select
                value={p.paper}
                onChange={e => PrinterRegistry.setPaper(p.id, e.target.value)}
                aria-label={`Ancho del papel de ${p.label}`}
                style={{
                  background:'var(--ink2)', border:'1px solid var(--line2)', borderRadius:8,
                  padding:'6px 8px', color:'var(--snow)', fontSize:12, outline:'none',
                }}
              >
                <option value="auto">Automático ({p.cols === 48 ? '80 mm' : '58 mm'})</option>
                <option value="58">58 mm (32 columnas)</option>
                <option value="80">80 mm (48 columnas)</option>
              </select>
            </div>

            <div style={{display:'flex', alignItems:'center', gap:8}}>
              <button
                onClick={() => p.connected ? PrinterRegistry.disconnectSlot(p.id) : handleConnect(p.id)}
                disabled={busyId === p.id}
                style={{
                  flex:1, padding:'8px 10px', borderRadius:8, border:'none', fontSize:12, fontWeight:800,
                  cursor: busyId === p.id ? 'not-allowed' : 'pointer',
                  background: p.connected ? 'var(--err-soft)' : 'var(--brand-ink)',
                  color: p.connected ? 'var(--crimson2)' : 'var(--on-brand)',
                  display:'flex', alignItems:'center', justifyContent:'center', gap:6,
                }}
              >{busyId === p.id
                  ? <><Loader2 size={14} style={{animation:'spin .8s linear infinite'}}/> Conectando…</>
                  : p.connected ? <><Check size={14}/> Conectada — Desconectar</> : <><Bluetooth size={14}/> {p.deviceId ? 'Reconectar' : 'Conectar'}</>}</button>
              {printers.length > 1 && (
                <button
                  onClick={() => { if (window.confirm(`¿Quitar "${p.label}"?`)) PrinterRegistry.removeSlot(p.id); }}
                  title="Quitar impresora"
                  style={{
                    width:34, height:34, borderRadius:8, border:'1px solid var(--line2)',
                    background:'var(--ink2)', color:'#DC2626', cursor:'pointer',
                    display:'flex', alignItems:'center', justifyContent:'center',
                  }}
                ><Trash2 size={14}/></button>
              )}
            </div>
            {p.deviceName && (
              <div style={{display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, marginTop:8, fontSize:10, color:'var(--fog)'}}>
                <span style={{overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap'}}>
                  Guardada: <b style={{color:'var(--mist)'}}>{p.deviceName}</b>
                </span>
                <button
                  onClick={() => handleChange(p.id)}
                  disabled={busyId !== null}
                  style={{background:'none', border:'none', color:'var(--amber)', fontSize:10, fontWeight:800, cursor:'pointer', padding:0, flexShrink:0}}
                >Cambiar impresora</button>
              </div>
            )}
          </div>
        ))}

        {/* Campo + botón: comparten el ancho y, si no caben (teléfonos
            angostos), el botón baja a su propia fila a todo lo ancho —
            antes el botón no podía encogerse y se salía del marco. */}
        <div style={{display:'flex', flexWrap:'wrap', gap:8, marginTop:4, marginBottom:14}}>
          <input
            value={newLabel}
            onChange={e => setNewLabel(e.target.value)}
            placeholder="Nombre, ej: Barra"
            aria-label="Nombre de la nueva impresora"
            maxLength={24}
            style={{
              flex:'1 1 150px', minWidth:0, boxSizing:'border-box', minHeight:46,
              background:'var(--ink2)', border:'1px solid var(--line2)', borderRadius:'var(--r2)',
              padding:'10px 12px', color:'var(--snow)', fontSize:15, outline:'none',
            }}
          />
          <button
            type="button"
            onClick={handleAdd}
            disabled={busyId !== null}
            style={{
              flex:'1 1 170px', minWidth:0, boxSizing:'border-box', minHeight:46,
              padding:'10px 14px', borderRadius:'var(--r2)', fontSize:14, fontWeight:600,
              background:'var(--ink2)', border:'1px solid var(--line2)', color:'var(--snow)',
              cursor: busyId !== null ? 'not-allowed' : 'pointer', opacity: busyId !== null ? .6 : 1,
              display:'flex', alignItems:'center', justifyContent:'center', gap:8,
            }}
          ><PlusCircle size={17}/> Agregar y emparejar</button>
        </div>

        <button className="cm-btn secondary" onClick={onClose}>Cerrar</button>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   TICKET MODAL
══════════════════════════════════════════════ */
function TicketModal({mesa,items,waiter,zone,btConnected,netActive,cols,onPrint,onClose,packaging=null}) {
  const ticket  = buildTicketStr(mesa, items, waiter.name, zone, cols, { packaging });               // impresora térmica
  const preview = buildTicketStr(mesa, items, waiter.name, zone, cols, { plain: true, packaging }); // pantalla / navegador
  return (
    <div className="ticket-modal" onClick={onClose}>
      <div className="ticket-box" onClick={e=>e.stopPropagation()}>
        <div style={{fontFamily:'var(--display)',fontSize:20,color:'var(--amber)',marginBottom:3,display:'flex',alignItems:'center',gap:7}}>
          <Printer size={18}/> Pre-cuenta
        </div>
        <div style={{fontSize:11,color:'var(--mist)',marginBottom:14}}>Mesa {mesa} · {zone}</div>
        <div className="ticket-paper">{preview}</div>
        <button className="cm-btn confirm" onClick={()=>onPrint(ticket, preview)} style={{display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
          {netActive ? <><Printer size={16}/> Imprimir en tiketera (red)</>
            : btConnected ? <><Printer size={16}/> Imprimir vía Bluetooth</> : <><Check size={16}/> Listo</>}
        </button>
        <button className="cm-btn secondary" onClick={onClose}>Cerrar</button>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   SUCCESS FLASH
══════════════════════════════════════════════ */
function SuccessFlash({msg,onDone}) {
  useEffect(()=>{ const t=setTimeout(onDone,1800); return()=>clearTimeout(t); },[]);
  return (
    <div className="success-overlay" onClick={onDone}>
      <div className="success-check"><Check size={40} color="#fff" strokeWidth={3}/></div>
      <div className="success-title">Enviado</div>
      <div className="success-sub">{msg}</div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   SCREEN: TURNO — Reporte personal del mesero
   ventasTurno y turnoStart vienen de App (estado
   elevado) para garantizar persistencia entre tabs.
══════════════════════════════════════════════ */
function TurnoScreen({ waiter, ventasTurno, setVentasTurno, turnoStart, setTurnoStart, onLogout }) {
  // Estado UI local (no afecta datos del turno)
  const [cerrandoTurno, setCerrandoTurno] = useState(false);
  const [showPinModal,  setShowPinModal]  = useState(false);
  const [pinInput,      setPinInput]      = useState('');
  const [pinError,      setPinError]      = useState('');
  const [showReporte,   setShowReporte]   = useState(false);

  // Los datos del turno llegan como prop — no se necesita fetch aquí
  const ventas   = ventasTurno || [];

  // Abre el modal de PIN — no ejecuta nada hasta verificar credenciales
  function abrirModalCierreTurno() {
    if (cerrandoTurno) return;
    setPinInput('');
    setPinError('');
    setShowPinModal(true);
  }

  // Confirma el cierre de turno con PIN — validado contra el PIN INDIVIDUAL
  // de ESTE mesero (waiter.id), no un PIN compartido: así un mesero no
  // puede cerrar el turno de otro adivinando/compartiendo un PIN genérico.
  async function confirmarCierreTurno() {
    setPinError('');
    setCerrandoTurno(true);
    const ok = await verifyMeseroPinOrFallback(waiter.id, pinInput);
    if (!ok) {
      setPinError(ok === null ? pinErrorMessage() : 'PIN incorrecto. Acceso denegado.');
      setCerrandoTurno(false);
      return;
    }
    setShowPinModal(false);
    // Bitácora — cierra la sesión abierta de este mesero (best-effort)
    logMeseroSesionFin(waiter.id).catch(()=>{});
    // Vaciar historial visualmente antes de que la página recargue
    setVentasTurno([]);
    try {
      await onLogout(); // libera mesas + limpia storage + recarga página
    } catch(e) {
      console.error('[CerrarTurno] Error inesperado:', e?.message || e);
      setCerrandoTurno(false);
    }
  }

  const total    = Math.round(ventas.reduce((s,v) => s + (Number(v.total)||0), 0) * 100) / 100;
  const metodos  = resumenMetodosTurno(ventas);
  const fechaHoy = new Date().toLocaleDateString('es-PE',{weekday:'long',day:'numeric',month:'long'});
  const turnoEs0 = turnoStart.getHours() === 0 && turnoStart.getMinutes() === 0;
  const turnoHora = turnoStart.toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'});

  return (
    <div className="screen anim-fadeUp">
      <div style={{padding:'12px 14px 0'}}>

        {/* Header identidad del mesero */}
        <div style={{
          background:'var(--ink2)',
          border:'1px solid var(--line)', borderRadius:'var(--r)',
          padding:'16px', marginBottom:12,
          display:'flex', flexDirection:'column', gap:12,
        }}>
          <div style={{display:'flex', alignItems:'center', gap:12}}>
            <div style={{
              width:44, height:44, borderRadius:'50%',
              background:waiter.bg, color:waiter.color,
              display:'flex', alignItems:'center', justifyContent:'center',
              fontSize:18, fontWeight:600, flexShrink:0,
            }}>{waiter.initial}</div>
            <div style={{flex:1, minWidth:0}}>
              <div style={{fontSize:16,fontWeight:600,color:'var(--snow)'}}>
                Turno de {waiter.name}
              </div>
              <div style={{fontSize:13,color:'var(--mist)',marginTop:2}}>
                {fechaHoy} · desde {turnoEs0 ? 'el inicio del día' : turnoHora}
              </div>
            </div>
            <div style={{fontSize:13,color:'var(--mist)',flexShrink:0}}>
              {ventas.length} venta{ventas.length!==1?'s':''}
            </div>
          </div>
          <div style={{fontSize:32,fontWeight:600,letterSpacing:'-0.02em',color:'var(--snow)',lineHeight:1.1}}>
            {fmt(total)}
          </div>
        </div>

        {/* Resumen por método de pago */}
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,marginBottom:12}}>
          {metodos.map(m => {
            const Icon = PAYMENT_ICON_SVG[m.key] || Banknote;
            return (
              <div key={m.key} className="status-card" style={{display:'flex',alignItems:'center',gap:10,textAlign:'left',padding:'12px'}}>
                <Icon size={30} color="var(--snow)" />
                <div style={{minWidth:0}}>
                  <div className="status-card-val" style={{fontSize:18,color:'var(--snow)'}}>{fmt(m.total)}</div>
                  <div className="status-card-lbl" style={{marginTop:1}}>{m.label} · {m.count} venta{m.count!==1?'s':''}</div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Botones de acción del turno */}
        <div style={{display:'flex',gap:8,marginBottom:14,flexWrap:'wrap'}}>
          {/* Generar Reporte */}
          <button
            onClick={() => setShowReporte(true)}
            disabled={cerrandoTurno}
            style={{
              flex:1, padding:'13px 16px', borderRadius:'var(--r2)',
              fontWeight:600, fontSize:15,
              cursor: cerrandoTurno ? 'not-allowed' : 'pointer', transition:'all .2s',
              border: '1px solid var(--line2)',
              background: 'var(--ink2)',
              color: 'var(--snow)', opacity: cerrandoTurno ? 0.6 : 1,
              display:'flex', alignItems:'center', justifyContent:'center', gap:6,
            }}
          >
            <BarChart3 size={16}/> Generar reporte
          </button>
          {/* Cerrar Turno */}
          <button
            onClick={abrirModalCierreTurno}
            disabled={cerrandoTurno}
            style={{
              flex:1, padding:'13px 16px', borderRadius:'var(--r2)',
              fontWeight:600, fontSize:15,
              cursor: cerrandoTurno ? 'not-allowed' : 'pointer', transition:'all .2s',
              border: '1px solid var(--crimson)',
              background: 'var(--ink2)',
              color: 'var(--crimson2)', opacity: cerrandoTurno ? 0.6 : 1,
              display:'flex', alignItems:'center', justifyContent:'center', gap:6,
            }}
          >
            {cerrandoTurno ? <><Loader2 size={16} style={{animation:'spin .8s linear infinite'}}/> Cerrando turno...</> : <><RotateCw size={16}/> Cerrar turno</>}
          </button>
        </div>

        {/* ── Modal: Reporte de Turno ─────────────────────────────── */}
        {showReporte && (() => {
          // Un pago dividido queda en `ventas_meseros` como una fila por método (nunca
          // 'mixto' ahí — ver handlePayment), así que sumar por metodo_pago ya reparte
          // bien un cobro mixto sin ningún caso especial. Solo se muestra la línea de
          // un método si el mesero tuvo al menos una venta con él (Tarjeta/Plin no
          // aparecen en un turno que solo cobró Efectivo/Yape, como antes).
          const totalesPorMetodo = metodos;
          const totalRpt    = total;
          const fechaRpt    = new Date().toLocaleDateString('es-PE',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
          const horaRpt     = new Date().toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'});
          const turnoHoraRpt = turnoEs0 ? 'Inicio del día' : turnoHora;
          const mesasUnicas  = new Set(ventas.map(v=>v.mesa_nro)).size;

          const textoReporte = [
            '═══════════════════════════════',
            `    ${(BIZ.nombre || '').toUpperCase()}`,
            '    REPORTE DE TURNO — MESERO',
            '═══════════════════════════════',
            `Mesero : ${waiter.name}`,
            `Fecha  : ${fechaRpt}`,
            `Turno  : ${turnoHoraRpt} → ${horaRpt}`,
            '───────────────────────────────',
            `Ventas totales   : ${ventas.length}`,
            `Mesas atendidas  : ${mesasUnicas}`,
            '───────────────────────────────',
            ...totalesPorMetodo.map(m => `${m.label.padEnd(10)}: S/ ${m.total.toFixed(2)}`),
            '───────────────────────────────',
            `TOTAL     : S/ ${totalRpt.toFixed(2)}`,
            '═══════════════════════════════',
            'DETALLE DE VENTAS:',
            ...ventas.map((v,i) => {
              const h = new Date(v.fecha_hora).toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'});
              const met = (PAYMENT_METHODS_M.find(m=>m.key===v.metodo_pago)?.label || 'Otros').slice(0,5);
              return `${String(i+1).padStart(2,'0')}. Mesa ${v.mesa_nro} ${met.padEnd(5)} S/${(v.total||0).toFixed(2).padStart(7)} ${h}`;
            }),
            '═══════════════════════════════',
          ].join('\n');

          const copiarReporte = () => {
            if (navigator.clipboard) {
              navigator.clipboard.writeText(textoReporte).catch(()=>{});
            }
          };
          const compartirReporte = () => {
            if (navigator.share) {
              navigator.share({ title: `Reporte Turno — ${waiter.name}`, text: textoReporte }).catch(()=>{});
            } else { copiarReporte(); }
          };

          return (
            <div
              onClick={() => setShowReporte(false)}
              style={{
                position:'fixed',inset:0,zIndex:910,
                background:'rgba(6,8,9,0.90)',backdropFilter:'blur(6px)',
                WebkitBackdropFilter:'blur(6px)',
                display:'flex',alignItems:'center',justifyContent:'center',padding:20,
                animation:'fadeIn .2s ease',
              }}
            >
              <div
                onClick={e=>e.stopPropagation()}
                style={{
                  background:'var(--ink2)',border:'1px solid var(--line)',
                  borderRadius:20,width:'100%',maxWidth:360,
                  maxHeight:'88vh',overflow:'hidden',display:'flex',flexDirection:'column',
                  animation:'scaleIn .25s var(--ease)',
                }}
              >
                {/* Header */}
                <div style={{
                  padding:'18px 20px 12px',borderBottom:'1px solid var(--line)',flexShrink:0,
                }}>
                  <div style={{fontSize:19,fontWeight:600,color:'var(--snow)',display:'flex',alignItems:'center',gap:8}}>
                    <BarChart3 size={18}/> Reporte de turno
                  </div>
                  <div style={{fontSize:13,color:'var(--mist)',marginTop:3}}>
                    {waiter.name} · {fechaRpt}
                  </div>
                </div>

                {/* KPIs */}
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:8,padding:'12px 16px 8px',flexShrink:0}}>
                  <div style={{textAlign:'center',background:'var(--ink3)',border:'1px solid var(--line)',borderRadius:10,padding:'8px 4px'}}>
                    <div style={{fontSize:18,fontWeight:600,color:'var(--snow)'}}>{ventas.length}</div>
                    <div style={{fontSize:12,color:'var(--mist)',marginTop:2}}>Ventas</div>
                  </div>
                  <div style={{textAlign:'center',background:'var(--ink3)',border:'1px solid var(--line)',borderRadius:10,padding:'8px 4px'}}>
                    <div style={{fontSize:18,fontWeight:600,color:'var(--snow)'}}>{mesasUnicas}</div>
                    <div style={{fontSize:12,color:'var(--mist)',marginTop:2}}>Mesas</div>
                  </div>
                  <div style={{textAlign:'center',background:'var(--ink3)',border:'1px solid var(--line)',borderRadius:10,padding:'8px 4px'}}>
                    <div style={{fontSize:15,fontWeight:600,color:'var(--snow)',marginTop:2}}>
                      S/{totalRpt.toFixed(0)}
                    </div>
                    <div style={{fontSize:12,color:'var(--mist)',marginTop:2}}>Total</div>
                  </div>
                </div>

                {/* Desglose métodos */}
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,padding:'0 16px 10px',flexShrink:0}}>
                  {totalesPorMetodo.map(m => {
                    const Icon = PAYMENT_ICON_SVG[m.key] || Banknote;
                    return (
                      <div key={m.key} style={{
                        display:'flex',alignItems:'center',gap:8,
                        background:'var(--ink3)',border:'1px solid var(--line)',
                        borderRadius:10,padding:'8px 10px',
                      }}>
                        <Icon size={22} color="var(--snow)" />
                        <div style={{minWidth:0}}>
                          <div style={{fontSize:14,fontWeight:600,color:'var(--snow)'}}>
                            S/ {m.total.toFixed(2)}
                          </div>
                          <div style={{fontSize:12,color:'var(--mist)'}}>{m.label}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Ticket de texto */}
                <div style={{flex:1,overflowY:'auto',padding:'0 16px 10px'}}>
                  <pre style={{
                    background:'#fff',color:'#111',
                    fontFamily:"'Courier New',monospace",fontSize:9.5,
                    lineHeight:1.65,padding:'10px 12px',borderRadius:8,
                    whiteSpace:'pre',margin:0,
                  }}>{textoReporte}</pre>
                </div>

                {/* Botones acción */}
                <div style={{display:'flex',gap:8,padding:'10px 16px 16px',flexShrink:0,borderTop:'1px solid var(--line)'}}>
                  <button
                    onClick={compartirReporte}
                    style={{
                      flex:1,padding:'12px',borderRadius:'var(--r2)',border:'none',
                      background:'var(--brand-ink)',
                      color:'var(--on-brand)',fontWeight:600,fontSize:14,cursor:'pointer',
                      display:'flex',alignItems:'center',justifyContent:'center',gap:6,
                    }}
                  >
                    {navigator.share ? <><Share2 size={14}/> Compartir</> : <><Copy size={14}/> Copiar</>}
                  </button>
                  <button
                    onClick={() => setShowReporte(false)}
                    style={{
                      flex:1,padding:'11px',borderRadius:'var(--r2)',
                      border:'1px solid var(--line2)',
                      background:'transparent',color:'var(--fog)',
                      fontWeight:700,fontSize:12,cursor:'pointer',
                    }}
                  >
                    Cerrar
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Modal de confirmación con PIN */}
        {showPinModal && (
          <div
            onClick={() => setShowPinModal(false)}
            style={{
              position:'fixed', inset:0, zIndex:900,
              background:'rgba(6,8,9,0.88)', backdropFilter:'blur(6px)',
              WebkitBackdropFilter:'blur(6px)',
              display:'flex', alignItems:'center', justifyContent:'center', padding:20,
            }}
          >
            <div
              onClick={e => e.stopPropagation()}
              style={{
                background:'var(--ink2)', border:'1px solid rgba(230,57,70,.45)',
                borderRadius:20, width:'100%', maxWidth:320, overflow:'hidden',
              }}
            >
              {/* Header */}
              <div style={{
                background:'linear-gradient(160deg,#3d0f0f 0%,#5c1a1a 100%)',
                padding:'22px 20px 18px', textAlign:'center',
              }}>
                <div style={{display:'flex',justifyContent:'center',marginBottom:10}}><KeyRound size={40} color="#fff"/></div>
                <div style={{
                  fontFamily:'var(--display)', fontSize:13, letterSpacing:3,
                  color:'#e63946', textTransform:'uppercase',
                }}>
                  Cerrar Turno
                </div>
              </div>

              {/* Cuerpo */}
              <div style={{padding:'18px 20px 20px'}}>
                <div style={{
                  fontSize:12, color:'var(--mist)', textAlign:'center',
                  marginBottom:16, lineHeight:1.6,
                }}>
                  Esta acción cerrará el turno, borrará el historial de ventas y liberará todas tus mesas.
                  El siguiente turno comenzará desde cero. Ingresa tu PIN para confirmar.
                </div>

                <form autoComplete="off" onSubmit={e=>{e.preventDefault();confirmarCierreTurno();}}>
                  <input
                    type="password"
                    maxLength={4}
                    inputMode="numeric"
                    placeholder="• • • •"
                    value={pinInput}
                    autoFocus
                    autoComplete="new-password"
                    autoCorrect="off"
                    autoCapitalize="off"
                    onChange={e => { setPinInput(e.target.value); setPinError(''); }}
                    style={{
                      width:'100%', boxSizing:'border-box',
                      background: pinError ? 'rgba(220,38,38,.08)' : 'var(--ink3)',
                      border: `1px solid ${pinError ? '#DC2626' : 'var(--line2)'}`,
                      borderRadius:10, padding:'12px 14px',
                      color:'var(--snow)', fontSize:20, outline:'none',
                      textAlign:'center', letterSpacing:6,
                      fontFamily:'var(--mono)', marginBottom:8,
                    }}
                  />
                  {pinError && (
                    <div style={{
                      fontSize:11, color:'#e63946', textAlign:'center',
                      background:'rgba(230,57,70,.1)', border:'1px solid rgba(230,57,70,.2)',
                      borderRadius:8, padding:'7px 10px', marginBottom:8,
                    }}>
                      <AlertTriangle size={12} style={{verticalAlign:-2,marginRight:4}}/> {pinError}
                    </div>
                  )}
                  <button
                    type="submit"
                    disabled={cerrandoTurno}
                    style={{
                      width:'100%', padding:'13px', borderRadius:12,
                      background:'linear-gradient(135deg,#b91c1c,#e63946)',
                      border:'none', color:'#fff',
                      fontWeight:900, fontSize:14, cursor: cerrandoTurno ? 'wait' : 'pointer',
                      letterSpacing:.3, marginBottom:8, opacity: cerrandoTurno ? 0.75 : 1,
                      display:'flex', alignItems:'center', justifyContent:'center', gap:7,
                    }}
                  >
                    {cerrandoTurno ? <><Loader2 size={15} style={{animation:'spin .8s linear infinite'}}/> Verificando…</> : <><Check size={15}/> Confirmar Cierre de Turno</>}
                  </button>
                  <button
                    type="button"
                    disabled={cerrandoTurno}
                    onClick={() => setShowPinModal(false)}
                    style={{
                      width:'100%', padding:'11px',
                      background:'transparent', border:'1px solid var(--line2)',
                      borderRadius:12, color:'var(--fog)',
                      fontWeight:700, fontSize:12, cursor: cerrandoTurno ? 'not-allowed' : 'pointer',
                      opacity: cerrandoTurno ? 0.6 : 1,
                    }}
                  >
                    Cancelar
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}

        {/* Lista de ventas — datos en tiempo real desde estado App */}
        {ventas.length === 0 ? (
          <div style={{textAlign:'center',padding:'40px 20px',color:'var(--fog)'}}>
            <BarChart3 size={44} strokeWidth={1.5} style={{opacity:.25,marginBottom:10}} />
            <div style={{fontSize:13,fontWeight:600}}>Sin ventas en este turno</div>
            <div style={{fontSize:11,marginTop:5,color:'var(--ghost)'}}>
              Aquí aparecen las mesas que cobres durante el turno actual
            </div>
          </div>
        ) : (
          <>
            <div style={{fontSize:15,fontWeight:600,color:'var(--snow)',marginBottom:8}}>
              Historial del turno
            </div>
            <div style={{display:'flex',flexDirection:'column',gap:6}}>
              {ventas.map((v,i) => {
                const VIcon = PAYMENT_ICON_SVG[v.metodo_pago] || Banknote;
                const hora = new Date(v.fecha_hora).toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'});
                const productList = (v.items||[]).map(it=>`${it.qty}× ${it.name}`).join(', ');
                return (
                  <div key={v.id||i} style={{
                    background:'var(--ink2)', border:'1px solid var(--line)',
                    borderRadius:12, padding:'10px 12px',
                    display:'flex', alignItems:'center', gap:12,
                  }}>
                    <div style={{
                      width:36,height:36,borderRadius:10,flexShrink:0,
                      background:'var(--ink4)',
                      display:'flex',alignItems:'center',justifyContent:'center',
                    }}><VIcon size={26} color="var(--snow)" /></div>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontSize:14,fontWeight:600,color:'var(--snow)'}}>
                        Mesa {v.mesa_nro} · {v.zona||'General'}
                      </div>
                      <div style={{
                        fontSize:12,color:'var(--mist)',marginTop:2,
                        overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                      }}>{productList||'Sin detalle'}</div>
                    </div>
                    <div style={{textAlign:'right',flexShrink:0}}>
                      <div style={{fontSize:14,color:'var(--snow)',fontWeight:600}}>
                        {fmt(v.total)}
                      </div>
                      <div style={{fontSize:12,color: v._offline ? 'var(--amber)' : 'var(--mist)',marginTop:2}}>
                        {v._offline ? 'Esperando señal' : hora}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div style={{height:80}}/>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   PERSISTENCIA — localStorage
   Guarda el carrito y el mesero entre sesiones
   para que el mesero no pierda pedidos activos.
══════════════════════════════════════════════ */
// v3 — bumped para invalidar cachés sin waiter-tag de versiones anteriores
const CART_KEY       = 'antojitos_cart_v3';
const WAITER_KEY     = 'antojitos_waiter_v1';
const CART_OWNER_KEY = 'antojitos_cart_owner'; // identifica qué mesero es dueño del carrito
const CART_TTL       = 24 * 60 * 60 * 1000;   // 24 h — descarta datos más viejos

/* loadSavedCart(waiterId)
   Rechaza el carrito si pertenece a otro mesero (protección en dispositivo compartido).
   Si no hay waiterId (nadie logueado) siempre devuelve mesas vacías para evitar
   cargar datos huérfanos de sesiones anteriores. */
const loadSavedCart = (waiterId) => {
  try {
    if (!waiterId) return mkTables(); // sin sesión → nunca cargar carrito ajeno
    const ownerRaw = localStorage.getItem(CART_OWNER_KEY);
    if (ownerRaw) {
      try {
        const owner = JSON.parse(ownerRaw);
        if (owner.waiterId && owner.waiterId !== waiterId) return mkTables();
      } catch(_) {}
    }
    const raw = localStorage.getItem(CART_KEY);
    if (!raw) return mkTables();
    const saved = JSON.parse(raw);
    const cutoff = Date.now() - CART_TTL;
    const vigente = s => !!s && s.occupied && !(s.openAt && s.openAt < cutoff);
    const base = mkTables();
    return [
      ...base.map(t => {
        const s = saved.find(x => x.id === t.id);
        return vigente(s) ? { ...t, ...s } : t;
      }),
      // Mesa quitada en Ajustes con un carrito en curso en este teléfono: no se pierde
      ...saved.filter(s => vigente(s) && Number.isInteger(s.id) && !base.some(t => t.id === s.id)).map(s => ({ ...mkTable(s.id), ...s })),
    ];
  } catch(e) { return mkTables(); }
};

/* persistCart(tables, waiterId)
   Etiqueta el carrito con el ID del mesero activo para evitar
   que otro mesero lo lea al iniciar sesión en el mismo dispositivo. */
const persistCart = (tables, waiterId) => {
  try {
    const active = tables.filter(t => t.occupied || (t.items && t.items.length > 0));
    localStorage.setItem(CART_KEY, JSON.stringify(active));
    if (waiterId) {
      localStorage.setItem(CART_OWNER_KEY, JSON.stringify({ waiterId, ts: Date.now() }));
    }
  } catch(e) {}
};

const loadSavedWaiter = () => {
  try { const r = localStorage.getItem(WAITER_KEY); return r ? JSON.parse(r) : null; }
  catch(e) { return null; }
};

const persistWaiter = w => {
  try {
    if (w) localStorage.setItem(WAITER_KEY, JSON.stringify(w));
    else   localStorage.removeItem(WAITER_KEY);
  } catch(e) {}
};

/* ══════════════════════════════════════════════
   RECOVERY — Recupera pedidos activos desde Supabase
   Usada al reingresar si localStorage fue borrado o
   la sesión anterior terminó de forma abrupta.
   Devuelve un mapa { numero_mesa → { orderId, items } }
══════════════════════════════════════════════ */
async function recoverActiveOrders(waiterId) {
  try {
    // Solo pedidos de las últimas 24h con estado activo para evitar recuperar
    // pedidos de turnos anteriores que nunca fueron marcados como pagados.
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    let { data, error } = await _supabase
      .from('orders')
      .select('id, table_number, items, zone, status, rounds, created_at')
      .eq('waiter_id', waiterId)
      .in('status', ['pending', 'preparing', 'ready'])
      .gte('created_at', cutoff)
      .order('created_at', { ascending: false });

    if (error && /rounds/i.test(error.message || '')) {
      // Migración de la columna `rounds` aún no aplicada — reintenta sin ella
      // para no romper la recuperación de pedidos activos.
      ({ data, error } = await _supabase
        .from('orders')
        .select('id, table_number, items, zone, status, created_at')
        .eq('waiter_id', waiterId)
        .in('status', ['pending', 'preparing', 'ready'])
        .gte('created_at', cutoff)
        .order('created_at', { ascending: false }));
    }

    if (error || !data || !data.length) return {};

    // Deduplicar por mesa — nos quedamos con el pedido más reciente de cada mesa
    const byTable = {};
    data.forEach(ord => {
      const tbl = ord.table_number;
      if (!byTable[tbl]) {
        byTable[tbl] = {
          orderId: ord.id,
          items:   Array.isArray(ord.items) ? ord.items : [],
          rounds:  Array.isArray(ord.rounds) ? ord.rounds : [],
        };
      }
    });
    return byTable;
  } catch(e) {
    console.warn('recoverActiveOrders:', e);
    return {};
  }
}

/* ══════════════════════════════════════════════
   KITCHEN READY ALERT — Modal premium de notificación
══════════════════════════════════════════════ */
function KitchenReadyAlert({ alert, onDismiss }) {
  const SECS = 20;
  const [remaining, setRemaining] = useState(SECS);

  useEffect(() => {
    const tick = setInterval(() => {
      setRemaining(r => {
        if (r <= 1) { clearInterval(tick); onDismiss(); return 0; }
        return r - 1;
      });
    }, 1000);
    return () => clearInterval(tick);
  }, []);

  const items = alert.items || [];

  return (
    /* Backdrop — click fuera cierra */
    <div
      onClick={onDismiss}
      style={{
        position: 'fixed', inset: 0, zIndex: 850,
        background: 'rgba(6,8,9,0.87)',
        backdropFilter: 'blur(7px)',
        WebkitBackdropFilter: 'blur(7px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '20px',
        animation: 'kaBgIn .28s ease forwards',
      }}
    >
      {/* Card */}
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: 'var(--ink2)',
          border: '1px solid rgba(46,204,113,0.45)',
          borderRadius: 22,
          width: '100%', maxWidth: 350,
          overflow: 'hidden',
          animation: 'kaCardIn .4s var(--ease) forwards, kaPulse 2.5s ease-in-out 0.5s infinite',
        }}
      >
        {/* ── Header verde con campana animada ── */}
        <div style={{
          background: 'linear-gradient(160deg, #0f3d22 0%, #1a5c35 100%)',
          padding: '26px 24px 20px',
          textAlign: 'center',
          position: 'relative', overflow: 'hidden',
        }}>
          {/* Anillos de onda expandiéndose */}
          {[0, 0.55, 1.1].map((delay, i) => (
            <div key={i} style={{
              position: 'absolute', top: '50%', left: '50%',
              width: 56, height: 56,
              borderRadius: '50%',
              border: '1.5px solid rgba(46,204,113,0.55)',
              animation: `kaRing 2.2s ease-out ${delay}s infinite`,
              pointerEvents: 'none',
            }}/>
          ))}

          {/* Campana */}
          <div style={{
            display: 'inline-flex',
            position: 'relative', zIndex: 1,
            animation: 'kaBell 0.75s ease-in-out 0.35s 2',
            filter: 'drop-shadow(0 6px 16px rgba(0,0,0,0.5))',
          }}>
            <Bell size={52} color="var(--emerald, #2ecc71)" strokeWidth={1.75} />
          </div>

          {/* Subtítulo header */}
          <div style={{
            fontFamily: 'var(--mono)', fontSize: 10,
            letterSpacing: 3, color: 'rgba(46,204,113,0.7)',
            marginTop: 12, textTransform: 'uppercase',
            position: 'relative', zIndex: 1,
          }}>
            La cocina avisa
          </div>
        </div>

        {/* ── Cuerpo del modal ── */}
        <div style={{ padding: '18px 20px 0' }}>

          {/* Título */}
          <div style={{
            fontFamily: 'var(--display)', fontSize: 13,
            letterSpacing: 3, color: 'var(--emerald)',
            textAlign: 'center', textTransform: 'uppercase',
          }}>
            ¡Pedido Listo!
          </div>

          {/* Número de mesa / nombre de cliente según zona */}
          {alert.zone === 'Para Llevar' ? (
            <div style={{ textAlign: 'center', margin: '6px 0 14px', lineHeight: 1 }}>
              <div style={{ display:'flex', justifyContent:'center', marginBottom: 6 }}><ShoppingBag size={40} /></div>
              <div style={{
                fontFamily: 'var(--display)', fontSize: 32,
                color: 'var(--snow)', lineHeight: 1.2,
                textShadow: '0 0 30px rgba(46,204,113,0.35)', padding: '0 12px',
              }}>
                {alert.customerName || 'Para Llevar'}
              </div>
              <div style={{ fontSize: 9, letterSpacing: 4, color: 'var(--fog)', marginTop: 6, textTransform: 'uppercase' }}>
                PEDIDO PARA LLEVAR
              </div>
            </div>
          ) : alert.zone === 'Delivery' || alert.zone === 'Recojo en Local' ? (
            <div style={{ textAlign: 'center', margin: '6px 0 14px', lineHeight: 1 }}>
              <div style={{ display:'flex', justifyContent:'center', marginBottom: 6 }}>
                {alert.zone === 'Delivery' ? <Bike size={40}/> : <Store size={40}/>}
              </div>
              <div style={{
                fontFamily: 'var(--display)', fontSize: 28,
                color: 'var(--snow)', lineHeight: 1.2,
                textShadow: '0 0 30px rgba(46,204,113,0.35)', padding: '0 12px',
              }}>
                {alert.customerName || alert.zone}
              </div>
              <div style={{ fontSize: 9, letterSpacing: 4, color: 'var(--fog)', marginTop: 6, textTransform: 'uppercase' }}>
                {alert.zone.toUpperCase()}
              </div>
            </div>
          ) : (
            <>
              <div style={{ textAlign: 'center', margin: '6px 0 2px', lineHeight: 1 }}>
                <div style={{
                  fontFamily: 'var(--display)', fontSize: 104,
                  color: 'var(--snow)', lineHeight: 1,
                  textShadow: '0 0 50px rgba(46,204,113,0.35)',
                }}>
                  {String(alert.mesa).padStart(2, '0')}
                </div>
                <div style={{ fontSize: 9, letterSpacing: 4, color: 'var(--fog)', marginTop: -2, textTransform: 'uppercase' }}>
                  MESA
                </div>
              </div>
              <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--mist)', marginBottom: 14, display:'flex', alignItems:'center', justifyContent:'center', gap:4 }}>
                <MapPin size={12}/> {alert.zone}
              </div>
            </>
          )}

          {/* Preview de ítems (máx 3) */}
          {items.length > 0 && (
            <div style={{
              background: 'var(--ink3)',
              border: '1px solid var(--line2)',
              borderRadius: 10,
              padding: '10px 12px',
              marginBottom: 14,
            }}>
              {items.slice(0, 3).map((item, i) => (
                <div key={i} style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  paddingTop: i > 0 ? 6 : 0,
                  borderTop: i > 0 ? '1px solid rgba(255,255,255,0.04)' : 'none',
                }}>
                  <div style={{
                    minWidth: 24, height: 24, borderRadius: 5,
                    background: 'var(--ink4)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 11, fontWeight: 900, color: 'var(--amber)', flexShrink: 0,
                  }}>
                    {item.qty || 1}
                  </div>
                  <div style={{
                    fontSize: 12, fontWeight: 600, color: 'var(--snow)',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                    {item.name || '?'}
                  </div>
                </div>
              ))}
              {items.length > 3 && (
                <div style={{
                  fontSize: 10, color: 'var(--fog)', marginTop: 6,
                  paddingTop: 5, borderTop: '1px solid rgba(255,255,255,0.04)',
                }}>
                  +{items.length - 3} ítem{items.length - 3 !== 1 ? 's' : ''} más...
                </div>
              )}
            </div>
          )}

          {/* CTA — botón principal */}
          <button
            onClick={onDismiss}
            style={{
              width: '100%', padding: '15px 20px',
              background: 'linear-gradient(135deg, #1e8449, #27ae60)',
              border: '1px solid rgba(46,204,113,0.4)',
              borderRadius: 12, color: '#fff',
              fontSize: 15, fontWeight: 900, letterSpacing: 0.4,
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              cursor: 'pointer', marginBottom: 14,
              boxShadow: '0 6px 24px rgba(46,204,113,0.3)',
              transition: 'all .18s',
            }}
          >
            <Check size={17}/> Entendido — Ir a Recoger
          </button>
        </div>

        {/* ── Barra de cuenta regresiva ── */}
        <div style={{ height: 3, background: 'var(--line)', overflow: 'hidden' }}>
          <div style={{
            height: '100%',
            background: 'var(--emerald)',
            transformOrigin: 'left',
            animation: `kaBar ${SECS}s linear forwards`,
          }}/>
        </div>

        {/* Segundos restantes */}
        <div style={{
          textAlign: 'center', padding: '6px 0 10px',
          fontFamily: 'var(--mono)', fontSize: 10,
          color: 'var(--fog)', letterSpacing: 1,
        }}>
          Cierra en {remaining}s · Toca fuera para cerrar
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   TURNO HELPERS — nivel módulo
   Usados tanto en App como en TurnoScreen
══════════════════════════════════════════════ */

/**
 * Calcula el timestamp de inicio del turno activo para un mesero.
 * Prioridad: marcador de nuevo turno → clave anclada → medianoche de hoy.
 * Nota: CONSUME y borra 'antojitos_nuevo_turno_ts' si existe (se usa 1 sola vez).
 */
function computeTurnoStart(waiterId) {
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  if (!waiterId) return hoy;
  const TURNO_KEY = `turno_start_${waiterId}`;
  try {
    const nuevoTs = localStorage.getItem('antojitos_nuevo_turno_ts');
    if (nuevoTs) {
      const d = new Date(nuevoTs);
      localStorage.removeItem('antojitos_nuevo_turno_ts');
      if (!isNaN(d.getTime()) && d >= hoy) {
        localStorage.setItem(TURNO_KEY, d.toISOString());
        return d;
      }
    }
  } catch(_) {}
  try {
    const saved = localStorage.getItem(TURNO_KEY);
    if (saved) { const d = new Date(saved); if (!isNaN(d.getTime()) && d >= hoy) return d; }
  } catch(_) {}
  return hoy;
}

/* ══════════════════════════════════════════════
   ROOT APP
══════════════════════════════════════════════ */
function App() {
  const bizInfo = useBiz(); // nombre del negocio para topbar/footer (Ajustes del admin)
  const [splash,setSplash]         = useState(true);
  // Lazy init: recupera el mesero y carrito desde localStorage.
  // El carrito se carga DESPUÉS de conocer el mesero para rechazar datos de otro usuario.
  const [waiter,setWaiter]         = useState(loadSavedWaiter);
  const [page,setPage]             = useState('mesas');
  const [tables,setTables]         = useState(() => loadSavedCart(loadSavedWaiter()?.id));
  // Perfiles de mesero y distribución de mesas en vivo (los crea el admin en Ajustes).
  // Los componentes leen WAITERS/ZONES al renderizar; estos hooks fuerzan el re-render de App.
  const waitersVersion = useWaitersVersion();
  const layoutVersion  = useMesasLayoutVersion();
  const [selectedTable,setSelectedTable] = useState(null);
  // Referencia estable a discardAnulledOrder (definida más abajo) para el
  // canal de tiempo real, que se crea una sola vez por mesero.
  const discardAnulledOrderRef = useRef(() => {});
  // ¿Impresión por red disponible? (se revisa al iniciar sesión, cada 30 s y al volver)
  const [netPrint, setNetPrint] = useState(false);
  const hasWaiter = !!waiter;
  useEffect(() => {
    if (!hasWaiter) { _netPrintActive = false; setNetPrint(false); return; }
    let alive = true;
    const check = () => refreshNetPrint().then(v => { if (alive) setNetPrint(v); });
    check();
    const id = setInterval(check, 30000);
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [hasWaiter]);
  /* ── Sesión del equipo (migracion-seguridad-fase-a-sesiones.sql) ──
     Al abrir la app, cada 5 min y al volver a primer plano se confirma con el
     servidor que este equipo sigue atado a ESTE mesero. Si la sesión venció
     (18 h), se cerró desde otro lado o este equipo venía de la versión
     anterior, se pide el PIN de nuevo. Los carritos guardados no se tocan.
     Sin conexión no se decide nada (status 'unknown'). */
  useEffect(() => {
    if (!hasWaiter) return;
    let alive = true;
    const check = async () => {
      const w = waiterRef.current;
      if (!w) return;
      const r = await currentDeviceSession(_supabase);
      if (!alive) return;
      if (r.status === 'ok') { _deviceSessionMode = true; if (r.session.waiter_id === w.id) return; }
      // Método anterior con el modo estricto activo: nada se guardaría. Se avisa
      // una vez por apertura (no se cierra la sesión: los carritos se conservan).
      if (r.status === 'legacy' && !_avisoEstrictoMostrado && await anonBloqueadoPorModoEstricto()) {
        if (!alive) return;
        _avisoEstrictoMostrado = true;
        alert('⚠ ' + MSG_MODO_ESTRICTO_SIN_SESION);
        return;
      }
      if (r.status === 'ok' || r.status === 'none') {
        setWaiter(null); persistWaiter(null);
        try { navigator.serviceWorker?.ready.then(reg => reg.active?.postMessage({ type: 'CLEAR_WAITER' })).catch(()=>{}); } catch(_) {}
        alert('Tu sesión en este equipo venció o cambió. Vuelve a ingresar tu PIN para continuar (tus mesas y carritos se conservan).');
      }
    };
    check();
    const id = setInterval(check, 5 * 60 * 1000);
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    // El token se renueva solo cada hora: se pasa al service worker
    const { data: sub } = _supabase.auth.onAuthStateChange((_evt, session) => {
      try { navigator.serviceWorker?.ready.then(reg => reg.active?.postMessage({ type: 'SET_TOKEN', accessToken: session?.access_token || null })).catch(()=>{}); } catch(_) {}
    });
    return () => { alive = false; clearInterval(id); document.removeEventListener('visibilitychange', onVis); sub?.subscription?.unsubscribe(); };
  }, [hasWaiter]);

  const [showCart,setShowCart]             = useState(false);
  const [showTicket,setShowTicket]         = useState(false);
  const [showPayment,setShowPayment]       = useState(false);
  const [showSuccess,setShowSuccess]       = useState(null);
  // WiFi printer UI eliminado — solo Bluetooth + ventana web como fallback
  const [toasts,setToasts]         = useState([]);
  usePrintersVersion(); // re-renderiza el topbar/modales cuando cambia el registro de impresoras
  const [showPrinters, setShowPrinters] = useState(false);
  const [kitchenAlerts,setKitchenAlerts] = useState([]);
  const [accessDenied,setAccessDenied]   = useState(null); // {mesa, owner}
  const [showScan,setShowScan]           = useState(false); // escáner del QR de pedido del cliente
  const [showJoin,setShowJoin]           = useState(false); // unir mesas (familias grandes)
  const [orderStatuses, setOrderStatuses] = useState({}); // orderId → status
  const [notifStatus,   setNotifStatus]   = useState(() => 'Notification' in window ? Notification.permission : 'unsupported');
  const [darkMode,      setDarkMode]      = useState(() => localStorage.getItem('antojitos_theme') === 'dark');

  // ── Estado de Turno — elevado a App para persistir entre cambios de tab ──
  const [ventasTurno,   setVentasTurno]   = useState([]);
  const [turnoStart,    setTurnoStart]    = useState(() => computeTurnoStart(loadSavedWaiter()?.id));

  const waiterRef = useRef(waiter); // ref estable para closures asíncronos (visibilitychange, SW)
  const tablesRef = useRef(tables);
  // Guardados de pedido NUEVO aún en curso, por mesa: { token, promise }.
  // handlePayment los espera antes de cobrar — antes, si el mesero cobraba
  // mientras el INSERT del pedido seguía viajando (señal lenta), el cobro se
  // hacía sin orderId: la venta quedaba en el reporte del mesero pero el
  // pedido quedaba "pendiente" para siempre en el panel administrativo.
  const pendingSavesRef = useRef({});
  const payingRef       = useRef(false); // evita dos cobros simultáneos (doble toque)

  /* ── Toast ─────────────────── */
  const toast = useCallback((msg,type='info')=>{
    const id = Date.now()+Math.random();
    setToasts(p=>[...p.slice(-3),{id,msg,type}]);
    setTimeout(()=>setToasts(p=>p.filter(t=>t.id!==id)),3500);
  },[]);
  const removeToast = id=>setToasts(p=>p.filter(t=>t.id!==id));

  /* ── Cobros guardados sin señal → se envían solos al volver la conexión ──
     Corre aunque no haya sesión iniciada (los cobros guardan quién cobró),
     al abrir la app, al volver la red, al volver a primer plano y cada 20 s
     mientras haya pendientes. Un solo envío a la vez (también entre pestañas). */
  const [cobrosPend, setCobrosPend] = useState(() => loadCobrosPendientes());
  const [syncingCobros, setSyncingCobros] = useState(false);
  const syncingCobrosRef = useRef(false);
  const refreshCobros = useCallback(() => setCobrosPend(loadCobrosPendientes()), []);

  const quitarVentaOptimista = useCallback(cobroId => {
    setVentasTurno(prev => prev.filter(v => v._cobroId !== cobroId));
  }, []);

  const syncCobros = useCallback(async (manual = false) => {
    if (syncingCobrosRef.current) return;
    const run = async () => {
      if (syncingCobrosRef.current) return;
      syncingCobrosRef.current = true;
      setSyncingCobros(true);
      try {
        const lista = loadCobrosPendientes()
          .filter(c => c.status === 'pendiente' || (manual && c.status === 'error'))
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        for (const c0 of lista) {
          // Siempre la versión guardada más reciente (otra pestaña pudo cambiarla)
          const c = loadCobrosPendientes().find(x => x.id === c0.id);
          if (!c) continue;
          const intento = { attempts: (c.attempts || 0) + 1, lastTry: Date.now() };

          // 1) Pedido del cobro
          const rp = await resolverPedidoCobro(c);
          if (rp.net === false) { patchCobroPendiente(c.id, intento); break; } // sigue sin señal
          if (!rp.orderId) {
            patchCobroPendiente(c.id, { ...intento, status: 'error', lastError: rp.error || 'no se encontró el pedido' });
            toast(`⚠ Cobro guardado de Mesa ${c.mesa} (${fmt(c.total)}): ${rp.error || 'no se encontró el pedido'}`, 'err');
            continue;
          }
          if (rp.created) deductRoundStock(rp.orderId, 1).catch(() => {});
          if (rp.orderId !== c.orderId) patchCobroPendiente(c.id, { orderId: rp.orderId });
          const cc = { ...c, orderId: rp.orderId };

          // 2) ¿Liberar la mesa? No, si en este teléfono ya hay un cliente nuevo en ella.
          const local   = (tablesRef.current || []).find(t => t.id === cc.mesa);
          const liberar = !(local && local.occupied && local.openAt !== cc.openAt);

          // 3) Cobro atómico (o método anterior si falta la migración)
          let res = await registrarCobroRPC(cc, liberar);
          if (!res.ok && res.missing) res = await reenviarCobroLegacy(cc, liberar);

          if (res.ok) {
            removeCobroPendiente(cc.id);
            if (res.resultado === 'ya_cobrado' && !res.repetido) {
              quitarVentaOptimista(cc.id);
              toast(`ℹ Mesa ${cc.mesa}: Caja ya había cobrado este pedido — el cobro guardado (${fmt(cc.total)}) NO se registró para no duplicarlo`, 'info');
            } else {
              toast(`✓ Cobro de Mesa ${cc.mesa} (${fmt(cc.total)}) enviado al sistema`, 'ok');
            }
            continue;
          }
          if (res.network) { patchCobroPendiente(cc.id, intento); break; }
          // Rechazo real de la base: se conserva (no se borra una venta) y se avisa.
          patchCobroPendiente(cc.id, { ...intento, status: 'error', lastError: res.error || 'error' });
          toast(`⚠ Cobro guardado de Mesa ${cc.mesa} (${fmt(cc.total)}) NO se pudo registrar: ${res.error}. Avisa a Caja.`, 'err');
        }
      } catch (e) {
        console.warn('[Cobros] sincronización falló:', e?.message);
      } finally {
        syncingCobrosRef.current = false;
        setSyncingCobros(false);
        refreshCobros();
      }
    };
    try {
      if (navigator.locks && typeof navigator.locks.request === 'function') {
        await navigator.locks.request('mafc-cobros-sync', { ifAvailable: true }, async lock => { if (lock) await run(); });
        return;
      }
    } catch (_) { /* sin Web Locks: se sigue sin él (el cobro igual es idempotente) */ }
    await run();
  }, [toast, refreshCobros, quitarVentaOptimista]);

  useEffect(() => {
    const tick = () => { if (loadCobrosPendientes().some(c => c.status === 'pendiente')) syncCobros(false); };
    const first = setTimeout(tick, 2500);
    const iv    = setInterval(tick, 20000);
    const onVis = () => { if (document.visibilityState === 'visible') tick(); };
    const onStorage = e => { if (e.key === COBROS_KEY) refreshCobros(); };
    window.addEventListener('online', tick);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('storage', onStorage);
    return () => {
      clearTimeout(first); clearInterval(iv);
      window.removeEventListener('online', tick);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('storage', onStorage);
    };
  }, [syncCobros, refreshCobros]);

  const descartarCobro = useCallback(id => {
    const c = loadCobrosPendientes().find(x => x.id === id);
    if (!c) return;
    const ok = window.confirm(
      `¿Descartar el cobro guardado de la Mesa ${c.mesa} por ${fmt(c.total)}?\n\n` +
      'Ese dinero NO quedará registrado en el sistema. Hazlo solo si Caja ya lo registró a mano.'
    );
    if (!ok) return;
    removeCobroPendiente(id);
    quitarVentaOptimista(id);
    refreshCobros();
    toast(`Cobro de Mesa ${c.mesa} descartado`, 'info');
  }, [toast, refreshCobros, quitarVentaOptimista]);

  /* ── Dark Mode Toggle ──────────────────────────────────────────────── */
  const toggleDark = useCallback(()=>{
    document.documentElement.classList.add('color-theme-in-transition');
    setDarkMode(prev=>{
      const next = !prev;
      document.documentElement.setAttribute('data-theme', next ? 'dark' : 'light');
      localStorage.setItem('antojitos_theme', next ? 'dark' : 'light');
      return next;
    });
    setTimeout(()=>document.documentElement.classList.remove('color-theme-in-transition'), 450);
  },[]);

  /* ── Handler para activar/verificar notificaciones del SO ── */
  const handleNotifRequest = useCallback(async () => {
    if (!('Notification' in window)) { toast('Notificaciones no disponibles en este navegador', 'err'); return; }
    if (Notification.permission === 'granted') { toast('🔔 Notificaciones ya activas — recibirás alertas en segundo plano', 'info'); return; }
    if (Notification.permission === 'denied')  { toast('🔕 Notificaciones bloqueadas — actívalas en Ajustes → Sitio → Notificaciones', 'err'); return; }
    try {
      const perm = await Notification.requestPermission();
      setNotifStatus(perm);
      if (perm === 'granted') toast('🔔 Notificaciones activadas — recibirás alertas aunque estés en otra app', 'ok');
      else toast('🔕 Notificaciones bloqueadas — actívalas en los ajustes del navegador', 'err');
    } catch(e) { toast('Error al solicitar notificaciones: ' + e.message, 'err'); }
  }, [toast]);

  /* ── Persistencia del carrito + sync refs ── */
  useEffect(() => { persistCart(tables, waiter?.id); tablesRef.current = tables; }, [tables, waiter]);
  useEffect(() => { waiterRef.current = waiter; }, [waiter]);

  /* ── Turno: fetch inicial + suscripción Realtime SIEMPRE ACTIVA ──────────
     Se monta al login y permanece activo independientemente del tab visible.
     Esto garantiza que cada cobro se captura aunque el tab Turno esté cerrado. */
  useEffect(() => {
    if (!waiter) { setVentasTurno([]); return; }

    let mounted = true;
    const ts = turnoStart;

    // Carga inicial
    _supabase
      .from('ventas_meseros')
      .select('*')
      .eq('mesero_id', waiter.id)
      .gte('fecha_hora', ts.toISOString())
      .order('fecha_hora', { ascending: false })
      .then(({ data, error }) => {
        if (!mounted) return;
        if (error) { console.warn('[Turno] fetch inicial:', error.message); return; }
        // + los cobros de este mesero guardados sin señal (aún no están en la base)
        const reales = data || [];
        const enBase = new Set(reales.map(v => v.cobro_id).filter(Boolean));
        const pend = loadCobrosPendientes()
          .filter(c => String(c.waiterId) === String(waiter.id) && !enBase.has(c.id) && new Date(c.paidAt) >= ts)
          .flatMap(c => (c.method === 'mixto' ? (c.legs || []) : [{ metodo: c.method, monto: c.total }]).map((leg, idx) => ({
            id: `opt_${c.id}_${idx}`, _opt: true, _cobroId: c.id, _offline: true,
            mesero_id: c.waiterId, mesero_nombre: c.waiterName, mesa_nro: c.mesa,
            total: parseFloat(Number(leg.monto).toFixed(2)), metodo_pago: leg.metodo, zona: c.zona,
            fecha_hora: c.paidAt, items: (c.items || []).map(i => ({ id: i.id, name: i.name, price: i.price, qty: i.qty })),
          })));
        setVentasTurno(prev => {
          // Conserva las ventas optimistas hechas mientras esta carga viajaba
          const mismaVenta = (v, r) => r.cobro_id
            ? r.cobro_id === v._cobroId
            : (r.mesa_nro === v.mesa_nro && r.metodo_pago === v.metodo_pago &&
               Math.abs(new Date(r.fecha_hora) - new Date(v.fecha_hora)) < 30_000);
          const optVivas = prev.filter(v => v._opt && !enBase.has(v._cobroId) &&
            !pend.some(p => p.id === v.id) && !reales.some(r => mismaVenta(v, r)));
          return [...pend, ...optVivas, ...reales];
        });
      });

    // Suscripción única para todo el turno
    const ch = _supabase
      .channel(`app-turno-${waiter.id}-${ts.getTime()}`)
      .on('postgres_changes',
        // Filtro en el SERVIDOR: Supabase solo envía a este teléfono las ventas
        // de ESTE mesero (antes llegaban las de todos y se descartaban aquí —
        // tráfico/egress desperdiciado por cada cobro de cada mesero).
        { event: 'INSERT', schema: 'public', table: 'ventas_meseros', filter: `mesero_id=eq.${waiter.id}` },
        payload => {
          if (!mounted || payload.new?.mesero_id !== waiter.id) return;
          const ventaTime = new Date(payload.new.fecha_hora || Date.now());
          if (ventaTime < ts) return;

          setVentasTurno(prev => {
            // Eliminar entrada optimista correspondiente (misma mesa, mismo
            // método, ±30 s). Compara también metodo_pago — necesario desde el
            // pago dividido: una sola mesa puede insertar varias filas casi
            // simultáneas (una por método) y sin este campo la primera en
            // llegar borraría de golpe las demás entradas optimistas antes de
            // que su contraparte real llegara (parpadeo del total del turno).
            const DEDUP = 30_000;
            const cobroId = payload.new.cobro_id || null;
            const filtered = prev.filter(v => !(
              v._opt === true && cobroId && v._cobroId === cobroId && v.metodo_pago === payload.new.metodo_pago
            )).filter(v => !(
              v._opt === true && !cobroId &&
              v.mesa_nro === payload.new.mesa_nro &&
              v.metodo_pago === payload.new.metodo_pago &&
              Math.abs(new Date(v.fecha_hora) - ventaTime) < DEDUP
            ));
            // Evitar duplicado si ya existe el ID real de Supabase
            if (filtered.some(v => v.id === payload.new.id)) return filtered;
            return [payload.new, ...filtered];
          });
        }
      )
      .subscribe();

    return () => { mounted = false; _supabase.removeChannel(ch); };
  }, [waiter?.id, turnoStart.getTime()]);

  /* ── Limpieza al cerrar sesión (chip u otro camino) ──
     Cuando el mesero sale, resetear mesas en memoria y borrar el carrito del
     localStorage para que la próxima sesión arranque siempre desde cero.
     Los pedidos enviados a cocina se recuperarán desde Supabase al re-ingresar. */
  useEffect(() => {
    if (!waiter) {
      setTables(mkTables());
      try {
        localStorage.removeItem(CART_KEY);
        localStorage.removeItem(CART_OWNER_KEY);
      } catch(_) {}
    }
  }, [waiter]);

  /* ── Inventario en vivo — precio, imagen y disponibilidad que edita el
     Admin en Stock (AdminDashboard → Stock) se reflejan aquí al instante,
     sin recargar la app. invMap: { [menuId]: {available, price, img, stock} }.
     Envuelto en try/catch: si Supabase no responde o la tabla no existe aún,
     la app sigue funcionando con los precios/imágenes por defecto del menú. */
  const [invMap, setInvMap] = useState({});
  useEffect(() => {
    let mounted = true;

    // Postgres puede omitir del payload columnas grandes (TOAST, como la
    // imagen en base64 de img_url) que no cambiaron en ESE update puntual
    // (p.ej. marcar "agotado" solo cambia `available`). Por eso solo se
    // incluyen aquí las claves que realmente vienen en `r`, y se hace merge
    // sobre el valor previo — nunca se reemplaza el plato entero, para no
    // borrar la imagen del estado local aunque en la base siga intacta.
    const applyRow = (r) => {
      if (!r || r.menu_id == null) return;
      const partial = {};
      if ('available' in r) partial.available = r.available ?? true;
      if ('price'     in r) partial.price     = r.price != null ? Number(r.price) : null;
      if ('img_url'   in r) partial.img       = r.img_url || null;
      if ('stock'     in r) partial.stock     = r.stock ?? null;
      if ('hidden'    in r) partial.hidden    = r.hidden ?? false;
      setInvMap(prev => ({
        ...prev,
        [r.menu_id]: { ...(prev[r.menu_id] || {}), ...partial },
      }));
    };

    (async () => {
      try {
        const { data, error } = await _supabase.from('inventory').select('*');
        if (!mounted || error || !data) return;
        const map = {};
        data.forEach(r => {
          if (r.menu_id == null) return;
          map[r.menu_id] = {
            available: r.available ?? true,
            price:     r.price != null ? Number(r.price) : null,
            img:       r.img_url || null,
            stock:     r.stock ?? null,
            hidden:    r.hidden ?? false,
          };
        });
        setInvMap(map);
      } catch (e) {
        console.warn('[Inventory] fetch inicial falló:', e?.message);
      }
    })();

    let ch;
    try {
      ch = _supabase
        .channel(`app-inventory-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory' }, payload => {
          try { applyRow(payload.new); } catch (e) { console.warn('[Inventory] realtime:', e?.message); }
        })
        .subscribe();
    } catch (e) {
      console.warn('[Inventory] suscripción realtime falló:', e?.message);
    }

    return () => { mounted = false; if (ch) _supabase.removeChannel(ch); };
  }, []);

  /* ── Catálogo dinámico — platos/bebidas creados desde AdminDashboard →
     Stock → "Agregar plato". Aparecen en su categoría automáticamente y se
     actualizan/eliminan en vivo. Envuelto en try/catch: si la tabla
     menu_items aún no existe, el mesero simplemente no ve platos nuevos
     (el menú de los 17 platos originales sigue funcionando igual). */
  const [customItems, setCustomItems] = useState([]);
  // Categorías reales del menú — para asignarlas a una impresora en el panel de Impresoras
  const printerCats = useMemo(() => [...new Set(customItems.map(ci => ci.cat).filter(Boolean))], [customItems]);
  const mapMenuItemRow = (r) => ({
    id: r.id, cat: r.cat, name: r.name, price: Number(r.price) || 0,
    img: r.img_url || null, description: r.description || null,
    available: r.available ?? true,
    variants: normalizeVariants(r.variants),
  });
  // Versión parcial para eventos UPDATE — mismo motivo que applyRow arriba:
  // no reemplazar el plato completo para no perder img_url si Postgres omitió
  // esa columna del payload por ser TOAST y no haber cambiado en ese update.
  const mapMenuItemRowPartial = (r) => {
    const out = { id: r.id };
    if ('cat'         in r) out.cat         = r.cat;
    if ('name'        in r) out.name        = r.name;
    if ('price'       in r) out.price       = Number(r.price) || 0;
    if ('img_url'     in r) out.img         = r.img_url || null;
    if ('description' in r) out.description = r.description || null;
    if ('available'   in r) out.available   = r.available ?? true;
    if ('variants'    in r) out.variants    = normalizeVariants(r.variants);
    return out;
  };
  useEffect(() => {
    let mounted = true;

    (async () => {
      try {
        const { data, error } = await _supabase.from('menu_items').select('*');
        if (!mounted || error || !data) return;
        setCustomItems(data.map(mapMenuItemRow));
      } catch (e) {
        console.warn('[MenuItems] fetch inicial falló:', e?.message);
      }
    })();

    let ch;
    try {
      ch = _supabase
        .channel(`app-menu-items-${Date.now()}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'menu_items' }, payload => {
          try {
            const item = mapMenuItemRow(payload.new);
            setCustomItems(prev => prev.find(i => i.id === item.id) ? prev : [...prev, item]);
          } catch (e) { console.warn('[MenuItems] realtime insert:', e?.message); }
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'menu_items' }, payload => {
          try {
            const partial = mapMenuItemRowPartial(payload.new);
            setCustomItems(prev => prev.map(i => i.id === partial.id ? { ...i, ...partial } : i));
          } catch (e) { console.warn('[MenuItems] realtime update:', e?.message); }
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'menu_items' }, payload => {
          try {
            const oldId = payload.old && payload.old.id;
            if (oldId) setCustomItems(prev => prev.filter(i => i.id !== oldId));
          } catch (e) { console.warn('[MenuItems] realtime delete:', e?.message); }
        })
        .subscribe();
    } catch (e) {
      console.warn('[MenuItems] suscripción realtime falló:', e?.message);
    }

    return () => { mounted = false; if (ch) _supabase.removeChannel(ch); };
  }, []);

  /* ── Estado global de Caja — abierta/cerrada, compartido con AdminDashboard
     → Caja. Arma el carrito SIEMPRE está permitido; solo bloquea el botón
     "Enviar a Cocina" cuando la caja está cerrada. Por defecto cajaAbierta
     = true: si la tabla `caja_estado` aún no existe (migración pendiente) o
     Supabase no responde, no se bloquea nada — comportamiento previo intacto. */
  const [cajaAbierta, setCajaAbierta] = useState(true);
  useEffect(() => {
    let mounted = true;

    (async () => {
      try {
        const { data, error } = await _supabase.from('caja_estado').select('*').eq('id', 1).maybeSingle();
        if (!mounted || error || !data) return;
        setCajaAbierta(!!data.is_open);
      } catch (e) {
        console.warn('[Caja] fetch inicial falló:', e?.message);
      }
    })();

    let ch;
    try {
      ch = _supabase
        .channel(`app-caja-estado-${Date.now()}`)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'caja_estado' }, payload => {
          try { if (payload.new) setCajaAbierta(!!payload.new.is_open); }
          catch (e) { console.warn('[Caja] realtime:', e?.message); }
        })
        .subscribe();
    } catch (e) {
      console.warn('[Caja] suscripción realtime falló:', e?.message);
    }

    return () => { mounted = false; if (ch) _supabase.removeChannel(ch); };
  }, []);

  /* ── Datos del negocio (nombre, RUC/DNI, Yape + QR) — los edita el admin en
     Ajustes. Carga inicial + cambios en vivo. Envuelto en try/catch como el
     resto de lecturas opcionales: si la tabla `negocio_config` aún no existe
     (migración pendiente) o Supabase no responde, BIZ conserva sus valores por
     defecto/locales y todo imprime como siempre. */
  useEffect(() => {
    let mounted = true;

    (async () => {
      try {
        const { data, error } = await _supabase.from('negocio_config').select('*').eq('id', 1).maybeSingle();
        if (!mounted || error || !data) return;
        applyBizRow(data);
      } catch (e) {
        console.warn('[Negocio] fetch inicial falló:', e?.message);
      }
    })();

    let ch;
    try {
      ch = _supabase
        .channel(`app-negocio-config-${Date.now()}`)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'negocio_config' }, payload => {
          try { applyBizRow(payload.new); }
          catch (e) { console.warn('[Negocio] realtime:', e?.message); }
        })
        .subscribe();
    } catch (e) {
      console.warn('[Negocio] suscripción realtime falló:', e?.message);
    }

    return () => { mounted = false; if (ch) _supabase.removeChannel(ch); };
  }, []);

  /* ── Mesas nuevas: el estado local (carritos por mesa) se ajusta a la distribución vigente.
     Agrega la entrada de cada mesa nueva; una mesa que ya no existe solo se conserva si
     tiene un pedido en curso (nunca se pierde un carrito). Si nada cambió, no toca nada. */
  useEffect(() => {
    setTables(prev => {
      const byId = new Map(prev.map(t => [t.id, t]));
      const next = TABLE_LAYOUT.map(({ n }) => byId.get(n) || mkTable(n));
      prev.forEach(t => {
        if (!TABLE_LAYOUT.some(x => x.n === t.id) && (t.occupied || (t.items && t.items.length))) next.push(t);
      });
      const same = next.length === prev.length && next.every((t, i) => t === prev[i]);
      return same ? prev : next;
    });
  }, [layoutVersion]);

  /* ── Perfiles de meseros (tabla `meseros`) y distribución de mesas (tabla `mesas`) —
     los crea el admin en AdminDashboard → Ajustes. Carga inicial + cambios en vivo.
     Cada tabla va en su PROPIO canal: si una migración no se corrió y una tabla no
     está disponible, no arrastra a la otra. Todo envuelto en try/catch como el resto
     de lecturas opcionales — si falla, WAITERS/ZONES conservan sus valores por defecto
     o de la copia local y la app funciona como siempre. Al volver a la pestaña se
     vuelve a leer (Realtime no reenvía lo que pasó con el teléfono bloqueado). */
  useEffect(() => {
    let mounted = true;

    const loadWaiters = async () => {
      try {
        const { data, error } = await _supabase.from('meseros').select('*').order('sort_order').order('created_at');
        if (!mounted || error || !data) return;
        applyWaiterRows(data);
      } catch (e) { console.warn('[Meseros] fetch falló:', e?.message); }
    };
    const loadLayout = async () => {
      try {
        // '*': `zona` y `activa` solo existen si ya se corrieron sus migraciones
        const res = await _supabase.from('mesas').select('*').order('numero_mesa');
        if (!mounted || res.error || !res.data) return;
        applyMesasRows(res.data);
      } catch (e) { console.warn('[Mesas] fetch de distribución falló:', e?.message); }
    };
    loadWaiters();
    loadLayout();

    // Cambiar una zona llega como un evento por mesa: se relee una sola vez
    let layoutTimer = null;
    const scheduleLayout = () => { clearTimeout(layoutTimer); layoutTimer = setTimeout(loadLayout, 250); };
    // La mayoría de UPDATE son de ocupación: solo se relee si cambió la zona o si se quitó/reactivó
    const onMesaUpdate = payload => {
      const r = payload?.new;
      if (!r || !Number.isInteger(r.numero_mesa)) return;
      const cur = TABLE_LAYOUT.find(x => x.n === r.numero_mesa);
      const zona = String(r.zona || '').trim() || defaultZoneOf(r.numero_mesa);
      if (r.activa === false ? !!cur : (!cur || cur.zona !== zona)) scheduleLayout();
    };

    const chans = [];
    try {
      chans.push(_supabase
        .channel(`app-meseros-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'meseros' }, () => loadWaiters())
        .subscribe());
    } catch (e) { console.warn('[Meseros] suscripción realtime falló:', e?.message); }
    try {
      chans.push(_supabase
        .channel(`app-mesas-layout-${Date.now()}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'mesas' }, scheduleLayout)
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'mesas' }, scheduleLayout)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'mesas' }, onMesaUpdate)
        .subscribe());
    } catch (e) { console.warn('[Mesas] suscripción realtime falló:', e?.message); }

    // Throttle: el mesero bloquea/desbloquea el teléfono decenas de veces por
    // turno y cada vez se releían ambas tablas. Perfiles y distribución de
    // mesas casi nunca cambian (y Realtime los trae en vivo), así que basta
    // con releer como máximo cada 2 minutos.
    let lastVisibleLoad = Date.now();
    const onVisible = () => {
      if (document.hidden) return;
      if (Date.now() - lastVisibleLoad < 120_000) return;
      lastVisibleLoad = Date.now();
      loadWaiters(); loadLayout();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      mounted = false;
      clearTimeout(layoutTimer);
      document.removeEventListener('visibilitychange', onVisible);
      chans.forEach(c => { try { _supabase.removeChannel(c); } catch (_) {} });
    };
  }, []);

  /* ── Mi perfil cambió en Ajustes (nombre / color): la sesión abierta se actualiza sola.
     La sesión guarda una COPIA del perfil tomada al iniciar turno; sin esto, un mesero
     con el turno abierto seguiría escribiendo el nombre viejo en sus mesas, tickets y
     ventas hasta volver a entrar. Se enlaza por id (el nombre puede cambiar). Al cambiar
     el objeto `waiter`, el efecto de sincronización de mesas de abajo se vuelve a ejecutar
     y re-adopta mis mesas con el nombre nuevo. El admin no permite renombrar a un mesero
     con mesas abiertas, así que aquí no hay mesas que reasignar. */
  useEffect(() => {
    if (!waiter) return;
    const f = WAITERS.find(w => w.id === waiter.id);
    if (!f || (f.name === waiter.name && f.color === waiter.color && f.initial === waiter.initial)) return;
    const nw = { ...waiter, name: f.name, color: f.color, bg: f.bg, initial: f.initial };
    setWaiter(nw);
    persistWaiter(nw);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitersVersion]);

  /* ── Supabase Realtime — sincronización de mesas entre meseros ── */
  useEffect(() => {
    let cancelled = false;

    /* Carga inicial + recuperación de pedidos activos */
    const syncMesas = async () => {
      try {
        const { data } = await _supabase.from('mesas').select('*').order('numero_mesa');
        if (cancelled || !data) return;

        setTables(prev => prev.map(t => {
          const m = data.find(r => r.numero_mesa === t.id);
          if (!m) return t;
          if (m.estado === 'libre') {
            // Mi mesa con pedido se conserva; una mesa UNIDA (sin pedido propio) se libera.
            if (t.waiterId && waiter && t.waiterId === waiter.id && !t.unidaA) return t;
            return { ...t, occupied: false, waiterId: null, waiterName: null, waiterColor: null, unidaA: null };
          }
          if (m.estado === 'ocupada') {
            const isMine = waiter && m.mesero_nombre === waiter.name;
            // Mesa ya cobrada en este teléfono, con el cobro esperando señal:
            // no se "reabre" (evita cobrarla dos veces).
            if (isMine && !t.occupied && mesaConCobroPendiente(t.id)) return t;
            if (isMine) {
              /* CRITICAL FIX: restaurar waiterId real para que handleCloseTable
                 funcione correctamente tras recargar la página o volver a iniciar
                 sesión. Sin esto, waiterId queda como 'ext-Nombre' (string) en lugar
                 del id numérico del mesero, bloqueando el cierre de mesa. */
              return {
                ...t,
                waiterId:    waiter.id,
                waiterName:  waiter.name,
                waiterColor: waiter.color,
                occupied:    true,
                unidaA:      m.unida_a ?? null,
              };
            }
            return {
              ...t, occupied: true,
              waiterId:    m.mesero_nombre ? `ext-${m.mesero_nombre}` : t.waiterId,
              waiterName:  m.mesero_nombre || null,
              waiterColor: m.mesero_color  || null,
              unidaA:      m.unida_a ?? null,
            };
          }
          return t;
        }));

        /* Recuperar ítems desde Supabase si el carrito local está vacío.
           Ocurre cuando el mesero regresa después de que el navegador limpió
           el localStorage, o tras un cierre accidental de la pestaña. */
        if (waiter) {
          const myMesas = data.filter(
            m => m.estado === 'ocupada' && m.mesero_nombre === waiter.name
          );
          if (myMesas.length > 0) {
            const recovered = await recoverActiveOrders(waiter.id);
            if (cancelled || !Object.keys(recovered).length) return;
            setTables(prev => prev.map(t => {
              const rec = recovered[t.id];
              if (!rec) return t;
              // Si ya hay ítems locales, sólo sincronizar el orderId si falta,
              // y rellenar `rounds` desde Supabase si el localStorage es de una
              // sesión previa a esta función (no traía historial de rondas).
              if (t.items && t.items.length > 0) {
                const needsOrderId = !t.supabaseOrderId;
                const needsRounds  = (!t.rounds || !t.rounds.length) && rec.rounds && rec.rounds.length;
                if (!needsOrderId && !needsRounds) return t;
                return {
                  ...t,
                  supabaseOrderId: t.supabaseOrderId || rec.orderId,
                  rounds:          needsRounds ? rec.rounds : (t.rounds || []),
                };
              }
              // Pedido ya cobrado en este teléfono (cobro esperando señal) → no restaurar
              if (cobroPendienteDeMesa(t.id, rec.orderId, null)) return t;
              // Carrito vacío → restaurar ítems, rondas y orderId desde Supabase
              return {
                ...t,
                items:           rec.items,
                rounds:          rec.rounds || [],
                supabaseOrderId: rec.orderId,
                occupied:        true,
                waiterId:        waiter.id,
              };
            }));

            // Fetch del estado actual de los pedidos recuperados (badge en tarjeta de mesa)
            const orderIds = Object.values(recovered).map(r => r.orderId).filter(Boolean);
            if (orderIds.length && !cancelled) {
              _supabase.from('orders').select('id, status').in('id', orderIds)
                .then(({ data: oData }) => {
                  if (!oData || cancelled) return;
                  const map = {};
                  oData.forEach(o => { map[o.id] = o.status; });
                  setOrderStatuses(prev => ({ ...prev, ...map }));
                }).catch(() => {});
              // Envases guardados (si la migración existe; si no, se ignora)
              _supabase.from('orders').select('id, packaging_count, packaging_unit').in('id', orderIds)
                .then(({ data: pData, error: pErr }) => {
                  if (pErr || !pData || cancelled) return;
                  const byId = new Map(pData.map(o => [o.id, o]));
                  setTables(prev => prev.map(t => {
                    const o = t.supabaseOrderId && byId.get(t.supabaseOrderId);
                    if (!o || (t.pkCount || 0) > 0) return t; // no pisar lo que el mesero ya tenía
                    const c = clampPackagingCount(o.packaging_count);
                    return c > 0 ? { ...t, pkCount: c, pkSaved: c, pkUnit: normalizePackagingUnit(o.packaging_unit) } : t;
                  }));
                }).catch(() => {});
            }
          }
        }
      } catch(err) {
        console.warn('mesas-load:', err);
      }
    };

    syncMesas();

    /* ── Traspaso de mesa (admin/caja → transferir_mesa) ──────────────────
       · Me la pasaron: se vuelve a sincronizar y syncMesas() recupera el
         pedido desde la base (ítems ya enviados, rondas y orderId). No se
         reenvía nada a cocina: los ítems llegan con sentQty = qty.
       · Me la quitaron: se confirma en `orders` que el pedido ya es de otro
         mozo (no basta el mapa de mesas) y recién ahí se suelta localmente. */
    let resyncTimer = null;
    const scheduleResync = () => {
      clearTimeout(resyncTimer);
      resyncTimer = setTimeout(() => { if (!cancelled) syncMesas(); }, 600);
    };
    const verifyTransferOut = async (tableId, orderId, newName) => {
      try {
        const { data, error } = await _supabase.from('orders')
          .select('id, waiter_id, waiter_name, status').eq('id', orderId).maybeSingle();
        if (cancelled || error || !data || !waiter) return;
        if (data.waiter_id === waiter.id || data.status === 'anulado') return;
        const toName = data.waiter_name || newName || 'otro mozo';
        const local = tablesRef.current.find(t => t.id === tableId);
        const unsent = (local?.items || []).reduce((a, i) => a + Math.max(0, (i.qty || 0) - (i.sentQty || 0)), 0);
        setOrderStatuses(prev => { const n = { ...prev }; delete n[orderId]; return n; });
        setKitchenAlerts(prev => prev.filter(a => a.orderId !== orderId));
        setTables(prev => prev.map(t => {
          if (!(t.id === tableId && t.supabaseOrderId === orderId) && t.unidaA !== tableId) return t;
          return {
            ...t, items: [], rounds: [], supabaseOrderId: null, candidateOrderId: null, pkCount: 0, pkUnit: null, pkSaved: 0,
            occupied: true, waiterId: `ext-${toName}`, waiterName: toName,
          };
        }));
        toast(`🔁 Mesa ${tableId} transferida a ${toName}${unsent ? ` — tenías ${unsent} plato(s) SIN ENVIAR: avísale` : ''}`, 'info');
      } catch (_) { /* sin red: se reintenta con la próxima sincronización */ }
    };

    // Suscripción Realtime — cambios de otros meseros
    const channel = _supabase
      .channel('mesas-sync-mesero')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mesas' }, payload => {
        if (!payload.new) return;
        const { numero_mesa, estado, mesero_nombre, mesero_color } = payload.new;
        const unidaA = payload.new.unida_a ?? null; // mesas unidas (migracion-mejoras-local.sql)
        if (waiter && estado === 'ocupada') {
          const local   = tablesRef.current.find(t => t.id === numero_mesa);
          const wasMine = !!local && local.waiterId === waiter.id;
          const nowMine = mesero_nombre === waiter.name;
          if (nowMine && !wasMine && !unidaA) scheduleResync();
          if (wasMine && !nowMine && local.supabaseOrderId && !local.unidaA) {
            verifyTransferOut(numero_mesa, local.supabaseOrderId, mesero_nombre);
          }
        }
        setTables(prev => prev.map(t => {
          if (t.id !== numero_mesa) return t;
          if (estado === 'libre') {
            // Si es MI mesa, no la libero por Realtime (handlePayment ya actualizó local)…
            // salvo que sea una mesa UNIDA: se libera sola cuando se cobra la principal.
            if (waiter && t.waiterId === waiter.id && !t.unidaA) return t;
            return { ...t, occupied: false, waiterId: null, waiterName: null, waiterColor: null, items: [], rounds: [], openAt: null, candidateOrderId: null, unidaA: null, pkCount: 0, pkUnit: null, pkSaved: 0 };
          }
          if (estado === 'ocupada') {
            const isMine = waiter && mesero_nombre === waiter.name;
            if (isMine) return t.unidaA === unidaA ? t : { ...t, unidaA }; // no sobreescribir mi estado local
            return {
              ...t, occupied: true,
              waiterId:    mesero_nombre ? `ext-${mesero_nombre}` : t.waiterId,
              waiterName:  mesero_nombre || null,
              waiterColor: mesero_color  || null,
              unidaA,
            };
          }
          return t;
        }));
      })
      .subscribe();

    return () => { cancelled = true; clearTimeout(resyncTimer); _supabase.removeChannel(channel); };
  }, [waiter, layoutVersion]); // Se re-ejecuta cuando el mesero inicia sesión o cambia la distribución de mesas

  /* ── Kitchen Realtime — notifica al mesero cuando su pedido está listo ── */
  useEffect(() => {
    if (!waiter) return;
    const ch = _supabase
      .channel(`orders-ready-${waiter.id}`)
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders', filter: `waiter_id=eq.${waiter.id}` },
        payload => {
          const ord = payload.new;
          if (!ord) return;

          // Estado del pedido (badge de la tarjeta de mesa). Antes vivía en un
          // canal aparte (`ord-status-…`) con el MISMO filtro: cada cambio de un
          // pedido viajaba dos veces al teléfono. Ahora llega una sola vez.
          // Pedido ANULADO por el admin: la base de datos ya devolvió stock e
          // insumos y liberó la mesa. Aquí se limpia la mesa local (solo si
          // ese pedido sigue siendo el de la mesa) para que el mesero no siga
          // trabajando sobre un pedido que ya no existe.
          if (ord.status === 'anulado') {
            discardAnulledOrderRef.current(ord.table_number, ord.id);
            return;
          }

          setOrderStatuses(prev => ({ ...prev, [ord.id]: ord.status }));

          // Sincroniza SIEMPRE el historial de rondas de la mesa (independiente
          // del estado agregado) para que el indicativo "Ronda 1 Lista / Ronda 2
          // pendiente" del carrito se actualice en vivo según avanza cocina.
          // Nunca se toca `items` aquí — el carrito local es la fuente de verdad
          // mientras el mesero sigue agregando productos aún no enviados.
          if (Array.isArray(ord.rounds)) {
            setTables(prev => prev.map(t => {
              if (t.id !== ord.table_number || t.supabaseOrderId !== ord.id) return t;
              const prevRounds = t.rounds || [];
              const justReady = ord.rounds.filter(r => {
                const before = prevRounds.find(p => p.n === r.n);
                return r.status === 'listo' && before && before.status !== 'listo';
              });
              // Si el pedido completo AÚN no está listo (quedan más rondas en
              // curso), solo un aviso liviano — la campana completa se reserva
              // para cuando TODA la mesa está lista (más abajo).
              if (justReady.length && ord.status !== 'ready') {
                justReady.forEach(r => toast(`✅ Mesa ${ord.table_number} — Ronda ${r.n} lista para servir`, 'ok'));
              }
              // Platos sueltos que cocina despachó desde PRODUCCIÓN (la ronda
              // aún no está completa): aviso liviano con el nombre del plato.
              // Si la ronda ya quedó lista, ya avisó el bloque de arriba.
              const readyNames = [];
              ord.rounds.forEach(r => {
                if (!r || r.status === 'listo' || !Array.isArray(r.items)) return;
                const before = prevRounds.find(p => p.n === r.n);
                if (!before || !Array.isArray(before.items)) return;
                r.items.forEach((it, i) => {
                  const old = before.items[i];
                  if (it && it.ready && old && !old.ready) readyNames.push(`${it.qty || 1}× ${it.name || '?'}`);
                });
              });
              if (readyNames.length) {
                playKitchenBell();
                toast(`🍽 Mesa ${ord.table_number} — Listo para servir: ${readyNames.slice(0, 4).join(', ')}${readyNames.length > 4 ? '…' : ''}`, 'ok');
              }
              return { ...t, rounds: ord.rounds };
            }));
          }

          if (ord.status !== 'ready') return;
          if (isReadyAcked(readyAckKey(ord))) return; // ya aceptado — no repetir
          playKitchenBell();
          speakKitchenReady(ord.table_number, waiter?.name);
          setKitchenAlerts(prev => [
            ...prev.filter(a => a.orderId !== ord.id),
            {
              id: Date.now(), orderId: ord.id, ackKey: readyAckKey(ord),
              mesa: ord.table_number, zone: ord.zone || 'General',
              items: Array.isArray(ord.items) ? ord.items : [],
              total: ord.total || 0,
            },
          ]);
          toast(`🔔 Mesa ${ord.table_number} — ¡Tu pedido está listo! Ve a recogerlo.`, 'ok');

          // ── Web Notification — funciona con la pestaña en segundo plano ──
          if ('Notification' in window && Notification.permission === 'granted') {
            const previewItems = Array.isArray(ord.items)
              ? ord.items.slice(0,3).map(i=>`${i.qty||1}× ${i.name}`).join(' · ')
              : '';
            try {
              const n = new Notification(`🔔 Mesa ${ord.table_number} — Pedido listo`, {
                body: previewItems || `${waiter.name}: el pedido está listo para servir.`,
                icon: 'img/logo/la-previa.png',
                tag : `kitchen-ready-${ord.id}`,
                renotify: true,
                requireInteraction: true,
                silent: false,
              });
              n.onclick = () => { window.focus(); n.close(); };
            } catch(_) {}
          }

          // ── Enviar al SW para notificación nativa (pantalla bloqueada / segundo plano) ──
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.ready.then(reg => {
              if (reg?.active) reg.active.postMessage({
                type: 'KITCHEN_READY',
                mesa: ord.table_number, zone: ord.zone || 'General',
                waiterName: waiter?.name, orderId: ord.id,
                items: Array.isArray(ord.items) ? ord.items.slice(0,3) : [],
              });
            }).catch(() => {});
          }
        }
      )
      // ── Para Llevar: sin waiter_id, escucha por zona ──
      // Notifica cuando el cocinero marca kitchen_status='ready' (no cuando se paga)
      // Filtro en el SERVIDOR (kitchen_status=ready): antes este binding no
      // tenía filtro y CADA cambio de CUALQUIER pedido (de todos los meseros,
      // cocina y caja) llegaba completo a cada teléfono solo para descartarse
      // aquí. Ahora solo llegan los pedidos que cocina marcó como listos.
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders', filter: 'kitchen_status=eq.ready' },
        payload => {
          const ord = payload.new;
          if (!ord || ord.kitchen_status !== 'ready' || ord.zone !== 'Para Llevar') return;
          const info = parseOrderNotes(ord.notes);
          if (skipExternalReadyAlert(info)) return; // solo tiquetera: "listo" ≠ comida terminada
          const customerName = info.customerName || 'Cliente';
          if (isReadyAcked(readyAckKey(ord))) return; // ya aceptado — no repetir
          playKitchenBell();
          speakTakeawayReady(customerName);
          setKitchenAlerts(prev => [
            ...prev.filter(a => a.orderId !== ord.id),
            {
              id: Date.now(), orderId: ord.id, ackKey: readyAckKey(ord),
              mesa: 0, zone: 'Para Llevar',
              customerName,
              items: Array.isArray(ord.items) ? ord.items : [],
              total: ord.total || 0,
            },
          ]);
          toast(`🥡 ${customerName} — ¡Pedido Para Llevar listo! Favor de recoger y entregar.`, 'ok');
          if ('Notification' in window && Notification.permission === 'granted') {
            const previewItems = Array.isArray(ord.items)
              ? ord.items.slice(0,3).map(i=>`${i.qty||1}× ${i.name}`).join(' · ')
              : '';
            try {
              const n = new Notification(`🥡 ${customerName} — Para Llevar listo`, {
                body: previewItems || `El pedido para llevar de ${customerName} está listo.`,
                icon: 'img/logo/la-previa.png',
                tag : `takeaway-ready-${ord.id}`,
                renotify: true,
                requireInteraction: true,
                silent: false,
              });
              n.onclick = () => { window.focus(); n.close(); };
            } catch(_) {}
          }
          // ── SW: notificación nativa para Para Llevar (pantalla bloqueada) ──
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.ready.then(reg => {
              if (reg?.active) reg.active.postMessage({
                type: 'KITCHEN_READY',
                mesa: 0, zone: 'Para Llevar',
                customerName, waiterName: waiter?.name, orderId: ord.id,
                items: Array.isArray(ord.items) ? ord.items.slice(0,3) : [],
              });
            }).catch(() => {});
          }
        }
      )
      // ── Delivery / Recojo en Local: notifica cuando el cocinero marca 'Listo' ──
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders', filter: 'kitchen_status=eq.ready' },
        payload => {
          const ord = payload.new;
          if (!ord || ord.kitchen_status !== 'ready') return;
          if (!['Delivery', 'Recojo en Local'].includes(ord.zone)) return;
          const info = parseOrderNotes(ord.notes);
          if (skipExternalReadyAlert(info)) return; // solo tiquetera: "listo" ≠ comida terminada
          const customerName = info.customerName || 'Cliente';
          const zoneIcon     = ord.zone === 'Delivery' ? '🛵' : '🏪';
          if (isReadyAcked(readyAckKey(ord))) return; // ya aceptado — no repetir
          playKitchenBell();
          speakExternalReady(customerName, ord.zone);
          setKitchenAlerts(prev => [
            ...prev.filter(a => a.orderId !== ord.id),
            {
              id: Date.now(), orderId: ord.id, ackKey: readyAckKey(ord),
              mesa: 0, zone: ord.zone,
              customerName,
              items: Array.isArray(ord.items) ? ord.items : [],
              total: ord.total || 0,
            },
          ]);
          toast(`${zoneIcon} ${customerName} — ¡${ord.zone} listo! Favor de entregar.`, 'ok');
          if ('Notification' in window && Notification.permission === 'granted') {
            const previewItems = Array.isArray(ord.items)
              ? ord.items.slice(0,3).map(i=>`${i.qty||1}× ${i.name}`).join(' · ')
              : '';
            try {
              const n = new Notification(`${zoneIcon} ${customerName} — ${ord.zone} listo`, {
                body: previewItems || `El pedido de ${ord.zone} para ${customerName} está listo para entregar.`,
                icon: 'img/logo/la-previa.png',
                tag : `external-ready-${ord.id}`,
                renotify: true,
                requireInteraction: true,
                silent: false,
              });
              n.onclick = () => { window.focus(); n.close(); };
            } catch(_) {}
          }
          // ── SW: notificación nativa para Delivery/Recojo (pantalla bloqueada) ──
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.ready.then(reg => {
              if (reg?.active) reg.active.postMessage({
                type: 'KITCHEN_READY',
                mesa: 0, zone: ord.zone,
                customerName, waiterName: waiter?.name, orderId: ord.id,
                items: Array.isArray(ord.items) ? ord.items.slice(0,3) : [],
              });
            }).catch(() => {});
          }
        }
      )
      .subscribe();
    return () => _supabase.removeChannel(ch);
  }, [waiter, toast]);

  /* ── Sincroniza notifStatus cuando el mesero inicia sesión ── */
  useEffect(() => {
    if (waiter && 'Notification' in window) setNotifStatus(Notification.permission);
  }, [waiter]);

  /* ── Cambios de estado de los pedidos del mesero: se manejan en el canal
     `orders-ready-…` de arriba (mismo filtro waiter_id) — un solo canal. ── */

  /* ── Visibilidad: re-sync completo al volver a la pestaña ───────────────────────
     Corrige el estado obsoleto cuando el WebSocket de Supabase se interrumpió en
     segundo plano (pantalla bloqueada, otra app, otra pestaña). Tres pasos:
       1. Re-sync de estados de mesas vía REST (independiente del WS)
       2. Re-fetch de estados de pedidos activos
       3. Detección de pedidos "ready" que el mesero perdió mientras estaba fuera
  ── */
  // Impresoras recordadas: se reconectan solas al entrar (sin buscar ni elegir).
  useEffect(() => {
    if (!waiter) return;
    PrinterRegistry.autoReconnectAll();
  }, [waiter?.id]);

  useEffect(() => {
    if (!waiter) return;

    // Throttle: un re-sync completo son 3 consultas. Si el teléfono se
    // desbloquea varias veces seguidas no hace falta repetirlo cada vez —
    // como máximo una vez cada 20 s (Realtime cubre lo que pasa en medio).
    let lastResync = 0;
    const handleVisibility = async () => {
      if (document.visibilityState !== 'visible') return;

      // Impresoras recordadas que se desconectaron con la pantalla apagada
      PrinterRegistry.autoReconnectAll();

      // Paso 0 — Sincronizar permisos de notificación
      if ('Notification' in window) setNotifStatus(Notification.permission);

      if (Date.now() - lastResync < 20_000) return;
      lastResync = Date.now();

      const w = waiterRef.current;
      if (!w) return;

      try {
        // Paso 1 — Re-sync completo de mesas (cubre eventos WS perdidos en segundo plano)
        const { data: mesasData } = await _supabase.from('mesas').select('*').order('numero_mesa');
        if (mesasData) {
          setTables(prev => prev.map(t => {
            const m = mesasData.find(r => r.numero_mesa === t.id);
            if (!m) return t;
            if (m.estado === 'libre') {
              // Nunca liberar una mesa que yo tenga con ítems activos
              if (t.waiterId === w.id && t.items?.length > 0) return t;
              return { ...t, occupied: false, waiterId: null, waiterName: null, waiterColor: null, items: [], rounds: [], openAt: null, supabaseOrderId: null, candidateOrderId: null, unidaA: null, pkCount: 0, pkUnit: null, pkSaved: 0 };
            }
            if (m.estado === 'ocupada') {
              const isMine = m.mesero_nombre === w.name;
              if (isMine && !t.occupied && mesaConCobroPendiente(t.id)) return t;
              if (isMine) return { ...t, waiterId: w.id, waiterName: w.name, waiterColor: w.color, occupied: true, unidaA: m.unida_a ?? null };
              // Mesa de otro mesero — no sobreescribir si es mía localmente
              if (t.waiterId === w.id) return t;
              return { ...t, occupied: true, waiterId: m.mesero_nombre ? `ext-${m.mesero_nombre}` : t.waiterId, waiterName: m.mesero_nombre || null, waiterColor: m.mesero_color || null, unidaA: m.unida_a ?? null };
            }
            return t;
          }));
        }

        // Paso 2 — Re-fetch de estados de pedidos del mesero
        const myOrderIds = tablesRef.current
          .filter(t => t.waiterId === w.id && t.supabaseOrderId)
          .map(t => t.supabaseOrderId).filter(Boolean);
        if (myOrderIds.length) {
          const { data: ordData } = await _supabase.from('orders').select('id, status').in('id', myOrderIds);
          if (ordData) {
            const map = {};
            ordData.forEach(o => { map[o.id] = o.status; });
            setOrderStatuses(prev => ({ ...prev, ...map }));
          }
        }

        // Paso 3 — Detectar pedidos "ready" que se perdieron mientras el WS estaba inactivo
        const { data: readyOrders } = await _supabase
          .from('orders')
          .select('id, table_number, zone, items, total, notes, rounds')
          .eq('waiter_id', w.id)
          .eq('status', 'ready');
        if (readyOrders?.length) {
          setKitchenAlerts(prev => {
            const existingIds = new Set(prev.map(a => a.orderId));
            const missed = readyOrders.filter(ord => !existingIds.has(ord.id) && !isReadyAcked(readyAckKey(ord)));
            if (!missed.length) return prev;
            playKitchenBell();
            return [
              ...prev,
              ...missed.map(ord => ({
                id:      Date.now() + Math.random(),
                orderId: ord.id,
                ackKey:  readyAckKey(ord),
                mesa:    ord.table_number,
                zone:    ord.zone || 'General',
                items:   Array.isArray(ord.items) ? ord.items : [],
                total:   ord.total || 0,
              })),
            ];
          });
        }
      } catch(e) {
        console.warn('[visibilitychange] error de sincronización:', e);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [waiter]);

  /* ── Derived ───────────────── */
  const currentTable = useMemo(()=>tables.find(t=>t.id===selectedTable),[tables,selectedTable]);
  // Envases descartables de la mesa actual (solo si la base ya los soporta)
  const pkAvail = !!bizInfo?.envasesDisponibles;
  const curPk = currentTable ? {
    count: clampPackagingCount(currentTable.pkCount),
    unit:  currentTable.pkUnit ?? normalizePackagingUnit(bizInfo?.envasePrecio),
    saved: clampPackagingCount(currentTable.pkSaved),
  } : null;
  const handlePackaging = n => {
    if (!selectedTable) return;
    setTables(prev => prev.map(t => t.id !== selectedTable ? t : {
      ...t,
      pkCount: clampPackagingCount(n),
      // el precio se congela al agregar el primer envase de esta cuenta
      pkUnit:  t.pkUnit ?? normalizePackagingUnit(BIZ.envasePrecio),
    }));
  };
  const cartCount    = useMemo(()=>(currentTable?.items||[]).reduce((s,i)=>s+i.qty,0),[currentTable]);
  const zone         = useMemo(()=>ZONES.find(z=>selectedTable&&z.tables.includes(selectedTable))?.name||'General',[selectedTable]);
  const occupiedCount= useMemo(()=>tables.filter(t=>t.occupied).length,[tables]);

  /* ── Select table ────────────── */
  const handleSelectTable = tid => {
    // Una mesa UNIDA abre siempre su mesa principal (ahí vive el pedido)
    const t0 = tables.find(x=>x.id===tid);
    if (t0 && t0.unidaA && tables.some(x => x.id === t0.unidaA)) {
      toast(`Mesa ${tid} está unida a la Mesa ${t0.unidaA}`, 'info');
      tid = t0.unidaA;
    }
    setSelectedTable(tid);
    const t = tables.find(x=>x.id===tid);
    if(t.occupied && t.waiterId !== waiter.id) {
      const name = t.waiterName || WAITERS.find(w=>w.id===t.waiterId)?.name || 'otro mesero';
      toast(`Mesa ${tid} · atendida por ${name}`,'info');
    }
    setPage('menu');
  };

  /* ── Add item ─────────────────── */
  const handleAddItem = prod => {
    if(!selectedTable) { toast('Selecciona una mesa primero','err'); return; }
    // Defensa extra — MenuScreen ya bloquea el click de platos agotados,
    // pero esto evita que un plato agotado se agregue por cualquier otra vía
    // (funciona igual para platos del menú estático y platos nuevos custom,
    // porque MenuScreen ya combina ambos con su .available correcto).
    if (prod.available === false) { toast('⚠ Este plato está agotado', 'err'); return; }
    setTables(prev=>prev.map(t=>{
      if(t.id!==selectedTable) return t;
      const ex = t.items.find(i=>i.id===prod.id);
      // sentQty=0 en ítems nuevos — marca que aún no se enviaron a cocina.
      // Al incrementar un ítem ya existente, sentQty NO se toca: la diferencia
      // (qty - sentQty) queda como "pendiente" y es lo único que se reenviará
      // en la próxima comanda (ver handleSendKitchen).
      const items = ex
        ? t.items.map(i=>i.id===prod.id?{...i,qty:i.qty+1}:i)
        : [...t.items, {...prod, qty:1, note:'', sentQty:0}];
      return {...t, items, occupied:true, waiterId:waiter.id, openAt:t.openAt||Date.now()};
    }));
    toast(`🍽️ ${prod.name}${prod.portionTag ? ' — ' + prod.portionTag : ''}`,'ok');
  };

  /* ── Pedido escaneado (QR de la carta digital) ─────────────
     MISMA lógica que handleAddItem, aplicada a varias unidades a la vez:
     ítem existente → suma qty (sentQty intacto: lo nuevo queda "pendiente"
     para la próxima ronda); ítem nuevo → entra con sentQty:0. Los productos
     llegan ya resueltos contra el catálogo vigente (ScanOrderModal) y aquí
     se revalida que sigan disponibles. `mesa` debe coincidir con la mesa
     seleccionada: nunca se agrega a una mesa distinta de la que se ve. */
  const handleAddScanned = (mesa, entries) => {
    setShowScan(false);
    if (!selectedTable || mesa !== selectedTable) { toast('La mesa cambió — vuelve a escanear', 'err'); return; }
    const valid = (entries || []).filter(e => e && e.prod && e.prod.available !== false && Number.isInteger(e.qty) && e.qty > 0);
    if (!valid.length) { toast('⚠ No hay productos disponibles para agregar', 'err'); return; }
    setTables(prev=>prev.map(t=>{
      if(t.id!==selectedTable) return t;
      let items = t.items;
      for (const { prod, qty } of valid) {
        const ex = items.find(i=>i.id===prod.id);
        items = ex
          ? items.map(i=>i.id===prod.id?{...i,qty:i.qty+qty}:i)
          : [...items, {...prod, qty, note:'', sentQty:0}];
      }
      return {...t, items, occupied:true, waiterId:waiter.id, openAt:t.openAt||Date.now()};
    }));
    const units = valid.reduce((s,e)=>s+e.qty,0);
    toast(`📲 ${units} ${units===1?'producto agregado':'productos agregados'} a la Mesa ${mesa} desde la carta`,'ok');
  };

  /* ── Qty ──────────────────────── */
  const handleQty = (itemId,d) => {
    setTables(prev=>prev.map(t=>{
      if(t.id!==selectedTable) return t;
      const items = t.items.map(i=>{
        if(i.id!==itemId) return i;
        const newQty = i.qty+d;
        // Si la cantidad baja por debajo de lo ya enviado a cocina, sentQty
        // se recorta al nuevo tope — nunca puede quedar "enviado" más de lo
        // que hay en el carrito.
        return {...i, qty:newQty, sentQty:Math.min(i.sentQty||0, newQty)};
      }).filter(i=>i.qty>0);
      return {...t, items, occupied:items.length>0};
    }));
  };

  /* ── Note ─────────────────────── */
  const handleNote = (itemId,note) => {
    setTables(prev=>prev.map(t=>{
      if(t.id!==selectedTable) return t;
      return {...t, items:t.items.map(i=>i.id===itemId?{...i,note}:i)};
    }));
  };

  /* ── Marca ítems como enviados a cocina en el estado local y guarda
     la ronda recién enviada en el historial de la mesa. sentQty se
     iguala a qty (para que la próxima diferencia se calcule desde ahí)
     y `round` se añade al arreglo `rounds` que alimenta el indicativo
     visual de "Ronda 1 Lista / Ronda 2 pendiente" en el carrito. */
  const appendRoundLocally = (tid, round) => {
    setTables(prev => prev.map(t => t.id !== tid ? t : {
      ...t,
      items:  t.items.map(i => ({ ...i, sentQty: i.qty })),
      rounds: [...(t.rounds || []), round],
    }));
  };

  const cleanRoundItems = items => items.map(i => ({
    id: i.id, name: i.name, price: i.price,
    qty: i.qty, note: i.note || '', portionTag: i.portionTag,
  }));

  /* ── Pedido anulado por el admin → limpiar la mesa local ──
     Solo si ese pedido sigue siendo el de la mesa (si el mesero ya abrió uno
     nuevo, no se toca nada). Usada por el aviso en tiempo real y por la
     verificación previa a cobrar / enviar ronda. */
  const discardAnulledOrder = useCallback((tableId, orderId) => {
    setOrderStatuses(prev => { const n = { ...prev }; delete n[orderId]; return n; });
    setKitchenAlerts(prev => prev.filter(a => a.orderId !== orderId));
    setTables(prev => {
      const principal = prev.find(t => t.id === tableId && t.supabaseOrderId === orderId);
      if (!principal) return prev;
      return prev.map(t =>
        t.id === tableId || t.unidaA === tableId
          ? { ...t, items:[], rounds:[], occupied:false, waiterId:null, waiterName:null, waiterColor:null, openAt:null, supabaseOrderId:null, candidateOrderId: null, unidaA:null, pkCount: 0, pkUnit: null, pkSaved: 0 }
          : t
      );
    });
    toast(`🚫 Mesa ${tableId} — el administrador ANULÓ el pedido`, 'err');
  }, [toast]);
  discardAnulledOrderRef.current = discardAnulledOrder;

  /* Etiqueta de la mesa para tickets: "5 (+6,+7)" si tiene mesas unidas. */
  const mesaLabelOf = useCallback(tid => {
    const extra = tables.filter(t => t.unidaA === tid).map(t => t.id).sort((a, b) => a - b);
    return extra.length ? `${tid} (+${extra.join(',+')})` : tid;
  }, [tables]);

  /* ── Unir / separar mesas (RPC atómicas en la base de datos) ── */
  const joinErrorMsg = error => {
    const m = String(error?.message || '');
    if (isMissingRpc(error)) return 'Falta activar "Unir mesas": el administrador debe ejecutar migracion-mejoras-local.sql.';
    if (/MESAS_NO_LIBRES/.test(m))    return 'Alguna de esas mesas ya no está libre (otro mesero la tomó).';
    if (/MESA_DE_OTRO/.test(m))       return 'Esta mesa la atiende otro mesero.';
    if (/PRINCIPAL_ES_UNIDA/.test(m)) return 'Esta mesa ya está unida a otra.';
    if (/MESAS_INVALIDAS/.test(m))    return 'Selección de mesas no válida (máximo 6).';
    if (/NO_ESTA_UNIDA/.test(m))      return 'Esa mesa ya no está unida.';
    return 'No se pudo completar: ' + (m || 'error de conexión');
  };
  const handleJoinTables = useCallback(async otras => {
    const principal = selectedTable;
    if (!principal || !waiter || !Array.isArray(otras) || !otras.length) return false;
    try {
      const { error } = await _supabase.rpc('unir_mesas', {
        p_principal: principal, p_otras: otras, p_mesero: waiter.name,
        p_color: /^#[0-9A-Fa-f]{6}$/.test(waiter.color || '') ? waiter.color : null,
      });
      if (error) { toast(joinErrorMsg(error), 'err'); return false; }
    } catch (e) { toast(joinErrorMsg(e), 'err'); return false; }
    setTables(prev => prev.map(t => {
      if (t.id === principal) return { ...t, occupied: true, waiterId: waiter.id, waiterName: waiter.name, waiterColor: waiter.color, openAt: t.openAt || Date.now(), unidaA: null };
      if (otras.includes(t.id)) return { ...t, occupied: true, waiterId: waiter.id, waiterName: waiter.name, waiterColor: waiter.color, items: [], rounds: [], supabaseOrderId: null, candidateOrderId: null, openAt: null, unidaA: principal, pkCount: 0, pkUnit: null, pkSaved: 0 };
      return t;
    }));
    toast(`Mesas ${otras.join(', ')} unidas a la Mesa ${principal}`, 'ok');
    return true;
  }, [selectedTable, waiter, toast]);
  const handleSeparateTable = useCallback(async tid => {
    try {
      const { error } = await _supabase.rpc('separar_mesa', { p_mesa: tid, p_mesero: waiter?.name || '' });
      if (error) { toast(joinErrorMsg(error), 'err'); return false; }
    } catch (e) { toast(joinErrorMsg(e), 'err'); return false; }
    setTables(prev => prev.map(t => t.id === tid
      ? { ...t, occupied: false, waiterId: null, waiterName: null, waiterColor: null, items: [], rounds: [], supabaseOrderId: null, candidateOrderId: null, openAt: null, unidaA: null, pkCount: 0, pkUnit: null, pkSaved: 0 }
      : t));
    toast(`Mesa ${tid} separada (libre)`, 'ok');
    return true;
  }, [waiter, toast]);

  /* Comanda: por red si está activa; si no (o si falla al encolar), por
     Bluetooth / navegador. Si se encoló pero a los 15 s no salió, se avisa
     (sin reimprimir solo, para no duplicar tickets en cocina). */
  const printComandaSmart = useCallback(async (orderId, roundN, mesa, fallback) => {
    if (!_netPrintActive || !orderId) { fallback(); return; }
    const r = await enqueueNetPrint(orderId, 'comanda', roundN);
    if (!r.ok) {
      toast('Impresora de red no disponible — se imprime por Bluetooth / navegador', 'info');
      fallback();
      return;
    }
    setTimeout(async () => {
      const st = await netPrintStatus(orderId, 'comanda', roundN);
      if (st === 'pendiente' || st === 'error') {
        toast(BIZ.soloTiquetera === true
          ? `⚠ La comanda de la Mesa ${mesa} NO salió y la cocina no tiene pantalla — avisa a cocina y revisa la tiketera o la PC del local`
          : `⚠ La comanda de la Mesa ${mesa} aún no se imprime — revisa la tiketera o la PC del local`, 'err');
      }
    }, 15000);
  }, [toast]);

  /* ── Send kitchen ──────────────── */
  const handleSendKitchen = async () => {
    // Armar el carrito (agregar/quitar productos) siempre está permitido;
    // solo se bloquea el envío a cocina mientras la caja está cerrada.
    // Defensa extra — el botón ya queda deshabilitado, esto cubre
    // cualquier otra vía de invocación (p.ej. el modal de comanda).
    if (!cajaAbierta) { toast('🔒 Caja Cerrada — se requiere abrir la caja para enviar a cocina', 'err'); return; }
    const items      = currentTable?.items || [];
    if(!items.length) { toast('Carrito vacío','err'); return; }
    const zone       = ZONES.find(z=>z.tables.includes(selectedTable))?.name || 'General';
    let existingId   = currentTable?.supabaseOrderId;
    // Si el pedido de esta mesa aún se está guardando (señal lenta), se espera
    // a que termine: así la ronda nueva se agrega a ESE pedido en vez de crear
    // un segundo pedido duplicado para la misma mesa.
    if (!existingId && pendingSavesRef.current[selectedTable]) {
      existingId = await pendingSavesRef.current[selectedTable].promise;
    }

    if (existingId) {
      // ── AMPLIACIÓN/ADICIONAL de un pedido ya enviado ──────────────
      // Solo se envía a cocina la DIFERENCIA (qty - sentQty) de cada ítem —
      // nunca se reenvía lo que el cocinero ya está preparando o ya preparó.
      // Esto se permite SIEMPRE que la cuenta siga abierta, incluso si
      // rondas anteriores ya fueron marcadas "Listas" por el cocinero.
      const pending = items
        .map(i => ({ ...i, qty: i.qty - (i.sentQty || 0) }))
        .filter(i => i.qty > 0);

      if (!pending.length) {
        toast('No hay ítems nuevos para enviar a cocina', 'info');
        return;
      }

      if (await fetchOrderAnulado(existingId)) {
        discardAnulledOrder(selectedTable, existingId);
        return;
      }

      // El número de ronda es PROVISIONAL aquí — modifyOrderInSupabase lo
      // recalcula contra el historial real en Supabase (nunca contra el
      // estado local, que puede estar desactualizado si la pestaña estuvo
      // en segundo plano) y devuelve la ronda ya confirmada con su `n` real.
      const provisionalRound = {
        items: cleanRoundItems(pending),
        status: 'pendiente',
        sentAt: new Date().toISOString(),
        startedAt: null,
        readyAt: null,
      };

      let confirmedRound, prevStatus;
      try {
        const result = await modifyOrderInSupabase(existingId, items, provisionalRound);
        confirmedRound = result.round;
        prevStatus = result.prevStatus;
        // Descuento de stock de esta ronda — en segundo plano, no frena el envío
        deductRoundStock(existingId, confirmedRound && confirmedRound.n).then(agotados => {
          if (agotados.length) toast(`⚠ Se agotó: ${agotados.join(', ')}`, 'info');
        });
        const statusLabel = prevStatus === 'preparing' ? 'en preparación'
          : prevStatus === 'ready' ? 'lista'
          : 'pendiente';
        toast(`✏️ Ronda ${confirmedRound.n} enviada (pedido estaba ${statusLabel}) — Cocina notificada`, 'ok');
        // Imprime SOLO los ítems nuevos de esta ronda — no el pedido completo.
        // Se reparte por estación (Cocina/Barra/...) según la categoría de cada ítem.
        const mesaR = selectedTable, roundR = confirmedRound.n;
        const pkR = pkAvail && curPk ? curPk : null;
        if (pkR && pkR.count !== pkR.saved && await savePackaging(existingId, pkR)) {
          setTables(prev => prev.map(t => t.id === mesaR ? { ...t, pkSaved: pkR.count } : t));
        }
        printComandaSmart(existingId, roundR, mesaR,
          () => printComandaToStations({ mesa: mesaLabelOf(mesaR), items: pending, waiter, zone, isModification: true, roundN: roundR, packagingCount: pkR ? pkR.count : 0 }));
      } catch(e) {
        toast(e.message, 'err');
        return;
      }
      // Sincroniza el estado local con el historial confirmado por el
      // servidor (por si el local estaba desactualizado, esto lo corrige).
      setTables(prev => prev.map(t => t.id !== selectedTable ? t : {
        ...t,
        items:  t.items.map(i => ({ ...i, sentQty: i.qty })),
        rounds: [...(t.rounds || []).filter(r => r.n !== confirmedRound.n), confirmedRound]
          .sort((a,b) => a.n - b.n),
      }));
      setShowCart(false);
      setShowSuccess(`Ronda ${confirmedRound.n} · Mesa ${selectedTable} enviada a cocina`);
      return;
    }

    // ── NUEVO pedido (primera vez) — Ronda 1 ─────────────────────
    const round1 = {
      n: 1,
      items: cleanRoundItems(items),
      status: 'pendiente',
      sentAt: new Date().toISOString(),
      startedAt: null,
      readyAt: null,
    };
    // Reparte la comanda por estación (Cocina/Barra/...) según la categoría de cada ítem.
    // Con impresión por red, se imprime cuando el pedido ya está guardado (el
    // agente lo lee de la base de datos); si algo falla, sale por Bluetooth.
    const mesaN = selectedTable;
    const pkNow = pkAvail && curPk ? curPk : null;
    const printLocal = () => printComandaToStations({ mesa: mesaLabelOf(mesaN), items, waiter, zone, isModification: false, roundN: 1, packagingCount: pkNow ? pkNow.count : 0 });
    const useNet = _netPrintActive;
    if (!useNet) printLocal();

    appendRoundLocally(selectedTable, round1);

    // Guardar pedido + marcar mesa ocupada en Supabase.
    // `saveToken` identifica ESTE guardado: el id que devuelva la base solo se
    // asigna a la mesa si sigue siendo el mismo pedido (si la mesa ya se cobró
    // o se liberó entretanto, no se le pega un id viejo al siguiente cliente).
    const saveToken = `${mesaN}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    // ID del pedido reservado en el teléfono: si la señal se corta y la
    // respuesta se pierde, el cobro busca/crea el pedido con ESTE id
    // (nunca un segundo pedido duplicado para la misma mesa).
    const candidateOrderId = newUUID();
    setTables(prev => prev.map(t => t.id === mesaN ? { ...t, saveToken, candidateOrderId } : t));
    const savePromise = saveOrderToSupabase(selectedTable, items, waiter, zone, round1, pkNow, { id: candidateOrderId })
      .catch(err => { console.warn('Supabase:', err); return null; });
    pendingSavesRef.current[mesaN] = { token: saveToken, promise: savePromise };
    savePromise.then(orderId => {
      if (pendingSavesRef.current[mesaN]?.token === saveToken) delete pendingSavesRef.current[mesaN];
      if (useNet) {
        if (orderId) printComandaSmart(orderId, 1, mesaN, printLocal);
        else printLocal();
      }
      if(orderId) {
        setTables(prev => prev.map(t =>
          t.id === mesaN && t.saveToken === saveToken && !t.supabaseOrderId
            ? { ...t, supabaseOrderId: orderId, pkSaved: pkNow ? pkNow.count : 0 }
            : t
        ));
        // Descuento de stock de la Ronda 1 — en segundo plano, no frena nada
        deductRoundStock(orderId, 1).then(agotados => {
          if (agotados.length) toast(`⚠ Se agotó: ${agotados.join(', ')}`, 'info');
        });
      } else {
        // Antes este fallo era silencioso y la venta terminaba sin registrarse
        // en el panel administrativo. Ahora se avisa, y el cobro lo registra.
        toast(`⚠ El pedido de la Mesa ${mesaN} no llegó al sistema (revisa tu conexión). Se registrará al cobrar.`, 'err');
      }
    });
    updateMesaEstado(selectedTable, 'ocupada', { mesero_nombre: waiter.name, mesero_color: waiter.color }).catch(() => {});

    setShowCart(false);
    setShowSuccess(`Comanda Mesa ${selectedTable} enviada a cocina`);
  };

  /* ── Print ticket ────────────── */
  // text = ticket con comandos ESC/POS (Bluetooth); plainText = el mismo
  // ticket sin comandos, para la ventana de impresión del navegador.
  const handlePrintTicket = async (text, plainText) => {
    const webText = plainText || stripEscPos(text);
    // Por red: solo si TODO el carrito ya está guardado (enviado a cocina),
    // porque el agente imprime los datos reales del pedido en la base.
    const tNow = tables.find(x => x.id === selectedTable);
    const ordId = tNow?.supabaseOrderId;
    const allSent = !!(tNow?.items?.length) && tNow.items.every(i => (i.sentQty || 0) >= i.qty);
    if (_netPrintActive && ordId && allSent) {
      // El agente imprime desde la base: si cambiaron los envases, se guardan antes.
      if (pkAvail && curPk && curPk.count !== curPk.saved && await savePackaging(ordId, curPk)) {
        setTables(prev => prev.map(t => t.id === selectedTable ? { ...t, pkSaved: curPk.count } : t));
      }
      const r = await enqueueNetPrint(ordId, 'precuenta');
      if (r.ok) {
        toast('🖨 Pre-cuenta enviada a la tiketera', 'ok');
        setShowTicket(false);
        return;
      }
      if (/MUY_SEGUIDO/.test(r.reason || '')) {
        toast('La pre-cuenta ya se envió hace unos segundos', 'info');
        setShowTicket(false);
        return;
      }
      toast('Impresora de red no disponible — se usa Bluetooth / navegador', 'info');
    } else if (_netPrintActive && !allSent) {
      toast('Hay productos sin enviar a cocina: la pre-cuenta se imprime por Bluetooth / navegador', 'info');
    }
    // La pre-cuenta no se reparte por estación — siempre va a la impresora predeterminada.
    const printer = PrinterRegistry.getDefault();
    // Cadena de impresión: Bluetooth → Ventana del navegador (fallback)
    if (printer.connected) {
      try {
        await printer.print(text);
        toast('Pre-cuenta impresa (BT)','ok');
      } catch(e) {
        toast('BT error — abriendo ventana','err');
        printTextWeb(webText, 'Pre-cuenta');
      }
    } else {
      printTextWeb(webText, 'Pre-cuenta');
      toast('Pre-cuenta lista para imprimir','info');
    }
    setShowTicket(false);
  };

  /* ── Close table — verifica propiedad antes de abrir el cobro ── */
  const handleCloseTable = () => {
    const t = tables.find(x => x.id === selectedTable);
    // Bloquear si la mesa pertenece a otro mesero
    if (t && t.waiterId && t.waiterId !== waiter.id) {
      const ownerName = t.waiterName
        || WAITERS.find(w => w.id === t.waiterId)?.name
        || 'otro compañero';
      setShowCart(false);
      setAccessDenied({ mesa: selectedTable, owner: ownerName });
      return;
    }
    setShowCart(false);
    setShowPayment(true);
  };

  /* ── Payment confirm ───────────────────
     methodOrSplit: string (pago simple, igual que siempre) o
     { mixto:true, legs:[{metodo,monto}] } (pago dividido). Un pago dividido
     se guarda en `orders` como UN registro (payment_method:'mixto' +
     payment_breakdown) pero en `ventas_meseros` como UNA FILA POR MÉTODO —
     así el reporte de turno y el panel Personal, que ya suman por
     metodo_pago, no necesitan ningún cambio para contar bien un cobro
     dividido. */
  const handlePayment = async (methodOrSplit) => {
    if (payingRef.current) return; // ya hay un cobro en curso (doble toque)
    payingRef.current = true;
    try {
      await processPayment(methodOrSplit);
    } finally {
      payingRef.current = false;
    }
  };

  /* Libera la mesa en el teléfono (y sus unidas) tras un cobro. */
  const liberarMesaLocal = (mesa, orderId) => {
    setTables(prev => prev.map(t =>
      t.id === mesa || t.unidaA === mesa
        ? { ...t, items:[], rounds:[], occupied:false, waiterId:null, waiterName:null, waiterColor:null, openAt:null, supabaseOrderId:null, candidateOrderId: null, unidaA:null, pkCount: 0, pkUnit: null, pkSaved: 0 }
        : t
    ));
    if (orderId) setOrderStatuses(prev => { const n={...prev}; delete n[orderId]; return n; });
  };

  /* REGLA CLAVE (corrige "las ventas del mesero no cuadran con el panel"):
     la venta del mesero (`ventas_meseros`) se registra SOLO cuando el pedido
     quedó marcado como PAGADO en `orders`, que es lo que lee el panel
     administrativo. Antes se registraba siempre — aunque el pedido no se
     hubiera guardado, aunque marcarlo pagado fallara — y la mesa se liberaba
     igual: la venta aparecía en el turno del mesero pero en el panel el
     pedido quedaba "pendiente" o ni existía.

     COBRO CON SEÑAL INESTABLE (migracion-cobro-offline.sql): el cobro se
     registra con registrar_cobro_mesero() — pedido pagado + venta del
     mesero + mesa libre en UNA transacción, con un ID de cobro que evita
     duplicados. Si la señal falla en cualquier punto, el cobro se guarda en
     el teléfono y se envía solo al volver la conexión (syncCobros). Si la
     base RECHAZA el cobro (dato inválido, pedido anulado), la mesa sigue
     abierta y el mesero ve el motivo, como antes. */
  const processPayment = async (methodOrSplit) => {
    const mesa    = selectedTable;
    const table   = currentTable;
    const items   = table?.items || [];
    // Nunca cobrar un carrito vacío (p. ej. si el admin anuló el pedido
    // mientras la ventana de cobro estaba abierta).
    if (!items.length) { setShowPayment(false); toast('No hay productos para cobrar en esta mesa', 'err'); return; }
    const pkPay   = pkAvail && curPk ? curPk : null;
    const total   = Math.round((itemsTotal(items) + (pkPay ? packagingTotal(pkPay.count, pkPay.unit) : 0)) * 100) / 100;
    const zona    = ZONES.find(z=>z.tables.includes(mesa))?.name || 'General';
    const isSplit = methodOrSplit && typeof methodOrSplit === 'object';
    // Revalida por si el total cambió entre que se abrió el modal y se confirmó.
    const legs    = isSplit ? validateBreakdownM(methodOrSplit.legs, total).legs : null;
    if (isSplit && !legs) { toast('⚠ El desglose del pago ya no coincide con el total — vuelve a intentar', 'err'); return; }
    const method  = isSplit ? 'mixto' : methodOrSplit;
    if (!isSplit && !PAYMENT_METHODS_M.some(m => m.key === method)) { toast('Elige un método de pago', 'err'); return; }

    // Esta mesa ya tiene un cobro guardado sin señal → nunca cobrar dos veces.
    if (cobroPendienteDeMesa(mesa, table?.supabaseOrderId || table?.candidateOrderId || null, table?.openAt)) {
      setShowPayment(false);
      toast(`⚠ La Mesa ${mesa} ya tiene un cobro guardado esperando señal — no se cobra de nuevo`, 'err');
      return;
    }

    const cobro = {
      id:               newUUID(),
      waiterId:         waiter.id,
      waiterName:       waiter.name,
      mesa, zona, method, total,
      legs:             isSplit ? legs.map(l => ({ metodo: l.metodo, monto: Math.round(Number(l.monto) * 100) / 100 })) : null,
      items:            items.map(i => ({ id: i.id, name: i.name, price: i.price, qty: i.qty, note: i.note || '', portionTag: i.portionTag, sentQty: i.qty })),
      roundItems:       cleanRoundItems(items),
      pk:               pkPay && (clampPackagingCount(pkPay.count) > 0 || clampPackagingCount(pkPay.saved) > 0)
                          ? { count: clampPackagingCount(pkPay.count), unit: normalizePackagingUnit(pkPay.unit), saved: clampPackagingCount(pkPay.saved) } : null,
      orderId:          table?.supabaseOrderId || null,
      // Solo si esta sesión de la mesa ya envió su pedido (nunca un id viejo)
      candidateOrderId: (table?.rounds?.length && table?.candidateOrderId) || null,
      openAt:           table?.openAt || null,
      paidAt:           new Date().toISOString(),
      createdAt:        Date.now(),
      status:           'pendiente',
      attempts:         0,
      lastError:        null,
    };

    // Toast + venta optimista + mesa libre en el teléfono (cobro aceptado)
    const cerrarMesaCobrada = (orderIdFinal, offline) => {
      const ahoraISO  = cobro.paidAt;
      const itemsSnap = items.map(i => ({ id: i.id, name: i.name, price: i.price, qty: i.qty }));
      const legsOpt   = isSplit ? cobro.legs : [{ metodo: method, monto: total }];
      setVentasTurno(prev => [
        ...legsOpt.map((leg, idx) => ({
          id:            `opt_${cobro.id}_${idx}`,
          _opt:          true, // marcador para que el dedup del Realtime lo reemplace
          _cobroId:      cobro.id,
          _offline:      !!offline,
          mesero_id:     waiter.id,
          mesero_nombre: waiter.name,
          mesa_nro:      mesa,
          total:         parseFloat(Number(leg.monto).toFixed(2)),
          metodo_pago:   leg.metodo,
          zona:          zona,
          fecha_hora:    ahoraISO,
          items:         itemsSnap,
        })),
        ...prev,
      ]);
      liberarMesaLocal(mesa, orderIdFinal);
      const label = isSplit
        ? cobro.legs.map(l => `${PAYMENT_METHODS_M.find(m => m.key === l.metodo)?.label || l.metodo} S/${l.monto.toFixed(2)}`).join(' + ')
        : `${PAYMENT_METHODS_M.find(m => m.key === method)?.label || 'Efectivo'} ${PAYMENT_METHODS_M.find(m => m.key === method)?.icon || '💵'}`;
      if (offline) {
        toast(`📶 Sin señal: cobro de Mesa ${mesa} (${fmt(total)} · ${label}) GUARDADO en el teléfono. Se enviará solo al volver la conexión.`, 'info');
      } else {
        toast(`Mesa ${mesa} cerrada · ${fmt(total)} · ${label}`, 'ok');
      }
      setShowPayment(false);
      setSelectedTable(null);
      setPage('mesas');
    };

    // Sin señal en cualquier punto → se guarda el cobro en el teléfono
    const guardarSinSenal = () => {
      if (!upsertCobroPendiente(cobro)) {
        toast('⚠ Sin conexión y el teléfono no pudo guardar el cobro: NO se registró. La mesa sigue abierta — vuelve a intentar.', 'err');
        return;
      }
      refreshCobros();
      cerrarMesaCobrada(cobro.orderId, true);
    };

    // 1. Pedido de la mesa (si el guardado original sigue en camino, se espera — con límite)
    if (!cobro.orderId && pendingSavesRef.current[mesa]) {
      const waited = await Promise.race([
        pendingSavesRef.current[mesa].promise,
        new Promise(r => setTimeout(() => r(null), PAY_TIMEOUT_MS)),
      ]).catch(() => null);
      if (waited) cobro.orderId = waited;
    }
    const rp = await resolverPedidoCobro(cobro);
    if (rp.net === false) { guardarSinSenal(); return; }
    if (!rp.orderId) {
      toast(`⚠ El cobro NO se registró en el sistema (${rp.error || 'error'}). La mesa sigue abierta — vuelve a intentar.`, 'err');
      return;
    }
    cobro.orderId = rp.orderId;
    if (rp.created) deductRoundStock(rp.orderId, 1).catch(() => {});
    if (rp.orderId !== table?.supabaseOrderId) {
      setTables(prev => prev.map(t => t.id === mesa && !t.supabaseOrderId ? { ...t, supabaseOrderId: rp.orderId } : t));
    }

    const yaCobradoEnCaja = async () => {
      // Lo cobró Caja/admin: la venta ya está en el panel. No se registra un
      // segundo cobro en el turno del mesero (sería una venta duplicada).
      await updateMesaEstado(mesa, 'libre', { mesero_nombre: null, mesero_color: null });
      liberarMesaLocal(mesa, cobro.orderId);
      toast(`ℹ La Mesa ${mesa} ya estaba cobrada en Caja — no se registró un segundo cobro`, 'info');
      setShowPayment(false);
      setSelectedTable(null);
      setPage('mesas');
    };

    // 2. Cobro atómico e idempotente en la base
    const res = await registrarCobroRPC(cobro, true);
    if (res.ok) {
      if (res.resultado === 'ya_cobrado') { await yaCobradoEnCaja(); return; }
      cerrarMesaCobrada(cobro.orderId, false);
      return;
    }
    if (res.network) { guardarSinSenal(); return; }
    if (!res.missing) {
      if (/ORDER_CANCELLED/.test(res.raw || '')) {
        setShowPayment(false);
        discardAnulledOrder(mesa, cobro.orderId);
        return;
      }
      toast(`⚠ El cobro NO se registró en el sistema (${res.error}). La mesa sigue abierta — vuelve a intentar.`, 'err');
      return;
    }

    // 3. Respaldo: la migración del cobro atómico aún no se ejecutó → método anterior
    await processPaymentLegacy({ mesa, items, total, zona, isSplit, legs: cobro.legs, method, pkPay, orderId: cobro.orderId, yaCobradoEnCaja, cerrarMesaCobrada, guardarSinSenal });
  };

  /* Método anterior (pasos separados) — solo si registrar_cobro_mesero() no
     existe todavía en la base. Igual que antes, pero sin perder la venta del
     mesero ni el cobro si la señal falla. */
  const processPaymentLegacy = async ({ mesa, items, total, zona, isSplit, legs, method, pkPay, orderId, yaCobradoEnCaja, cerrarMesaCobrada, guardarSinSenal }) => {
    const st0 = await fetchOrderStatusNet(orderId);
    if (st0.net === false) { guardarSinSenal(); return; }
    let st = st0.exists ? { ok: true, status: st0.status } : { ok: true, missing: true };
    if (st.missing) {
      toast('⚠ El pedido de esta mesa no está en el sistema. La mesa sigue abierta — vuelve a intentar.', 'err');
      return;
    }
    if (st.status === 'anulado') {
      setShowPayment(false);
      discardAnulledOrder(mesa, orderId);
      return;
    }
    if (isOrderCharged(st.status)) { await yaCobradoEnCaja(); return; }

    // Marcar el pedido como PAGADO. Si la base lo rechaza, no se libera la
    // mesa ni se registra la venta del mesero: ambos reportes nunca se separan.
    const payErr = await updateOrderPayment(orderId, method, isSplit ? legs : null, items, total, pkPay)
      .catch(e => { console.warn('Supabase pay:', e); return e?.message || 'error'; });
    if (payErr) {
      const again = await fetchOrderStatusNet(orderId);
      if (again.net === false) { guardarSinSenal(); return; }
      if (!(again.exists && isOrderCharged(again.status))) {
        toast(`⚠ El cobro NO se registró en el sistema (${payErr}). La mesa sigue abierta — vuelve a intentar.`, 'err');
        return;
      }
      // Ya figura pagado: si el error fue de conexión, fue ESTE cobro (solo se
      // perdió la respuesta) y se sigue; si no, lo cobró Caja.
      if (!/fetch|network|abort|load failed|timeout/i.test(String(payErr))) { await yaCobradoEnCaja(); return; }
    }

    // Liberar mesa en Supabase — esto dispara el Realtime del panel admin
    await updateMesaEstado(mesa, 'libre', { mesero_nombre: null, mesero_color: null });

    // Venta(s) personal(es) del mesero — una fila por método si fue dividido.
    const legsVenta = isSplit ? legs : [{ metodo: method, monto: total }];
    await Promise.all(legsVenta.map(leg =>
      saveVentaMesero(waiter.id, waiter.name, mesa, Number(leg.monto), leg.metodo, zona, items)
        .catch(e => console.warn('saveVentaMesero:', e?.message))
    ));

    cerrarMesaCobrada(orderId, false);
  };

  /* ── Impresoras (abre el panel de 1 o más impresoras Bluetooth) ── */
  const handleOpenPrinters = () => setShowPrinters(true);

  /* ── GoToTable from status ───── */
  const handleGoToTable = tid => { setSelectedTable(tid); setPage('menu'); };

  /* ── Cerrar Turno: liberar mesas propias + limpiar sesión + recargar página ── */
  const handleLogoutWaiter = useCallback(async () => {
    // Cobros aún sin enviar: se avisa (quedan guardados en el teléfono y se
    // envían solos aunque se cierre el turno — NO se borran al salir).
    const pendientes = loadCobrosPendientes().length;
    if (pendientes > 0 && !window.confirm(
      `Hay ${pendientes} cobro(s) guardados sin señal que aún no llegan al sistema.\n\n` +
      'Quedan guardados en ESTE teléfono y se enviarán solos al volver la conexión. ' +
      'No borres los datos del navegador ni desinstales la app.\n\n¿Cerrar el turno igual?'
    )) return;
    // Paso 1 — Liberar en Supabase todas las mesas propias del mesero
    try {
      const myTables = tables.filter(t => t.waiterId === waiter.id && t.occupied);
      await Promise.all(myTables.map(t =>
        updateMesaEstado(t.id, 'libre', { mesero_nombre: null, mesero_color: null })
          .catch(e => console.warn('[CerrarTurno] liberarMesa:', e))
      ));
    } catch(e) {
      console.warn('[CerrarTurno] error liberando mesas:', e);
    }

    // Paso 1b — Cerrar la sesión de este equipo en el servidor. Si quedan
    // cobros guardados sin señal NO se cierra: esos cobros necesitan la
    // sesión para enviarse (vence sola en unas horas).
    if (pendientes === 0) await closeDeviceSession(_supabase);

    // Paso 2 — Detener polling del SW antes de limpiar el storage
    try {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then(reg => reg.active?.postMessage({ type: 'CLEAR_WAITER' }))
          .catch(() => {});
      }
    } catch(_) {}

    // Paso 3 — Limpieza selectiva: solo claves del mesero.
    // NO usar localStorage.clear() — destruiría la sesión de cocina.html
    // si ambas páginas están abiertas en el mismo navegador/dispositivo.
    try {
      [
        'antojitos_waiter_v1',
        'antojitos_cart_v3',
        'antojitos_cart_owner',
        'antojitos_net_printer',
        waiter?.id ? `turno_start_${waiter.id}` : null,
      ].forEach(k => { if (k) try { localStorage.removeItem(k); } catch(_) {} });
      sessionStorage.clear();
      // CRÍTICO: grabar el timestamp exacto del cierre DESPUÉS de la limpieza.
      // getInitialTurnoStart() lo consume en la próxima sesión para que el nuevo
      // turno arranque desde AHORA y no desde medianoche (evita mostrar ventas antiguas).
      localStorage.setItem('antojitos_nuevo_turno_ts', new Date().toISOString());
    } catch(_) {}

    // Paso 3 — Recarga absoluta: destruye todo el estado React en memoria.
    // Al recargar sin datos en localStorage (salvo el marcador de nuevo turno),
    // la app renderiza <Login> directamente → turno completamente limpio.
    window.location.replace(window.location.href);
  }, [waiter, tables]);

  if(splash) return <Splash onDone={()=>setSplash(false)}/>;
  if(!waiter) return <Login onLogin={w=>{
    setWaiter(w);
    persistWaiter(w);
    // Bitácora — registra el inicio de turno (best-effort, no bloquea el login).
    // Con sesión de dispositivo el servidor ya lo registró al validar el PIN.
    if (!_deviceSessionMode) logMeseroSesionInicio(w).catch(()=>{});
    // Inicializar turno para este mesero (consume marcador 'nuevo_turno' si existe)
    const ts = computeTurnoStart(w.id);
    setTurnoStart(ts);
    setVentasTurno([]);
    // Comunicar al SW quién es el mesero activo para que pueda hacer polling en segundo plano
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready.then(reg => {
        reg.active?.postMessage({
          type:        'SET_WAITER',
          waiterId:    w.id,
          waiterName:  w.name,
          supabaseUrl: SUPABASE_URL,
          supabaseKey: SUPABASE_KEY,
          ackedOrderIds: ackedReadyOrderIds(), // ya aceptados → no volver a notificar
        });
        // Token de la sesión del equipo: con el modo estricto, la clave
        // pública sola ya no puede leer pedidos.
        currentAccessToken(_supabase).then(t => reg.active?.postMessage({ type: 'SET_TOKEN', accessToken: t })).catch(() => {});
      }).catch(() => {});
    }
  }}/>;

  return (
    <div style={{height:'100%',display:'flex',flexDirection:'column',position:'relative',zIndex:1}}>
      <Toasts list={toasts} remove={removeToast}/>

      {/* COBROS GUARDADOS SIN SEÑAL — visibles hasta que lleguen al sistema */}
      {cobrosPend.length > 0 && (
        <div role="status" aria-live="polite" style={{
          margin:'6px 10px 0', padding:'8px 10px', borderRadius:10, fontSize:12,
          background: cobrosPend.some(c => c.status === 'error') ? 'rgba(220,38,38,.12)' : 'rgba(217,119,6,.12)',
          border: `1px solid ${cobrosPend.some(c => c.status === 'error') ? 'rgba(220,38,38,.45)' : 'rgba(217,119,6,.45)'}`,
          color: 'var(--text, inherit)',
        }}>
          <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
            <strong style={{flex:'1 1 auto'}}>
              📶 {cobrosPend.length} cobro{cobrosPend.length !== 1 ? 's' : ''} guardado{cobrosPend.length !== 1 ? 's' : ''} en el teléfono
              {' '}({fmt(cobrosPend.reduce((s, c) => s + (Number(c.total) || 0), 0))})
              {syncingCobros ? ' · enviando…' : ' · se enviarán solos al volver la señal'}
            </strong>
            <button type="button" disabled={syncingCobros} onClick={() => syncCobros(true)}
              style={{padding:'5px 10px',borderRadius:8,border:'none',fontWeight:700,fontSize:11,cursor:syncingCobros?'not-allowed':'pointer',background:'#d9810f',color:'#fff',opacity:syncingCobros?.6:1}}>
              Reintentar ahora
            </button>
          </div>
          {cobrosPend.filter(c => c.status === 'error').map(c => (
            <div key={c.id} style={{display:'flex',alignItems:'center',gap:8,marginTop:6,flexWrap:'wrap'}}>
              <span style={{flex:'1 1 auto',color:'#DC2626'}}>
                ⚠ Mesa {c.mesa} · {fmt(c.total)} · {c.waiterName}: {c.lastError || 'no se pudo registrar'} — avisa a Caja
              </span>
              <button type="button" onClick={() => descartarCobro(c.id)}
                style={{padding:'4px 8px',borderRadius:8,border:'1px solid rgba(220,38,38,.5)',background:'transparent',color:'#DC2626',fontSize:11,cursor:'pointer'}}>
                Descartar
              </button>
            </div>
          ))}
        </div>
      )}

      {/* KITCHEN READY ALERT */}
      {kitchenAlerts.length > 0 && (
        <KitchenReadyAlert
          alert={kitchenAlerts[0]}
          onDismiss={() => {
            // Guardar en el dispositivo que este aviso ya se aceptó: no reaparece
            // al salir y volver a entrar al perfil.
            const cur = kitchenAlerts[0];
            if (cur?.orderId) markReadyAcked(cur.ackKey || `${cur.orderId}:0`);
            // Avisar al SW que la alerta fue vista: no repetir la notificación nativa
            const ordId = kitchenAlerts[0]?.orderId;
            if (ordId && 'serviceWorker' in navigator) {
              navigator.serviceWorker.ready
                .then(reg => reg.active?.postMessage({ type: 'ORDER_ACK', orderId: ordId }))
                .catch(() => {});
            }
            setKitchenAlerts(p => p.slice(1));
          }}
        />
      )}

      {/* SUCCESS */}
      {showSuccess && <SuccessFlash msg={showSuccess} onDone={()=>setShowSuccess(null)}/>}

      {/* ACCESS DENIED */}
      {accessDenied && (
        <AccessDeniedModal
          mesa={accessDenied.mesa}
          owner={accessDenied.owner}
          onClose={()=>setAccessDenied(null)}
        />
      )}

      {/* ESCANEAR PEDIDO (QR de la carta digital del cliente) */}
      {showScan && selectedTable && (
        <ScanOrderModal
          mesa={selectedTable}
          table={currentTable}
          waiter={waiter}
          catalog={combineMenu(invMap, customItems)}
          onConfirm={handleAddScanned}
          onClose={() => setShowScan(false)}
        />
      )}

      {/* PAYMENT MODAL */}
      {showPayment && currentTable && (
        <PaymentModal
          mesa={selectedTable}
          items={currentTable.items}
          waiter={waiter}
          zone={ZONES.find(z=>z.tables.includes(selectedTable))?.name || 'General'}
          packaging={pkAvail && curPk ? curPk : null}
          onConfirm={handlePayment}
          onClose={()=>setShowPayment(false)}
        />
      )}

      {/* UNIR MESAS */}
      {showJoin && selectedTable && waiter && (
        <JoinTablesModal
          principal={selectedTable}
          tables={tables}
          waiter={waiter}
          onJoin={handleJoinTables}
          onSeparate={handleSeparateTable}
          onClose={() => setShowJoin(false)}
        />
      )}

      {/* TICKET MODAL */}
      {showTicket && currentTable && (
        <TicketModal
          mesa={mesaLabelOf(selectedTable)}
          items={currentTable.items}
          waiter={waiter}
          zone={zone}
          btConnected={PrinterRegistry.getDefault().connected}
          netActive={netPrint}
          packaging={pkAvail && curPk ? curPk : null}
          cols={PrinterRegistry.getDefault().cols}
          onPrint={handlePrintTicket}
          onClose={()=>setShowTicket(false)}
        />
      )}

      {/* IMPRESORAS */}
      {showPrinters && (
        <PrintersModal
          categories={printerCats}
          onClose={() => setShowPrinters(false)}
        />
      )}

      {/* CART SHEET */}
      {showCart && currentTable && (
        <CartSheet
          mesa={selectedTable}
          items={currentTable.items}
          rounds={currentTable.rounds || []}
          waiter={waiter}
          zone={zone}
          btConnected={PrinterRegistry.anyConnected()}
          existingOrderId={currentTable.supabaseOrderId}
          onClose={()=>setShowCart(false)}
          onQty={handleQty}
          onNote={handleNote}
          onSendKitchen={handleSendKitchen}
          onPrintTicket={()=>{ setShowCart(false); setShowTicket(true); }}
          onCloseTable={handleCloseTable}
          cajaAbierta={cajaAbierta}
          packaging={pkAvail && curPk ? curPk : null}
          onPackaging={handlePackaging}
        />
      )}

      {/* ── TOPBAR ── */}
      {/* Rediseño v21: marca + (mesa · hora) a la izquierda; acciones como
          botones de ícono de 40 px a la derecha — antes eran 7 chips con
          texto que se desbordaban en un teléfono de 390 px. Mismos
          manejadores que antes (notificaciones, impresoras, tema, perfil). */}
      <div className="topbar">
        <div className="tb-brand">
          <img className="tb-logo" src="img/logo/la-previa.png" alt=""/>
          <div className="tb-titles">
            <div className="tb-name" title={bizName(bizInfo)}>{bizName(bizInfo)}</div>
            <div className="tb-sub">
              {selectedTable ? `Mesa ${selectedTable} · ` : ''}<Clock/>
            </div>
          </div>
        </div>
        <div className="tb-right">
          {/* Notificaciones — el punto indica si las alertas en segundo plano están activas */}
          {'Notification' in window && (
            <button
              type="button"
              className="tb-icon-btn"
              onClick={handleNotifRequest}
              title={notifStatus==='granted'?'Notificaciones activas':notifStatus==='denied'?'Notificaciones bloqueadas — toca para ver cómo activarlas':'Toca para activar alertas en segundo plano'}
              aria-label={notifStatus==='granted'?'Notificaciones activas':notifStatus==='denied'?'Notificaciones bloqueadas':'Activar notificaciones'}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
                <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
                {notifStatus==='denied' && <line x1="2" y1="2" x2="22" y2="22"/>}
              </svg>
              {notifStatus==='granted' && <span className="tb-dot on"/>}
              {notifStatus==='denied' && <span className="tb-dot off"/>}
            </button>
          )}

          {/* Impresoras Bluetooth — el punto verde indica una impresora conectada */}
          {(() => {
            const list = PrinterRegistry.list();
            const n = list.filter(p => p.connected).length;
            const lbl = list.length > 1 ? `Impresoras Bluetooth: ${n} de ${list.length} conectadas` : (n ? 'Impresora Bluetooth conectada' : 'Impresoras Bluetooth');
            return (
              <button type="button" className="tb-icon-btn" onClick={handleOpenPrinters} title={lbl} aria-label={lbl}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5"/></svg>
                {PrinterRegistry.anyConnected() && <span className="tb-dot on"/>}
              </button>
            );
          })()}

          {/* Modo oscuro */}
          <button
            type="button"
            className="tb-icon-btn"
            onClick={toggleDark}
            title={darkMode ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
            aria-label={darkMode ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
          >{darkMode ? <Sun size={19} strokeWidth={1.8}/> : <Moon size={19} strokeWidth={1.8}/>}</button>

          {/* Ajustes (impresoras) */}
          <button
            type="button"
            className="tb-icon-btn"
            onClick={handleOpenPrinters}
            title="Ajustes"
            aria-label="Ajustes"
          ><Settings size={19} strokeWidth={1.8}/></button>

          {/* Perfil — tocar para cambiar de mesero (igual que antes) */}
          <button
            type="button"
            className="waiter-chip"
            onClick={()=>{
              setWaiter(null); persistWaiter(null);
              try { navigator.serviceWorker?.ready.then(reg => reg.active?.postMessage({ type: 'CLEAR_WAITER' })).catch(()=>{}); } catch(_) {}
              if (loadCobrosPendientes().length === 0) closeDeviceSession(_supabase);
            }}
            title={`${waiter.name} · cambiar de perfil`}
            aria-label={`${waiter.name} · cambiar de perfil`}
          >
            <div className="waiter-chip-avatar" style={{background:waiter.bg,color:waiter.color}}>{waiter.initial}</div>
            <div className="waiter-chip-name">{waiter.name}</div>
          </button>
        </div>
      </div>

      {/* ── NAV TABS ── */}
      <div className="nav-tabs">
        {[
          {id:'mesas',label:'Mesas',icon:<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>,badge:occupiedCount||null},
          {id:'menu',label:'Menú',icon:<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h4"/></svg>,badge:null},
          {id:'status',label:'Estado',icon:<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>,badge:tables.filter(t=>t.waiterId===waiter.id&&t.occupied).length||null},
          {id:'turno',label:'Turno',icon:<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><path d="M6 7h4M6 11h8M6 15h2"/></svg>,badge:null},
        ].map(t=>(
          <div key={t.id} className={`nav-tab ${page===t.id?'active':''}`} onClick={()=>setPage(t.id)}>
            {t.badge!=null && t.badge>0 && <div className="tab-badge">{t.badge}</div>}
            {t.icon}
            {t.label}
          </div>
        ))}
      </div>

      {/* ── SCREENS ── */}
      <div className="screen-wrap">
        {page==='mesas' && (
          <MesasScreen
            tables={tables} waiter={waiter}
            onSelectTable={handleSelectTable}
            selectedTable={selectedTable}
            orderStatuses={orderStatuses}
          />
        )}
        {page==='menu' && (
          <MenuScreen
            selectedTable={selectedTable}
            tables={tables}
            waiter={waiter}
            onAddItem={handleAddItem}
            invMap={invMap}
            customItems={customItems}
            onScanOrder={() => setShowScan(true)}
            onJoinTables={() => setShowJoin(true)}
          />
        )}
        {page==='status' && (
          <StatusScreen
            tables={tables} waiter={waiter}
            ventasTurno={ventasTurno}
            onGoToTable={handleGoToTable}
          />
        )}
        {page==='turno' && (
          <TurnoScreen
            waiter={waiter}
            ventasTurno={ventasTurno}
            setVentasTurno={setVentasTurno}
            turnoStart={turnoStart}
            setTurnoStart={setTurnoStart}
            onLogout={handleLogoutWaiter}
          />
        )}
      </div>

      {/* ── CART FAB ── */}
      {selectedTable && (cartCount > 0 || (currentTable?.occupied && currentTable?.waiterId === waiter?.id)) && (
        <div className="cart-fab" onClick={()=>setShowCart(true)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/>
            <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>
          </svg>
          <div className="fab-badge">{cartCount}</div>
        </div>
      )}

      {/* ── FOOTER ── */}
      <div className="app-footer">
        <span className="footer-brand" style={{display:'flex',alignItems:'center',gap:5}}>
          <img src="img/logo/la-previa.png" alt="" style={{width:16,height:16,objectFit:'contain',borderRadius:'50%'}}/>
          {bizName(bizInfo)}
        </span>
        {' · '}{[bizAddress(bizInfo), 'App Mesero Pro', `${TABLE_LAYOUT.length} Mesas`].filter(Boolean).join(' · ')}
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <ErrorBoundary label="Error en la App del Mesero">
    <App/>
  </ErrorBoundary>
);

/* ── PWA manifest inline (antes en un <script> HTML separado, después del
   cierre del bloque babel — se fusiona aquí porque ahora todo vive en un
   solo módulo, sin cambiar ninguna línea de la lógica) ── */
const manifest = {
  name:"Antojitos al Paso — Mesero v20",
  short_name:"Antojitos Mesero",
  description:"Módulo Mesero v20 Pro · 30 Mesas · Catacaos",
  start_url:"./",display:"standalone",
  background_color:"#080809",theme_color:"#060809",
  orientation:"portrait",
  icons:[
    {src:"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='22' fill='%23080809'/%3E%3Ctext y='.9em' font-size='80'%3E%F0%9F%8D%97%3C/text%3E%3C/svg%3E",sizes:"192x192",type:"image/svg+xml"},
    {src:"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='22' fill='%23080809'/%3E%3Ctext y='.9em' font-size='80'%3E%F0%9F%8D%97%3C/text%3E%3C/svg%3E",sizes:"512x512",type:"image/svg+xml"},
  ]
};
const blob=new Blob([JSON.stringify(manifest)],{type:'application/json'});
const link=document.createElement('link');
link.rel='manifest';link.href=URL.createObjectURL(blob);
document.head.appendChild(link);

// Service Worker v23 — cache offline + notificaciones nativas + polling REST en segundo plano
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw-mesero.js', { scope: '/mesero.html' })
    .then(async reg => {
      console.log('[SW] Registrado · scope:', reg.scope);
      // PeriodicBackgroundSync — despierta el SW cada 15 min aunque la pestaña esté cerrada
      // Requiere PWA instalada y permiso de Background Sync (Chrome/Android)
      if ('periodicSync' in reg) {
        try {
          await reg.periodicSync.register('antojitos-kitchen-poll', { minInterval: 15 * 60 * 1000 });
          console.log('[SW] PeriodicBackgroundSync registrado');
        } catch(e) {
          console.info('[SW] PeriodicSync no disponible:', e.message);
        }
      }
    })
    .catch(err => { console.warn('[SW] Error de registro:', err.message); });
}
