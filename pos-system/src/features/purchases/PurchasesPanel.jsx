import { useState, useMemo } from 'react'
import { useExpenses } from '@/features/expenses/ExpensesContext'
import { useAuth } from '@/features/auth/AuthContext'
import { useInventory } from '@/features/inventory/InventoryContext'
import { useInsumos, insumoErrorMsg } from '@/features/insumos/InsumosContext'
import { formatPEN } from '@/utils/currency'
import { formatDate } from '@/utils/dates'
import { Skeleton } from '@/components/Loader'
import { AlertTriangle, Loader2, ShoppingCart, Trash2, PackagePlus, Carrot } from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   COMPRAS — registro de insumos comprados para la preparación de platos
   ══════════════════════════════════════════════════════════════════
   NO es un sistema nuevo ni una tabla nueva — es una puerta de entrada
   especializada al mismo sistema de Egresos que ya existe y ya está
   probado: 'Insumos' es, desde siempre, la primera categoría de
   EXPENSE_CATEGORIES (ver ExpensesContext.jsx). Cada "compra" registrada
   aquí es, para la base de datos, un egreso normal con categoria:
   'Insumos' — por eso, automáticamente y sin código adicional:
     - Resta del neto de caja igual que cualquier otro egreso (ver
       DashboardOverview/CashierPanel, que ya restan `totalToday` de
       los ingresos).
     - Aparece también en la pestaña Egresos (junto a Servicios,
       Personal, etc.) — Compras es un ATAJO, no un catálogo aparte.
     - Queda auditado igual (DB.logAudit ya corre dentro de
       addExpense/deleteExpense).
     - Entra en el reporte PDF del día (generateDailySalesReport ya
       recibe `expenses` completo).
     - Se archiva igual al Cerrar Caja (archiveActive ya lo cubre).
   Lo único que agrega este panel es una FORMA más natural de cargar
   una compra de insumo (producto, proveedor, cantidad/unidad, monto)
   en vez del formulario genérico de "concepto/monto". Proveedor y
   cantidad no son columnas nuevas en la base de datos — se guardan
   como texto estructurado dentro del mismo campo `notas` que Egresos
   ya tiene, así que no hace falta ninguna migración para que esto
   funcione. ══════════════════════════════════════════════════════ */

const PM_OPTIONS = [
  { value: '',         label: 'Sin especificar' },
  { value: 'efectivo', label: '💵 Efectivo' },
  { value: 'yape',     label: '📱 Yape' },
  { value: 'plin',     label: '📱 Plin' },
  { value: 'tarjeta',  label: '💳 Tarjeta' },
]

const UNIT_OPTIONS = ['kg', 'g', 'L', 'mL', 'unidades', 'cajas', 'sacos', 'otro']

const EMPTY_FORM = { insumo: '', proveedor: '', cantidad: '', unidad: 'kg', monto: '', metodoPago: '', notas: '', stockItemId: '', stockQty: '', insumoId: '', insumoQty: '' }

// Marca que identifica en el historial una compra que sumó unidades al stock.
const STOCK_MARK = 'Stock +'
// Marca que identifica una compra que sumó cantidad a un insumo.
const INSUMO_MARK = 'Insumo +'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fmtNum(n) {
  const v = Number(n)
  return isFinite(v) ? v.toLocaleString('es-PE', { maximumFractionDigits: 3 }) : '0'
}

function buildNotas({ proveedor, cantidad, unidad, notas }, stockInfo) {
  const parts = []
  if (proveedor.trim()) parts.push(`Proveedor: ${proveedor.trim()}`)
  const cant = Number(cantidad)
  if (cantidad && isFinite(cant) && cant > 0) parts.push(`Cantidad: ${cant}${unidad ? ' ' + unidad : ''}`)
  if (stockInfo) parts.push(`${STOCK_MARK}${stockInfo.qty} → ${stockInfo.name}`)
  if (notas.trim()) parts.push(notas.trim())
  return parts.join(' · ') || null
}

export default function PurchasesPanel() {
  const { expenses, loading, tableMissing, addExpense, deleteExpense } = useExpenses()
  const { user } = useAuth()
  const { effectiveMenu, adjustStock } = useInventory()
  // Insumos (materia prima). Si el módulo no está activado, `insumosOn` es
  // false y el bloque "Sumar a insumos" simplemente no se muestra.
  const { enabled: insumosEnabled, loading: insumosLoading, insumos, registrarMovimiento } = useInsumos()
  const insumosOn = insumosEnabled && !insumosLoading

  // Productos a los que se les puede sumar stock (catálogo de Stock).
  const stockProducts = useMemo(() => effectiveMenu
    .filter(i => i.source === 'custom')
    .slice()
    .sort((a, b) => (a.cat || '').localeCompare(b.cat || '') || a.name.localeCompare(b.name)),
  [effectiveMenu])

  const [form, setForm]         = useState(EMPTY_FORM)
  const [error, setError]       = useState('')
  const [saving, setSaving]     = useState(false)
  const [savedMsg, setSavedMsg] = useState('')
  const [search, setSearch]     = useState('')

  // Compras = egresos activos (no archivados) con categoria 'Insumos'.
  // El resto de categorías (Servicios, Personal, etc.) sigue viviendo
  // solo en la pestaña Egresos — esta vista es a propósito solo insumos.
  const compras = useMemo(() => expenses.filter(e => e.categoria === 'Insumos'), [expenses])

  const filtered = search
    ? compras.filter(c => c.concepto.toLowerCase().includes(search.toLowerCase()) || (c.notas || '').toLowerCase().includes(search.toLowerCase()))
    : compras

  const totalHoy = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0)
    return compras.filter(c => new Date(c.fecha) >= start).reduce((s, c) => s + (c.monto || 0), 0)
  }, [compras])

  function setField(key, val) { setForm(p => ({ ...p, [key]: val })); setError('') }

  async function handleSubmit() {
    if (saving) return
    const insumo = form.insumo.trim()
    if (!insumo) { setError('Ingresa qué insumo/producto compraste'); return }
    const monto = Number(form.monto)
    if (!isFinite(monto) || monto <= 0) { setError('Ingresa un monto válido mayor a 0'); return }

    // Sumar al stock (opcional) — se valida ANTES de guardar nada.
    let stockItem = null
    let stockQty  = 0
    if (form.stockItemId) {
      stockItem = stockProducts.find(p => p.id === form.stockItemId) || null
      if (!stockItem) { setError('El producto elegido ya no existe en Stock — elige otro'); return }
      stockQty = Number(form.stockQty)
      if (!Number.isInteger(stockQty) || stockQty < 1 || stockQty > 100000) {
        setError('Ingresa cuántas unidades sumar al stock (número entero mayor a 0)'); return
      }
    }

    // Sumar a insumos (opcional) — también se valida ANTES de guardar nada.
    let insumoItem = null
    let insumoQty  = 0
    if (insumosOn && form.insumoId) {
      insumoItem = insumos.find(i => i.id === form.insumoId) || null
      if (!insumoItem) { setError('El insumo elegido ya no existe — elige otro'); return }
      insumoQty = Number(form.insumoQty)
      if (!isFinite(insumoQty) || insumoQty <= 0 || insumoQty > 1000000) {
        setError(`Ingresa cuánto sumar a ${insumoItem.nombre} (en ${insumoItem.unidad}, mayor a 0)`); return
      }
    }

    setSaving(true)
    setError('')
    let compraGuardada = false
    try {
      // 1. La compra se guarda igual que siempre (egreso 'Insumos').
      const egresoId = await addExpense({
        concepto:   insumo,
        monto,
        categoria:  'Insumos',
        metodoPago: form.metodoPago,
        notas:      [
          buildNotas(form, stockItem ? { qty: stockQty, name: stockItem.name } : null),
          insumoItem ? `${INSUMO_MARK}${fmtNum(insumoQty)} ${insumoItem.unidad} → ${insumoItem.nombre}` : null,
        ].filter(Boolean).join(' · ') || null,
        createdBy:  user?.name || null,
      })
      compraGuardada = true
      setForm(EMPTY_FORM)

      // 2. Solo si la compra se guardó, se suman las unidades al stock.
      const msgs = ['✓ Compra registrada']
      if (stockItem) {
        const antes = stockItem.stock
        const despues = await adjustStock(stockItem, stockQty)
        msgs.push(`${stockItem.name}: ${antes ?? 0} → ${despues ?? (antes ?? 0) + stockQty} en stock`)
      }

      // 3. Y se suma al insumo. Un fallo aquí no deshace la compra. Se enlaza
      //    con la compra (egresoId) para que, si luego se elimina, la base
      //    de datos reste sola lo que sumó.
      if (insumoItem) {
        try {
          const linkId = typeof egresoId === 'string' && UUID_RE.test(egresoId) ? egresoId : null
          const despues = await registrarMovimiento(insumoItem.id, 'compra', insumoQty, `Compra: ${insumo}`, linkId)
          msgs.push(`${insumoItem.nombre}: ${fmtNum(insumoItem.stock)} → ${fmtNum(despues ?? insumoItem.stock + insumoQty)} ${insumoItem.unidad}`)
        } catch (e) {
          setError(`La compra SÍ se registró, pero no se pudo sumar a "${insumoItem.nombre}" (${insumoErrorMsg(e)}). Súmalo desde la pestaña Insumos → Mover → Compra.`)
        }
      }

      setSavedMsg(msgs.join(' · '))
      setTimeout(() => setSavedMsg(''), msgs.length > 1 ? 6000 : 3000)
    } catch (err) {
      setError(compraGuardada
        ? `La compra SÍ se registró, pero no se pudo sumar al stock (${err?.message || 'error desconocido'}). Ajusta el stock de "${stockItem?.name}" desde la pestaña Stock.${insumoItem ? ` Revisa también "${insumoItem.nombre}" en Insumos.` : ''}`
        : (err?.message || 'No se pudo guardar la compra'))
    } finally {
      setSaving(false)
    }
  }

  function handleStockItem(id) {
    setForm(p => {
      const prod = stockProducts.find(x => x.id === id)
      // Si aún no escribió el insumo, se completa con el nombre del producto.
      const insumo = !p.insumo.trim() && prod ? prod.name : p.insumo
      return { ...p, stockItemId: id, insumo, stockQty: id ? p.stockQty : '' }
    })
    setError('')
  }

  function handleInsumoItem(id) {
    setForm(p => {
      const ins = insumos.find(x => x.id === id)
      const insumo = !p.insumo.trim() && ins ? ins.nombre : p.insumo
      // Si la cantidad comprada está en la misma unidad del insumo, se propone.
      const sugerida = ins && p.cantidad && p.unidad === ins.unidad ? p.cantidad : ''
      return { ...p, insumoId: id, insumo, insumoQty: id ? (p.insumoQty || sugerida) : '' }
    })
    setError('')
  }

  async function handleDelete(id) {
    const compra = compras.find(c => c.id === id)
    const sumoStock  = (compra?.notas || '').includes(STOCK_MARK)
    const sumoInsumo = (compra?.notas || '').includes(INSUMO_MARK)
    let msg = '¿Eliminar esta compra? Esta acción no se puede deshacer.'
    if (sumoStock)  msg += '\n\nOjo: las unidades que esta compra sumó al stock NO se restan solas — si corresponde, corrígelo en la pestaña Stock.'
    if (sumoInsumo) msg += '\n\nLo que esta compra sumó al insumo se restará automáticamente.'
    if (!window.confirm(msg)) return
    try {
      await deleteExpense(id)
    } catch (err) {
      alert('⚠ No se pudo eliminar: ' + (err?.message || 'error desconocido'))
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>

      {tableMissing && (
        <div style={{
          margin: '10px 14px 0', padding: '10px 12px', flexShrink: 0,
          background: 'rgba(183,121,31,.1)', border: '1px solid rgba(183,121,31,.3)',
          borderRadius: 8, fontSize: 11, color: '#B7791F', lineHeight: 1.5,
          display: 'flex', gap: 6,
        }}>
          <AlertTriangle size={13} style={{flexShrink:0, marginTop: 1}}/>
          <span>La tabla <strong>egresos</strong> aún no existe en Supabase (Compras usa la misma
          tabla que Egresos). Ejecuta el script SQL incluido al final de
          <code> src/services/supabase.js</code> (sección "Egresos / Gastos") en el SQL Editor.</span>
        </div>
      )}

      {/* Resumen */}
      <div style={{
        display: 'flex', gap: 8, padding: '10px 14px',
        borderBottom: '1px solid var(--line)', flexShrink: 0, flexWrap: 'wrap',
      }}>
        {[
          { label: 'Gastado en insumos hoy', val: formatPEN(totalHoy),     color: '#C0392B' },
          { label: 'Compras registradas',    val: compras.length,          color: 'var(--amber)' },
        ].map(s => (
          <div key={s.label} style={{
            flex: '1 1 140px', background: 'var(--ink3)', border: '1px solid var(--line)',
            borderRadius: 'var(--r2)', padding: '8px 10px', textAlign: 'center',
          }}>
            <div style={{ fontFamily: 'var(--display)', fontSize: 20, color: s.color, lineHeight: 1 }}>{s.val}</div>
            <div style={{ fontSize: 9, color: 'var(--fog)', marginTop: 2, letterSpacing: .5 }}>{s.label.toUpperCase()}</div>
          </div>
        ))}
      </div>

      {/* Formulario */}
      <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8, marginBottom: 8 }}>
          <div>
            <label style={labelStyle}>Insumo / producto comprado *</label>
            <input
              value={form.insumo}
              onChange={e => setField('insumo', e.target.value)}
              placeholder="Ej: Pollo, Papa, Aceite, Gas..."
              style={inputStyle}
              maxLength={120}
            />
          </div>
          <div>
            <label style={labelStyle}>Monto (S/) *</label>
            <input
              type="number" min="0" step="0.10"
              value={form.monto}
              onChange={e => setField('monto', e.target.value)}
              placeholder="0.00"
              style={inputStyle}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 8 }}>
          <div>
            <label style={labelStyle}>Proveedor (opcional)</label>
            <input
              value={form.proveedor}
              onChange={e => setField('proveedor', e.target.value)}
              placeholder="Ej: Pollería San Juan"
              style={inputStyle}
              maxLength={80}
            />
          </div>
          <div>
            <label style={labelStyle}>Cantidad (opcional)</label>
            <input
              type="number" min="0" step="0.01"
              value={form.cantidad}
              onChange={e => setField('cantidad', e.target.value)}
              placeholder="0"
              style={inputStyle}
            />
          </div>
          <div>
            <label style={labelStyle}>Unidad</label>
            <select value={form.unidad} onChange={e => setField('unidad', e.target.value)} style={inputStyle}>
              {UNIT_OPTIONS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8, marginBottom: 8 }}>
          <div>
            <label style={labelStyle}>Método de pago</label>
            <select value={form.metodoPago} onChange={e => setField('metodoPago', e.target.value)} style={inputStyle}>
              {PM_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label style={labelStyle}>Notas (opcional)</label>
            <input
              value={form.notas}
              onChange={e => setField('notas', e.target.value)}
              placeholder="Detalle adicional…"
              style={inputStyle}
              maxLength={200}
            />
          </div>
        </div>

        {/* Sumar al stock (opcional) — p. ej. 2 cajas de cerveza = 48 unidades */}
        <div style={{
          border: '1px dashed var(--line2)', borderRadius: 8, padding: '8px 10px', marginBottom: 8,
          background: form.stockItemId ? 'rgba(46,133,86,.06)' : 'transparent',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, fontWeight: 800, color: '#2E8556', letterSpacing: .5, marginBottom: 6 }}>
            <PackagePlus size={12}/> SUMAR AL STOCK (opcional)
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
            <div>
              <label style={labelStyle}>Producto de Stock</label>
              <select value={form.stockItemId} onChange={e => handleStockItem(e.target.value)} style={inputStyle}>
                <option value="">— No sumar al stock —</option>
                {stockProducts.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.cat}) · stock: {p.stock === null ? '∞' : p.stock}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Unidades a sumar</label>
              <input
                type="number" min="1" step="1"
                value={form.stockQty}
                onChange={e => setField('stockQty', e.target.value)}
                placeholder={form.stockItemId ? 'Ej: 48' : '—'}
                disabled={!form.stockItemId}
                style={{ ...inputStyle, opacity: form.stockItemId ? 1 : .5 }}
              />
            </div>
          </div>
          {form.stockItemId && (
            <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 6, lineHeight: 1.4 }}>
              Pon las unidades que se venden sueltas (p. ej. 2 cajas de 24 cervezas = 48). Se suman al registrar la compra.
            </div>
          )}
        </div>

        {/* Sumar a insumos (opcional) — p. ej. 10 kg de limón para la cocina */}
        {insumosOn && (
          <div style={{
            border: '1px dashed var(--line2)', borderRadius: 8, padding: '8px 10px', marginBottom: 8,
            background: form.insumoId ? 'rgba(91,122,153,.06)' : 'transparent',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, fontWeight: 800, color: '#5B7A99', letterSpacing: .5, marginBottom: 6 }}>
              <Carrot size={12}/> SUMAR A INSUMOS (opcional)
            </div>
            {insumos.length === 0 ? (
              <div style={{ fontSize: 10, color: 'var(--fog)', lineHeight: 1.4 }}>
                Aún no hay insumos creados. Créalos en la pestaña Insumos para llevar cuánto se usa y cuánto queda.
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
                  <div>
                    <label style={labelStyle}>Insumo</label>
                    <select value={form.insumoId} onChange={e => handleInsumoItem(e.target.value)} style={inputStyle}>
                      <option value="">— No sumar a insumos —</option>
                      {insumos.map(i => (
                        <option key={i.id} value={i.id}>{i.nombre} · quedan {fmtNum(i.stock)} {i.unidad}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={labelStyle}>Cantidad a sumar{form.insumoId ? ` (${insumos.find(i => i.id === form.insumoId)?.unidad || ''})` : ''}</label>
                    <input
                      type="number" min="0" step="0.001"
                      value={form.insumoQty}
                      onChange={e => setField('insumoQty', e.target.value)}
                      placeholder={form.insumoId ? 'Ej: 10' : '—'}
                      disabled={!form.insumoId}
                      style={{ ...inputStyle, opacity: form.insumoId ? 1 : .5 }}
                    />
                  </div>
                </div>
                {form.insumoId && (
                  <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 6, lineHeight: 1.4 }}>
                    Escribe la cantidad en la unidad del insumo. Se suma al registrar la compra.
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {error && (
          <div style={{
            background: 'rgba(192,57,43,.12)', border: '1px solid rgba(192,57,43,.3)',
            borderRadius: 8, padding: '8px 12px', fontSize: 12, color: '#C0392B', marginBottom: 8,
            display: 'flex', alignItems: 'center', gap: 5,
          }}><AlertTriangle size={13}/> {error}</div>
        )}

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            onClick={handleSubmit}
            disabled={saving}
            style={{
              padding: '9px 18px', borderRadius: 'var(--r2)', border: 'none',
              background: saving ? 'var(--ink3)' : '#8A6418',
              color: saving ? 'var(--fog)' : '#fff', fontWeight: 800, fontSize: 12,
              cursor: saving ? 'not-allowed' : 'pointer', letterSpacing: .3,
              display: 'flex', alignItems: 'center', gap: 6,
            }}
          >
            {saving ? <><Loader2 size={13} style={{animation:'spin .8s linear infinite'}}/> Guardando…</> : <><ShoppingCart size={13}/> Registrar Compra</>}
          </button>
          {savedMsg && (
            <span style={{ fontSize: 11, fontWeight: 700, color: '#2E8556' }}>{savedMsg}</span>
          )}
        </div>
      </div>

      {/* Búsqueda */}
      <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="🔍 Buscar compra..."
          style={{
            width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
            borderRadius: 8, padding: '7px 12px', color: 'var(--snow)',
            fontSize: 13, outline: 'none',
          }}
        />
      </div>

      {/* Historial */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px' }}>
        {loading ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} height={50} />)}
          </div>
        ) : filtered.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 40, color: 'var(--fog)' }}>
            <ShoppingCart size={32} strokeWidth={1.5} style={{opacity: .3, marginBottom: 8}}/>
            {tableMissing ? 'Módulo de compras no configurado aún' : 'Sin compras de insumos registradas'}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {filtered.map(c => (
              <div key={c.id} style={{
                display: 'flex', alignItems: 'center', gap: 8,
                background: 'var(--ink2)', border: '1px solid var(--line)',
                borderLeft: '3px solid #B7791F',
                borderRadius: 'var(--r2)', padding: '8px 10px',
              }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--snow)' }}>{c.concepto}</span>
                  <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 2 }}>
                    {formatDate(c.fecha)}
                    {c.metodoPago && ` · ${PM_OPTIONS.find(p => p.value === c.metodoPago)?.label || c.metodoPago}`}
                    {c.notas && ` · ${c.notas}`}
                  </div>
                </div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 700, color: '#C0392B', whiteSpace: 'nowrap' }}>
                  −{formatPEN(c.monto)}
                </div>
                <button onClick={() => handleDelete(c.id)} title="Eliminar" style={iconBtnStyle}><Trash2 size={13}/></button>
              </div>
            ))}
          </div>
        )}
        <div style={{ height: 20 }} />
      </div>
    </div>
  )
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

const iconBtnStyle = {
  width: 26, height: 26, borderRadius: 6, border: '1px solid var(--line2)',
  background: 'var(--ink3)', color: '#C0392B', fontSize: 11, cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
}
