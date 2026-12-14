import { useState, useRef, useCallback } from 'react'
import { DB } from '@/services/supabase'
import { formatPEN } from '@/utils/currency'
import {
  DOC_TIPOS, validarCliente, normalizarCliente, pedidoFacturable,
  mensajeErrorComprobante, ESTADO_COMPROBANTE, enlaceSeguro,
} from '@/utils/comprobante'
import { FileText, Loader2, RotateCw, ExternalLink, X } from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   Comprobante electrónico (boleta / factura vía Nubefact) de un pedido
   COBRADO. Caja y admin emiten; solo admin anula. Todo pasa por la Edge
   Function `emitir-comprobante` (el token de Nubefact vive allí); los
   montos los arma el servidor desde el pedido guardado.
   Se carga recién al abrirlo (no hace consultas por cada tarjeta).
   ══════════════════════════════════════════════════════════════════ */

const VIGENTES = ['pendiente', 'enviado', 'aceptado']
const inp = {
  width: '100%', padding: '7px 9px', borderRadius: 'var(--r2)', border: '1px solid var(--line2)',
  background: 'var(--ink3)', color: 'var(--snow)', fontSize: 12,
}
const btn = (bg = 'var(--ink3)', color = 'var(--snow)') => ({
  background: bg, color, border: '1px solid var(--line2)', borderRadius: 'var(--r2)',
  padding: '6px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', gap: 5,
})

export default function ComprobanteControl({ order, role }) {
  const [open, setOpen]       = useState(false)
  const [loading, setLoading] = useState(false)
  const [cfg, setCfg]         = useState(undefined) // undefined = sin cargar, null = no disponible
  const [lista, setLista]     = useState([])
  const [tipo, setTipo]       = useState('boleta')
  const [cliente, setCliente] = useState({ tipo_doc: '-', num_doc: '', nombre: '', direccion: '' })
  const [busy, setBusy]       = useState(false)
  const [msg, setMsg]         = useState({ ok: true, text: '' })
  const busyRef = useRef(false) // doble clic → una sola emisión

  const cargar = useCallback(async () => {
    setLoading(true)
    try {
      const [c, l] = await Promise.all([DB.getFacturacionConfig(), DB.getComprobantesPedido(order.id)])
      setCfg(c); setLista(l)
    } finally { setLoading(false) }
  }, [order.id])

  if (!pedidoFacturable(order) || !(role === 'admin' || role === 'cashier')) return null

  const vigente = lista.find(c => VIGENTES.includes(c.estado))

  async function correr(body, okText) {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setMsg({ ok: true, text: '' })
    try {
      const r = await DB.comprobanteAccion(body)
      if (!r.ok) setMsg({ ok: false, text: mensajeErrorComprobante(r.error) })
      else if (r.data?.estado === 'error') setMsg({ ok: false, text: 'Nubefact no lo aceptó: ' + (r.data.error || 'datos inválidos') })
      else if (r.data?.estado === 'pendiente') setMsg({ ok: false, text: r.data.error || 'Sin confirmar. Pulsa "Reintentar".' })
      else setMsg({ ok: true, text: okText })
      await cargar()
    } finally { busyRef.current = false; setBusy(false) }
  }

  function emitir() {
    const err = validarCliente(tipo, cliente, order.total)
    if (err) { setMsg({ ok: false, text: err }); return }
    const total = formatPEN(Number(order.total) || 0)
    if (!window.confirm(`¿Emitir ${tipo.toUpperCase()} por ${total} a SUNAT? No se puede deshacer (solo anular).`)) return
    correr({ accion: 'emitir', order_id: order.id, tipo, cliente: normalizarCliente(cliente) }, '✓ Comprobante emitido')
  }

  function anular(c) {
    const motivo = window.prompt(`Motivo para anular ${c.serie}-${c.numero} (se comunica a SUNAT):`, '')
    if (motivo == null) return
    if (motivo.trim().length < 3) { setMsg({ ok: false, text: 'Escribe un motivo de al menos 3 letras.' }); return }
    correr({ accion: 'anular', comprobante_id: c.id, motivo: motivo.trim() }, '✓ Anulación enviada a SUNAT')
  }

  if (!open) {
    return (
      <button style={btn()} onClick={() => { setOpen(true); cargar() }}>
        <FileText size={12}/> Comprobante electrónico
      </button>
    )
  }

  const setC = (k, v) => setCliente(p => ({ ...p, [k]: v }))
  const pdf = vigente ? enlaceSeguro(vigente.enlace_pdf) : null

  return (
    <div style={{ border: '1px solid var(--line2)', borderRadius: 'var(--r2)', padding: 10, display: 'grid', gap: 8, fontSize: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><FileText size={13}/> Comprobante electrónico</strong>
        <button style={{ ...btn('transparent'), border: 'none' }} onClick={() => setOpen(false)} aria-label="Cerrar"><X size={13}/></button>
      </div>

      {loading || cfg === undefined ? (
        <span style={{ color: 'var(--fog)' }}><Loader2 size={12} className="anim-spin"/> Cargando…</span>
      ) : cfg === null ? (
        <span style={{ color: '#B7791F' }}>Facturación no disponible: ejecuta migracion-facturacion-nubefact.sql.</span>
      ) : vigente ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <div>
            <strong>{vigente.tipo === 'factura' ? 'Factura' : 'Boleta'} {vigente.serie}-{vigente.numero}</strong>
            {' · '}{vigente.cliente_nombre} · {formatPEN((Number(vigente.total_c) || 0) / 100)}
          </div>
          <div style={{ color: (ESTADO_COMPROBANTE[vigente.estado] || {}).color, fontWeight: 700 }}>
            {(ESTADO_COMPROBANTE[vigente.estado] || {}).label || vigente.estado}
            {vigente.sunat_descripcion ? ` — ${vigente.sunat_descripcion}` : ''}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {pdf && <a href={pdf} target="_blank" rel="noopener noreferrer" style={btn()}><ExternalLink size={12}/> Ver / imprimir PDF</a>}
            {vigente.estado !== 'aceptado' && (
              <button style={btn()} disabled={busy} onClick={() => correr({ accion: 'consultar', comprobante_id: vigente.id }, '✓ Estado actualizado')}>
                {busy ? <Loader2 size={12} className="anim-spin"/> : <RotateCw size={12}/>} {vigente.estado === 'pendiente' ? 'Reintentar' : 'Actualizar'}
              </button>
            )}
            {role === 'admin' && vigente.estado !== 'pendiente' && (
              <button style={btn('transparent', '#C0392B')} disabled={busy} onClick={() => anular(vigente)}>Anular</button>
            )}
          </div>
        </div>
      ) : !cfg.activo ? (
        <span style={{ color: '#B7791F' }}>La facturación electrónica está desactivada (Ajustes → Facturación electrónica).</span>
      ) : (
        <div style={{ display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            {['boleta', 'factura'].map(t => (
              <button key={t} style={btn(tipo === t ? '#8A6418' : 'var(--ink3)', tipo === t ? '#fff' : 'var(--snow)')}
                onClick={() => { setTipo(t); setCliente(p => ({ ...p, tipo_doc: t === 'factura' ? '6' : (p.tipo_doc === '6' ? '-' : p.tipo_doc) })) }}>
                {t === 'boleta' ? 'Boleta' : 'Factura'}
              </button>
            ))}
          </div>
          <select style={inp} value={cliente.tipo_doc} onChange={e => setC('tipo_doc', e.target.value)} disabled={tipo === 'factura'}>
            {DOC_TIPOS.filter(d => tipo === 'factura' ? d.value === '6' : d.value !== '6').map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
          </select>
          {cliente.tipo_doc !== '-' && (
            <input style={inp} placeholder={tipo === 'factura' ? 'RUC (11 dígitos)' : 'Número de documento'}
              value={cliente.num_doc} maxLength={15} inputMode={['1', '6'].includes(cliente.tipo_doc) ? 'numeric' : 'text'}
              onChange={e => setC('num_doc', e.target.value)}/>
          )}
          <input style={inp} placeholder={tipo === 'factura' ? 'Razón social' : (cliente.tipo_doc === '-' ? 'Nombre (opcional)' : 'Nombre del cliente')}
            value={cliente.nombre} maxLength={200} onChange={e => setC('nombre', e.target.value)}/>
          {tipo === 'factura' && (
            <input style={inp} placeholder="Dirección fiscal (opcional)" value={cliente.direccion} maxLength={250}
              onChange={e => setC('direccion', e.target.value)}/>
          )}
          <button style={btn('#8A6418', '#fff')} disabled={busy} onClick={emitir}>
            {busy ? <Loader2 size={12} className="anim-spin"/> : <FileText size={12}/>} Emitir {tipo} · {formatPEN(Number(order.total) || 0)}
          </button>
          {lista.some(c => c.estado === 'error') && (
            <span style={{ fontSize: 10, color: 'var(--fog)' }}>Hubo un intento no aceptado; corrige los datos y vuelve a emitir.</span>
          )}
        </div>
      )}

      {msg.text && <span style={{ fontWeight: 700, color: msg.ok ? '#2E8556' : '#C0392B' }}>{msg.text}</span>}
    </div>
  )
}
