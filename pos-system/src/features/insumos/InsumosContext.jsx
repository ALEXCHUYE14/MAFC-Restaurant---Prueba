import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { DEMO_MODE, DB } from '@/services/supabase'
import { useAuth } from '@/features/auth/AuthContext'

/* ══════════════════════════════════════════════════════════════════
   INSUMOS — materia prima (limón, papa, pescado…) + recetas por plato
   ══════════════════════════════════════════════════════════════════
   Tablas: insumos, recetas, insumo_movimientos (migracion-insumos-recetas.sql).
   · El consumo por ventas lo maneja la BASE DE DATOS con un trigger sobre
     `orders` (POS, Externos y mesero): descuenta al crear el pedido,
     ajusta la diferencia si cambian sus platos y devuelve todo si se anula.
     Si se elimina una compra enlazada (egreso_id), también se resta sola.
     Aquí solo se lee y se escucha en tiempo real.
   · Si la migración no se ejecutó, `tableMissing` = true y el panel muestra
     un aviso. Nada del resto del sistema depende de este contexto.
   ══════════════════════════════════════════════════════════════════ */

export const UNIDADES_INSUMO = ['kg', 'g', 'L', 'mL', 'unidades', 'atados', 'paquetes', 'latas', 'botellas']

// Días de historial que se cargan (para "usado hoy / 7 días / 30 días").
const DIAS_HISTORIAL = 31

const ERRORES = {
  NOT_ALLOWED:       'Solo el administrador puede hacer esto.',
  CANTIDAD_INVALIDA: 'La cantidad no es válida.',
  TIPO_INVALIDO:     'Tipo de movimiento no válido.',
  INSUMO_NOT_FOUND:  'Ese insumo ya no existe.',
}

export function insumoErrorMsg(err) {
  const msg = String(err?.message || '')
  if (err?.code === '23505' || /duplicate key|insumos_nombre_unico/i.test(msg)) return 'Ya existe un insumo con ese nombre.'
  const key = Object.keys(ERRORES).find(k => msg.includes(k))
  return key ? ERRORES[key] : (msg || 'Error desconocido')
}

const InsumosCtx = createContext(null)

const FALLBACK = {
  enabled: false, loading: false, tableMissing: true,
  insumos: [], recetas: [], movimientos: [],
  addInsumo: async () => { throw new Error('Módulo de insumos no disponible') },
  updateInsumo: async () => { throw new Error('Módulo de insumos no disponible') },
  removeInsumo: async () => { throw new Error('Módulo de insumos no disponible') },
  registrarMovimiento: async () => { throw new Error('Módulo de insumos no disponible') },
  setReceta: async () => { throw new Error('Módulo de insumos no disponible') },
  removeReceta: async () => { throw new Error('Módulo de insumos no disponible') },
  reload: () => {},
}

function upsertById(list, row) {
  if (!row?.id) return list
  return list.some(x => x.id === row.id) ? list.map(x => x.id === row.id ? { ...x, ...row } : x) : [...list, row]
}

export function InsumosProvider({ children }) {
  const { user } = useAuth()
  const [insumos, setInsumos]         = useState([])
  const [recetas, setRecetas]         = useState([])
  const [movimientos, setMovimientos] = useState([])
  const [loading, setLoading]         = useState(!DEMO_MODE)
  const [tableMissing, setTableMissing] = useState(DEMO_MODE)
  const [reloadKey, setReloadKey]     = useState(0)

  useEffect(() => {
    if (DEMO_MODE) return
    let mounted = true
    setLoading(true)
    const since = new Date(Date.now() - DIAS_HISTORIAL * 86400000).toISOString()

    Promise.all([DB.getInsumos(), DB.getRecetas(), DB.getInsumoMovimientos(since)])
      .then(([ins, rec, mov]) => {
        if (!mounted) return
        setInsumos(ins); setRecetas(rec); setMovimientos(mov)
        setTableMissing(false)
        setLoading(false)
      })
      .catch(err => {
        if (!mounted) return
        console.warn('[Insumos] módulo no disponible:', err?.message)
        setTableMissing(true)
        setLoading(false)
      })

    const unsub = DB.subscribeInsumos({
      onInsumo:       row => setInsumos(prev => upsertById(prev, row).sort((a, b) => a.nombre.localeCompare(b.nombre))),
      onInsumoDelete: old => {
        if (!old?.id) return
        setInsumos(prev => prev.filter(i => i.id !== old.id))
        setRecetas(prev => prev.filter(r => r.insumoId !== old.id))
        setMovimientos(prev => prev.filter(m => m.insumoId !== old.id))
      },
      onMovimiento:   row => setMovimientos(prev => prev.some(m => m.id === row.id) ? prev : [row, ...prev]),
      onReceta:       row => setRecetas(prev => upsertById(prev, row)),
      onRecetaDelete: old => { if (old?.id) setRecetas(prev => prev.filter(r => r.id !== old.id)) },
    })

    return () => { mounted = false; unsub() }
  }, [reloadKey])

  const reload = useCallback(() => setReloadKey(k => k + 1), [])

  const addInsumo = useCallback(async ({ nombre, unidad, minimo, stockInicial }) => {
    const n = (nombre || '').trim()
    if (!n) throw new Error('Escribe el nombre del insumo')
    if (n.length > 80) throw new Error('El nombre es demasiado largo')
    const row = await DB.addInsumo({ nombre: n, unidad: unidad || 'kg', minimo: minimo ?? null })
    setInsumos(prev => upsertById(prev, row).sort((a, b) => a.nombre.localeCompare(b.nombre)))
    DB.logAudit({ actorId: user?.uid, actorName: user?.name, action: 'insumo_create', entity: 'insumos', entityId: row.id, detail: { nombre: n, unidad } })
    if (stockInicial > 0) {
      const res = await DB.insumoMovimiento(row.id, 'conteo', stockInicial, 'Stock inicial', user?.name)
      if (res?.stock != null) setInsumos(prev => prev.map(i => i.id === row.id ? { ...i, stock: Number(res.stock) } : i))
    }
    return row
  }, [user])

  const updateInsumo = useCallback(async (id, data) => {
    const patch = {}
    if (data.nombre !== undefined) {
      const n = data.nombre.trim()
      if (!n) throw new Error('Escribe el nombre del insumo')
      patch.nombre = n
    }
    if (data.unidad !== undefined) patch.unidad = data.unidad
    if (data.minimo !== undefined) patch.minimo = data.minimo
    if (data.costo !== undefined) patch.costo = data.costo
    await DB.updateInsumo(id, patch)
    setInsumos(prev => prev.map(i => i.id === id ? { ...i, ...patch } : i))
    DB.logAudit({ actorId: user?.uid, actorName: user?.name, action: 'insumo_update', entity: 'insumos', entityId: id, detail: patch })
  }, [user])

  const removeInsumo = useCallback(async (id) => {
    const ins = insumos.find(i => i.id === id)
    await DB.deleteInsumo(id)
    setInsumos(prev => prev.filter(i => i.id !== id))
    setRecetas(prev => prev.filter(r => r.insumoId !== id))
    setMovimientos(prev => prev.filter(m => m.insumoId !== id))
    DB.logAudit({ actorId: user?.uid, actorName: user?.name, action: 'insumo_delete', entity: 'insumos', entityId: id, detail: { nombre: ins?.nombre } })
  }, [user, insumos])

  // tipo: 'compra' | 'merma' | 'ajuste' | 'conteo'. Devuelve el stock nuevo.
  // egresoId (opcional): la compra de la pestaña Compras que originó el ingreso.
  const registrarMovimiento = useCallback(async (insumoId, tipo, cantidad, referencia, egresoId) => {
    const q = Number(cantidad)
    if (!isFinite(q)) throw new Error('La cantidad no es válida.')
    const res = await DB.insumoMovimiento(insumoId, tipo, q, referencia, user?.name, egresoId)
    const stock = res?.stock != null ? Number(res.stock) : null
    if (stock != null) setInsumos(prev => prev.map(i => i.id === insumoId ? { ...i, stock } : i))
    return stock
  }, [user])

  const setReceta = useCallback(async (productId, insumoId, cantidad) => {
    const q = Number(cantidad)
    if (!isFinite(q) || q <= 0 || q > 100000) throw new Error('Ingresa una cantidad mayor a 0')
    const row = await DB.upsertReceta(productId, insumoId, q)
    setRecetas(prev => {
      const sinDup = prev.filter(r => !(r.productId === row.productId && r.insumoId === row.insumoId && r.id !== row.id))
      return upsertById(sinDup, row)
    })
    return row
  }, [])

  const removeReceta = useCallback(async (id) => {
    await DB.deleteReceta(id)
    setRecetas(prev => prev.filter(r => r.id !== id))
  }, [])

  return (
    <InsumosCtx.Provider value={{
      enabled: !tableMissing, loading, tableMissing,
      insumos, recetas, movimientos,
      addInsumo, updateInsumo, removeInsumo, registrarMovimiento,
      setReceta, removeReceta, reload,
    }}>
      {children}
    </InsumosCtx.Provider>
  )
}

// Sin provider devuelve un objeto "deshabilitado" en vez de lanzar, para que
// ningún panel se rompa si se usa fuera del AdminDashboard.
export function useInsumos() {
  return useContext(InsumosCtx) || FALLBACK
}
