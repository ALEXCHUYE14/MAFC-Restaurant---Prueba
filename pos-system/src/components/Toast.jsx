import { CheckCircle2, XCircle, AlertTriangle, Info, X } from 'lucide-react'

const ICONS = { success: CheckCircle2, error: XCircle, warning: AlertTriangle, info: Info }
const COLORS = {
  success: { border: 'rgba(46,139,87,.35)',  bg: 'var(--ink2)',  text: '#247349' },
  error:   { border: 'rgba(192,57,43,.35)',  bg: 'var(--ink2)',  text: '#A4301F' },
  warning: { border: 'rgba(181,131,42,.35)',  bg: 'var(--ink2)',  text: '#7A561A' },
  info:    { border: 'rgba(140,109,44,.35)',  bg: 'var(--ink2)',  text: '#7A5E22' },
}

function Toast({ id, message, type = 'info', onDismiss }) {
  const c = COLORS[type] || COLORS.info
  const Icon = ICONS[type] || ICONS.info
  return (
    <div
      className="toast-enter"
      onClick={() => onDismiss(id)}
      style={{
        display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer',
        background: c.bg, border: `1px solid ${c.border}`,
        borderRadius: 'var(--r2)', padding: '10px 14px',
        maxWidth: 320, minWidth: 240,
        boxShadow: '0 4px 16px rgba(0,0,0,.10), 0 1px 4px rgba(0,0,0,.06)',
      }}
    >
      <Icon size={16} color={c.text} style={{flexShrink:0}}/>
      <span style={{ fontSize: 13, color: '#2B2826', flex: 1, lineHeight: 1.4 }}>{message}</span>
      <X size={13} color={c.text} style={{flexShrink:0}}/>
    </div>
  )
}

export default function ToastContainer({ toasts, onDismiss }) {
  return (
    <div style={{
      position: 'fixed', bottom: 20, right: 16, zIndex: 99999,
      display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end',
      pointerEvents: 'none',
    }}>
      {toasts.map(t => (
        <div key={t.id} style={{ pointerEvents: 'all' }}>
          <Toast {...t} onDismiss={onDismiss} />
        </div>
      ))}
    </div>
  )
}
