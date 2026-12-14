import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { useNetworkStatus } from '@/hooks/useNetworkStatus'
import * as IDB             from '@/services/offlineDB'
import { supabase, DB }     from '@/services/supabase'
import { isNetworkError }   from '@/utils/network'

/**
 * OfflineContext — Gestor central de sincronización offline/online.
 *
 * Responsabilidades:
 *   1. Expone isOnline a toda la app.
 *   2. Mantiene el conteo de operaciones pendientes (y fallidas) de sincronizar.
 *   3. Procesa la cola de sincronización: al reconectarse, al abrir la app,
 *      al volver a primer plano y cada 30 s mientras haya pendientes.
 *   4. Escucha el evento 'pos:queueChanged' emitido por OrdersContext
 *      y TablesContext para actualizar el conteo.
 *   5. Emite 'pos:syncComplete' cuando termina de sincronizar, para
 *      que OrdersContext recargue datos frescos del servidor.
 *
 * Estrategia anti-duplicados:
 *   - Los pedidos usan UUID generado en el cliente → mismo ID local y Supabase.
 *   - Se usa upsert con onConflict:'id' → idempotente (se puede reejecutar sin duplicar).
 *   - Los COBROS se reenvían con DB.payOrder: solo se aplican si el pedido
 *     aún no está pagado → nunca un segundo cobro ni se pisa el del mesero.
 */

const MAX_RETRIES = 5

const OfflineCtx = createContext(null)

export function OfflineProvider({ children }) {
  const { isOnline, wasOffline }   = useNetworkStatus()
  const [isSyncing,    setIsSyncing]    = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  const [failedCount,  setFailedCount]  = useState(0)
  const [syncStatus,   setSyncStatus]   = useState('idle')
  // 'idle' | 'syncing' | 'done' | 'error'

  const syncingRef = useRef(false) // guard para evitar ejecuciones paralelas

  /* ── Actualizar conteo de pendientes / fallidos ───────────────────── */
  const refreshCount = useCallback(async () => {
    try {
      const queue = await IDB.getQueue()
      setPendingCount(queue.filter(i => i.status !== 'failed').length)
      setFailedCount(queue.filter(i => i.status === 'failed').length)
    } catch { /* IDB puede no estar disponible en todos los navegadores */ }
  }, [])

  /* ── Proceso de sincronización ────────────────────────────────────
     · Respeta el orden POR PEDIDO: si una operación de un pedido falla, las
       siguientes de ESE pedido esperan (un cobro nunca se aplica antes que
       el INSERT del pedido que cobra).
     · Sin conexión → se detiene y reintenta luego (no gasta reintentos).
     · Rechazo real del servidor → se reintenta hasta 5 veces y luego queda
       como 'failed' (visible en el indicador, nunca se borra en silencio).
     · Un cobro que ya no aplica (el pedido ya estaba pagado o anulado) se
       da por resuelto: nunca se cobra dos veces. */
  const processQueue = useCallback(async () => {
    if (syncingRef.current) return
    if (!supabase)           return  // Supabase no configurado

    const queue = await IDB.getQueue().catch(() => [])
    const work  = queue.filter(i => i.status !== 'failed')
    if (!work.length) { await refreshCount(); return }

    syncingRef.current = true
    setIsSyncing(true)
    setSyncStatus('syncing')

    let ok = 0, fail = 0
    const blocked = new Set() // pedidos con una operación anterior sin enviar

    try {
      for (const item of work) {
        if (blocked.has(item.entityId)) continue
        try {
          await syncItem(item)
          await IDB.removeFromQueue(item.id)

          // Quitar flag _pendingSync del pedido en IDB
          if (item.entity === 'orders') {
            const local = await IDB.getOrder(item.entityId).catch(() => null)
            if (local) await IDB.saveOrder({ ...local, _pendingSync: false })
          }
          ok++
        } catch (err) {
          const isDuplicate = err?.code === '23505' ||
            err?.message?.includes('duplicate') ||
            err?.message?.includes('already exists')

          if (isDuplicate && item.op === 'INSERT') {
            // Ya existe en el servidor — se considera sincronizado
            await IDB.removeFromQueue(item.id)
            ok++
          } else if (isNetworkError(err)) {
            // Sigue sin conexión: se corta aquí y se reintenta luego, en orden
            fail++
            break
          } else {
            console.warn('[OfflineSync] Fallo al sincronizar item:', item.id, err?.message)
            const retries = (item.retries || 0) + 1
            await IDB.updateQueueItem(item.id, {
              retries,
              lastError: err?.message,
              status: retries >= MAX_RETRIES ? 'failed' : 'pending',
            }).catch(() => {})
            blocked.add(item.entityId)
            fail++
          }
        }
      }
    } finally {
      syncingRef.current = false
      setIsSyncing(false)
      await refreshCount()
    }

    setSyncStatus(fail === 0 ? 'done' : 'error')

    // Notificar a OrdersContext para que recargue datos frescos (solo si algo
    // llegó al servidor: con todo aún pendiente, se conserva la vista local)
    if (ok > 0) window.dispatchEvent(new CustomEvent('pos:syncComplete', { detail: { ok, fail } }))

    // Resetear status visual después de 4 segundos
    setTimeout(() => setSyncStatus('idle'), 4000)
  }, [refreshCount])

  /* ── Reintentar a mano los que quedaron como 'failed' ─────────────── */
  const retryFailed = useCallback(async () => {
    const queue = await IDB.getQueue().catch(() => [])
    await Promise.all(queue.filter(i => i.status === 'failed')
      .map(i => IDB.updateQueueItem(i.id, { status: 'pending', retries: 0 }).catch(() => {})))
    await refreshCount()
    await processQueue()
  }, [refreshCount, processQueue])

  /* ── Ejecuta una operación individual de la cola ──────────────────── */
  async function syncItem(item) {
    if (!supabase) throw new Error('Supabase no disponible')

    // Strip campos client-only antes de enviar a Supabase
    const { _pendingSync, _isPayment, ...cleanData } = item.data || {}

    switch (`${item.entity}:${item.op}`) {

      case 'orders:INSERT': {
        // upsert con ignoreDuplicates: si ya existe, no hacer nada
        const { error } = await supabase
          .from('orders')
          .upsert(cleanData, { onConflict: 'id', ignoreDuplicates: true })
        if (error) throw error
        break
      }

      case 'orders:UPDATE': {
        const isPayment = !!_isPayment || (
          !!cleanData.payment_method && typeof cleanData.status === 'string' && cleanData.status.startsWith('Pagado'))
        if (isPayment) {
          try {
            await DB.payOrder(item.entityId, cleanData)
          } catch (err) {
            // Ya cobrado (por el mesero, o este mismo cobro sí había llegado y
            // solo se perdió la respuesta) o anulado: no se vuelve a cobrar.
            if (/ORDER_ALREADY_PAID|ORDER_CANCELLED/.test(String(err?.message || ''))) {
              console.warn('[OfflineSync] Cobro no aplicado:', item.entityId, err.message)
              break
            }
            throw err
          }
          break
        }
        const { error } = await supabase
          .from('orders')
          .update(cleanData)
          .eq('id', item.entityId)
        if (error) throw error
        break
      }

      case 'orders:DELETE': {
        const { error } = await supabase
          .from('orders')
          .delete()
          .eq('id', item.entityId)
        if (error) throw error
        break
      }

      case 'mesas:UPDATE': {
        const { numero_mesa, estado, extra = {} } = item.data || {}
        const { error } = await supabase
          .from('mesas')
          .update({ estado, ultima_actualizacion: new Date().toISOString(), ...extra })
          .eq('numero_mesa', numero_mesa)
        if (error) throw error
        break
      }

      default:
        console.warn('[OfflineSync] Operación desconocida:', item.entity, item.op)
    }
  }

  /* ── Dispara la sincronización al reconectarse ────────────────────── */
  useEffect(() => {
    if (!isOnline || !wasOffline) return
    // Pequeño delay para que la conexión se estabilice
    const timer = setTimeout(processQueue, 1500)
    return () => clearTimeout(timer)
  }, [isOnline, wasOffline, processQueue])

  /* ── También al abrir la app, al volver a primer plano y cada 30 s ───
     Antes la cola SOLO se enviaba al pasar de "sin red" a "con red": si se
     recargaba la página, o el Wi-Fi seguía conectado pero sin internet
     (navigator.onLine nunca cambia), los cobros guardados nunca salían. */
  useEffect(() => {
    const first = setTimeout(processQueue, 3000)
    const iv    = setInterval(() => {
      IDB.getPendingCount().then(n => { if (n > 0) processQueue() }).catch(() => {})
    }, 30000)
    const onVis = () => { if (document.visibilityState === 'visible') processQueue() }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearTimeout(first)
      clearInterval(iv)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [processQueue])

  /* ── Operaciones que el servidor RECHAZÓ (status 'failed') ──────────
     Se pueden revisar y, si de verdad sobran (p. ej. un cobro que el
     servidor rechazó porque el mesero ya lo había cobrado), descartar con
     confirmación. Cada descarte queda en Auditoría con todos sus datos.
     Lo pendiente de enviar (no 'failed') NUNCA se puede descartar aquí. */
  const listFailed = useCallback(async () => {
    const queue = await IDB.getQueue().catch(() => [])
    return queue.filter(i => i.status === 'failed')
  }, [])

  const discardFailed = useCallback(async (id, actor = {}) => {
    const queue = await IDB.getQueue().catch(() => [])
    const item  = queue.find(i => i.id === id)
    if (!item || item.status !== 'failed') throw new Error('Esa operación ya no está en la lista de fallidas')
    await DB.logAudit({
      actorId: actor.uid, actorName: actor.name, action: 'offline_op_discard',
      entity: item.entity || 'sync_queue', entityId: item.entityId,
      detail: { op: item.op, lastError: item.lastError || null, retries: item.retries || 0, data: item.data || null },
    })
    await IDB.removeFromQueue(id)
    // Un pedido creado sin conexión y descartado no debe quedar visible como
    // "pendiente de sincronizar": se borra la copia local y se recarga.
    if (item.entity === 'orders' && item.op === 'INSERT' && item.entityId) {
      await IDB.deleteOrder(item.entityId).catch(() => {})
    }
    await refreshCount()
    window.dispatchEvent(new CustomEvent('pos:syncComplete', { detail: { ok: 0, fail: 0, discarded: 1 } }))
  }, [refreshCount])

  /* ── Escucha cuando OrdersContext/TablesContext agregan a la cola ──── */
  useEffect(() => {
    window.addEventListener('pos:queueChanged', refreshCount)
    return () => window.removeEventListener('pos:queueChanged', refreshCount)
  }, [refreshCount])

  /* ── Conteo inicial ───────────────────────────────────────────────── */
  useEffect(() => { refreshCount() }, [refreshCount])

  return (
    <OfflineCtx.Provider value={{
      isOnline,
      isSyncing,
      pendingCount,
      failedCount,
      syncStatus,
      processQueue,
      retryFailed,
      refreshCount,
      listFailed,
      discardFailed,
    }}>
      {children}
    </OfflineCtx.Provider>
  )
}

export function useOffline() {
  const ctx = useContext(OfflineCtx)
  if (!ctx) throw new Error('useOffline debe usarse dentro de <OfflineProvider>')
  return ctx
}
