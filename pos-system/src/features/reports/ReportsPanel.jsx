import { useState, useEffect, useRef, useCallback } from 'react'
import { DB } from '@/services/supabase'
import { limaDateKey, addDaysToKey } from '@/utils/dates'
import { normalizeSalesReport, centsToSoles, peakHour, hourLabel, salesReportSheets } from '@/utils/salesReport'
import { buildXlsxBlob, downloadBlob } from '@/utils/xlsx'
import { AlertTriangle, Download, FileText, Loader2, RotateCw } from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   REPORTES (solo admin) — platos más vendidos, horas pico, ventas por
   mesero y margen por plato. Todo lo calcula el servidor
   (reporte_ventas, migracion-reportes.sql) en céntimos; aquí solo se
   muestra y exporta. El servidor rechaza a cualquier rol que no sea admin.
   ══════════════════════════════════════════════════════════════════ */

const S = c => `S/ ${centsToSoles(c)}`
const PRESETS = [
  { key: 'hoy', label: 'Hoy', days: 0 },
  { key: '7',   label: '7 días', days: 6 },
  { key: '30',  label: '30 días', days: 29 },
]

const card = { background: 'var(--ink2)', border: '1px solid var(--line)', borderRadius: 'var(--r)', padding: 14, marginBottom: 14 }
const th = { textAlign: 'left', fontSize: 10, color: 'var(--fog)', padding: '6px 6px', fontWeight: 700, borderBottom: '1px solid var(--line)' }
const td = { padding: '6px 6px', fontSize: 12, borderBottom: '1px solid var(--line)' }
const tdR = { ...td, textAlign: 'right', fontFamily: 'var(--mono)' }
const btn = { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 'var(--r2)', border: '1px solid var(--line2)', background: 'var(--ink3)', color: 'var(--snow)', fontSize: 12, fontWeight: 700, cursor: 'pointer' }

export default function ReportsPanel() {
  const hoy = limaDateKey()
  const [desde, setDesde] = useState(addDaysToKey(hoy, -6))
  const [hasta, setHasta] = useState(hoy)
  const [rep, setRep]     = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState('')
  const reqRef = useRef(0)

  const cargar = useCallback(async (d, h) => {
    if (!d || !h || h < d) { setError('Rango de fechas inválido'); return }
    const id = ++reqRef.current // solo la última consulta pinta (evita carreras)
    setLoading(true); setError('')
    try {
      const raw = await DB.reporteVentas(d, h)
      if (id !== reqRef.current) return
      setRep(normalizeSalesReport(raw))
    } catch (e) {
      if (id !== reqRef.current) return
      setRep(null)
      setError(e?.message || 'No se pudo cargar el reporte')
    } finally {
      if (id === reqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => { cargar(desde, hasta) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function preset(days) {
    const d = addDaysToKey(hoy, -days)
    setDesde(d); setHasta(hoy); cargar(d, hoy)
  }

  async function exportar(tipo) {
    if (!rep || exporting) return
    setExporting(tipo)
    try {
      const sheets = salesReportSheets(rep)
      if (tipo === 'xlsx') {
        downloadBlob(await buildXlsxBlob(sheets), `reporte-ventas-${rep.desde}_${rep.hasta}.xlsx`)
      } else {
        const { generateSalesReportPDF } = await import('@/utils/pdf')
        await generateSalesReportPDF(rep, sheets)
      }
    } catch (e) {
      setError('No se pudo exportar: ' + (e?.message || e))
    } finally {
      setExporting('')
    }
  }

  const pico = rep ? peakHour(rep.horas) : null
  const maxHora = rep ? Math.max(1, ...rep.horas.map(h => h.pedidos)) : 1
  const sinCosto = rep ? rep.margen.filter(m => !m.conCosto).length : 0

  return (
    <div style={{ padding: 16, maxWidth: 1100, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20, fontWeight: 800, marginBottom: 12 }}>Reportes</h1>

      <div style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
        {PRESETS.map(p => (
          <button key={p.key} style={btn} onClick={() => preset(p.days)} disabled={loading}>{p.label}</button>
        ))}
        <label style={{ fontSize: 11, color: 'var(--fog)' }}>Desde<br/>
          <input type="date" value={desde} max={hasta} onChange={e => setDesde(e.target.value)} style={{ ...btn, fontWeight: 500 }}/>
        </label>
        <label style={{ fontSize: 11, color: 'var(--fog)' }}>Hasta<br/>
          <input type="date" value={hasta} min={desde} max={hoy} onChange={e => setHasta(e.target.value)} style={{ ...btn, fontWeight: 500 }}/>
        </label>
        <button style={btn} onClick={() => cargar(desde, hasta)} disabled={loading}>
          {loading ? <Loader2 size={13} className="anim-spin"/> : <RotateCw size={13}/>} Consultar
        </button>
        <div style={{ flex: 1 }}/>
        <button style={btn} onClick={() => exportar('xlsx')} disabled={!rep || !!exporting}>
          {exporting === 'xlsx' ? <Loader2 size={13} className="anim-spin"/> : <Download size={13}/>} Excel
        </button>
        <button style={btn} onClick={() => exportar('pdf')} disabled={!rep || !!exporting}>
          {exporting === 'pdf' ? <Loader2 size={13} className="anim-spin"/> : <FileText size={13}/>} PDF
        </button>
      </div>

      {error && (
        <div style={{ ...card, borderColor: 'rgba(192,57,43,.4)', color: '#C0392B', display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
          <AlertTriangle size={15}/> {error}
        </div>
      )}

      {rep && (<>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 14 }}>
          {[
            ['Ventas', S(rep.resumen.ventasC)],
            ['Pedidos cobrados', rep.resumen.pedidos],
            ['Ticket promedio', S(rep.resumen.ticketC)],
            ['Hora pico', pico ? hourLabel(pico.hora) : '—'],
          ].map(([k, v]) => (
            <div key={k} style={{ ...card, marginBottom: 0 }}>
              <div style={{ fontSize: 10, color: 'var(--fog)', fontWeight: 700 }}>{k.toUpperCase()}</div>
              <div style={{ fontSize: 20, fontWeight: 800, fontFamily: 'var(--mono)', marginTop: 4 }}>{v}</div>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
          <div style={card}>
            <div style={{ fontWeight: 800, marginBottom: 8 }}>Platos más vendidos</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Plato</th><th style={{ ...th, textAlign: 'right' }}>Cant.</th><th style={{ ...th, textAlign: 'right' }}>Ventas</th></tr></thead>
              <tbody>
                {rep.topPlatos.slice(0, 15).map((p, i) => (
                  <tr key={i}><td style={td}>{p.nombre}</td><td style={tdR}>{p.cantidad}</td><td style={tdR}>{S(p.ventasC)}</td></tr>
                ))}
                {!rep.topPlatos.length && <tr><td style={td} colSpan={3}>Sin ventas en el rango.</td></tr>}
              </tbody>
            </table>
          </div>

          <div style={card}>
            <div style={{ fontWeight: 800, marginBottom: 8 }}>Horas pico (pedidos cobrados)</div>
            {rep.horas.map(h => (
              <div key={h.hora} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, marginBottom: 4 }}>
                <span style={{ width: 92, fontFamily: 'var(--mono)', color: 'var(--fog)' }}>{hourLabel(h.hora)}</span>
                <div style={{ flex: 1, background: 'var(--ink3)', borderRadius: 4, height: 12 }}>
                  <div style={{ width: `${(h.pedidos / maxHora) * 100}%`, height: '100%', borderRadius: 4, background: pico && pico.hora === h.hora ? '#C0392B' : '#8A6418' }}/>
                </div>
                <span style={{ width: 90, textAlign: 'right', fontFamily: 'var(--mono)' }}>{h.pedidos} · {S(h.ventasC)}</span>
              </div>
            ))}
            {!rep.horas.length && <div style={{ fontSize: 12, color: 'var(--fog)' }}>Sin ventas en el rango.</div>}
          </div>

          <div style={card}>
            <div style={{ fontWeight: 800, marginBottom: 8 }}>Ventas por mesero</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Mesero</th><th style={{ ...th, textAlign: 'right' }}>Pedidos</th><th style={{ ...th, textAlign: 'right' }}>Ventas</th></tr></thead>
              <tbody>
                {rep.meseros.map(m => (
                  <tr key={m.mesero}><td style={td}>{m.mesero}</td><td style={tdR}>{m.pedidos}</td><td style={tdR}>{S(m.ventasC)}</td></tr>
                ))}
                {!rep.meseros.length && <tr><td style={td} colSpan={3}>Sin ventas en el rango.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div style={card}>
          <div style={{ fontWeight: 800, marginBottom: 4 }}>Margen por plato</div>
          <div style={{ fontSize: 11, color: 'var(--fog)', marginBottom: 8 }}>
            Costo = receta × costo por unidad de cada insumo (se carga en Insumos → editar).
            {sinCosto > 0 && ` ${sinCosto} plato(s) sin receta o con insumos sin costo.`}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560 }}>
              <thead><tr>
                <th style={th}>Plato</th><th style={{ ...th, textAlign: 'right' }}>Cant.</th><th style={{ ...th, textAlign: 'right' }}>Ventas</th>
                <th style={{ ...th, textAlign: 'right' }}>Costo unit.</th><th style={{ ...th, textAlign: 'right' }}>Margen</th><th style={{ ...th, textAlign: 'right' }}>%</th>
              </tr></thead>
              <tbody>
                {rep.margen.map((m, i) => (
                  <tr key={i}>
                    <td style={td}>{m.nombre}</td>
                    <td style={tdR}>{m.cantidad}</td>
                    <td style={tdR}>{S(m.ventasC)}</td>
                    {m.conCosto ? (<>
                      <td style={tdR}>{S(m.costoUnitC)}</td>
                      <td style={{ ...tdR, color: m.margenC < 0 ? '#C0392B' : undefined }}>{S(m.margenC)}</td>
                      <td style={tdR}>{m.margenPct != null ? `${m.margenPct}%` : '—'}</td>
                    </>) : (
                      <td style={{ ...td, color: 'var(--fog)', fontSize: 11 }} colSpan={3}>sin receta/costo</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </>)}
    </div>
  )
}
