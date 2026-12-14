import { useState, useEffect, useRef } from 'react'
import { DB } from '@/services/supabase'
import { useAuth } from '@/features/auth/AuthContext'
import { Loader2, Save } from 'lucide-react'
import { validarConfigFacturacion } from '@/utils/comprobante'

/* Ajustes → Facturación electrónica (Nubefact). Solo admin (la base lo
   exige: política fe_config_update). El TOKEN de Nubefact NO se escribe
   aquí: va en los secretos de la Edge Function (ver FACTURACION.md). */

const label = { fontSize: 11, color: 'var(--fog)', fontWeight: 700, display: 'block', marginBottom: 4 }
const input = { width: '100%', padding: '8px 10px', borderRadius: 'var(--r2)', border: '1px solid var(--line2)', background: 'var(--ink3)', color: 'var(--snow)', fontSize: 13 }

export default function FacturacionSettings() {
  const { user } = useAuth()
  const [form, setForm] = useState(null)
  const [estado, setEstado] = useState('cargando') // cargando | ok | no
  const [msg, setMsg] = useState({ ok: true, text: '' })
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  useEffect(() => {
    let alive = true
    DB.getFacturacionConfig().then(c => {
      if (!alive) return
      if (!c) { setEstado('no'); return }
      setForm({
        activo: !!c.activo, serie_boleta: c.serie_boleta, serie_factura: c.serie_factura,
        boleta_inicial: String(c.boleta_inicial), factura_inicial: String(c.factura_inicial),
        porcentaje_igv: String(c.porcentaje_igv), formato_pdf: c.formato_pdf,
      })
      setEstado('ok')
    })
    return () => { alive = false }
  }, [])

  if (estado === 'cargando') return <div style={{ fontSize: 12, color: 'var(--fog)' }}>Cargando…</div>
  if (estado === 'no') {
    return <div style={{ fontSize: 12, color: '#B7791F' }}>Para emitir boletas y facturas ejecuta migracion-facturacion-nubefact.sql y sigue FACTURACION.md.</div>
  }

  const set = (k, v) => setForm(p => ({ ...p, [k]: v }))

  async function guardar() {
    if (savingRef.current) return
    const err = validarConfigFacturacion(form)
    if (err) { setMsg({ ok: false, text: err }); return }
    if (form.activo && !window.confirm('Con la facturación ACTIVA, cada comprobante emitido se envía a SUNAT. ¿Confirmas que ya configuraste el token de Nubefact y que las series e IGV son los correctos?')) return
    savingRef.current = true; setSaving(true); setMsg({ ok: true, text: '' })
    const patch = {
      activo: !!form.activo,
      serie_boleta: form.serie_boleta.toUpperCase().trim(),
      serie_factura: form.serie_factura.toUpperCase().trim(),
      boleta_inicial: Number(form.boleta_inicial),
      factura_inicial: Number(form.factura_inicial),
      porcentaje_igv: Math.round(Number(String(form.porcentaje_igv).replace(',', '.')) * 100) / 100,
      formato_pdf: form.formato_pdf,
    }
    try {
      await DB.saveFacturacionConfig(patch, user?.name)
      DB.logAudit({ actorId: user?.uid, actorName: user?.name, action: 'facturacion_config_update', entity: 'facturacion_config', entityId: 1, detail: patch })
      setMsg({ ok: true, text: '✓ Guardado' })
    } catch (e) {
      setMsg({ ok: false, text: 'No se pudo guardar: ' + (e?.message || e) })
    } finally { savingRef.current = false; setSaving(false) }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700 }}>
        <input type="checkbox" checked={form.activo} onChange={e => set('activo', e.target.checked)}/>
        Emitir boletas y facturas electrónicas (Nubefact)
      </label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
        <div><span style={label}>Serie boleta</span><input style={input} maxLength={4} value={form.serie_boleta} onChange={e => set('serie_boleta', e.target.value)}/></div>
        <div><span style={label}>Boleta: primer número</span><input style={input} type="number" min="1" value={form.boleta_inicial} onChange={e => set('boleta_inicial', e.target.value)}/></div>
        <div><span style={label}>Serie factura</span><input style={input} maxLength={4} value={form.serie_factura} onChange={e => set('serie_factura', e.target.value)}/></div>
        <div><span style={label}>Factura: primer número</span><input style={input} type="number" min="1" value={form.factura_inicial} onChange={e => set('factura_inicial', e.target.value)}/></div>
        <div><span style={label}>IGV (%)</span><input style={input} type="number" min="0" max="18" step="0.5" value={form.porcentaje_igv} onChange={e => set('porcentaje_igv', e.target.value)}/></div>
        <div><span style={label}>Formato del PDF</span>
          <select style={input} value={form.formato_pdf} onChange={e => set('formato_pdf', e.target.value)}>
            <option value="TICKET">Ticket (80 mm)</option><option value="A4">A4</option><option value="A5">A5</option>
          </select>
        </div>
      </div>
      <div style={{ fontSize: 11, color: 'var(--fog)', lineHeight: 1.5 }}>
        El "primer número" solo se usa si ya emitiste comprobantes con esa serie en otro sistema (pon el siguiente libre).
        Confirma con tu contador la tasa de IGV que te corresponde. El token de Nubefact no se guarda aquí.
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button onClick={guardar} disabled={saving} style={{ padding: '8px 16px', borderRadius: 'var(--r2)', border: 'none', background: '#8A6418', color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {saving ? <Loader2 size={13} className="anim-spin"/> : <Save size={13}/>} Guardar
        </button>
        {msg.text && <span style={{ fontSize: 12, fontWeight: 700, color: msg.ok ? '#2E8556' : '#C0392B' }}>{msg.text}</span>}
      </div>
    </div>
  )
}
