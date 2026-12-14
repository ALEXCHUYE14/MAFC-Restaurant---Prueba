import { useState } from 'react'
import Badge from '@/components/Badge'
import { formatPEN } from '@/utils/currency'
import { formatTime, minutesElapsed } from '@/utils/dates'
import { STATUS_LABELS, STATUS_NEXT, useOrders } from './OrdersContext'
import { useAuth } from '@/features/auth/AuthContext'
import { DB } from '@/services/supabase'
import { isSoloTiquetera } from '@/services/businessConfig'
import { sendComandaToKitchen, comandaDataFromOrder, COMANDA_VIA_LABEL } from '@/utils/comanda'
import ComprobanteControl from '@/features/invoicing/ComprobanteControl'
import {
  ClipboardList, User, Phone, MapPin, Clock, ChefHat, CheckCircle2,
  UtensilsCrossed, CreditCard, AlertTriangle, NotebookPen, Check,
  Banknote, Smartphone, Ban, Loader2, ArrowLeftRight, Printer,
} from 'lucide-react'

function DeliveryNotesBlock({ notes }) {
  let info = null
  try { info = JSON.parse(notes) } catch (_) {}

  if (!info || typeof info !== 'object' || !('customerName' in info)) {
    return (
      <div style={{
        background: 'rgba(183,121,31,.06)', border: '1px solid rgba(183,121,31,.15)',
        borderRadius: 'var(--r3)', padding: '7px 10px',
        fontSize: 11, color: 'var(--mist)', display: 'flex', alignItems: 'center', gap: 5,
      }}>
        <ClipboardList size={12} style={{flexShrink:0}}/> {notes}
      </div>
    )
  }

  return (
    <div style={{
      background: 'rgba(154,111,31,.06)', border: '1px solid rgba(154,111,31,.2)',
      borderRadius: 'var(--r3)', padding: '9px 12px',
      fontSize: 11, display: 'flex', flexDirection: 'column', gap: 5,
    }}>
      {info.customerName && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
          <span style={{ color: 'var(--fog)', minWidth: 132, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}><User size={11}/> Nombre del cliente:</span>
          <strong style={{ color: 'var(--snow)' }}>{info.customerName}</strong>
        </div>
      )}
      {info.phone && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
          <span style={{ color: 'var(--fog)', minWidth: 132, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}><Phone size={11}/> Teléfono:</span>
          <strong style={{ color: 'var(--snow)' }}>{info.phone}</strong>
        </div>
      )}
      {info.address && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
          <span style={{ color: 'var(--fog)', minWidth: 132, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}><MapPin size={11}/> Dirección:</span>
          <strong style={{ color: 'var(--snow)' }}>{info.address}</strong>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
        <span style={{ color: 'var(--fog)', minWidth: 132, flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}><Clock size={11}/> Hora de recogida:</span>
        <strong style={{ color: info.pickupTime ? 'var(--snow)' : 'var(--fog)' }}>
          {info.pickupTime || 'No especificada'}
        </strong>
      </div>
    </div>
  )
}

const STATUS_ACTIONS = {
  pending:     { icon: ChefHat,         text: 'Iniciar preparación', next: 'in_progress' },
  in_progress: { icon: CheckCircle2,    text: 'Listo para servir',   next: 'ready'       },
  ready:       { icon: UtensilsCrossed, text: 'Marcado como servido', next: 'served'     },
  served:      { icon: CreditCard,      text: 'Procesar pago',       next: 'paid'        },
}

const DIRECT_TO_CASHIER_ZONES = ['Para Llevar', 'Delivery', 'Recojo en Local']

const PM_ICONS  = { efectivo: Banknote, yape: Smartphone, tarjeta: CreditCard, plin: Smartphone }
const PM_LABELS = { efectivo: 'Efectivo', yape: 'Yape', tarjeta: 'Tarjeta', plin: 'Plin' }

export default function OrderCard({ order, onUpdate, compact, role }) {
  const [pmPaying, setPmPaying] = useState('')  // '' = inactivo; PM = procesando
  const [updError, setUpdError] = useState('')  // rechazo del servidor (cobro/estado)

  // Normaliza nombres de campo: soporta snake_case (Supabase) y camelCase (legado)
  const tableNumber = order.table_number  ?? order.tableNumber  ?? 0
  const waiterName  = order.waiter_name   ?? order.waiterName   ?? '–'
  const waiterColor = order.waiter_color  ?? order.waiterColor  ?? '#9A6F1F'
  const waiterAvatar = order.waiter_avatar ?? order.waiterAvatar ?? '🧑'
  const createdAt   = order.created_at    ?? order.createdAt
  const payMethod   = order.payment_method ?? order.paymentMethod ?? ''

  const elapsed  = minutesElapsed(createdAt)
  const isUrgent = elapsed > 20 && order.status !== 'paid' && order.status !== 'anulado' && !order.status?.startsWith('Pagado')
  const action   = STATUS_ACTIONS[order.status]
  const isPaid   = order.status === 'paid' || order.status?.startsWith('Pagado')

  return (
    <div
      className="anim-fade-up"
      style={{
        background: 'var(--ink2)',
        border: `1px solid ${isUrgent ? 'rgba(192,57,43,.4)' : 'var(--line)'}`,
        borderRadius: 'var(--r)', padding: compact ? '12px 14px' : '16px',
        display: 'flex', flexDirection: 'column', gap: 10,
        transition: 'border-color .2s',
        boxShadow: isUrgent ? '0 0 16px rgba(192,57,43,.1)' : 'none',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{
            background: 'var(--ink3)', border: '1px solid var(--line2)',
            borderRadius: 'var(--r3)', padding: '3px 9px',
            fontFamily: 'var(--mono)', fontSize: 11, fontWeight: 700, color: 'var(--amber)',
          }}>
            {tableNumber > 0 ? `Mesa ${tableNumber}` : (order.zone || 'Externo')}
          </span>
          <Badge status={order.status} pulse={order.status === 'pending' || order.status === 'in_progress'} />
          {Number(order.packaging_count) > 0 && (
            <span title="Envases descartables para llevar" style={{
              fontSize: 10, fontWeight: 800, color: '#5B7A99', border: '1px solid #5B7A99',
              borderRadius: 20, padding: '2px 7px', whiteSpace: 'nowrap',
            }}>🥡 {Math.floor(Number(order.packaging_count))} · {formatPEN(Number(order.packaging_total) || 0)}</span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {isUrgent && (
            <span className="anim-blink" style={{ fontSize: 11, color: 'var(--crimson)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <AlertTriangle size={11}/> {elapsed}m
            </span>
          )}
          <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--fog)' }}>
            {formatTime(createdAt)}
          </span>
        </div>
      </div>

      {/* Waiter */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{
          width: 22, height: 22, borderRadius: '50%',
          background: waiterColor + '22',
          color: waiterColor,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 12,
        }}>
          {waiterAvatar}
        </span>
        <span style={{ fontSize: 11, color: 'var(--mist)' }}>
          {waiterName}
        </span>
        {payMethod && (
          <span style={{
            marginLeft: 4, fontSize: 10, color: 'var(--fog)',
            background: 'var(--ink3)', border: '1px solid var(--line2)',
            borderRadius: 'var(--r3)', padding: '1px 6px',
            display: 'inline-flex', alignItems: 'center', gap: 3,
          }}>
            {PM_ICONS[payMethod] && (() => { const PmIcon = PM_ICONS[payMethod]; return <PmIcon size={10}/>; })()}
            {PM_LABELS[payMethod] || payMethod}
          </span>
        )}
        <span style={{ fontSize: 10, color: 'var(--fog)', marginLeft: 'auto' }}>
          #{order.id?.substring(0, 6).toUpperCase()}
        </span>
      </div>

      {/* Items */}
      <div style={{
        background: 'var(--ink3)', borderRadius: 'var(--r2)',
        padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6,
      }}>
        {(order.items || []).map((item, i) => {
          // Normaliza qty: soporta 'qty' (nuevo) y 'quantity' (legado)
          const qty = item.qty ?? item.quantity ?? 1
          return (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <span style={{
                background: 'var(--brand-ink)', color: 'var(--on-brand)', borderRadius: 4,
                fontSize: 10, fontWeight: 800, padding: '1px 5px', flexShrink: 0, marginTop: 1,
              }}>
                {qty}×
              </span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12, color: 'var(--snow)', fontWeight: 600 }}>{item.name}</div>
                {item.notes && (
                  <div style={{ fontSize: 10, color: 'var(--mist)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <NotebookPen size={10}/> {item.notes}
                  </div>
                )}
                {item.note && (
                  <div style={{ fontSize: 10, color: 'var(--amber)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                    <AlertTriangle size={10}/> {item.note}
                  </div>
                )}
              </div>
              <span style={{ fontSize: 11, color: 'var(--fog)', fontFamily: 'var(--mono)', flexShrink: 0 }}>
                {formatPEN((item.price || 0) * qty)}
              </span>
            </div>
          )
        })}
      </div>

      {/* Notes */}
      {order.notes && <DeliveryNotesBlock notes={order.notes} />}

      {/* Footer */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        borderTop: '1px solid var(--line)', paddingTop: 10, gap: 8,
      }}>
        <div>
          <span style={{ fontSize: 10, color: 'var(--fog)' }}>TOTAL</span>
          <div style={{
            fontFamily: 'var(--display)', fontSize: 20, color: 'var(--amber)',
            letterSpacing: .5, lineHeight: 1,
          }}>
            {formatPEN(order.total || 0)}
          </div>
        </div>

        {/* Botón de avance de estado (no aplica a cashier ni a órdenes ya pagadas) */}
        {action && onUpdate && role !== 'waiter' && role !== 'cashier' && !isPaid && (
          <button
            onClick={() => {
              setUpdError('')
              // Modo solo tiquetera: un externo marcado "Listo" a mano también
              // queda listo para cocina (kitchen_status) — si no, el cierre de
              // caja no lo archivaría (solo archiva externos con kitchen_status='ready').
              const cambios = (action.next === 'ready' && DIRECT_TO_CASHIER_ZONES.includes(order.zone) && isSoloTiquetera())
                ? { status: 'ready', kitchen_status: 'ready' }
                : { status: action.next }
              Promise.resolve(onUpdate(order.id, cambios))
                .catch(err => setUpdError(err?.message || 'No se pudo actualizar el pedido'))
            }}
            style={{
              background: '#8A6418',
              color: '#FFFFFF', border: 'none', borderRadius: 'var(--r2)',
              padding: '8px 14px', fontSize: 11, fontWeight: 800,
              cursor: 'pointer', transition: 'all .15s', letterSpacing: .3,
              whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6,
            }}
            onMouseEnter={e => e.currentTarget.style.opacity = '.85'}
            onMouseLeave={e => e.currentTarget.style.opacity = '1'}
          >
            <action.icon size={13}/> {action.text}
          </button>
        )}

        {/* Selector de cobro: pedidos entregados por mesero ('served')
            o pedidos listos de zonas sin mesero (Para Llevar, Delivery, Recojo).
            Controlado + deshabilitado durante el procesamiento para evitar doble cobro. */}
        {role === 'cashier' && onUpdate &&
          (order.status === 'served' ||
           (order.status === 'ready' && DIRECT_TO_CASHIER_ZONES.includes(order.zone))) && (
          <select
            value={pmPaying}
            disabled={!!pmPaying}
            onChange={async e => {
              const pm = e.target.value
              if (!pm || pmPaying) return
              setPmPaying(pm)
              setUpdError('')
              try {
                await onUpdate(order.id, {
                  status:         `Pagado - ${pm.charAt(0).toUpperCase() + pm.slice(1)}`,
                  payment_method: pm,
                  paid_at:        new Date().toISOString(),
                })
              } catch (err) {
                setPmPaying('')  // reset en error para permitir reintento
                setUpdError(err?.message || 'No se pudo registrar el cobro — intenta de nuevo')
              }
            }}
            style={{
              background: pmPaying ? 'var(--ink4)' : 'var(--ink3)',
              border: '1px solid var(--line2)',
              borderRadius: 'var(--r2)', padding: '7px 10px',
              color: pmPaying ? 'var(--fog)' : 'var(--snow)',
              fontSize: 12, cursor: pmPaying ? 'not-allowed' : 'pointer',
              transition: 'all .15s',
            }}
          >
            <option value="" disabled>{pmPaying ? '⏳ Procesando...' : '💳 Cobrar…'}</option>
            {!pmPaying && <>
              <option value="efectivo">💵 Efectivo</option>
              <option value="tarjeta">💳 Tarjeta</option>
              <option value="yape">📱 Yape</option>
              <option value="plin">📱 Plin</option>
            </>}
          </select>
        )}

        {updError && (
          <span role="alert" style={{ flexBasis: '100%', fontSize: 11, fontWeight: 700, color: '#C0392B' }}>
            ⚠ {updError}
          </span>
        )}

        {/* Badge de pago ya procesado */}
        {isPaid && (
          <span style={{
            background: 'rgba(46,133,86,.12)', border: '1px solid rgba(46,133,86,.3)',
            borderRadius: 'var(--r2)', padding: '5px 10px',
            fontSize: 11, fontWeight: 700, color: '#2E8556',
            display: 'inline-flex', alignItems: 'center', gap: 4,
          }}>
            <Check size={12}/> {PM_LABELS[payMethod] || 'Cobrado'}
          </span>
        )}
      </div>

      <TransferirMesa order={order} />
      {(role === 'admin' || role === 'cashier') && <ImprimirComanda order={order} />}
      <ComprobanteControl order={order} role={role} />
      {role === 'admin' && <AnularPedido order={order} />}
    </div>
  )
}

/* ── Transferir mesa a otro mozo (cambio de turno) ─────────────────────────
   Reemplaza el "anular y volver a enviar" del cambio de turno: solo cambia el
   mozo responsable. Las comandas ya enviadas a cocina/impresas NO se tocan ni
   se duplican; stock e insumos quedan igual. La base de datos (transferir_mesa)
   valida el rol, bloquea el pedido y deja la auditoría en la misma
   transacción. Visible solo para admin y cajero con sesión real; el servidor
   lo vuelve a validar (un botón oculto no es seguridad). */
const TRANSFER_ROLES = ['admin', 'cashier']

function TransferirMesa({ order }) {
  const { transferOrder } = useOrders()
  const { user } = useAuth()
  const [open, setOpen]         = useState(false)
  const [meseros, setMeseros]   = useState(null)   // null = cargando
  const [waiterId, setWaiterId] = useState('')
  const [motivo, setMotivo]     = useState('')
  const [busy, setBusy]         = useState(false)
  const [error, setError]       = useState('')
  const [done, setDone]         = useState('')

  const status = String(order.status || '')
  const currentId = order.waiter_id ?? order.waiterId ?? null
  if (!TRANSFER_ROLES.includes(user?.role)) return null
  if (NO_ANULABLE.includes(status) || status.startsWith('Pagado')) return null
  if (!currentId) return null   // pedido de caja sin mozo: no hay a quién transferir

  async function abrir() {
    setOpen(true); setError(''); setDone(''); setWaiterId(''); setMotivo('')
    if (meseros) return
    const rows = await DB.getMeseros()
    if (!rows) { setMeseros([]); setError('No se pudo cargar la lista de mozos.'); return }
    setMeseros(rows.filter(m => m.active !== false))
  }

  async function confirmar() {
    if (busy) return
    if (!waiterId) { setError('Elige el mozo que recibe la mesa'); return }
    if (waiterId === currentId) { setError('La mesa ya es de ese mozo'); return }
    setBusy(true); setError('')
    try {
      const res = await transferOrder(order.id, waiterId, motivo.trim() || 'Cambio de turno')
      setDone(`Mesa transferida a ${res?.mesero || 'el nuevo mozo'}`)
      setOpen(false)
    } catch (err) {
      setError(err?.message || 'No se pudo transferir la mesa')
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
        {done && <span style={{ fontSize: 11, color: '#2E8556', fontWeight: 700 }}>✓ {done}</span>}
        <button
          onClick={abrir}
          style={{
            background: 'transparent', border: '1px solid rgba(154,111,31,.35)',
            color: '#9A6F1F', borderRadius: 'var(--r2)', padding: '5px 10px',
            fontSize: 11, fontWeight: 700, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: 5,
          }}
        ><ArrowLeftRight size={12}/> Transferir mesa</button>
      </div>
    )
  }

  const opciones = (meseros || []).filter(m => m.id !== currentId)
  return (
    <div style={{
      border: '1px solid rgba(154,111,31,.35)', background: 'rgba(154,111,31,.06)',
      borderRadius: 'var(--r2)', padding: 10, display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      <div style={{ fontSize: 11, color: '#9A6F1F', fontWeight: 700, lineHeight: 1.4 }}>
        Pasar esta mesa a otro mozo (cambio de turno). No se anula nada ni se reenvía a cocina;
        el cobro quedará a nombre del mozo nuevo.
      </div>
      <select
        value={waiterId} disabled={busy || meseros === null}
        onChange={e => { setWaiterId(e.target.value); setError('') }}
        style={{
          width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
          borderRadius: 8, padding: '7px 10px', color: 'var(--snow)', fontSize: 12, outline: 'none',
        }}
      >
        <option value="">{meseros === null ? 'Cargando mozos…' : 'Elige el mozo que recibe la mesa'}</option>
        {opciones.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
      <input
        value={motivo} maxLength={150}
        onChange={e => { setMotivo(e.target.value); setError('') }}
        onKeyDown={e => { if (e.key === 'Enter') confirmar() }}
        placeholder="Motivo (opcional, ej. fin de turno de Mayra)"
        style={{
          width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
          borderRadius: 8, padding: '7px 10px', color: 'var(--snow)', fontSize: 12,
          outline: 'none', boxSizing: 'border-box',
        }}
      />
      {error && <div style={{ fontSize: 11, color: '#C0392B' }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button onClick={() => setOpen(false)} disabled={busy} style={{
          background: 'transparent', border: '1px solid var(--line2)', color: 'var(--fog)',
          borderRadius: 'var(--r2)', padding: '6px 12px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
        }}>Volver</button>
        <button onClick={confirmar} disabled={busy || !waiterId} style={{
          background: '#9A6F1F', border: 'none', color: '#fff',
          borderRadius: 'var(--r2)', padding: '6px 12px', fontSize: 11, fontWeight: 800,
          cursor: busy || !waiterId ? 'not-allowed' : 'pointer', opacity: waiterId ? 1 : 0.6,
          display: 'inline-flex', alignItems: 'center', gap: 5,
        }}>{busy ? <Loader2 size={12} className="anim-spin"/> : <ArrowLeftRight size={12}/>} Transferir</button>
      </div>
    </div>
  )
}

/* ── Imprimir comanda (admin / caja) ───────────────────────────────────────
   Reimprime el pedido COMPLETO: por la tiketera de red si esa comanda nunca
   se encoló; si ya se imprimió, en este equipo (Bluetooth o ventana). */
function ImprimirComanda({ order }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg]   = useState('')
  const status = String(order.status || '')
  if (status === 'anulado' || status === 'archivado') return null

  async function imprimir() {
    if (busy) return
    setBusy(true); setMsg('')
    try {
      const via = await sendComandaToKitchen(comandaDataFromOrder(order), { reprint: true })
      setMsg(via === 'bloqueado' ? `⚠ ${COMANDA_VIA_LABEL.bloqueado}` : `✓ ${COMANDA_VIA_LABEL[via]}`)
    } finally {
      setBusy(false)
      setTimeout(() => setMsg(''), 5000)
    }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <button onClick={imprimir} disabled={busy} style={{
        background: 'transparent', border: '1px dashed var(--line2)', borderRadius: 'var(--r2)',
        padding: '6px 10px', fontSize: 11, fontWeight: 700, color: 'var(--mist)',
        cursor: busy ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5,
      }}>{busy ? <Loader2 size={12} className="anim-spin"/> : <Printer size={12}/>} Imprimir comanda</button>
      {msg && <span style={{ fontSize: 11, fontWeight: 700, color: msg.startsWith('⚠') ? '#C0392B' : '#2E8556' }}>{msg}</span>}
    </div>
  )
}

/* ── Anular pedido (solo admin, solo pedidos NO cobrados) ──────────────────
   La base de datos (anular_pedido) devuelve los insumos y el Stock de
   platos ya descontados y libera la mesa. Se pide un motivo, que queda en
   Auditoría. */
const NO_ANULABLE = ['anulado', 'paid', 'served', 'archivado']

function AnularPedido({ order }) {
  const { anularOrder } = useOrders()
  const { user } = useAuth()
  const [open, setOpen]     = useState(false)
  const [motivo, setMotivo] = useState('')
  const [busy, setBusy]     = useState(false)
  const [error, setError]   = useState('')

  const status = String(order.status || '')
  if (NO_ANULABLE.includes(status) || status.startsWith('Pagado')) return null

  async function confirmar() {
    if (busy) return
    const m = motivo.trim()
    if (m.length < 3) { setError('Escribe el motivo (mínimo 3 letras)'); return }
    setBusy(true); setError('')
    try {
      const res = await anularOrder(order.id, m)
      DB.logAudit({
        actorId: user?.uid, actorName: user?.name, action: 'order_cancel',
        entity: 'orders', entityId: order.id,
        detail: {
          motivo: m,
          mesa: order.table_number || null, zona: order.zone || null, total: order.total || 0,
          platos_devueltos: res?.platos_devueltos ?? null, mesa_liberada: res?.mesa_liberada ?? null,
        },
      })
      setOpen(false)
    } catch (err) {
      setError(err?.message || 'No se pudo anular el pedido')
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => { setOpen(true); setError('') }}
        style={{
          alignSelf: 'flex-end', background: 'transparent', border: '1px solid rgba(192,57,43,.35)',
          color: '#C0392B', borderRadius: 'var(--r2)', padding: '5px 10px',
          fontSize: 11, fontWeight: 700, cursor: 'pointer',
          display: 'inline-flex', alignItems: 'center', gap: 5,
        }}
      ><Ban size={12}/> Anular pedido</button>
    )
  }

  return (
    <div style={{
      border: '1px solid rgba(192,57,43,.35)', background: 'rgba(192,57,43,.06)',
      borderRadius: 'var(--r2)', padding: 10, display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      <div style={{ fontSize: 11, color: '#C0392B', fontWeight: 700, lineHeight: 1.4 }}>
        ¿Anular este pedido? Saldrá de cocina, se devolverán los insumos y el stock descontado
        {Number(order.table_number) > 0 ? ' y se liberará la mesa' : ''}. No se puede deshacer.
      </div>
      <input
        value={motivo} maxLength={150} autoFocus
        onChange={e => { setMotivo(e.target.value); setError('') }}
        onKeyDown={e => { if (e.key === 'Enter') confirmar() }}
        placeholder="Motivo (ej. el cliente se retiró, pedido duplicado)"
        style={{
          width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
          borderRadius: 8, padding: '7px 10px', color: 'var(--snow)', fontSize: 12,
          outline: 'none', boxSizing: 'border-box',
        }}
      />
      {error && <div style={{ fontSize: 11, color: '#C0392B' }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button onClick={() => setOpen(false)} disabled={busy} style={{
          background: 'transparent', border: '1px solid var(--line2)', color: 'var(--fog)',
          borderRadius: 'var(--r2)', padding: '6px 12px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
        }}>Volver</button>
        <button onClick={confirmar} disabled={busy} style={{
          background: '#C0392B', border: 'none', color: '#fff',
          borderRadius: 'var(--r2)', padding: '6px 12px', fontSize: 11, fontWeight: 800,
          cursor: busy ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5,
        }}>{busy ? <Loader2 size={12} className="anim-spin"/> : <Ban size={12}/>} Sí, anular</button>
      </div>
    </div>
  )
}
