import { useState, useRef } from 'react'
import { DB } from '@/services/supabase'
import { useAuth } from '@/features/auth/AuthContext'
import { useBusiness, saveSoloTiquetera } from '@/services/businessConfig'
import { Loader2 } from 'lucide-react'

/* Ajustes → Comandas: pantalla de cocina o solo tiquetera.
   Solo admin (la base lo exige: política negocio_config_update_admin).
   El cambio se aplica únicamente si la base lo confirma (saveSoloTiquetera):
   nunca queda "activo" solo en este equipo. */

const box = (color) => ({
  fontSize: 12, lineHeight: 1.5, padding: '10px 12px', borderRadius: 'var(--r2)',
  border: `1px solid ${color}55`, background: `${color}14`, color: 'var(--snow)',
})

export default function ComandaModoSettings() {
  const { user } = useAuth()
  const { business } = useBusiness()
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState({ ok: true, text: '' })
  const savingRef = useRef(false)

  const disponible = !!business.soloTiqueteraDisponible
  const activo = disponible && business.soloTiquetera === true

  if (!disponible) {
    return (
      <div style={{ fontSize: 12, color: '#B7791F' }}>
        Para usar el modo "solo tiquetera" ejecuta <b>migracion-modo-solo-tiquetera.sql</b> en Supabase
        (SQL Editor). Mientras tanto la cocina trabaja con su pantalla, como siempre.
      </div>
    )
  }

  async function cambiar(nuevo) {
    if (savingRef.current || nuevo === activo) return
    const texto = nuevo
      ? 'Con el modo SOLO TIQUETERA la pantalla de cocina deja de mostrar pedidos: la cocina trabajará únicamente con la comanda impresa.\n\n' +
        '• Revisa que la tiquetera de cocina imprima bien antes de activarlo.\n' +
        '• Los pedidos Para Llevar / Delivery / Recojo pasarán directo a "Por Cobrar".\n\n¿Activar?'
      : 'La pantalla de cocina volverá a mostrar los pedidos y las alertas de demora.\n\n¿Volver al modo con pantalla de cocina?'
    if (!window.confirm(texto)) return
    savingRef.current = true; setSaving(true); setMsg({ ok: true, text: '' })
    try {
      await saveSoloTiquetera(nuevo, user?.name)
      DB.logAudit({
        actorId: user?.uid, actorName: user?.name, action: 'modo_comanda_update',
        entity: 'negocio_config', entityId: 1, detail: { solo_tiquetera: nuevo },
      })
      setMsg({ ok: true, text: nuevo ? '✓ Modo solo tiquetera activado' : '✓ Pantalla de cocina activada' })
    } catch (e) {
      setMsg({ ok: false, text: 'No se pudo guardar (no se cambió nada): ' + (e?.message || e) })
    } finally {
      savingRef.current = false; setSaving(false)
    }
  }

  const opcion = (valor, titulo, desc) => {
    const sel = activo === valor
    return (
      <button
        type="button"
        disabled={saving}
        onClick={() => cambiar(valor)}
        aria-pressed={sel}
        style={{
          textAlign: 'left', padding: '12px 14px', borderRadius: 'var(--r2)', cursor: saving ? 'wait' : 'pointer',
          border: `2px solid ${sel ? 'var(--amber)' : 'var(--line2)'}`,
          background: sel ? 'rgba(245,166,35,.10)' : 'var(--ink3)', color: 'var(--snow)',
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 4 }}>{sel ? '● ' : '○ '}{titulo}</div>
        <div style={{ fontSize: 11.5, color: 'var(--fog)', lineHeight: 1.45 }}>{desc}</div>
      </button>
    )
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
        {opcion(false, 'Pantalla de cocina + ticket',
          'Los pedidos aparecen en cocina.html y cocina los marca "Listo". Recomendado si la cocina tiene una tablet o pantalla.')}
        {opcion(true, 'Solo tiquetera (sin pantalla)',
          'La comanda sale solo impresa. Los pedidos se guardan igual: ventas, caja, cierre, reportes y stock no cambian.')}
      </div>
      {activo && (
        <div style={box('#B7791F')}>
          <b>Modo solo tiquetera activo.</b> El ticket es el único aviso para la cocina:
          <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
            <li>Si una comanda no sale, usa <b>Imprimir comanda</b> en la tarjeta del pedido (Pedidos) o <b>Reimprimir comanda</b> en Para Llevar / Delivery.</li>
            <li>Los mozos no reciben el aviso "Listo para servir" (nadie lo marca en pantalla).</li>
            <li>Los pedidos de mesa se cobran como siempre.</li>
          </ul>
        </div>
      )}
      {saving && <div style={{ fontSize: 12, color: 'var(--fog)' }}><Loader2 size={12} className="anim-spin" style={{ verticalAlign: -2 }}/> Guardando…</div>}
      {msg.text && <div style={{ fontSize: 12, fontWeight: 700, color: msg.ok ? '#2E8556' : '#C0392B' }}>{msg.text}</div>}
    </div>
  )
}
