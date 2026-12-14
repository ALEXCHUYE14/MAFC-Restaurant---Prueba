/* ══════════════════════════════════════════════════════════════════
   REPORTE DEL DÍA — todos los turnos de un día (solo administrador)
   ══════════════════════════════════════════════════════════════════
   · El "día" es el día calendario de Lima (00:00–24:00 hora Perú),
     calculado sin usar la zona horaria del navegador (utils/dates.js).
   · Datos de solo lectura: RPC reporte_caja_dia (migracion-cierres-turno.sql,
     verifica rol admin en el servidor). Si la migración no se ejecutó, se
     muestran igual las ventas del día (sin turnos) con un aviso.
   · Montos sumados en céntimos enteros (utils/cashReport.js).
   ══════════════════════════════════════════════════════════════════ */
import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuth } from '@/features/auth/AuthContext'
import { DB } from '@/services/supabase'
import { formatPEN } from '@/utils/currency'
import { limaDateKey, limaDayRange, addDaysToKey, formatLimaTime, formatLimaDateKey } from '@/utils/dates'
import { buildDayReport, fromCents, isMissingRpcError, metodoLabel, metodosOrdenados } from '@/utils/cashReport'
// jsPDF se descarga a pedido (trozo aparte); se precarga al abrir el panel
const generateDayReportPDF = (...a) => import('@/utils/pdf').then(m => m.generateDayReportPDF(...a))
import { AlertTriangle, ChevronLeft, ChevronRight, Download, Loader2, RotateCw, Lock } from 'lucide-react'

const S = c => formatPEN(fromCents(c))

function errorMessage(e) {
  const msg = String(e?.message || '')
  if (msg.includes('NOT_ALLOWED')) return 'Solo el administrador puede ver el reporte del día.'
  if (msg.includes('RANGO_INVALIDO')) return 'La fecha elegida no es válida.'
  return 'No se pudo cargar el reporte. Verifica la conexión e intenta de nuevo.'
}

export default function DailyReportPanel() {
  // Precarga jsPDF: si luego se cae la red, el PDF del cierre/reporte igual sale
  useEffect(() => { import('@/utils/pdf').catch(() => {}) }, [])
  const { user } = useAuth()
  const esAdmin = user?.role === 'admin'
  const hoy = limaDateKey()
  const [fecha, setFecha] = useState(hoy)
  const [state, setState] = useState({ loading: true, error: '', report: null, sinHistorial: false })
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState('')
  const reqRef = useRef(0)

  const cargar = useCallback(async key => {
    const req = ++reqRef.current
    const range = limaDayRange(key)
    if (!range) {
      setState({ loading: false, error: 'La fecha elegida no es válida.', report: null, sinHistorial: false })
      return
    }
    setState(s => ({ ...s, loading: true, error: '' }))
    try {
      let raw
      let sinHistorial = false
      try {
        raw = await DB.getReporteCajaDia(range.desde, range.hasta)
      } catch (e) {
        if (!isMissingRpcError(e, 'reporte_caja_dia')) throw e
        sinHistorial = true
        raw = await DB.getReporteCajaDiaSinHistorial(range.desde, range.hasta)
      }
      if (req !== reqRef.current) return
      setState({ loading: false, error: '', report: buildDayReport(raw), sinHistorial })
    } catch (e) {
      if (req !== reqRef.current) return
      console.warn('[Reporte del día]', e?.message || e)
      setState({ loading: false, error: errorMessage(e), report: null, sinHistorial: false })
    }
  }, [])

  useEffect(() => {
    if (esAdmin) cargar(fecha)
  }, [fecha, esAdmin, cargar])

  async function descargarPDF() {
    if (!state.report || pdfBusy) return
    setPdfBusy(true)
    setPdfError('')
    try {
      await generateDayReportPDF(state.report, fecha)
    } catch (e) {
      console.warn('[Reporte del día] PDF:', e?.message || e)
      setPdfError('No se pudo generar el PDF.')
    } finally {
      setPdfBusy(false)
    }
  }

  if (!esAdmin) {
    return (
      <div style={{ padding: 24, display: 'flex', alignItems: 'center', gap: 8, color: 'var(--fog)', fontSize: 13 }}>
        <Lock size={16}/> Solo el administrador puede ver el reporte del día.
      </div>
    )
  }

  const { report, loading, error, sinHistorial } = state
  const C = report?.consolidado
  const vacio = report && report.turnos.length === 0 && !report.sinCierre && C.egresosCount === 0

  return (
    <div style={{ height: '100%', overflowY: 'auto', boxSizing: 'border-box' }}>
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: 16, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 14 }}>

        {/* Controles */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
          {/* El título "REPORTE DEL DÍA" ya lo muestra el encabezado del panel */}
          <div style={{ minWidth: 0 }}>
            <p data-testid="reporte-fecha" style={{ fontSize: 14, fontWeight: 800, color: 'var(--snow)', textTransform: 'capitalize' }}>
              {formatLimaDateKey(fecha)}
            </p>
            <p style={{ fontSize: 11, color: 'var(--mist)', marginTop: 2 }}>
              Día calendario de Lima (00:00 – 24:00 hora Perú)
            </p>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <IconBtn label="Día anterior" onClick={() => setFecha(f => addDaysToKey(f, -1) || f)}><ChevronLeft size={15}/></IconBtn>
            <input
              type="date"
              aria-label="Fecha del reporte"
              value={fecha}
              max={hoy}
              onChange={e => { if (limaDayRange(e.target.value)) setFecha(e.target.value) }}
              style={{
                background: 'var(--ink3)', border: '1px solid var(--line2)', borderRadius: 8,
                padding: '7px 10px', color: 'var(--snow)', fontSize: 13, colorScheme: 'light dark',
              }}
            />
            <IconBtn label="Día siguiente" disabled={fecha >= hoy} onClick={() => setFecha(f => { const n = addDaysToKey(f, 1); return n && n <= hoy ? n : f })}><ChevronRight size={15}/></IconBtn>
            {fecha !== hoy && <TextBtn onClick={() => setFecha(hoy)}>Hoy</TextBtn>}
            <IconBtn label="Actualizar" onClick={() => cargar(fecha)} disabled={loading}><RotateCw size={14}/></IconBtn>
            <button
              onClick={descargarPDF}
              disabled={!report || loading || pdfBusy}
              style={{
                padding: '8px 12px', borderRadius: 8, border: 'none',
                background: !report || loading ? 'var(--ink3)' : 'var(--brand-ink)',
                color: !report || loading ? 'var(--fog)' : 'var(--on-brand)',
                fontSize: 12, fontWeight: 800, cursor: !report || loading ? 'not-allowed' : 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 6,
              }}
            >
              {pdfBusy ? <Loader2 size={14} className="anim-spin"/> : <Download size={14}/>} Descargar PDF del día
            </button>
          </div>
        </div>

        {sinHistorial && (
          <Notice tone="warn">
            Falta ejecutar <strong>migracion-cierres-turno.sql</strong>: se muestran las ventas del día, pero sin el
            detalle por turno ni el arqueo de cada cierre.
          </Notice>
        )}
        {pdfError && <Notice tone="error">{pdfError}</Notice>}
        {error && <Notice tone="error">{error}</Notice>}

        {loading && !report && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--fog)', fontSize: 13, padding: '30px 0', justifyContent: 'center' }}>
            <Loader2 size={18} className="anim-spin"/> Cargando reporte…
          </div>
        )}

        {report && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, opacity: loading ? 0.6 : 1, transition: 'opacity .2s' }}>
            {vacio ? (
              <div style={{
                background: 'var(--ink2)', border: '1px dashed var(--line2)', borderRadius: 12,
                padding: '28px 16px', textAlign: 'center', color: 'var(--fog)', fontSize: 13,
              }}>
                No hay ventas, cierres ni egresos registrados en este día.
              </div>
            ) : (
              <>
                {/* Consolidado */}
                <section aria-label="Consolidado del día" data-testid="consolidado">
                  <SectionTitle>Consolidado del día</SectionTitle>
                  <div style={gridStyle(150)}>
                    <Stat label="Total vendido" value={S(C.totalCents)} strong testId="cons-total"/>
                    <Stat label="N° pedidos" value={String(C.count)} testId="cons-count"/>
                    <Stat label="Ticket promedio" value={S(C.ticketCents)}/>
                    <Stat label="Egresos" value={S(C.egresosTotalCents)} sub={`En efectivo: ${S(C.egresosEfectivoCents)}`} testId="cons-egresos"/>
                    <Stat label="Neto (ventas − egresos)" value={S(C.netoCents)} testId="cons-neto"/>
                    <Stat label="Envases" value={S(C.envasesCents)} sub={`${C.envasesCount} und.`} testId="cons-envases"/>
                    <Stat label="Diferencias de arqueo" value={signed(C.sumaDiferenciasCents)} tone={toneOf(C.sumaDiferenciasCents)}
                      sub={`${C.turnosConArqueo} turno(s) con arqueo`} testId="cons-dif"/>
                  </div>
                  <Metodos porMetodo={C.porMetodo} testPrefix="cons"/>
                  {C.anuladosCount > 0 && (
                    <p style={{ fontSize: 11, color: 'var(--fog)', marginTop: 8 }}>
                      Pedidos anulados (informativo): {C.anuladosCount} · {S(C.anuladosCents)}
                    </p>
                  )}
                </section>

                {/* Turnos */}
                {report.turnos.map(t => <TurnoCard key={t.id} t={t}/>)}

                {report.sinCierre && (
                  <section data-testid="turno-sin-cierre" style={cardStyle}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6, marginBottom: 10 }}>
                      <h3 style={h3Style}>Turno en curso / sin cierre registrado</h3>
                      <span style={{ fontSize: 10, color: 'var(--fog)' }}>
                        Cobros del día que todavía no pertenecen a ningún cierre guardado
                      </span>
                    </div>
                    <VentasGrid v={report.sinCierre.ventas} testPrefix="sin"/>
                    <div style={{ ...gridStyle(150), marginTop: 8 }}>
                      <Stat label="Egresos en efectivo aún no cerrados" value={S(report.sinCierre.egresosEfectivoCents)}/>
                    </div>
                  </section>
                )}

                {report.turnos.length === 0 && !report.sinCierre && (
                  <p style={{ fontSize: 12, color: 'var(--fog)' }}>No hubo ventas cobradas en este día.</p>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function TurnoCard({ t }) {
  const d = t.diferenciaCents
  return (
    <section data-testid={`turno-${t.n}`} style={cardStyle}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 6, marginBottom: 10 }}>
        <h3 style={h3Style}>
          Turno {t.n} · {t.openedAt ? formatLimaTime(t.openedAt) : '--:--'} → {formatLimaTime(t.closedAt)}
        </h3>
        <span style={{ fontSize: 11, color: 'var(--mist)', overflowWrap: 'anywhere' }}>
          Abrió: {t.openedBy || '—'} · Cerró: {t.closedBy || '—'}
        </span>
      </div>
      <VentasGrid v={t.ventas} testPrefix={`t${t.n}`}/>
      <div style={{ borderTop: '1px dashed var(--line2)', margin: '12px 0 10px' }}/>
      <div style={gridStyle(150)}>
        <Stat label="Fondo inicial" value={S(t.fondoCents)}/>
        <Stat label="Egresos en efectivo" value={`− ${S(t.egresosCents)}`}/>
        <Stat label="Efectivo esperado" value={S(t.esperadoCents)} testId={`t${t.n}-esperado`}/>
        <Stat label="Efectivo contado" value={t.contadoCents == null ? '—' : S(t.contadoCents)}/>
        <Stat
          label={d == null ? 'Diferencia' : d === 0 ? 'Diferencia · cuadra' : d > 0 ? 'Diferencia · sobrante' : 'Diferencia · faltante'}
          value={d == null ? '—' : signed(d)} tone={toneOf(d)} testId={`t${t.n}-dif`}
        />
      </div>
    </section>
  )
}

function VentasGrid({ v, testPrefix }) {
  return (
    <>
      <div style={gridStyle(140)}>
        <Stat label="Pedidos" value={String(v.count)} testId={`${testPrefix}-count`}/>
        <Stat label="Total vendido" value={S(v.totalCents)} strong testId={`${testPrefix}-total`}/>
        <Stat label="Envases" value={S(v.envasesCents)} sub={`${v.envasesCount} und.`}/>
      </div>
      <Metodos porMetodo={v.porMetodo} testPrefix={testPrefix}/>
    </>
  )
}

function Metodos({ porMetodo, testPrefix }) {
  const rows = metodosOrdenados(porMetodo).filter(([k, c]) => c !== 0 || ['efectivo', 'yape', 'plin', 'tarjeta'].includes(k))
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
      {rows.map(([k, c]) => (
        <div key={k} data-testid={`${testPrefix}-pm-${k}`} style={{
          flex: '1 1 110px', minWidth: 0, background: 'var(--ink3)', border: '1px solid var(--line)',
          borderRadius: 8, padding: '6px 10px', display: 'flex', justifyContent: 'space-between', gap: 6,
        }}>
          <span style={{ fontSize: 11, color: 'var(--mist)' }}>{metodoLabel(k)}</span>
          <span style={{ fontSize: 12, fontFamily: 'var(--mono)', fontWeight: 700, color: 'var(--snow)' }}>{S(c)}</span>
        </div>
      ))}
    </div>
  )
}

function Stat({ label, value, sub, tone, strong, testId }) {
  const color = tone === 'pos' ? 'var(--emerald)' : tone === 'neg' ? 'var(--crimson)' : 'var(--snow)'
  return (
    <div data-testid={testId} style={{
      background: 'var(--ink2)', border: '1px solid var(--line)', borderRadius: 10,
      padding: '10px 12px', minWidth: 0,
    }}>
      <div style={{ fontSize: 9, color: 'var(--fog)', letterSpacing: 0.6, textTransform: 'uppercase', fontWeight: 700 }}>{label}</div>
      <div data-value style={{
        fontFamily: 'var(--mono)', fontSize: strong ? 18 : 15, fontWeight: 800, color, marginTop: 3,
        overflowWrap: 'anywhere',
      }}>{value}</div>
      {sub && <div style={{ fontSize: 10, color: 'var(--mist)', marginTop: 2 }}>{sub}</div>}
    </div>
  )
}

function SectionTitle({ children }) {
  return <h3 style={{ ...h3Style, marginBottom: 8 }}>{children}</h3>
}

function Notice({ tone, children }) {
  const c = tone === 'error' ? '#C0392B' : '#B7791F'
  return (
    <div role={tone === 'error' ? 'alert' : 'note'} style={{
      display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, lineHeight: 1.5,
      background: tone === 'error' ? 'rgba(192,57,43,.08)' : 'rgba(183,121,31,.08)',
      border: `1px solid ${tone === 'error' ? 'rgba(192,57,43,.3)' : 'rgba(183,121,31,.3)'}`,
      color: c, borderRadius: 10, padding: '10px 12px',
    }}>
      <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }}/>
      <span>{children}</span>
    </div>
  )
}

function IconBtn({ label, onClick, disabled, children }) {
  return (
    <button onClick={onClick} disabled={disabled} title={label} aria-label={label} style={{
      width: 36, height: 36, borderRadius: 8, border: '1px solid var(--line2)',
      background: 'var(--ink3)', color: disabled ? 'var(--fog)' : 'var(--mist)',
      cursor: disabled ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      opacity: disabled ? 0.6 : 1,
    }}>{children}</button>
  )
}

function TextBtn({ onClick, children }) {
  return (
    <button onClick={onClick} style={{
      padding: '8px 12px', borderRadius: 8, border: '1px solid var(--line2)',
      background: 'var(--ink3)', color: 'var(--mist)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
    }}>{children}</button>
  )
}

const signed  = c => `${c > 0 ? '+' : ''}${S(c)}`
const toneOf  = c => (c == null || c === 0 ? undefined : c > 0 ? 'pos' : 'neg')
const gridStyle = min => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(${min}px, 100%), 1fr))`, gap: 8 })
const cardStyle = { background: 'var(--ink1)', border: '1px solid var(--line2)', borderRadius: 14, padding: 14 }
const h3Style   = { fontSize: 14, fontWeight: 800, color: 'var(--snow)', letterSpacing: 0.2 }
