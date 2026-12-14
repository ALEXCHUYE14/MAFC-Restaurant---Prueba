import { useState, useEffect } from 'react'
import { useOffline } from '@/context/OfflineContext'
import { useAuth } from '@/features/auth/AuthContext'
import { WifiOff, RotateCw, Check, AlertTriangle, X, Trash2 } from 'lucide-react'

const OP_LABEL = { INSERT: 'Crear', UPDATE: 'Modificar', DELETE: 'Borrar' }

// Resumen legible de una operación de la cola (sin datos sensibles extra)
function describeOp(item) {
  const d = item?.data || {}
  const que = item?.entity === 'orders'
    ? (d.status && String(d.status).startsWith('Pagado') ? `Cobro (${d.payment_method || '?'})` : 'Pedido')
    : (item?.entity || 'Registro')
  const mesa = d.table_number > 0 ? `Mesa ${d.table_number}` : (d.zone || '')
  const total = Number(d.total) > 0 ? ` · S/${Number(d.total).toFixed(2)}` : ''
  return `${OP_LABEL[item?.op] || item?.op || ''} ${que}${mesa ? ' · ' + mesa : ''}${total} · #${String(item?.entityId || '').slice(0, 6).toUpperCase()}`
}

function FailedOpsModal({ onClose }) {
  const { listFailed, discardFailed, retryFailed } = useOffline()
  const { user } = useAuth()
  const [items, setItems] = useState(null)
  const [busy, setBusy]   = useState('')
  const [err, setErr]     = useState('')

  useEffect(() => {
    let alive = true
    if (listFailed) listFailed().then(r => { if (alive) setItems(r) }).catch(() => { if (alive) setItems([]) })
    return () => { alive = false }
  }, [listFailed])

  async function descartar(it) {
    if (busy) return
    if (!window.confirm(
      `¿Descartar definitivamente esta operación?\n\n${describeOp(it)}\n\n` +
      `Motivo del rechazo: ${it.lastError || 'desconocido'}\n\n` +
      'Queda registrada en Auditoría. No se puede deshacer.')) return
    setBusy(it.id); setErr('')
    try {
      await discardFailed(it.id, { uid: user?.uid, name: user?.name })
      setItems(await listFailed())
    } catch (e) {
      setErr(e?.message || 'No se pudo descartar')
    } finally { setBusy('') }
  }

  return (
    <div onClick={e => e.target === e.currentTarget && onClose()} style={{
      position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0,0,0,.45)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }}>
      <div role="dialog" aria-label="Operaciones no enviadas" style={{
        background: 'var(--ink1, #fff)', color: 'var(--snow, #111)', borderRadius: 14,
        width: '100%', maxWidth: 560, maxHeight: '80vh', overflow: 'auto', padding: 18,
        boxShadow: '0 20px 60px rgba(0,0,0,.25)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <strong style={{ fontSize: 15 }}>Operaciones que el servidor rechazó</strong>
          <button onClick={onClose} aria-label="Cerrar" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}><X size={18}/></button>
        </div>
        <p style={{ fontSize: 12, opacity: .75, margin: '0 0 12px' }}>
          Primero pulsa <b>Reintentar todo</b>. Descarta solo lo que de verdad sobra
          (por ejemplo, un cobro que ya se registró por otro lado).
        </p>
        {items === null && <div style={{ fontSize: 12 }}>Cargando…</div>}
        {items && items.length === 0 && <div style={{ fontSize: 12 }}>No hay operaciones rechazadas.</div>}
        {items && items.map(it => (
          <div key={it.id} style={{ border: '1px solid var(--line2, #ddd)', borderRadius: 10, padding: '9px 11px', marginBottom: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>{describeOp(it)}</div>
            <div style={{ fontSize: 11, color: '#C0392B', marginTop: 3 }}>{it.lastError || 'Error desconocido'}</div>
            <button onClick={() => descartar(it)} disabled={!!busy} style={{
              marginTop: 6, fontSize: 11, fontWeight: 800, padding: '4px 10px', borderRadius: 6,
              border: '1px solid #C0392B', background: 'transparent', color: '#C0392B',
              cursor: busy ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4,
            }}><Trash2 size={12}/> {busy === it.id ? 'Descartando…' : 'Descartar'}</button>
          </div>
        ))}
        {err && <div role="alert" style={{ fontSize: 12, color: '#C0392B', fontWeight: 700 }}>⚠ {err}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button onClick={async () => { await retryFailed?.(); onClose() }} style={{
            flex: 1, padding: 9, borderRadius: 8, border: 'none', background: '#8A6418', color: '#fff', fontWeight: 800, cursor: 'pointer',
          }}>Reintentar todo</button>
          <button onClick={onClose} style={{
            flex: 1, padding: 9, borderRadius: 8, border: '1px solid var(--line2, #ccc)', background: 'transparent', color: 'inherit', cursor: 'pointer',
          }}>Cerrar</button>
        </div>
      </div>
    </div>
  )
}

/**
 * OfflineIndicator — Banner fijo en la parte superior de la pantalla.
 *
 * Estados:
 *   offline   → rojo: "Sin conexión · N pedidos guardados"
 *   syncing   → ámbar: "Sincronizando N pedidos..."
 *   done      → verde: "Todo sincronizado ✓"   (desaparece en 4s)
 *   online    → invisible
 */
export default function OfflineIndicator() {
  const { isOnline, isSyncing, pendingCount, failedCount = 0, syncStatus, processQueue, retryFailed } = useOffline()
  const [showFailed, setShowFailed] = useState(false)

  // No mostrar nada cuando está online y sin pendientes ni en proceso
  if (isOnline && !isSyncing && syncStatus === 'idle' && pendingCount === 0 && failedCount === 0) return null

  let bg, border, color, Icon, text
  let action = null // { label, onClick }

  if (!isOnline) {
    bg     = 'rgba(192,57,43,0.12)'
    border = 'rgba(192,57,43,0.45)'
    color  = '#C0392B'
    Icon   = WifiOff
    text   = pendingCount > 0
      ? `Sin conexión · ${pendingCount} pedido${pendingCount !== 1 ? 's' : ''} guardado${pendingCount !== 1 ? 's' : ''} localmente`
      : 'Sin conexión · Los pedidos se guardarán localmente'
  } else if (isSyncing || syncStatus === 'syncing') {
    bg     = 'rgba(183,121,31,0.12)'
    border = 'rgba(183,121,31,0.45)'
    color  = '#B7791F'
    Icon   = RotateCw
    text   = `Sincronizando ${pendingCount > 0 ? pendingCount + ' pedido' + (pendingCount !== 1 ? 's' : '') : 'datos'} con el servidor…`
  } else if (syncStatus === 'done') {
    bg     = 'rgba(46,133,86,0.12)'
    border = 'rgba(46,133,86,0.45)'
    color  = '#2E8556'
    Icon   = Check
    text   = 'Todo sincronizado correctamente'
  } else if (failedCount > 0) {
    bg     = 'rgba(192,57,43,0.12)'
    border = 'rgba(192,57,43,0.45)'
    color  = '#C0392B'
    Icon   = AlertTriangle
    text   = `${failedCount} cambio${failedCount !== 1 ? 's' : ''} (pedidos/cobros) no se pudo enviar al servidor — revisa y reintenta`
    action = { label: 'Reintentar', onClick: () => retryFailed && retryFailed() }
    // Ver detalle / descartar (con confirmación y auditoría)
    action.extra = { label: 'Ver detalle', onClick: () => setShowFailed(true) }
  } else if (pendingCount > 0) {
    // Hay red según el navegador, pero el envío aún no llega (Wi-Fi sin internet)
    bg     = 'rgba(183,121,31,0.12)'
    border = 'rgba(183,121,31,0.45)'
    color  = '#B7791F'
    Icon   = AlertTriangle
    text   = `${pendingCount} cambio${pendingCount !== 1 ? 's' : ''} guardado${pendingCount !== 1 ? 's' : ''} localmente — se enviarán automáticamente`
    action = { label: 'Enviar ahora', onClick: () => processQueue && processQueue() }
  } else if (syncStatus === 'error') {
    bg     = 'rgba(183,121,31,0.12)'
    border = 'rgba(183,121,31,0.45)'
    color  = '#B7791F'
    Icon   = AlertTriangle
    text   = 'Algunos pedidos no se sincronizaron — reintentando al reconectarse'
  } else {
    return null
  }

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position:   'fixed',
        top:        0,
        left:       0,
        right:      0,
        zIndex:     9999,
        background: bg,
        borderBottom: `1px solid ${border}`,
        backdropFilter: 'blur(8px)',
        padding:    '8px 16px',
        display:    'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap:        10,
        animation:  'offlineBannerIn .25s ease',
      }}
    >
      <style>{`
        @keyframes offlineBannerIn {
          from { opacity: 0; transform: translateY(-100%); }
          to   { opacity: 1; transform: translateY(0); }
        }
        @keyframes spinSlow {
          to { transform: rotate(360deg); }
        }
      `}</style>

      {/* Icono */}
      <Icon
        size={15}
        color={color}
        style={{
          display:  'inline-block',
          animation: (isSyncing || syncStatus === 'syncing')
            ? 'spinSlow .9s linear infinite'
            : 'none',
        }}
      />

      {/* Texto */}
      <span style={{
        fontSize:   12,
        fontWeight: 700,
        color,
        letterSpacing: .3,
        fontFamily: 'var(--body, sans-serif)',
      }}>
        {text}
      </span>

      {action && (
        <button type="button" onClick={action.onClick} style={{
          fontSize: 11, fontWeight: 800, padding: '3px 10px', borderRadius: 6,
          border: `1px solid ${border}`, background: 'transparent', color, cursor: 'pointer',
        }}>{action.label}</button>
      )}
      {action?.extra && (
        <button type="button" onClick={action.extra.onClick} style={{
          fontSize: 11, fontWeight: 800, padding: '3px 10px', borderRadius: 6,
          border: `1px solid ${border}`, background: 'transparent', color, cursor: 'pointer',
        }}>{action.extra.label}</button>
      )}
      {showFailed && <FailedOpsModal onClose={() => setShowFailed(false)} />}

      {/* Dot parpadeante cuando offline */}
      {!isOnline && (
        <span style={{
          width:  8,
          height: 8,
          borderRadius: '50%',
          background: color,
          flexShrink: 0,
          animation: 'blink 1.2s ease-in-out infinite',
        }}/>
      )}
    </div>
  )
}
