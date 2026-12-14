import { useState, useMemo } from 'react'
import { useInsumos, UNIDADES_INSUMO, insumoErrorMsg } from './InsumosContext'
import { useInventory } from '@/features/inventory/InventoryContext'
import { formatDate } from '@/utils/dates'
import { hasVariants, variantLineId } from '@/utils/variants'
import { Skeleton } from '@/components/Loader'
import {
  AlertTriangle, Loader2, Carrot, ChefHat, History, Plus, Trash2, Pencil,
  Check, Scale, ClipboardCheck,
} from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   INSUMOS — cuánto se compró, cuánto se usó y cuánto queda
   ══════════════════════════════════════════════════════════════════
   · Inventario : stock actual de cada insumo + resumen del periodo.
   · Recetas    : cuánto de cada insumo lleva cada plato (descuento
                  automático al vender).
   · Movimientos: historial completo (compras, ventas, mermas, ajustes,
                  conteos).
   ══════════════════════════════════════════════════════════════════ */

const TIPOS = {
  compra: { label: 'Compra',        color: '#2E8556' },
  venta:      { label: 'Usado (venta)',      color: '#9A6F1F' },
  devolucion: { label: 'Devuelto (anulado)', color: '#5B7A99' },
  merma:      { label: 'Merma',              color: '#C0392B' },
  ajuste: { label: 'Ajuste',        color: '#B7791F' },
  conteo: { label: 'Conteo físico', color: '#5B7A99' },
}

const MOV_OPCIONES = [
  { value: 'compra', label: '➕ Compra / ingreso',        hint: 'Se SUMA al stock.' },
  { value: 'merma',  label: '➖ Merma / pérdida',         hint: 'Se RESTA (se malogró, se botó, se cayó…).' },
  { value: 'conteo', label: '⚖️ Conteo físico',           hint: 'El stock pasa a ser EXACTAMENTE lo que contaste.' },
  { value: 'ajuste', label: '± Ajuste (+ suma / − resta)', hint: 'Usa un número negativo para restar.' },
]

const PERIODOS = [
  { key: 'hoy', label: 'Hoy' },
  { key: '7',   label: '7 días' },
  { key: '30',  label: '30 días' },
]

// ¿El plato tiene alguna receta (general o de alguno de sus tamaños)?
function platoTieneReceta(p, conjunto) {
  const id = String(p.id).toLowerCase()
  if (conjunto.has(id)) return true
  return hasVariants(p) && p.variants.some(v => conjunto.has(variantLineId(id, v.k)))
}

export function fmtQty(n) {
  const v = Number(n)
  if (!isFinite(v)) return '0'
  return v.toLocaleString('es-PE', { maximumFractionDigits: 3 })
}

function periodStart(key) {
  const d = new Date(); d.setHours(0, 0, 0, 0)
  if (key === '7')  d.setDate(d.getDate() - 6)
  if (key === '30') d.setDate(d.getDate() - 29)
  return d
}

export default function InsumosPanel() {
  const { loading, tableMissing } = useInsumos()
  const [view, setView] = useState('inventario')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {tableMissing && !loading && (
        <div style={{
          margin: '10px 14px 0', padding: '10px 12px', flexShrink: 0,
          background: 'rgba(183,121,31,.1)', border: '1px solid rgba(183,121,31,.3)',
          borderRadius: 8, fontSize: 11, color: '#B7791F', lineHeight: 1.5,
          display: 'flex', gap: 6,
        }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }}/>
          <span>El módulo de insumos aún no está activado en la base de datos. Ejecuta el archivo
          <code> migracion-insumos-recetas.sql</code> en Supabase → SQL Editor. Mientras tanto, el
          resto del sistema funciona normal.</span>
        </div>
      )}

      {/* Sub-pestañas */}
      <div style={{ display: 'flex', gap: 6, padding: '10px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0, flexWrap: 'wrap' }}>
        {[
          { key: 'inventario',  label: 'Inventario',  Icon: Carrot },
          { key: 'recetas',     label: 'Recetas',     Icon: ChefHat },
          { key: 'conteo',      label: 'Conteo',      Icon: ClipboardCheck },
          { key: 'movimientos', label: 'Movimientos', Icon: History },
        ].map(({ key, label, Icon }) => (
          <button key={key} onClick={() => setView(key)} style={{
            ...chipStyle,
            background: view === key ? 'var(--brand-ink)' : 'var(--ink3)',
            color: view === key ? 'var(--on-brand)' : 'var(--fog)',
            borderColor: view === key ? 'var(--brand-ink)' : 'var(--line2)',
          }}><Icon size={13}/> {label}</button>
        ))}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px' }}>
        {loading ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} height={50} />)}
          </div>
        ) : view === 'inventario' ? <InventarioView onGoRecetas={() => setView('recetas')} />
          : view === 'recetas'    ? <RecetasView />
          : view === 'conteo'     ? <ConteoView />
          : <MovimientosView />}
        <div style={{ height: 20 }} />
      </div>
    </div>
  )
}

/* ─────────────────────────── INVENTARIO ─────────────────────────── */
function InventarioView({ onGoRecetas }) {
  const { insumos, recetas, movimientos, tableMissing, addInsumo } = useInsumos()
  const { effectiveMenu } = useInventory()
  const [periodo, setPeriodo] = useState('hoy')
  const [search, setSearch]   = useState('')
  const [showNew, setShowNew] = useState(false)
  const [nuevo, setNuevo]     = useState({ nombre: '', unidad: 'kg', minimo: '', stockInicial: '' })
  const [saving, setSaving]   = useState(false)
  const [error, setError]     = useState('')

  const resumen = useMemo(() => {
    const start = periodStart(periodo)
    const map = {}
    for (const m of movimientos) {
      if (new Date(m.createdAt) < start) continue
      const r = map[m.insumoId] || (map[m.insumoId] = { compra: 0, usado: 0, merma: 0, ajuste: 0 })
      if (m.tipo === 'compra') r.compra += m.cantidad
      // Usado = lo consumido por ventas menos lo devuelto por pedidos anulados.
      else if (m.tipo === 'venta' || m.tipo === 'devolucion') r.usado += -m.cantidad
      else if (m.tipo === 'merma') r.merma += -m.cantidad
      else r.ajuste += m.cantidad
    }
    return map
  }, [movimientos, periodo])

  const bajos = insumos.filter(i => i.minimo != null && i.stock <= i.minimo)
  const conReceta = useMemo(() => new Set(recetas.map(r => r.productId)), [recetas])
  const platosConReceta = conReceta.size
  // Platos que se venden pero aún no tienen receta: sus ventas no descuentan
  // insumos. Se avisa solo si ya hay insumos creados.
  const sinReceta = useMemo(() => effectiveMenu
    .filter(p => p.available !== false && !platoTieneReceta(p, conReceta))
    .map(p => p.name), [effectiveMenu, conReceta])

  const lista = search
    ? insumos.filter(i => i.nombre.toLowerCase().includes(search.toLowerCase()))
    : insumos

  async function crear() {
    if (saving) return
    const minimo = nuevo.minimo === '' ? null : Number(nuevo.minimo)
    const stockInicial = nuevo.stockInicial === '' ? 0 : Number(nuevo.stockInicial)
    if (minimo != null && (!isFinite(minimo) || minimo < 0)) { setError('El mínimo no es válido'); return }
    if (!isFinite(stockInicial) || stockInicial < 0 || stockInicial > 1000000) { setError('El stock inicial no es válido'); return }
    setSaving(true); setError('')
    try {
      await addInsumo({ nombre: nuevo.nombre, unidad: nuevo.unidad, minimo, stockInicial })
      setNuevo({ nombre: '', unidad: nuevo.unidad, minimo: '', stockInicial: '' })
      setShowNew(false)
    } catch (err) {
      setError(insumoErrorMsg(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Resumen */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {[
          { label: 'Insumos registrados', val: insumos.length,  color: 'var(--amber)' },
          { label: 'Bajo el mínimo',      val: bajos.length,    color: bajos.length ? '#C0392B' : '#2E8556' },
          { label: 'Platos con receta',   val: platosConReceta, color: '#5B7A99' },
        ].map(s => (
          <div key={s.label} style={statCardStyle}>
            <div style={{ fontFamily: 'var(--display)', fontSize: 20, color: s.color, lineHeight: 1 }}>{s.val}</div>
            <div style={{ fontSize: 9, color: 'var(--fog)', marginTop: 2, letterSpacing: .5 }}>{s.label.toUpperCase()}</div>
          </div>
        ))}
      </div>

      {bajos.length > 0 && (
        <div style={{
          padding: '8px 10px', borderRadius: 8, fontSize: 11, lineHeight: 1.5,
          background: 'rgba(192,57,43,.08)', border: '1px solid rgba(192,57,43,.3)', color: '#C0392B',
          display: 'flex', gap: 6,
        }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }}/>
          <span><strong>Por comprar:</strong> {bajos.map(i => `${i.nombre} (${fmtQty(i.stock)} ${i.unidad})`).join(' · ')}</span>
        </div>
      )}

      {insumos.length > 0 && sinReceta.length > 0 && (
        <div style={{
          padding: '8px 10px', borderRadius: 8, fontSize: 11, lineHeight: 1.5,
          background: 'rgba(183,121,31,.08)', border: '1px solid rgba(183,121,31,.3)', color: '#B7791F',
          display: 'flex', gap: 6, alignItems: 'flex-start',
        }}>
          <ChefHat size={13} style={{ flexShrink: 0, marginTop: 2 }}/>
          <span style={{ flex: 1 }}>
            <strong>{sinReceta.length} plato{sinReceta.length > 1 ? 's' : ''} sin receta</strong> — sus ventas no descuentan insumos:{' '}
            {sinReceta.slice(0, 6).join(', ')}{sinReceta.length > 6 ? ` y ${sinReceta.length - 6} más` : ''}.
            {' '}<span style={{ opacity: .8 }}>(Si alguno no usa insumos, como una gaseosa, puedes ignorarlo.)</span>
          </span>
          <button onClick={onGoRecetas} style={{ ...secondaryBtn, padding: '3px 8px', fontSize: 10, color: '#B7791F', borderColor: '#B7791F' }}>
            Completar
          </button>
        </div>
      )}

      {/* Controles */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {PERIODOS.map(p => (
          <button key={p.key} onClick={() => setPeriodo(p.key)} style={{
            ...chipStyle, padding: '5px 10px',
            background: periodo === p.key ? 'rgba(154,111,31,.12)' : 'transparent',
            color: periodo === p.key ? 'var(--amber)' : 'var(--fog)',
            borderColor: periodo === p.key ? 'var(--amber)' : 'var(--line2)',
          }}>{p.label}</button>
        ))}
        <input
          value={search} onChange={e => setSearch(e.target.value)}
          placeholder="🔍 Buscar insumo..."
          style={{ ...inputStyle, flex: '1 1 140px', width: 'auto' }}
        />
        <button
          onClick={() => { setShowNew(s => !s); setError('') }}
          disabled={tableMissing}
          style={{ ...primaryBtn, opacity: tableMissing ? .5 : 1, cursor: tableMissing ? 'not-allowed' : 'pointer' }}
        ><Plus size={13}/> Nuevo insumo</button>
      </div>

      {showNew && (
        <div style={boxStyle}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={labelStyle}>Nombre *</label>
              <input value={nuevo.nombre} maxLength={80} autoFocus
                onChange={e => { setNuevo(p => ({ ...p, nombre: e.target.value })); setError('') }}
                placeholder="Ej: Limón, Papa amarilla, Pescado" style={inputStyle}/>
            </div>
            <div>
              <label style={labelStyle}>Unidad</label>
              <select value={nuevo.unidad} onChange={e => setNuevo(p => ({ ...p, unidad: e.target.value }))} style={inputStyle}>
                {UNIDADES_INSUMO.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Stock actual</label>
              <input type="number" min="0" step="0.001" value={nuevo.stockInicial}
                onChange={e => setNuevo(p => ({ ...p, stockInicial: e.target.value }))}
                placeholder="0" style={inputStyle}/>
            </div>
            <div>
              <label style={labelStyle}>Avisar si baja de</label>
              <input type="number" min="0" step="0.001" value={nuevo.minimo}
                onChange={e => setNuevo(p => ({ ...p, minimo: e.target.value }))}
                placeholder="Opcional" style={inputStyle}/>
            </div>
          </div>
          {error && <ErrorBox msg={error}/>}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button onClick={crear} disabled={saving} style={primaryBtn}>
              {saving ? <Loader2 size={13} className="anim-spin"/> : <Check size={13}/>} Guardar
            </button>
            <button onClick={() => setShowNew(false)} style={secondaryBtn}>Cancelar</button>
          </div>
        </div>
      )}

      {/* Lista */}
      {lista.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 40, color: 'var(--fog)', fontSize: 12, lineHeight: 1.6 }}>
          <Carrot size={32} strokeWidth={1.5} style={{ opacity: .3, marginBottom: 8 }}/><br/>
          {search ? 'Ningún insumo coincide con la búsqueda'
            : 'Aún no hay insumos. Agrega el primero con "Nuevo insumo" (ej. Limón en unidades, Papa en kg).'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {lista.map(i => <InsumoRow key={i.id} insumo={i} resumen={resumen[i.id]} periodo={periodo}/>)}
        </div>
      )}
    </div>
  )
}

function InsumoRow({ insumo, resumen, periodo }) {
  const { registrarMovimiento, updateInsumo, removeInsumo, recetas } = useInsumos()
  const [mode, setMode]   = useState(null) // null | 'mov' | 'edit'
  const [mov, setMov]     = useState({ tipo: 'compra', cantidad: '', nota: '' })
  const [edit, setEdit]   = useState(null)
  const [busy, setBusy]   = useState(false)
  const [error, setError] = useState('')
  const [okMsg, setOkMsg] = useState('')

  const bajo = insumo.minimo != null && insumo.stock <= insumo.minimo
  const r = resumen || { compra: 0, usado: 0, merma: 0, ajuste: 0 }
  const enRecetas = recetas.filter(x => x.insumoId === insumo.id).length
  const periodoLabel = PERIODOS.find(p => p.key === periodo)?.label.toLowerCase()

  async function guardarMov() {
    if (busy) return
    const q = Number(mov.cantidad)
    if (mov.cantidad === '' || !isFinite(q)) { setError('Ingresa la cantidad'); return }
    if ((mov.tipo === 'compra' || mov.tipo === 'merma') && q <= 0) { setError('La cantidad debe ser mayor a 0'); return }
    if (mov.tipo === 'ajuste' && q === 0) { setError('El ajuste no puede ser 0'); return }
    if (mov.tipo === 'conteo' && q < 0) { setError('El conteo no puede ser negativo'); return }
    setBusy(true); setError('')
    try {
      const nuevo = await registrarMovimiento(insumo.id, mov.tipo, q, mov.nota.trim() || null)
      setOkMsg(`✓ ${insumo.nombre}: ${fmtQty(insumo.stock)} → ${fmtQty(nuevo ?? insumo.stock)} ${insumo.unidad}`)
      setTimeout(() => setOkMsg(''), 5000)
      setMov({ tipo: mov.tipo, cantidad: '', nota: '' })
      setMode(null)
    } catch (err) {
      setError(insumoErrorMsg(err))
    } finally {
      setBusy(false)
    }
  }

  async function guardarEdit() {
    if (busy) return
    const minimo = edit.minimo === '' ? null : Number(edit.minimo)
    if (minimo != null && (!isFinite(minimo) || minimo < 0)) { setError('El mínimo no es válido'); return }
    const cambios = { nombre: edit.nombre, unidad: edit.unidad, minimo }
    if (insumo.costoDisponible) {
      const c = String(edit.costo ?? '').trim() === '' ? null : Number(String(edit.costo).replace(',', '.'))
      if (c != null && (!isFinite(c) || c < 0 || c > 100000)) { setError('El costo no es válido (S/ 0 a 100 000)'); return }
      cambios.costo = c == null ? null : Math.round(c * 10000) / 10000
    }
    setBusy(true); setError('')
    try {
      await updateInsumo(insumo.id, cambios)
      setMode(null)
    } catch (err) {
      setError(insumoErrorMsg(err))
    } finally {
      setBusy(false)
    }
  }

  async function eliminar() {
    const extra = enRecetas ? `\n\nOjo: se usa en ${enRecetas} receta(s); se quitará de ellas.` : ''
    if (!window.confirm(`¿Eliminar "${insumo.nombre}" y todo su historial? Esta acción no se puede deshacer.${extra}`)) return
    try { await removeInsumo(insumo.id) }
    catch (err) { alert('⚠ No se pudo eliminar: ' + insumoErrorMsg(err)) }
  }

  const opcion = MOV_OPCIONES.find(o => o.value === mov.tipo)

  return (
    <div style={{
      background: 'var(--ink2)', border: '1px solid var(--line)',
      borderLeft: `3px solid ${bajo ? '#C0392B' : '#2E8556'}`,
      borderRadius: 'var(--r2)', padding: '8px 10px',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 160px', minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--snow)', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {insumo.nombre}
            {bajo && <span style={badge('#C0392B')}>BAJO</span>}
            {enRecetas > 0 && <span style={badge('#5B7A99')}>{enRecetas} receta{enRecetas > 1 ? 's' : ''}</span>}
          </div>
          <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 3, lineHeight: 1.5 }}>
            <span style={{ color: '#2E8556' }}>Comprado {periodoLabel}: {fmtQty(r.compra)}</span>
            {' · '}<span style={{ color: '#9A6F1F' }}>Usado: {fmtQty(r.usado)}</span>
            {r.merma > 0 && <>{' · '}<span style={{ color: '#C0392B' }}>Merma: {fmtQty(r.merma)}</span></>}
            {r.ajuste !== 0 && <>{' · '}<span style={{ color: '#B7791F' }}>Ajustes: {r.ajuste > 0 ? '+' : ''}{fmtQty(r.ajuste)}</span></>}
            {insumo.minimo != null && <>{' · '}Mín: {fmtQty(insumo.minimo)}</>}
            {insumo.costo != null && <>{' · '}Costo: S/ {insumo.costo.toFixed(2)}/{insumo.unidad}</>}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 17, fontWeight: 800, color: bajo ? '#C0392B' : 'var(--snow)', lineHeight: 1 }}>
            {fmtQty(insumo.stock)}
          </div>
          <div style={{ fontSize: 9, color: 'var(--fog)', letterSpacing: .5 }}>{insumo.unidad.toUpperCase()} QUEDAN</div>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button title="Registrar compra, merma o conteo"
            onClick={() => { setMode(m => m === 'mov' ? null : 'mov'); setError('') }}
            style={{ ...iconBtn, color: '#2E8556', width: 'auto', padding: '0 8px', gap: 3, fontSize: 10, fontWeight: 800 }}>
            <Scale size={12}/> Mover
          </button>
          <button title="Editar" onClick={() => {
            setEdit({ nombre: insumo.nombre, unidad: insumo.unidad, minimo: insumo.minimo ?? '', costo: insumo.costo ?? '' })
            setMode(m => m === 'edit' ? null : 'edit'); setError('')
          }} style={{ ...iconBtn, color: 'var(--amber)' }}><Pencil size={12}/></button>
          <button title="Eliminar" onClick={eliminar} style={iconBtn}><Trash2 size={12}/></button>
        </div>
      </div>

      {okMsg && <div style={{ fontSize: 11, fontWeight: 700, color: '#2E8556', marginTop: 6 }}>{okMsg}</div>}

      {mode === 'mov' && (
        <div style={{ ...boxStyle, marginTop: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
            <div>
              <label style={labelStyle}>Tipo</label>
              <select value={mov.tipo} onChange={e => { setMov(p => ({ ...p, tipo: e.target.value })); setError('') }} style={inputStyle}>
                {MOV_OPCIONES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Cantidad ({insumo.unidad})</label>
              <input type="number" step="0.001" autoFocus value={mov.cantidad}
                onChange={e => { setMov(p => ({ ...p, cantidad: e.target.value })); setError('') }}
                onKeyDown={e => { if (e.key === 'Enter') guardarMov() }}
                placeholder="0" style={inputStyle}/>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={labelStyle}>Nota (opcional)</label>
              <input value={mov.nota} maxLength={150}
                onChange={e => setMov(p => ({ ...p, nota: e.target.value }))}
                placeholder="Ej: Mercado mayorista, se malogró…" style={inputStyle}/>
            </div>
          </div>
          <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 6 }}>
            {opcion?.hint} Stock actual: <strong>{fmtQty(insumo.stock)} {insumo.unidad}</strong>.
            {mov.tipo === 'compra' && ' Si además quieres que el gasto salga en Caja, regístrala desde la pestaña Compras.'}
          </div>
          {error && <ErrorBox msg={error}/>}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button onClick={guardarMov} disabled={busy} style={primaryBtn}>
              {busy ? <Loader2 size={13} className="anim-spin"/> : <Check size={13}/>} Guardar
            </button>
            <button onClick={() => setMode(null)} style={secondaryBtn}>Cancelar</button>
          </div>
        </div>
      )}

      {mode === 'edit' && edit && (
        <div style={{ ...boxStyle, marginTop: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={labelStyle}>Nombre</label>
              <input value={edit.nombre} maxLength={80} onChange={e => setEdit(p => ({ ...p, nombre: e.target.value }))} style={inputStyle}/>
            </div>
            <div>
              <label style={labelStyle}>Unidad</label>
              <select value={edit.unidad} onChange={e => setEdit(p => ({ ...p, unidad: e.target.value }))} style={inputStyle}>
                {(UNIDADES_INSUMO.includes(edit.unidad) ? UNIDADES_INSUMO : [edit.unidad, ...UNIDADES_INSUMO]).map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Avisar si baja de</label>
              <input type="number" min="0" step="0.001" value={edit.minimo}
                onChange={e => setEdit(p => ({ ...p, minimo: e.target.value }))} placeholder="Sin aviso" style={inputStyle}/>
            </div>
            {insumo.costoDisponible && (
              <div>
                <label style={labelStyle}>Costo por {edit.unidad} (S/)</label>
                <input type="number" min="0" step="0.01" value={edit.costo}
                  onChange={e => setEdit(p => ({ ...p, costo: e.target.value }))} placeholder="Para el margen" style={inputStyle}/>
              </div>
            )}
          </div>
          {edit.unidad !== insumo.unidad && (
            <div style={{ fontSize: 10, color: '#B7791F', marginTop: 6 }}>
              Ojo: cambiar la unidad no convierte el stock ni las recetas. Revisa ambos después.
            </div>
          )}
          {error && <ErrorBox msg={error}/>}
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button onClick={guardarEdit} disabled={busy} style={primaryBtn}>
              {busy ? <Loader2 size={13} className="anim-spin"/> : <Check size={13}/>} Guardar
            </button>
            <button onClick={() => setMode(null)} style={secondaryBtn}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  )
}

/* ──────────────────────────── RECETAS ──────────────────────────── */
function RecetasView() {
  const { insumos, recetas, setReceta, removeReceta, tableMissing } = useInsumos()
  const { effectiveMenu } = useInventory()
  const [platoId, setPlatoId] = useState('')
  const [linea, setLinea]     = useState({ insumoId: '', cantidad: '' })
  const [busy, setBusy]       = useState(false)
  const [error, setError]     = useState('')

  const platos = useMemo(() => effectiveMenu
    .slice()
    .sort((a, b) => (a.cat || '').localeCompare(b.cat || '') || a.name.localeCompare(b.name)),
  [effectiveMenu])

  const conteo = useMemo(() => {
    const m = {}
    recetas.forEach(r => { m[r.productId] = (m[r.productId] || 0) + 1 })
    return m
  }, [recetas])

  // A qué se le puede poner receta: cada plato y, si tiene tamaños, también
  // cada tamaño ('<id>~g'). Un tamaño sin receta propia usa la del plato.
  const targets = useMemo(() => platos.flatMap(p => {
    const id = String(p.id).toLowerCase()
    const base = {
      key: id, cat: p.cat, plato: p, isBase: true,
      name: hasVariants(p) ? `${p.name} — receta general` : p.name,
    }
    if (!hasVariants(p)) return [base]
    return [base, ...p.variants.map(v => ({
      key: variantLineId(id, v.k), cat: p.cat, plato: p, isBase: false,
      name: `${p.name} · ${v.label}`,
    }))]
  }), [platos])

  const key = String(platoId).toLowerCase()
  const target = targets.find(t => t.key === key)
  const lineas = recetas
    .filter(r => r.productId === key)
    .map(r => ({ ...r, insumo: insumos.find(i => i.id === r.insumoId) }))
    .filter(r => r.insumo)
    .sort((a, b) => a.insumo.nombre.localeCompare(b.insumo.nombre))

  const insumoSel = insumos.find(i => i.id === linea.insumoId)
  const conRecetaSet = useMemo(() => new Set(recetas.map(r => r.productId)), [recetas])
  const sinReceta = platos.filter(p => !platoTieneReceta(p, conRecetaSet)).length

  async function agregar() {
    if (busy || !target) return
    if (!linea.insumoId) { setError('Elige un insumo'); return }
    setBusy(true); setError('')
    try {
      await setReceta(target.key, linea.insumoId, linea.cantidad)
      setLinea({ insumoId: '', cantidad: '' })
    } catch (err) {
      setError(insumoErrorMsg(err))
    } finally {
      setBusy(false)
    }
  }

  async function cambiarCantidad(r, valor) {
    const q = Number(valor)
    if (!isFinite(q) || q <= 0 || q === r.cantidad) return
    try { await setReceta(target.key, r.insumoId, q) }
    catch (err) { alert('⚠ ' + insumoErrorMsg(err)) }
  }

  async function quitar(r) {
    if (!window.confirm(`¿Quitar ${r.insumo.nombre} de la receta de ${target?.name}?`)) return
    try { await removeReceta(r.id) }
    catch (err) { alert('⚠ ' + insumoErrorMsg(err)) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--fog)', lineHeight: 1.5 }}>
        Indica cuánto de cada insumo lleva <strong>UNA porción</strong> del plato. Cada vez que se venda
        (POS, Externos o mesero) el sistema descuenta esas cantidades solo.
        {platos.length > 0 && <> · <strong>{sinReceta}</strong> de {platos.length} platos aún sin receta.</>}
      </div>

      <div>
        <label style={labelStyle}>Plato / producto</label>
        <select value={platoId} onChange={e => { setPlatoId(e.target.value); setError('') }} style={inputStyle}>
          <option value="">— Elige un plato —</option>
          {targets.map(t => {
            const n = conteo[t.key] || 0
            const vacio = !t.isBase ? ' · usa la receta general' : ' · sin receta'
            return <option key={t.key} value={t.key}>{t.isBase ? '' : '   ↳ '}{t.name} ({t.cat}){n ? ` · ${n} insumo${n > 1 ? 's' : ''}` : vacio}</option>
          })}
        </select>
      </div>

      {target && (
        <div style={boxStyle}>
          <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--snow)', marginBottom: 8 }}>
            <ChefHat size={14} style={{ verticalAlign: -2, marginRight: 4 }}/>{target.name}
          </div>
          {hasVariants(target.plato) && (
            <div style={{ fontSize: 10, color: 'var(--fog)', marginBottom: 8, lineHeight: 1.5 }}>
              {target.isBase
                ? 'Esta receta se usa para los tamaños que no tengan receta propia.'
                : 'Receta solo para este tamaño. Si la dejas vacía, se usa la receta general del plato.'}
            </div>
          )}

          {lineas.length === 0 ? (
            <div style={{ fontSize: 11, color: 'var(--fog)', marginBottom: 8 }}>Este plato aún no tiene insumos.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
              {lineas.map(r => (
                <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--ink2)', borderRadius: 6, padding: '6px 8px' }}>
                  <span style={{ flex: 1, fontSize: 12, fontWeight: 700, color: 'var(--snow)' }}>{r.insumo.nombre}</span>
                  <input
                    key={`${r.id}-${r.cantidad}`}
                    type="number" min="0" step="0.001" defaultValue={r.cantidad}
                    onBlur={e => cambiarCantidad(r, e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                    style={{ ...inputStyle, width: 90, textAlign: 'right' }}
                  />
                  <span style={{ fontSize: 11, color: 'var(--fog)', width: 60 }}>{r.insumo.unidad}</span>
                  <button title="Quitar" onClick={() => quitar(r)} style={iconBtn}><Trash2 size={12}/></button>
                </div>
              ))}
            </div>
          )}

          {insumos.length === 0 ? (
            <div style={{ fontSize: 11, color: '#B7791F' }}>Primero crea insumos en la pestaña Inventario.</div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr auto', gap: 8, alignItems: 'end' }}>
                <div>
                  <label style={labelStyle}>Agregar insumo</label>
                  <select value={linea.insumoId} onChange={e => { setLinea(p => ({ ...p, insumoId: e.target.value })); setError('') }} style={inputStyle}>
                    <option value="">— Elige —</option>
                    {insumos.map(i => <option key={i.id} value={i.id}>{i.nombre} ({i.unidad})</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Cantidad{insumoSel ? ` (${insumoSel.unidad})` : ''}</label>
                  <input type="number" min="0" step="0.001" value={linea.cantidad}
                    onChange={e => { setLinea(p => ({ ...p, cantidad: e.target.value })); setError('') }}
                    onKeyDown={e => { if (e.key === 'Enter') agregar() }}
                    placeholder="Ej: 0.25" style={inputStyle}/>
                </div>
                <button onClick={agregar} disabled={busy || tableMissing} style={{ ...primaryBtn, height: 34 }}>
                  {busy ? <Loader2 size={13} className="anim-spin"/> : <Plus size={13}/>} Agregar
                </button>
              </div>
              {insumoSel && (
                <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 6 }}>
                  Escribe la cantidad en <strong>{insumoSel.unidad}</strong>
                  {insumoSel.unidad === 'kg' && ' (ej. 250 g = 0.25)'}
                  {insumoSel.unidad === 'L' && ' (ej. 100 mL = 0.1)'}.
                  Si el insumo ya estaba en la receta, se reemplaza la cantidad.
                </div>
              )}
            </>
          )}
          {error && <ErrorBox msg={error}/>}
        </div>
      )}
    </div>
  )
}

/* ───────────────────────────── CONTEO ───────────────────────────── */
// Conteo físico de TODOS los insumos en una sola pantalla: se escribe lo que
// realmente hay y el sistema corrige el stock y deja la diferencia en el
// historial. Así las recetas imperfectas o mermas no anotadas se corrigen.
function ConteoView() {
  const { insumos, registrarMovimiento, tableMissing } = useInsumos()
  const [valores, setValores] = useState({})
  const [busy, setBusy]       = useState(false)
  const [error, setError]     = useState('')
  const [resultado, setResultado] = useState(null)

  const filas = insumos.map(i => {
    const raw = valores[i.id]
    const contado = raw === undefined || raw === '' ? null : Number(raw)
    const valido = contado === null || (isFinite(contado) && contado >= 0 && contado <= 1000000)
    const dif = contado !== null && valido ? Math.round((contado - i.stock) * 1000) / 1000 : null
    return { ...i, raw, contado, valido, dif }
  })
  const cambios = filas.filter(f => f.contado !== null && f.valido && f.dif !== 0)
  const invalidos = filas.filter(f => !f.valido)

  async function guardar() {
    if (busy) return
    if (invalidos.length) { setError(`Revisa la cantidad de: ${invalidos.map(f => f.nombre).join(', ')}`); return }
    if (!cambios.length) { setError('No hay diferencias que guardar (escribe lo que contaste en cada insumo).'); return }
    if (!window.confirm(`Se actualizará el stock de ${cambios.length} insumo(s) con lo contado. ¿Continuar?`)) return
    setBusy(true); setError(''); setResultado(null)
    const ok = [], fallos = []
    for (const f of cambios) {
      try {
        await registrarMovimiento(f.id, 'conteo', f.contado, 'Conteo físico')
        ok.push(f)
      } catch (err) {
        fallos.push(`${f.nombre} (${insumoErrorMsg(err)})`)
      }
    }
    setValores(prev => {
      const next = { ...prev }
      ok.forEach(f => { delete next[f.id] })
      return next
    })
    setResultado({ ok, fallos })
    setBusy(false)
  }

  if (!insumos.length) {
    return (
      <div style={{ textAlign: 'center', padding: 40, color: 'var(--fog)', fontSize: 12 }}>
        <ClipboardCheck size={32} strokeWidth={1.5} style={{ opacity: .3, marginBottom: 8 }}/><br/>
        Primero crea insumos en la pestaña Inventario.
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--fog)', lineHeight: 1.5 }}>
        Cuenta lo que realmente hay en cocina/almacén y escríbelo. Deja en blanco lo que no contaste.
        El sistema corrige el stock y guarda la diferencia en el historial. Recomendado: al cerrar el día
        o una vez por semana.
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        {filas.map(f => (
          <div key={f.id} style={{
            display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto auto', gap: 8, alignItems: 'center',
            background: 'var(--ink2)', border: '1px solid var(--line)', borderRadius: 'var(--r2)', padding: '6px 10px',
          }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--snow)' }}>{f.nombre}</div>
              <div style={{ fontSize: 10, color: 'var(--fog)' }}>Sistema: {fmtQty(f.stock)} {f.unidad}</div>
            </div>
            <input
              type="number" min="0" step="0.001"
              value={f.raw ?? ''}
              onChange={e => { const v = e.target.value; setValores(p => ({ ...p, [f.id]: v })); setError('') }}
              placeholder="Contado"
              style={{ ...inputStyle, width: 100, textAlign: 'right', borderColor: f.valido ? 'var(--line2)' : '#C0392B' }}
            />
            <div style={{
              width: 90, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 800,
              color: f.dif == null || f.dif === 0 ? 'var(--fog)' : f.dif > 0 ? '#2E8556' : '#C0392B',
            }}>
              {f.dif == null ? '—' : f.dif === 0 ? '= igual' : `${f.dif > 0 ? '+' : ''}${fmtQty(f.dif)}`}
            </div>
          </div>
        ))}
      </div>

      {error && <ErrorBox msg={error}/>}
      {resultado && (
        <div style={{ fontSize: 11, lineHeight: 1.5 }}>
          {resultado.ok.length > 0 && (
            <div style={{ color: '#2E8556', fontWeight: 700 }}>
              ✓ Conteo guardado: {resultado.ok.map(f => `${f.nombre} ${f.dif > 0 ? '+' : ''}${fmtQty(f.dif)} ${f.unidad}`).join(' · ')}
            </div>
          )}
          {resultado.fallos.length > 0 && (
            <div style={{ color: '#C0392B' }}>⚠ No se guardó: {resultado.fallos.join(' · ')}</div>
          )}
        </div>
      )}

      <div>
        <button onClick={guardar} disabled={busy || tableMissing} style={{ ...primaryBtn, opacity: tableMissing ? .5 : 1 }}>
          {busy ? <Loader2 size={13} className="anim-spin"/> : <Check size={13}/>}
          Guardar conteo{cambios.length ? ` (${cambios.length})` : ''}
        </button>
      </div>
    </div>
  )
}

/* ─────────────────────────── MOVIMIENTOS ─────────────────────────── */
function MovimientosView() {
  const { insumos, movimientos } = useInsumos()
  const [insumoId, setInsumoId] = useState('')
  const [tipo, setTipo]         = useState('')
  const [limite, setLimite]     = useState(200)

  const byId = useMemo(() => Object.fromEntries(insumos.map(i => [i.id, i])), [insumos])
  const lista = movimientos.filter(m =>
    (!insumoId || m.insumoId === insumoId) && (!tipo || m.tipo === tipo) && byId[m.insumoId])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <select value={insumoId} onChange={e => setInsumoId(e.target.value)} style={inputStyle}>
          <option value="">Todos los insumos</option>
          {insumos.map(i => <option key={i.id} value={i.id}>{i.nombre}</option>)}
        </select>
        <select value={tipo} onChange={e => setTipo(e.target.value)} style={inputStyle}>
          <option value="">Todos los tipos</option>
          {Object.entries(TIPOS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </div>
      <div style={{ fontSize: 10, color: 'var(--fog)' }}>Últimos 30 días · {lista.length} movimiento(s)</div>

      {lista.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 40, color: 'var(--fog)', fontSize: 12 }}>
          <History size={32} strokeWidth={1.5} style={{ opacity: .3, marginBottom: 8 }}/><br/>Sin movimientos
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {lista.slice(0, limite).map(m => {
            const ins = byId[m.insumoId]
            const t = TIPOS[m.tipo] || { label: m.tipo, color: 'var(--fog)' }
            return (
              <div key={m.id} style={{
                display: 'flex', alignItems: 'center', gap: 8,
                background: 'var(--ink2)', border: '1px solid var(--line)',
                borderLeft: `3px solid ${t.color}`, borderRadius: 'var(--r2)', padding: '6px 10px',
              }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--snow)' }}>
                    {ins.nombre} <span style={badge(t.color)}>{t.label}</span>
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 2 }}>
                    {formatDate(m.createdAt)}
                    {m.referencia && ` · ${m.referencia}`}
                    {m.createdBy && ` · ${m.createdBy}`}
                  </div>
                </div>
                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <div style={{ fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 800, color: m.cantidad >= 0 ? '#2E8556' : '#C0392B' }}>
                    {m.cantidad > 0 ? '+' : ''}{fmtQty(m.cantidad)} {ins.unidad}
                  </div>
                  {m.stockResultante != null && (
                    <div style={{ fontSize: 9, color: 'var(--fog)' }}>quedó: {fmtQty(m.stockResultante)}</div>
                  )}
                </div>
              </div>
            )
          })}
          {lista.length > limite && (
            <button onClick={() => setLimite(l => l + 200)} style={{ ...secondaryBtn, alignSelf: 'center' }}>Ver más</button>
          )}
        </div>
      )}
    </div>
  )
}

/* ───────────────────────────── Estilos ───────────────────────────── */
function ErrorBox({ msg }) {
  return (
    <div style={{
      background: 'rgba(192,57,43,.12)', border: '1px solid rgba(192,57,43,.3)',
      borderRadius: 8, padding: '7px 10px', fontSize: 12, color: '#C0392B', marginTop: 8,
      display: 'flex', alignItems: 'center', gap: 5,
    }}><AlertTriangle size={13}/> {msg}</div>
  )
}

const badge = color => ({
  fontSize: 9, fontWeight: 800, letterSpacing: .4, color,
  border: `1px solid ${color}`, borderRadius: 10, padding: '1px 6px',
})

const chipStyle = {
  display: 'inline-flex', alignItems: 'center', gap: 5,
  padding: '6px 12px', borderRadius: 20, border: '1px solid var(--line2)',
  fontSize: 11, fontWeight: 700, cursor: 'pointer', transition: 'all .15s',
}

const statCardStyle = {
  flex: '1 1 120px', background: 'var(--ink3)', border: '1px solid var(--line)',
  borderRadius: 'var(--r2)', padding: '8px 10px', textAlign: 'center',
}

const boxStyle = {
  border: '1px dashed var(--line2)', borderRadius: 8, padding: '10px', background: 'var(--ink3)',
}

const labelStyle = {
  display: 'block', fontSize: 9, fontWeight: 700, letterSpacing: 1.5,
  textTransform: 'uppercase', color: 'var(--fog)', marginBottom: 4,
}

const inputStyle = {
  width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
  borderRadius: 8, padding: '8px 10px', color: 'var(--snow)',
  fontSize: 12, outline: 'none', boxSizing: 'border-box',
}

const primaryBtn = {
  display: 'inline-flex', alignItems: 'center', gap: 5,
  padding: '8px 14px', borderRadius: 'var(--r2)', border: 'none',
  background: '#8A6418', color: '#fff',
  fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
}

const secondaryBtn = {
  padding: '8px 14px', borderRadius: 'var(--r2)', border: '1px solid var(--line2)',
  background: 'transparent', color: 'var(--fog)', fontWeight: 700, fontSize: 12, cursor: 'pointer',
}

const iconBtn = {
  width: 28, height: 28, borderRadius: 6, border: '1px solid var(--line2)',
  background: 'var(--ink3)', color: '#C0392B', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
}
