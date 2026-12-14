import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { DEMO_MODE, DB } from '@/services/supabase'
import * as IDB           from '@/services/offlineDB'
import { isNetworkError } from '@/utils/network'

/* ── Demo store (sin cambios) ──────────────────────────────────────────────── */
let _demoOrders    = []
let _demoListeners = new Set()
let _demoId        = 100

function notifyDemo() { _demoListeners.forEach(cb => cb([..._demoOrders])) }

const DemoStore = {
  subscribe(cb) {
    _demoListeners.add(cb)
    cb([..._demoOrders])
    return () => _demoListeners.delete(cb)
  },
  add(order) {
    const id = `demo-order-${++_demoId}`
    _demoOrders.unshift({ id, ...order, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    notifyDemo()
    return id
  },
  update(id, data) {
    _demoOrders = _demoOrders.map(o => o.id === id ? { ...o, ...data, updated_at: new Date().toISOString() } : o)
    notifyDemo()
  },
  remove(id) {
    _demoOrders = _demoOrders.filter(o => o.id !== id)
    notifyDemo()
  },
  reset() { _demoOrders = []; notifyDemo() },
}

/* ── Context ───────────────────────────────────────────────────────────────── */
const OrdersCtx = createContext(null)

export function OrdersProvider({ children }) {
  const [orders,  setOrders]  = useState([])
  const [loading, setLoading] = useState(true)

  /* ── Carga inicial: Supabase → fallback a IndexedDB ─────────────────── */
  const loadOrders = useCallback(async () => {
    try {
      const data = await DB.getOrdersToday()
      setOrders(data)
      setLoading(false)
      // Cachear en IndexedDB para uso offline
      IDB.saveOrdersBulk(data).catch(() => {})
    } catch {
      // Supabase no disponible → cargar desde caché local
      try {
        const local = await IDB.getOrders()
        const today = new Date(); today.setHours(0, 0, 0, 0)
        const todayOrders = local.filter(o => new Date(o.created_at) >= today)
        setOrders(todayOrders)
      } catch (dbErr) {
        console.warn('[Orders] IndexedDB fallback falló:', dbErr?.message)
        setOrders([])
      }
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (DEMO_MODE) {
      const unsub = DemoStore.subscribe(data => { setOrders(data); setLoading(false) })
      return unsub
    }

    loadOrders()

    // Realtime Supabase — actualizaciones en tiempo real
    const unsub = DB.subscribeOrders(
      newOrder => {
        // Deduplicar: si ya existe (optimistic local), reemplazar con versión del servidor
        setOrders(prev => {
          const exists = prev.find(o => o.id === newOrder.id)
          if (exists) {
            // Actualizar preservando el orden original
            return prev.map(o => o.id === newOrder.id ? { ...newOrder, _pendingSync: false } : o)
          }
          return [newOrder, ...prev]
        })
        // Guardar versión confirmada del servidor en IDB
        IDB.saveOrder({ ...newOrder, _pendingSync: false }).catch(() => {})
      },
      updated => {
        setOrders(prev =>
          updated.status === 'archivado'
            ? prev.filter(o => o.id !== updated.id)
            : prev.map(o => o.id === updated.id ? { ...updated, _pendingSync: false } : o)
        )
        IDB.saveOrder({ ...updated, _pendingSync: false }).catch(() => {})
      },
      deleted => {
        setOrders(prev => prev.filter(o => o.id !== deleted.id))
        IDB.deleteOrder(deleted.id).catch(() => {})
      },
    )

    // Recarga cuando OfflineContext termina de sincronizar
    const syncHandler = () => loadOrders()
    window.addEventListener('pos:syncComplete', syncHandler)

    return () => {
      unsub()
      window.removeEventListener('pos:syncComplete', syncHandler)
    }
  }, [loadOrders])

  /* ── addOrder — Híbrido online/offline ──────────────────────────────── */
  const addOrder = useCallback(async (orderData) => {
    if (DEMO_MODE) return DemoStore.add(orderData)

    // Generar UUID en el cliente → mismo ID en local y Supabase
    const offlineId = crypto.randomUUID()
    const now       = new Date().toISOString()
    const fullOrder = {
      id:         offlineId,
      ...orderData,
      created_at: now,
      updated_at: now,
      _pendingSync: false,
    }

    // 1. Actualización optimista inmediata en el estado local
    setOrders(prev => [fullOrder, ...prev])

    // 2. Persistir en IndexedDB (funciona sin internet)
    IDB.saveOrder(fullOrder).catch(() => {})

    // 3. Intentar sincronizar con Supabase
    try {
      await DB.addOrder(fullOrder)  // fullOrder incluye id → Supabase usa nuestro UUID
      // Éxito: limpiar flag _pendingSync
      setOrders(prev => prev.map(o => o.id === offlineId ? { ...o, _pendingSync: false } : o))
      IDB.saveOrder({ ...fullOrder, _pendingSync: false }).catch(() => {})
    } catch (err) {
      if (!isNetworkError(err)) {
        // Rechazo real del servidor (no de red): no se encola para siempre —
        // se quita el pedido optimista y se avisa a quien llamó.
        setOrders(prev => prev.filter(o => o.id !== offlineId))
        IDB.deleteOrder(offlineId).catch(() => {})
        throw new Error(String(err?.message || 'No se pudo guardar el pedido'))
      }
      // Sin conexión o error de red → encolar para sincronizar después
      const pendingOrder = { ...fullOrder, _pendingSync: true }
      setOrders(prev => prev.map(o => o.id === offlineId ? pendingOrder : o))
      IDB.saveOrder(pendingOrder).catch(() => {})
      IDB.addToQueue({
        entity:   'orders',
        op:       'INSERT',
        entityId: offlineId,
        data:     fullOrder,  // sin _pendingSync para Supabase
      }).catch(() => {})
      // Notificar al OfflineContext que la cola cambió
      window.dispatchEvent(new CustomEvent('pos:queueChanged'))
    }

    return offlineId
  }, [])

  /* ── updateOrder — Híbrido online/offline ───────────────────────────── */
  const updateOrder = useCallback(async (id, data) => {
    if (DEMO_MODE) return DemoStore.update(id, data)

    const now = new Date().toISOString()
    const patch = { ...data, updated_at: now }
    // ¿Es un COBRO? (marca el pedido como pagado) → nunca pisa otro cobro
    const isPayment = !!data?.payment_method && typeof data?.status === 'string' && data.status.startsWith('Pagado')

    // 1. Actualización optimista (guardando el estado previo para revertir)
    let previous = null
    setOrders(prev => prev.map(o => {
      if (o.id !== id) return o
      previous = o
      return { ...o, ...patch }
    }))

    // 2. Actualizar en IndexedDB
    IDB.getOrder(id)
      .then(local => local && IDB.saveOrder({ ...local, ...patch }))
      .catch(() => {})

    // 3. Intentar Supabase
    try {
      if (isPayment) await DB.payOrder(id, data)
      else           await DB.updateOrder(id, data)
    } catch (err) {
      if (isNetworkError(err)) {
        // Sin conexión → se guarda en la cola local y se envía al reconectar
        const pending = { ...patch, _pendingSync: true }
        setOrders(prev => prev.map(o => o.id === id ? { ...o, ...pending } : o))
        await IDB.addToQueue({
          entity:   'orders',
          op:       'UPDATE',
          entityId: id,
          data:     { ...patch, _isPayment: isPayment },
        }).catch(e => console.warn('[Orders] no se pudo encolar el cambio offline:', e?.message))
        window.dispatchEvent(new CustomEvent('pos:queueChanged'))
        return
      }
      // Rechazo real del servidor → revertir y avisar a quien llamó
      if (previous) {
        const prevSnap = previous
        setOrders(prev => prev.map(o => o.id === id ? prevSnap : o))
        IDB.saveOrder(prevSnap).catch(() => {})
      } else {
        loadOrders() // sin copia previa (pedido de otro día): se recarga del servidor
      }
      const msg = String(err?.message || '')
      if (msg.includes('ORDER_ALREADY_PAID')) throw new Error('Este pedido ya fue cobrado (probablemente por el mesero). No se registró un segundo cobro.')
      if (msg.includes('ORDER_CANCELLED'))    throw new Error('Este pedido fue ANULADO. No se puede cobrar.')
      if (msg.includes('ORDER_NOT_FOUND'))    throw new Error('El pedido ya no existe.')
      throw new Error(msg || 'No se pudo guardar el cambio')
    }
  }, [loadOrders])

  /* ── anularOrder ────────────────────────────────────────────────────── */
  // Solo en línea (no se encola offline): la anulación devuelve insumos y
  // stock en la base de datos y debe confirmarse en el momento. Si falla,
  // el pedido queda exactamente como estaba.
  const anularOrder = useCallback(async (id, motivo) => {
    if (DEMO_MODE) return DemoStore.update(id, { status: 'anulado' })
    let result
    try {
      result = await DB.anularPedido(id, motivo)
    } catch (err) {
      const msg = String(err?.message || '')
      if (err?.code === 'PGRST202' || /could not find the function/i.test(msg)) {
        throw new Error('Falta activar la anulación: ejecuta migracion-insumos-recetas.sql en Supabase.')
      }
      if (msg.includes('ORDER_CLOSED'))      throw new Error('Este pedido ya fue cobrado/cerrado y no se puede anular.')
      if (msg.includes('ALREADY_CANCELLED')) throw new Error('Este pedido ya estaba anulado.')
      if (msg.includes('ORDER_NOT_FOUND'))   throw new Error('El pedido ya no existe.')
      if (msg.includes('NOT_ALLOWED'))       throw new Error('Solo el administrador puede anular pedidos.')
      throw new Error(msg || 'No se pudo anular el pedido')
    }
    const now = new Date().toISOString()
    setOrders(prev => prev.map(o => o.id === id ? { ...o, status: 'anulado', updated_at: now } : o))
    IDB.getOrder(id)
      .then(local => local && IDB.saveOrder({ ...local, status: 'anulado', updated_at: now }))
      .catch(() => {})
    return result
  }, [])

  /* ── transferOrder ──────────────────────────────────────────────────── */
  // Traspaso de mesa a otro mozo (cambio de turno). Solo en línea: el
  // responsable de una mesa no debe quedar "a medias" en una cola offline.
  // No toca items, rondas, total ni estado: solo el mozo responsable.
  const transferOrder = useCallback(async (id, waiterId, motivo) => {
    if (DEMO_MODE) throw new Error('No disponible en modo demo.')
    let result
    try {
      result = await DB.transferirMesa(id, waiterId, motivo)
    } catch (err) {
      const msg = String(err?.message || '')
      if (err?.code === 'PGRST202' || /could not find the function/i.test(msg)) {
        throw new Error('Falta activar el traspaso: ejecuta migracion-produccion-traspaso-mesas.sql en Supabase.')
      }
      if (msg.includes('NOT_ALLOWED'))      throw new Error('Solo el administrador o el cajero pueden transferir mesas.')
      if (msg.includes('ORDER_CLOSED'))     throw new Error('Esta mesa ya fue cobrada/cerrada.')
      if (msg.includes('ORDER_CANCELLED'))  throw new Error('Este pedido está anulado.')
      if (msg.includes('ORDER_NOT_FOUND'))  throw new Error('El pedido ya no existe.')
      if (msg.includes('WAITER_NOT_FOUND')) throw new Error('Ese mozo no existe o está desactivado.')
      if (msg.includes('SAME_WAITER'))      throw new Error('La mesa ya es de ese mozo.')
      throw new Error(msg || 'No se pudo transferir la mesa')
    }
    const name = result?.mesero || null
    const now = new Date().toISOString()
    setOrders(prev => prev.map(o => o.id === id ? { ...o, waiter_id: waiterId, waiter_name: name ?? o.waiter_name, updated_at: now } : o))
    IDB.getOrder(id)
      .then(local => local && IDB.saveOrder({ ...local, waiter_id: waiterId, waiter_name: name ?? local.waiter_name, updated_at: now }))
      .catch(() => {})
    return result
  }, [])

  /* ── deleteOrder ────────────────────────────────────────────────────── */
  const deleteOrder = useCallback(async (id) => {
    if (DEMO_MODE) return DemoStore.remove(id)

    setOrders(prev => prev.filter(o => o.id !== id))
    IDB.deleteOrder(id).catch(() => {})

    try {
      await DB.deleteOrder(id)
    } catch {
      IDB.addToQueue({ entity: 'orders', op: 'DELETE', entityId: id, data: { id } }).catch(() => {})
      window.dispatchEvent(new CustomEvent('pos:queueChanged'))
    }
  }, [])

  /* ── resetOrders ────────────────────────────────────────────────────── */
  const resetOrders = useCallback(async () => {
    if (DEMO_MODE) { DemoStore.reset(); return }
    await DB.archiveOrders()
    setOrders([])
  }, [])

  /* ── resetLocalOrders ───────────────────────────────────────────────── */
  // Vacía el estado React de inmediato SIN llamar a Supabase.
  // Usado por CashierPanel tras el cierre de caja: el PANEL,
  // la sección PEDIDOS y los contadores de CAJA quedan en 0 / [].
  // NO hay redirección automática — el usuario mantiene control total de su sesión.
  const resetLocalOrders = useCallback(() => {
    if (DEMO_MODE) DemoStore.reset()
    setOrders([])
  }, [])

  // Derivados
  const pending    = orders.filter(o => o.status === 'pending')
  const inProgress = orders.filter(o => o.status === 'in_progress')
  const ready      = orders.filter(o => o.status === 'ready')
  const active     = orders.filter(o => !o.status?.startsWith('Pagado') && o.status !== 'paid')
  const todaySales = orders.filter(o => o.status?.startsWith('Pagado') || o.status === 'paid')
  const offlinePending = orders.filter(o => o._pendingSync).length

  return (
    <OrdersCtx.Provider value={{
      orders, loading, pending, inProgress, ready, active, todaySales,
      offlinePending,
      addOrder, updateOrder, deleteOrder, anularOrder, transferOrder, resetOrders, resetLocalOrders,
    }}>
      {children}
    </OrdersCtx.Provider>
  )
}

export function useOrders() {
  const ctx = useContext(OrdersCtx)
  if (!ctx) throw new Error('useOrders must be used inside OrdersProvider')
  return ctx
}

export const STATUS_LABELS = {
  pending:             'Pendiente',
  in_progress:         'En Cocina',
  ready:               'Listo',
  served:              'Servido',
  paid:                'Pagado',
  'Pagado - Efectivo': 'Pagado · Efectivo',
  'Pagado - Yape':     'Pagado · Yape',
  anulado:             'Anulado',
}

export const STATUS_NEXT = {
  pending:     'in_progress',
  in_progress: 'ready',
  ready:       'served',
  served:      'paid',
}

export const PAYMENT_METHODS = ['efectivo', 'yape']
