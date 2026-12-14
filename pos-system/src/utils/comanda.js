/* ══════════════════════════════════════════════════════════════════
   COMANDA DE COCINA desde el PANEL ADMIN (Para Llevar / Delivery / Recojo)
   ──────────────────────────────────────────────────────────────────
   Misma cadena que la app del mesero, en este orden:
     1) RED (Wi-Fi/LAN): se encola el pedido REAL ya guardado
        (encolar_impresion) y el agente del local (print-agent.js) arma e
        imprime el ticket en la tiketera de cocina/barra según categoría.
        El servidor no duplica una comanda ya encolada.
     2) BLUETOOTH ESC/POS, si hay impresora conectada en este equipo.
     3) VENTANA DE IMPRESIÓN del navegador (respaldo de siempre).
   La pantalla de cocina recibe el pedido SIEMPRE (por Supabase), se
   imprima o no: el ticket es un canal adicional, nunca el único.
══════════════════════════════════════════════════════════════════ */
import { DB } from '../services/supabase'
import { isPrinterConnected, printRaw, getPaperCols } from '../services/btPrinter'
import { escHtml } from './print'
import { clampPackagingCount } from './packaging'
import { buildComandaText, normItems, nowHM, comandaDataFromOrder } from './comandaText'

export { buildComandaText, comandaDataFromOrder }

const RPC_TIMEOUT_MS = 4000      // sin respuesta de la nube → se imprime local
const NET_CACHE_MS   = 20000     // no preguntar el estado de la red en cada clic
const LATE_CHECK_MS  = 15000     // si a los 15 s no salió por red, se avisa

// ── Utilidades ──────────────────────────────────────────────────────────────
function withTimeout(promise, ms) {
  let t
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error('TIMEOUT')), ms) }),
  ]).finally(() => clearTimeout(t))
}

// ── Ticket HTML (ventana de impresión del navegador) ────────────────────────
function printComandaWindow(data, quiet = false) {
  const items = normItems(data?.items)
  const pkc   = clampPackagingCount(data?.packagingCount)
  const rows  = items.map(it => `
    <div class="b" style="font-size:16px;margin-top:4px">${it.qty} UNI. ${escHtml(it.name.toUpperCase())}</div>
    ${it.note ? `<div class="b" style="padding-left:10px">* NOTA: ${escHtml(it.note.toUpperCase())}</div>` : ''}`).join('')

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Comanda</title>
  <style>
    @page { size: auto; margin: 2mm 1mm; }
    * { margin:0; padding:0; box-sizing:border-box; }
    body { font-family:'Courier New',monospace; font-size:14px; font-weight:600; width:100%; max-width:80mm; color:#000; word-break:break-word; overflow-wrap:anywhere; }
    .c { text-align:center; } .b { font-weight:bold; }
    .sep { border-top:1px dashed #000; margin:5px 0; }
    .sep2 { border-top:2px solid #000; margin:5px 0; }
  </style></head><body>
    <div class="sep2"></div>
    <div class="c b">${data?.reprint ? '** REIMPRESIÓN COMANDA **' : '** NUEVA COMANDA **'}</div>
    <div class="c b" style="font-size:18px;background:#000;color:#fff;padding:2px;margin:3px 0">${escHtml(String(data?.zone || 'Para Llevar').toUpperCase())}</div>
    <div class="sep2"></div>
    ${Number(data?.mesa) > 0 ? `<div class="b" style="font-size:16px">MESA ${Math.floor(Number(data.mesa))}</div>` : ''}
    ${data?.customerName ? `<div>CLIENTE: <b>${escHtml(String(data.customerName).toUpperCase())}</b></div>` : ''}
    ${String(data?.zone || '') === 'Delivery' && data?.phone ? `<div>TEL: ${escHtml(String(data.phone))}</div>` : ''}
    ${String(data?.zone || '') === 'Delivery' && data?.address ? `<div>DIR: <b>${escHtml(String(data.address).toUpperCase())}</b></div>` : ''}
    ${data?.pickupTime ? `<div>RECOJO: ${escHtml(String(data.pickupTime))}</div>` : ''}
    <div style="display:flex;justify-content:space-between"><span>ORIGEN: ${escHtml(data?.waiterName ? String(data.waiterName).toUpperCase() : 'CAJA')}</span><span>${nowHM()}</span></div>
    <div class="sep"></div>
    ${rows || '<div>(SIN PRODUCTOS)</div>'}
    <div class="sep"></div>
    ${pkc > 0 ? `<div class="c b">*** ${pkc} ENVASE${pkc !== 1 ? 'S' : ''} ***</div>` : ''}
    <div>TOTAL ITEMS: ${items.reduce((a, i) => a + i.qty, 0)}</div>
    <div class="sep2"></div><br/><br/>
  </body></html>`

  const win = window.open('', '_blank', 'width=340,height=520,toolbar=0,scrollbars=0')
  if (!win) {
    if (!quiet) alert('Habilita las ventanas emergentes para imprimir la comanda')
    return false
  }
  win.document.write(html)
  win.document.close()
  win.focus()
  win.onload = () => { win.print(); setTimeout(() => win.close(), 800) }
  return true
}

// ── Impresión local: Bluetooth → navegador ──────────────────────────────────
// Devuelve 'bluetooth' | 'navegador' | 'bloqueado'
export async function printComandaLocal(data) {
  if (isPrinterConnected()) {
    try {
      await printRaw(buildComandaText(data, getPaperCols()))
      return 'bluetooth'
    } catch (err) {
      console.warn('[Comanda] Bluetooth falló — usando ventana de impresión:', err?.message)
    }
  }
  return printComandaWindow(data, true) ? 'navegador' : 'bloqueado'
}

// ── Impresión por red (con caché corta del estado) ──────────────────────────
let _netCache = { at: 0, active: false }
async function netPrintActive() {
  if (Date.now() - _netCache.at < NET_CACHE_MS) return _netCache.active
  let active = false
  try { active = await withTimeout(DB.impresionRedActiva(), RPC_TIMEOUT_MS) } catch { active = false }
  _netCache = { at: Date.now(), active }
  return active
}

/* Punto de entrada. data = { orderId, zone, customerName, pickupTime, items,
   packagingCount }. opts.onLate(estado) se llama si se encoló por red pero a
   los 15 s aún no salió (NO se reimprime solo: evita tickets duplicados).
   opts.forceLocal = true → reimpresión solo en este equipo.
   opts.reprint = true → reimpresión: si el servidor dice que esa comanda YA
   estaba en cola/impresa (devuelve 0, deduplica), se imprime en este equipo.
   Devuelve 'red' | 'bluetooth' | 'navegador' | 'bloqueado'. Nunca lanza. */
export async function sendComandaToKitchen(data, opts = {}) {
  const { onLate, forceLocal = false, reprint = false } = opts
  const orderId = data?.orderId
  if (!forceLocal && orderId && navigator.onLine !== false && await netPrintActive()) {
    try {
      const n = await withTimeout(DB.encolarImpresion(orderId, 'comanda', 1), RPC_TIMEOUT_MS)
      if (n === 0 && reprint) return await printComandaLocal(data)
      if (typeof onLate === 'function') {
        setTimeout(async () => {
          try {
            const st = await withTimeout(DB.estadoImpresion(orderId, 'comanda', 1), RPC_TIMEOUT_MS)
            if (st === 'pendiente' || st === 'error') onLate(st)
          } catch { /* sin datos: no se molesta */ }
        }, LATE_CHECK_MS)
      }
      return 'red'
    } catch (err) {
      // ORDER_NOT_FOUND (pedido aún sin sincronizar), RED_INACTIVA, timeout…
      console.warn('[Comanda] No se pudo encolar por red — impresión local:', err?.message)
      _netCache = { at: 0, active: false }
    }
  }
  try { return await printComandaLocal(data) } catch { return 'bloqueado' }
}

export const COMANDA_VIA_LABEL = {
  red:       'comanda enviada a la tiketera de cocina',
  bluetooth: 'comanda impresa por Bluetooth',
  navegador: 'comanda enviada a la ventana de impresión',
  bloqueado: 'no se pudo imprimir la comanda (habilita ventanas emergentes)',
}
