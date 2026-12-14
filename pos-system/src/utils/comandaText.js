/* Parte PURA de la comanda (sin red ni navegador): limpieza de texto,
   ticket ESC/POS y conversión de un pedido guardado a datos de comanda.
   Separada de comanda.js para poder probarla en Node (tests/*.unit.spec.js). */
import { toAscii } from '../services/btPrinter.js'
import { clampPackagingCount } from './packaging.js'

const BOLD_ON  = '\x1b\x45\x01'
const BOLD_OFF = '\x1b\x45\x00'

// Texto de datos → ASCII imprimible en UNA línea. Quita TODO carácter de
// control (ESC, GS, saltos…): un nombre de plato o de cliente nunca puede
// colar comandos en la impresora (corte, cajón, etc.).
export function clean(s) {
  return toAscii(s).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim()
}

export function wrapWords(str, width) {
  const w = Math.max(1, width)
  const out = []
  let cur = ''
  for (let word of String(str).split(' ').filter(Boolean)) {
    while (word.length > w) {
      if (cur) { out.push(cur); cur = '' }
      out.push(word.slice(0, w)); word = word.slice(w)
    }
    if (!word) continue
    if (!cur) cur = word
    else if (cur.length + 1 + word.length <= w) cur += ' ' + word
    else { out.push(cur); cur = word }
  }
  if (cur) out.push(cur)
  return out.length ? out : ['']
}

const center = (s, W) => wrapWords(s, W).map(l => ' '.repeat(Math.max(0, Math.floor((W - l.length) / 2))) + l).join('\n')
const lr = (l, r, W) => {
  const right = r.slice(0, Math.max(0, W - 2))
  const left  = l.slice(0, Math.max(0, W - right.length - 1))
  return left + ' '.repeat(Math.max(1, W - left.length - right.length)) + right
}

export function nowHM() {
  return new Date().toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false })
}

// Ítems válidos: nombre + cantidad entera 1–999 (lo demás se descarta)
export function normItems(items) {
  return (Array.isArray(items) ? items : [])
    .filter(i => i && typeof i === 'object')
    .map(i => ({
      name: String(i.name ?? '?'),
      qty:  Math.min(999, Math.max(1, Math.floor(Number(i.qty) || 1))),
      note: i.note ? String(i.note) : '',
    }))
}

// ── Ticket ESC/POS (Bluetooth) ──────────────────────────────────────────────
// data: { zone, customerName, phone, address, pickupTime, mesa, waiterName, items, packagingCount, reprint }
// Teléfono y dirección solo se imprimen en Delivery (los necesita quien empaca/despacha).
export function buildComandaText(data, cols = 32) {
  const W     = Math.max(32, Math.min(64, Number(cols) || 32))
  const line  = '='.repeat(W)
  const dash  = '-'.repeat(W)
  const items = normItems(data?.items)
  const zone  = clean(data?.zone || 'Para Llevar').toUpperCase()

  let s = line + '\n'
  s += BOLD_ON + center(data?.reprint ? '** REIMPRESION COMANDA **' : '** NUEVA COMANDA **', W) + BOLD_OFF + '\n'
  s += BOLD_ON + center(`>>> ${zone} <<<`, W) + BOLD_OFF + '\n'
  s += line + '\n'
  const isDelivery = String(data?.zone || '') === 'Delivery'
  if (Number(data?.mesa) > 0) s += BOLD_ON + `MESA ${Math.floor(Number(data.mesa))}` + BOLD_OFF + '\n'
  if (data?.customerName) s += wrapWords(`CLIENTE: ${clean(data.customerName).toUpperCase()}`, W).join('\n') + '\n'
  if (isDelivery && data?.phone)   s += wrapWords(`TEL: ${clean(data.phone)}`, W).join('\n') + '\n'
  if (isDelivery && data?.address) s += wrapWords(`DIR: ${clean(data.address).toUpperCase()}`, W).slice(0, 4).join('\n') + '\n'
  if (data?.pickupTime)   s += wrapWords(`RECOJO: ${clean(data.pickupTime)}`, W).join('\n') + '\n'
  s += lr(`ORIGEN: ${data?.waiterName ? clean(data.waiterName).toUpperCase().slice(0, 14) : 'CAJA'}`, nowHM(), W) + '\n'
  s += dash + '\n'

  if (!items.length) s += '  (SIN PRODUCTOS)\n'
  items.forEach((it, idx) => {
    const pre = `${it.qty} UNI. `
    const lines = wrapWords(clean(it.name).toUpperCase() || '?', W - pre.length)
    s += BOLD_ON + lines.map((l, k) => (k ? ' '.repeat(pre.length) : pre) + l).join('\n') + BOLD_OFF + '\n'
    if (it.note) s += BOLD_ON + wrapWords(`* NOTA: ${clean(it.note).toUpperCase()}`, W - 2).slice(0, 6).map(l => '  ' + l).join('\n') + BOLD_OFF + '\n'
    if (idx < items.length - 1) s += '\n'
  })

  s += dash + '\n'
  const pkc = clampPackagingCount(data?.packagingCount)
  if (pkc > 0) s += BOLD_ON + center(`*** ${pkc} ENVASE${pkc !== 1 ? 'S' : ''} ***`, W) + BOLD_OFF + '\n'
  s += `TOTAL ITEMS: ${items.reduce((a, i) => a + i.qty, 0)}\n`
  s += line + '\n'
  return s
}

// Pedido guardado (fila de `orders`) → datos de comanda. Imprime el pedido
// COMPLETO (todas las rondas), marcado como reimpresión.
export function comandaDataFromOrder(order) {
  let info = {}
  try { info = JSON.parse(order?.notes || '{}') || {} } catch { info = {} }
  if (typeof info !== 'object') info = {}
  const items = (Array.isArray(order?.items) ? order.items : [])
    .filter(i => i && typeof i === 'object' && Number(i.qty ?? i.quantity ?? 1) > 0)
    .map(i => ({ name: i.name, qty: i.qty ?? i.quantity ?? 1, note: i.note || '' }))
  return {
    orderId:        order?.id || null,
    zone:           order?.zone || (Number(order?.table_number) > 0 ? 'Salon' : 'Para Llevar'),
    mesa:           Number(order?.table_number) > 0 ? Number(order.table_number) : null,
    waiterName:     order?.waiter_name || null,
    customerName:   typeof info.customerName === 'string' ? info.customerName : null,
    phone:          typeof info.phone === 'string' ? info.phone : null,
    address:        typeof info.address === 'string' ? info.address : null,
    pickupTime:     typeof info.pickupTime === 'string' ? info.pickupTime : null,
    items,
    packagingCount: order?.packaging_count || 0,
    reprint:        true,
  }
}

