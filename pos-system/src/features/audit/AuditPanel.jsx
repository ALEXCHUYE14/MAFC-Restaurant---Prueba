import { useState, useEffect, useMemo, useCallback } from 'react'
import { DB } from '@/services/supabase'
import { formatPEN } from '@/utils/currency'
import { formatDate } from '@/utils/dates'
import { Skeleton } from '@/components/Loader'
import {
  Tag, Unlock, Lock, Receipt, Pencil, Trash2, PlusCircle, EyeOff, Store,
  Armchair, ChefHat, KeyRound, Circle, AlertTriangle, ShieldAlert, Info, ArrowLeftRight,
} from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   AUDITORÍA — bitácora de acciones administrativas
   ══════════════════════════════════════════════════════════════════
   Panel de SOLO LECTURA — no escribe nada. Lee los últimos registros
   de audit_log (escritos por CajaContext/ExpensesContext/InventoryContext
   como efecto secundario, best-effort, DESPUÉS de cada operación real).
   Si la migración migracion-auditoria.sql no se corrió, DB.getAuditLog()
   ya devuelve [] de forma segura — este panel solo muestra un aviso.
   ══════════════════════════════════════════════════════════════════ */

const ACTION_META = {
  price_change:     { label: 'Cambio de precio',  icon: Tag,      color: '#B7791F' },
  caja_open:        { label: 'Apertura de caja',  icon: Unlock,   color: '#2E8556' },
  caja_close:       { label: 'Cierre de caja',    icon: Lock,     color: '#C0392B' },
  expense_create:   { label: 'Egreso registrado', icon: Receipt,  color: '#C0392B' },
  expense_update:   { label: 'Egreso editado',    icon: Pencil,   color: '#B7791F' },
  expense_delete:   { label: 'Egreso eliminado',  icon: Trash2,   color: '#C0392B' },
  menu_item_create: { label: 'Plato creado',      icon: PlusCircle, color: '#2E8556' },
  menu_item_update: { label: 'Plato editado',     icon: Pencil,   color: '#B7791F' },
  menu_item_delete: { label: 'Plato eliminado',   icon: Trash2,   color: '#C0392B' },
  menu_item_hide:   { label: 'Plato ocultado',    icon: EyeOff,   color: '#C0392B' },
  business_config_update: { label: 'Datos del negocio editados', icon: Store, color: '#9A6F1F' },
  table_add:         { label: 'Mesas agregadas',    icon: Armchair, color: '#2E8556' },
  table_remove:      { label: 'Mesa quitada',       icon: Armchair, color: '#C0392B' },
  waiter_create:     { label: 'Mesero creado',      icon: ChefHat,  color: '#2E8556' },
  waiter_update:     { label: 'Mesero editado',     icon: ChefHat,  color: '#B7791F' },
  waiter_pin_change: { label: 'PIN de mesero cambiado', icon: KeyRound, color: '#B7791F' },
  kitchen_access_change: { label: 'Clave de cocina cambiada', icon: KeyRound, color: '#B7791F' },
  printer_net_save:  { label: 'Impresora de red guardada', icon: Pencil, color: '#9A6F1F' },
  print_agent_token: { label: 'Token de agente de impresión generado', icon: KeyRound, color: '#B7791F' },
  order_cancel:      { label: 'Pedido anulado',     icon: Trash2,     color: '#C0392B' },
  zone_rename:       { label: 'Zona renombrada',    icon: Pencil,     color: '#B7791F' },
  table_transfer:    { label: 'Mesa transferida',   icon: ArrowLeftRight, color: '#9A6F1F' },
  insumo_create:     { label: 'Insumo creado',      icon: PlusCircle, color: '#2E8556' },
  insumo_update:     { label: 'Insumo editado',     icon: Pencil,     color: '#B7791F' },
  insumo_delete:     { label: 'Insumo eliminado',   icon: Trash2,     color: '#C0392B' },
}

const RANGES = [
  { key: 'today', label: 'Hoy' },
  { key: 'week',  label: 'Últimos 7 días' },
  { key: 'all',   label: 'Todo (últimos 300)' },
]

function inRange(iso, range) {
  if (range === 'all') return true
  const d = new Date(iso)
  const now = new Date()
  if (range === 'today') return d.toDateString() === now.toDateString()
  // week
  const weekAgo = new Date(now); weekAgo.setDate(weekAgo.getDate() - 7)
  return d >= weekAgo
}

function describe(entry) {
  const d = entry.detail || {}
  switch (entry.action) {
    case 'price_change':
      return `${d.plato || 'Plato'}: ${formatPEN(d.antes)} → ${formatPEN(d.despues)}`
    case 'caja_open':
      return d.fondoInicial != null ? `Fondo inicial: ${formatPEN(d.fondoInicial)}` : 'Turno iniciado'
    case 'caja_close':
      return d.totalVentas != null ? `Total del turno: ${formatPEN(d.totalVentas)}` : 'Turno cerrado'
    case 'expense_create':
    case 'expense_update':
    case 'expense_delete':
      return d.concepto ? `${d.concepto} — ${formatPEN(d.monto)}` : 'Egreso'
    case 'menu_item_create':
    case 'menu_item_update':
    case 'menu_item_delete':
    case 'menu_item_hide':
      return d.plato || d.name || 'Plato'
    case 'table_add':
      return d.hasta > d.desde ? `Mesas ${d.desde} a ${d.hasta} · ${d.zona}` : `Mesa ${d.desde} · ${d.zona}`
    case 'zone_rename':
      return `${d.antes} → ${d.despues}`
    case 'table_remove':
      if (Array.isArray(d.mesas)) return `${d.mesas.length === 1 ? 'Mesa' : 'Mesas'} ${d.mesas.join(', ')}${d.zona ? ` · ${d.zona}` : ''}`
      return `Mesa ${d.numero}${d.zona ? ` · ${d.zona}` : ''}`
    case 'waiter_create':
      return `${d.nombre}${d.pinAsignado === false ? ' (sin PIN propio)' : ''}`
    case 'waiter_update':
      if (d.antes && d.despues) return `Nombre: ${d.antes} → ${d.despues}`
      return d.activo === undefined ? `${d.nombre}: color` : `${d.nombre}: ${d.activo ? 'activado' : 'desactivado'}`
    case 'waiter_pin_change':
      return d.nombre || 'Mesero'
    case 'printer_net_save':
      return d.nombre ? `${d.nombre} (${d.ip})` : 'Impresora de red'
    case 'kitchen_access_change':
      return d.usuario ? `Usuario: ${d.usuario}` : 'Acceso de cocina'
    case 'order_cancel': {
      const donde = d.mesa ? `Mesa ${d.mesa}` : (d.zona || 'Pedido')
      return `${donde} · ${formatPEN(d.total || 0)}${d.motivo ? ` — ${d.motivo}` : ''}`
    }
    case 'table_transfer': {
      const donde = d.mesa ? `Mesa ${d.mesa}` : (d.zona || 'Pedido')
      return `${donde}: ${d.de || '¿?'} → ${d.a || '¿?'}${d.motivo ? ` — ${d.motivo}` : ''}`
    }
    case 'insumo_create':
    case 'insumo_update':
    case 'insumo_delete':
      return d.nombre || 'Insumo'
    case 'business_config_update':
      return Array.isArray(d.campos) && d.campos.length
        ? `${d.quitado ? 'Se quitó' : 'Cambió'}: ${d.campos.join(', ')}`
        : 'Ajustes del negocio'
    default:
      return ''
  }
}

export default function AuditPanel() {
  const [entries, setEntries] = useState([])
  const [loading, setLoading] = useState(true)
  const [error,   setError]   = useState('')
  const [range,   setRange]   = useState('today')
  const [actionFilter, setActionFilter] = useState('all')
  const [search,  setSearch]  = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await DB.getAuditLog({ limit: 300 })
      setEntries(data)
    } catch (err) {
      setError(err?.message || 'No se pudo cargar la auditoría')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const actionsPresent = useMemo(() =>
    Array.from(new Set(entries.map(e => e.action))), [entries])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries.filter(e => {
      if (!inRange(e.created_at, range)) return false
      if (actionFilter !== 'all' && e.action !== actionFilter) return false
      if (q) {
        const haystack = `${e.actor_name || ''} ${describe(e)}`.toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [entries, range, actionFilter, search])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>

      {/* Filtros */}
      <div style={{
        display: 'flex', gap: 6, padding: '10px 14px',
        borderBottom: '1px solid var(--line)', flexShrink: 0, flexWrap: 'wrap',
      }}>
        {RANGES.map(r => (
          <button
            key={r.key}
            onClick={() => setRange(r.key)}
            style={{
              padding: '6px 14px', borderRadius: 20, cursor: 'pointer',
              border: `1px solid ${range === r.key ? 'var(--amber)' : 'var(--line2)'}`,
              background: range === r.key ? 'rgba(183,121,31,.12)' : 'transparent',
              color: range === r.key ? 'var(--amber)' : 'var(--fog)',
              fontSize: 12, fontWeight: 700,
            }}
          >{r.label}</button>
        ))}
        <select
          value={actionFilter}
          onChange={e => setActionFilter(e.target.value)}
          style={{
            marginLeft: 'auto', background: 'var(--ink3)', border: '1px solid var(--line2)',
            borderRadius: 8, padding: '6px 10px', color: 'var(--snow)', fontSize: 12, outline: 'none',
          }}
        >
          <option value="all">Todas las acciones</option>
          {actionsPresent.map(a => (
            <option key={a} value={a}>{ACTION_META[a]?.label || a}</option>
          ))}
        </select>
      </div>

      <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="🔍 Buscar por persona o detalle..."
          style={{
            width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
            borderRadius: 8, padding: '7px 12px', color: 'var(--snow)',
            fontSize: 13, outline: 'none', boxSizing: 'border-box',
          }}
        />
      </div>

      {error && (
        <div style={{
          margin: '10px 14px 0', padding: '10px 12px', flexShrink: 0,
          background: 'rgba(192,57,43,.1)', border: '1px solid rgba(192,57,43,.3)',
          borderRadius: 8, fontSize: 12, color: '#C0392B', lineHeight: 1.5,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
        }}>
          <span style={{display:'flex',alignItems:'center',gap:5}}><AlertTriangle size={13}/> {error}</span>
          <button onClick={load} style={{
            border: '1px solid rgba(192,57,43,.4)', background: 'transparent',
            color: '#C0392B', borderRadius: 6, padding: '4px 10px', fontSize: 11,
            fontWeight: 700, cursor: 'pointer', flexShrink: 0,
          }}>Reintentar</button>
        </div>
      )}

      {!loading && !error && entries.length === 0 && (
        <div style={{
          margin: '10px 14px 0', padding: '9px 12px', flexShrink: 0,
          background: 'rgba(168,161,150,.10)', border: '1px solid var(--line2)',
          borderRadius: 8, fontSize: 11, color: 'var(--fog)', lineHeight: 1.5,
          display: 'flex', gap: 6,
        }}>
          <Info size={13} style={{flexShrink:0, marginTop: 1}}/>
          <span>Sin registros de auditoría todavía. Si ya hiciste cambios de precio, egresos o
          movimientos de caja y no aparecen aquí, confirma que corriste{' '}
          <code style={{ color: 'var(--mist)' }}>migracion-auditoria.sql</code> en tu Supabase.</span>
        </div>
      )}

      <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px' }}>
        {loading ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} height={50} />)}
          </div>
        ) : filtered.length === 0 ? (
          entries.length > 0 && (
            <div style={{ textAlign: 'center', padding: 40, color: 'var(--fog)' }}>
              <ShieldAlert size={32} strokeWidth={1.5} style={{ opacity: .3, marginBottom: 8 }}/>
              Sin resultados para este filtro
            </div>
          )
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {filtered.map(e => {
              const meta = ACTION_META[e.action] || { label: e.action, icon: Circle, color: 'var(--fog)' }
              return (
                <div key={e.id} style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  background: 'var(--ink2)', border: '1px solid var(--line)',
                  borderLeft: `3px solid ${meta.color}`,
                  borderRadius: 'var(--r2)', padding: '9px 12px',
                }}>
                  <meta.icon size={17} color={meta.color} style={{flexShrink: 0}}/>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--snow)' }}>{meta.label}</span>
                      <span style={{
                        fontSize: 8, fontWeight: 800, padding: '1px 7px', borderRadius: 10,
                        background: meta.color + '22', color: meta.color, letterSpacing: .3,
                      }}>{(e.actor_name || 'ADMIN').toUpperCase()}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--mist)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {describe(e)}
                    </div>
                  </div>
                  <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--fog)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                    {formatDate(e.created_at)}
                  </div>
                </div>
              )
            })}
          </div>
        )}
        <div style={{ height: 20 }} />
      </div>
    </div>
  )
}
