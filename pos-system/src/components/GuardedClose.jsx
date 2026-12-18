/* ══════════════════════════════════════════════════════════════════
   CIERRE PROTEGIDO DE VENTANAS (formularios y cobro)
   ══════════════════════════════════════════════════════════════════
   Evita perder lo escrito por un toque accidental:
     · softClose  → para el FONDO oscuro y la tecla Escape. Solo cierra si
                    no hay nada que perder (dirty=false) y no hay una
                    operación en curso (busy=false). Si lo hay, no cierra y
                    muestra un aviso corto (`nudge`).
     · requestClose → para los botones explícitos (Cancelar / ✕). Si hay
                    cambios, pide confirmar con <DiscardChangesDialog>.
     · busy       → mientras se guarda o se cobra NO se puede cerrar de
                    ninguna forma (evita cerrar a mitad de una operación).
   Sin cambios pendientes, todo se comporta como siempre.
   ══════════════════════════════════════════════════════════════════ */
import { useState, useEffect, useCallback, useRef } from 'react'
import { AlertTriangle } from 'lucide-react'

const NUDGE_MS = 2600

export function useGuardedClose({ dirty, busy = false, onClose }) {
  const [asking, setAsking] = useState(false)
  const [nudge, setNudge]   = useState(false)
  const timer   = useRef(null)
  // Valores vigentes para el listener de Escape (sin volver a registrarlo)
  const live = useRef({ dirty, busy, onClose, asking })
  live.current = { dirty, busy, onClose, asking }

  const showNudge = useCallback(() => {
    setNudge(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setNudge(false), NUDGE_MS)
  }, [])

  const softClose = useCallback(() => {
    const { dirty: d, busy: b, onClose: close } = live.current
    if (b || d) { showNudge(); return }
    close?.()
  }, [showNudge])

  const requestClose = useCallback(() => {
    const { dirty: d, busy: b, onClose: close } = live.current
    if (b) return
    if (d) { setAsking(true); return }
    close?.()
  }, [])

  const keepEditing = useCallback(() => setAsking(false), [])
  const discard = useCallback(() => {
    if (live.current.busy) return
    setAsking(false)
    live.current.onClose?.()
  }, [])

  useEffect(() => {
    const onKey = e => {
      if (e.key !== 'Escape') return
      // Con la confirmación abierta, Escape solo la cierra (sigue editando)
      if (live.current.asking) { setAsking(false); return }
      softClose()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey); clearTimeout(timer.current) }
  }, [softClose])

  return { softClose, requestClose, asking, keepEditing, discard, nudge }
}

/* Aviso corto cuando se intentó cerrar tocando fuera / con Escape */
export function UnsavedNudge({ show, text = 'Tienes cambios sin guardar. Usa Guardar o Cancelar.' }) {
  if (!show) return null
  return (
    <div role="status" aria-live="polite" style={{
      display: 'flex', alignItems: 'center', gap: 6, marginBottom: 10,
      padding: '7px 10px', borderRadius: 8, fontSize: 11, fontWeight: 700,
      background: 'rgba(183,121,31,.12)', border: '1px solid rgba(183,121,31,.35)', color: 'var(--amber)',
    }}>
      <AlertTriangle size={13} style={{ flexShrink: 0 }} /> {text}
    </div>
  )
}

/* Confirmación "¿Descartar cambios?" — se pinta encima de la ventana */
export function DiscardChangesDialog({
  open, onKeep, onDiscard,
  title = '¿Descartar los cambios?',
  message = 'Lo que escribiste en esta ventana se perderá.',
  discardLabel = 'Descartar',
  keepLabel = 'Seguir editando',
}) {
  if (!open) return null
  return (
    <div onClick={e => { e.stopPropagation(); onKeep() }} style={{
      position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(20,19,17,.45)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }}>
      <div role="alertdialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()} style={{
        background: 'var(--ink2)', border: '1px solid var(--line2)', borderRadius: 14,
        padding: '18px 18px 16px', width: '100%', maxWidth: 340,
        boxShadow: '0 20px 60px rgba(20,19,17,.35)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 15, color: 'var(--snow)', marginBottom: 6 }}>
          <AlertTriangle size={17} color="#C0392B" /> {title}
        </div>
        <div style={{ fontSize: 12, color: 'var(--mist)', marginBottom: 16, lineHeight: 1.5 }}>{message}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" autoFocus onClick={onKeep} style={{
            flex: 1, padding: 10, borderRadius: 'var(--r2)', border: '1px solid var(--line2)',
            background: 'var(--ink3)', color: 'var(--snow)', fontWeight: 700, fontSize: 12, cursor: 'pointer',
          }}>{keepLabel}</button>
          <button type="button" onClick={onDiscard} style={{
            flex: 1, padding: 10, borderRadius: 'var(--r2)', border: 'none',
            background: '#C0392B', color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer',
          }}>{discardLabel}</button>
        </div>
      </div>
    </div>
  )
}
