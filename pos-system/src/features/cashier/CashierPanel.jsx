import { useState, useMemo, useRef, useCallback, useEffect } from 'react'
import { useOrders } from '@/features/orders/OrdersContext'
import { useAuth } from '@/features/auth/AuthContext'
import { useExpenses } from '@/features/expenses/ExpensesContext'
import { useCaja } from '@/features/cashier/CajaContext'
import OrderCard from '@/features/orders/OrderCard'
import { formatPEN } from '@/utils/currency'
import { formatFullDate, limaDateKey } from '@/utils/dates'
// jsPDF se descarga a pedido (trozo aparte); se precarga al abrir el panel
const generateDailySalesReport = (...a) => import('@/utils/pdf').then(m => m.generateDailySalesReport(...a))
import { DB, DEMO_MODE } from '@/services/supabase'
import { printReceipt } from '@/utils/print'
import {
  DIRECT_TO_CASHIER_ZONES, EGRESO_METODOS_DIGITALES,
  isPedidoAbierto, isPedidoCobrado, isMissingRpcError, parseCierreError, mapCierreResumen,
  pedidoLabel, statusLabelCorto,
} from '@/utils/cashReport'
import * as IDB from '@/services/offlineDB'
import { closeBlockedMessage } from '@/utils/offlineQueue'
import {
  Banknote, CreditCard, Smartphone, Wallet, AlertTriangle, LogOut,
  FileText, Flag, Printer, RotateCw, Bell, CheckCircle2, Circle, Loader2,
  Lock, ChevronDown, ChevronUp,
} from 'lucide-react'

const PAYMENT_ICONS = { efectivo: Banknote, tarjeta: CreditCard, yape: Smartphone, plin: Smartphone }

const PM_DISPLAY = { efectivo: 'Efectivo', yape: 'Yape', tarjeta: 'Tarjeta', plin: 'Plin' }

const AVISO_SIN_HISTORIAL = 'Ejecuta migracion-cierres-turno.sql para guardar el historial de cierres'

// ── Persistencia del turno de caja ────────────────────────────────────────────
// La sesión se guarda en localStorage para sobrevivir recargas de página.
// Shape: { openedAt: ISO string, openedBy: string, fondoInicial: number }
const CAJA_KEY = 'antojitos_caja_session'

// Fallback en memoria para entornos donde localStorage no está disponible
// (modo incógnito con restricciones, cuota llena, etc.)
let _cajaMemFallback = null

function loadCajaSession() {
  try {
    const stored = localStorage.getItem(CAJA_KEY)
    if (stored) return JSON.parse(stored)
  } catch { /* ignore */ }
  // Si localStorage falla, devolver el fallback en memoria
  return _cajaMemFallback
}

function saveCajaSession(session) {
  _cajaMemFallback = session
  try {
    if (session) localStorage.setItem(CAJA_KEY, JSON.stringify(session))
    else         localStorage.removeItem(CAJA_KEY)
  } catch { /* localStorage no disponible — el fallback en memoria mantiene la sesión */ }
}

// ─────────────────────────────────────────────────────────────────────────────

// onGoTo (opcional): navegar a otra sección del panel admin (ej. 'orders').
export default function CashierPanel({ onGoTo } = {}) {
  // Precarga jsPDF: si luego se cae la red, el PDF del cierre/reporte igual sale
  useEffect(() => { import('@/utils/pdf').catch(() => {}) }, [])
  const { orders, loading, todaySales, updateOrder, resetLocalOrders } = useOrders()
  const { user } = useAuth()
  // totalToday = suma de egresos registrados hoy — ya viene protegida contra
  // valores null/NaN dentro de ExpensesContext (reduce con `e.monto || 0`).
  // todayExpenses = el detalle (concepto, categoría, monto) para el reporte PDF.
  const { totalToday: totalEgresosHoy, todayExpenses, archiveActive } = useExpenses()
  // Estado global de caja — lo que ven POS/Externos/App Mesero para
  // habilitar o bloquear "Enviar a Cocina". CashierPanel es quien lo escribe.
  const { setCajaEstado } = useCaja()

  // ── Estado de sesión de caja (persiste entre recargas) ───────────────────
  const [cajaSession, setCajaSession] = useState(loadCajaSession)
  const [fondoInput,  setFondoInput]  = useState('')
  // Conteo físico de efectivo al cerrar caja — para el arqueo
  const [efectivoReal, setEfectivoReal] = useState('')

  // ── Estado del panel ──────────────────────────────────────────────────────
  const [tab,           setTab]           = useState('pending')
  const [showCierre,    setShowCierre]    = useState(false)
  const [cierreLoading, setCierreLoading] = useState(false)
  const [cierreMsg,     setCierreMsg]     = useState('')
  // Snapshot de totales tomado ANTES de resetLocalOrders() para mostrar datos
  // correctos en el modal de éxito aunque las órdenes ya estén limpias en memoria.
  const [cierreResumen, setCierreResumen] = useState(null)
  const [cierreError,   setCierreError]   = useState('')   // motivo legible si el cierre NO se hizo
  const [cierreAviso,   setCierreAviso]   = useState('')   // aviso discreto (migración pendiente)
  // Candado contra doble clic: se toma ANTES de cualquier await, así dos
  // clics seguidos nunca ejecutan dos cierres (el servidor además tiene su
  // propio candado + CIERRE_DUPLICADO).
  const cierreEnCursoRef                  = useRef(false)
  const lastPrintRef                      = useRef(null)
  const [printBanner,   setPrintBanner]   = useState(null)

  // ── Pedidos sin cobrar / mesas ocupadas (anticipa la regla del servidor) ──
  // Se consulta TODO lo no archivado (de cualquier fecha: un pedido abierto
  // de ayer también bloquea el cierre). Se refresca cada vez que cambia
  // `orders` — o sea, con la suscripción Realtime que ya tiene OrdersContext,
  // sin abrir canales nuevos.
  const [estadoCierre, setEstadoCierre] = useState({ pedidos: [], mesas: [], loaded: false, error: '' })
  const [resolverId,   setResolverId]   = useState(null)
  const estadoReqRef = useRef(0)
  const refreshEstadoCierre = useCallback(async () => {
    if (DEMO_MODE) { setEstadoCierre(s => ({ ...s, loaded: true })); return }
    const req = ++estadoReqRef.current
    try {
      const data = await DB.getEstadoCierre()
      if (req !== estadoReqRef.current) return   // llegó una respuesta más nueva
      setEstadoCierre({ pedidos: data.pedidos || [], mesas: data.mesas || [], loaded: true, error: '' })
    } catch (e) {
      if (req !== estadoReqRef.current) return
      setEstadoCierre(s => ({ ...s, loaded: true, error: e?.message || 'sin conexión' }))
    }
  }, [])
  const hayTurno = !!cajaSession
  useEffect(() => {
    if (!hayTurno) return undefined
    const t = setTimeout(refreshEstadoCierre, 700)
    return () => clearTimeout(t)
  }, [orders, hayTurno, refreshEstadoCierre])

  // Servidor + contexto: para un pedido que está en ambos manda el contexto
  // (tiempo real, incluye pedidos offline aún sin sincronizar).
  const pedidosVivos = useMemo(() => {
    const byId = new Map()
    for (const o of estadoCierre.pedidos) if (o?.id) byId.set(o.id, o)
    for (const o of orders) if (o?.id) byId.set(o.id, o)
    return [...byId.values()].filter(o => o.status !== 'archivado')
  }, [estadoCierre.pedidos, orders])

  const abiertos = useMemo(() => pedidosVivos
    .filter(o => isPedidoAbierto(o.status))
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))),
  [pedidosVivos])

  // Mesas marcadas ocupadas SIN pedido abierto: no bloquean, el cierre las libera
  const mesasHuerfanas = useMemo(() => {
    const conPedido = new Set(abiertos.map(o => Number(o.table_number)).filter(n => n > 0))
    return estadoCierre.mesas
      .filter(m => m && m.estado !== 'libre')
      .filter(m => !conPedido.has(Number(m.numero_mesa)) && !(m.unida_a != null && conPedido.has(Number(m.unida_a))))
      .map(m => Number(m.numero_mesa))
      .sort((a, b) => a - b)
  }, [estadoCierre.mesas, abiertos])

  const verificandoAbiertos = !DEMO_MODE && hayTurno && !estadoCierre.loaded

  // ── Apertura de caja ──────────────────────────────────────────────────────
  function handleAbrirCaja() {
    const fondo   = parseFloat(fondoInput) || 0
    const session = {
      openedAt:     new Date().toISOString(),
      openedBy:     user?.name || 'Cajero',
      fondoInicial: fondo,
    }
    // Guardar PRIMERO en localStorage (best-effort con try/catch interno)
    saveCajaSession(session)
    // Actualizar el estado de React SIEMPRE, independientemente de si localStorage falló
    setCajaSession(session)
    setFondoInput('')
    setEfectivoReal('') // turno nuevo — limpiar cualquier arqueo del turno anterior
    // Propaga "caja abierta" a POS/Externos/App Mesero — habilita "Enviar a
    // Cocina" ahí de inmediato. Best-effort (no bloquea la apertura local si falla).
    setCajaEstado(true, session)
  }

  // ── Wrapper de cobro — snapshot ANTES del await para evitar closure stale ─
  const handleUpdate = useCallback(async (orderId, changes) => {
    // Capturar el pedido en su estado actual, ANTES de que updateOrder
    // modifique el array de orders de forma optimista.
    // (pedidosVivos incluye pedidos de días anteriores que no están en `orders`)
    const orderSnapshot = orders.find(o => o.id === orderId) || pedidosVivos.find(o => o.id === orderId)

    await updateOrder(orderId, changes)
    refreshEstadoCierre()

    if (!changes.payment_method) return
    if (!orderSnapshot) return

    let customerName = null
    try { customerName = JSON.parse(orderSnapshot.notes || '{}').customerName || null } catch (_) { /* notas sin JSON */ }

    const printData = {
      mesa:          orderSnapshot.table_number > 0 ? orderSnapshot.table_number : null,
      zone:          orderSnapshot.zone || 'Salón',
      waiterName:    orderSnapshot.waiter_name || null,
      items:         (orderSnapshot.items || []).map(i => ({
        name:  i.name,
        price: i.price || 0,
        qty:   i.qty ?? i.quantity ?? 1,
      })),
      total:         orderSnapshot.total || 0,
      paymentMethod: changes.payment_method,
      paymentBreakdown: Array.isArray(changes.payment_breakdown) ? changes.payment_breakdown : null,
      customerName,
      packaging:     { count: orderSnapshot.packaging_count, unit: orderSnapshot.packaging_unit },
    }

    lastPrintRef.current = printData
    printReceipt(printData)

    const pmName = PM_DISPLAY[changes.payment_method] || changes.payment_method
    setPrintBanner({ msg: `✓ Cobrado · ${pmName}`, pm: changes.payment_method })
    setTimeout(() => setPrintBanner(null), 12000)
  }, [updateOrder, orders, pedidosVivos, refreshEstadoCierre])

  // Para pedidos que no son "por cobrar" (en cocina, listos de mesa): avanzar
  // estado / anular desde la lista de pendientes y refrescarla al instante.
  const updateAndRefresh = useCallback(async (orderId, changes) => {
    await updateOrder(orderId, changes)
    refreshEstadoCierre()
  }, [updateOrder, refreshEstadoCierre])

  // "Por Cobrar" = pedidos entregados por mesero ('served')
  //              + pedidos 'ready' de zonas sin mesero (Para Llevar, Delivery, Recojo)
  // (incluye los de días anteriores que quedaron sin cobrar)
  const served = useMemo(() => pedidosVivos.filter(o =>
    o.status === 'served' ||
    (o.status === 'ready' && DIRECT_TO_CASHIER_ZONES.includes(o.zone))
  ), [pedidosVivos])

  // Ventas cobradas del turno = todaySales del contexto (idéntico al PANEL)
  // + cobros aún no archivados de días anteriores (un turno que nunca se
  // cerró). El servidor cuenta exactamente este mismo conjunto al cerrar:
  // todo lo cobrado y no archivado. Antes esos cobros viejos se archivaban
  // sin aparecer en ningún arqueo.
  const cobradosAnteriores = useMemo(() => {
    const ids = new Set(todaySales.map(o => o.id))
    return pedidosVivos.filter(o => isPedidoCobrado(o.status) && !ids.has(o.id))
  }, [pedidosVivos, todaySales])
  const paid = useMemo(() => (cobradosAnteriores.length ? [...todaySales, ...cobradosAnteriores] : todaySales),
    [todaySales, cobradosAnteriores])

  const totalRevenue = useMemo(() =>
    paid.reduce((s, o) => s + (o.total || 0), 0), [paid])
  // Envases descartables cobrados hoy (ya incluidos en totalRevenue)
  const envases = useMemo(() => paid.reduce((acc, o) => ({
    count: acc.count + (Math.floor(Number(o.packaging_count) || 0)),
    total: acc.total + (Number(o.packaging_total) || 0),
  }), { count: 0, total: 0 }), [paid])

  // Un pedido 'mixto' (pago dividido — ver migracion-pago-mixto.sql) reparte su
  // monto entre los métodos reales de payment_breakdown. Esto alimenta
  // directamente efectivoVentas de abajo — CRÍTICO para el arqueo físico de
  // caja: la parte en efectivo de un cobro dividido tiene que contarse igual
  // que cualquier otra venta en efectivo, ni de más ni de menos.
  const byPayment = useMemo(() => paid.reduce((acc, o) => {
    const breakdown = Array.isArray(o.payment_breakdown) ? o.payment_breakdown : null
    if (breakdown && breakdown.length) {
      for (const leg of breakdown) acc[leg.metodo] = (acc[leg.metodo] || 0) + (Number(leg.monto) || 0)
    } else {
      const pm = o.payment_method || o.paymentMethod || 'efectivo'
      acc[pm] = (acc[pm] || 0) + (o.total || 0)
    }
    return acc
  }, {}), [paid])

  // ── Cálculo de caja: efectivo, digital, egresos y saldo esperado ───────────
  // Todo protegido contra null/undefined/NaN (fondo corrupto en localStorage,
  // egresos sin cargar aún, etc.) — nunca debe propagar NaN a la UI.
  const fondoInicial     = Number(cajaSession?.fondoInicial) || 0
  const efectivoVentas   = Number(byPayment.efectivo) || 0
  const digitalVentas    = Math.max(0, (Number(totalRevenue) || 0) - efectivoVentas)
  // Solo los egresos pagados en EFECTIVO salen del cajón. Un gasto pagado con
  // Yape/Plin/Tarjeta no reduce el efectivo físico — restarlo hacía que el
  // arqueo marcara un faltante inexistente. Sin método = efectivo (como antes).
  const totalEgresos     = useMemo(() => {
    if (!Array.isArray(todayExpenses)) return Number(totalEgresosHoy) || 0
    return todayExpenses
      .filter(e => !EGRESO_METODOS_DIGITALES.includes(e?.metodoPago))
      .reduce((s, e) => s + (Number(e?.monto) || 0), 0)
  }, [todayExpenses, totalEgresosHoy])
  // Efectivo que debería haber físicamente en caja ahora mismo — se resta el
  // total de egresos registrados, así un egreso siempre se refleja al instante.
  const efectivoEsperado = fondoInicial + efectivoVentas - totalEgresos

  const efectivoRealNum   = efectivoReal.trim() === '' ? null : Number(efectivoReal)
  const efectivoRealValido = efectivoRealNum !== null && isFinite(efectivoRealNum) && efectivoRealNum >= 0
  const diferenciaCaja     = efectivoRealValido ? efectivoRealNum - efectivoEsperado : null

  async function handleGenerateReport() {
    try {
      await generateDailySalesReport(paid, new Date(), todayExpenses)
    } catch (_) { /* best-effort */ }
  }

  // ── Cierre de Caja ─────────────────────────────────────────────────────────
  // Flujo:
  //   1. Snapshot de datos ANTES de cualquier operación asíncrona
  //   2. RPC atómica cerrar_turno_caja (migracion-cierres-turno.sql): calcula
  //      los montos en el servidor, guarda el arqueo en cierres_caja y limpia.
  //      · Si la función NO existe (migración pendiente) → cierre de siempre
  //        (ejecutar_cierre_caja_total, o archiveOrders + liberarTodasMesas).
  //      · Ante CUALQUIER otro error (pedidos sin cobrar, red, permisos…) NO
  //        se archiva ni se libera nada: el turno sigue abierto y se explica.
  //   3. PDF DESPUÉS de confirmar el cierre, con los montos del servidor
  //   4. Limpiar estado React local, cola offline y egresos
  //   5. Mostrar el resumen (del servidor) o el error
  //   6. finally: siempre liberar el estado de carga
  //
  // La sesión de caja (cajaSession) se borra SÓLO cuando el usuario confirma
  // "Finalizar turno" en el modal de éxito. Nunca hay redirección automática.
  const handleCierreCaja = useCallback(async () => {
    if (cierreEnCursoRef.current || cierreLoading) return
    // Exige un arqueo válido antes de cerrar — el botón ya queda deshabilitado
    // sin esto, pero se valida de nuevo aquí por si se invoca de otra forma.
    if (!efectivoRealValido) return
    // Pedidos sin cobrar: el servidor también lo rechaza, pero ni se intenta.
    if (abiertos.length > 0) return
    // Cobros/pedidos guardados SIN conexión que aún no llegaron al servidor:
    // si se cierra ahora, el servidor no los cuenta en el arqueo y luego la
    // cola se vaciaba (paso 4) → esas ventas se perdían. Se exige sincronizar.
    // (se marca "en curso" ANTES del await: un doble clic no lanza dos cierres)
    cierreEnCursoRef.current = true
    if (!DEMO_MODE) {
      let bloqueo = null
      try { bloqueo = closeBlockedMessage(await IDB.getQueue()) } catch (_) { bloqueo = null }
      if (bloqueo) { cierreEnCursoRef.current = false; setCierreError(bloqueo); setCierreMsg('error'); return }
    }
    setCierreLoading(true)
    setCierreMsg('')
    setCierreError('')
    setCierreAviso('')

    // Snapshot inmutable tomado ANTES de resetLocalOrders() — se usa solo en
    // el cierre de respaldo (sin migración), cuando no hay datos del servidor.
    const paidSnap             = [...paid]
    const cajaSnap             = cajaSession ? { ...cajaSession } : null
    const localResumen = {
      id:               null,
      historial:        false,
      total:            totalRevenue,
      count:            paidSnap.length,
      byPayment:        { ...byPayment },
      fondoInicial:     Number(cajaSnap?.fondoInicial) || 0,
      openedAt:         cajaSnap?.openedAt || null,
      openedBy:         cajaSnap?.openedBy || '',
      closedAt:         null,
      closedBy:         user?.name || '',
      efectivoVentas,
      digitalVentas,
      totalEgresos,
      efectivoEsperado,
      efectivoReal:     efectivoRealNum,
      diferencia:       diferenciaCaja,
      envases:          { ...envases },
      pedidos:          paidSnap,
      // Egresos activos del turno — capturados ANTES de archiveActive()
      egresos:          [...todayExpenses],
    }

    try {
      // ── Paso 2: cierre en el servidor ──────────────────────────────────────
      let resumen = null
      if (!DEMO_MODE) {
        try {
          const data = await DB.cerrarTurnoCaja({
            fondo:           Number(cajaSnap?.fondoInicial) || 0,
            efectivoContado: efectivoRealNum,
            openedAt:        cajaSnap?.openedAt || null,
            openedBy:        cajaSnap?.openedBy || null,
          })
          resumen = mapCierreResumen(data)
        } catch (err) {
          if (!isMissingRpcError(err, 'cerrar_turno_caja')) {
            // NO se cerró: nada archivado, nada liberado, turno intacto.
            const info = parseCierreError(err)
            console.warn('[Cierre de caja] rechazado:', err?.message || err)
            setCierreError(info.message)
            setCierreMsg('error')
            refreshEstadoCierre()
            return
          }
          // Migración no ejecutada → cierre de siempre (sin historial)
          try {
            await DB.ejecutarCierreCajaTotal()
          } catch {
            // La RPC no existe o falló: intentar fallbacks de forma atómica.
            await Promise.allSettled([
              DB.archiveOrders().catch(() => {}),
              DB.liberarTodasMesas().catch(() => {}),
            ])
          }
        }
      }
      const final = resumen || { ...localResumen, closedAt: new Date().toISOString() }

      // ── Paso 3: PDF con los datos ya confirmados ───────────────────────────
      try {
        await generateDailySalesReport(final.pedidos, new Date(), final.egresos, { cierre: final })
      } catch (_) {
        // El PDF falla silenciosamente: el cierre ya está hecho.
      }

      // ── Paso 4: Vaciar estado React de inmediato ───────────────────────────
      resetLocalOrders()
      setEstadoCierre({ pedidos: [], mesas: [], loaded: false, error: '' })

      // ── Paso 4: (antes se vaciaba la cola offline aquí y se perdían cobros
      // no sincronizados). Ahora el cierre exige la cola vacía antes de
      // empezar (ver arriba), así que no hay nada que borrar.

      // ── Paso 5: Archivar egresos activos del turno (best-effort) ───────────
      // Quedan guardados en el historial (no se borran); el panel de Egresos
      // los deja de mostrar como "activos" a partir de aquí. Si la columna
      // `archived` aún no existe (migración pendiente), no debe bloquear el
      // cierre de caja — solo se registra el aviso.
      try {
        await archiveActive()
      } catch (e) {
        console.warn('[CashierPanel] archiveActive:', e?.message)
      }

      // ── Paso 6: Cerrar el estado global de caja ─────────────────────────────
      // Bloquea "Enviar a Cocina" en POS/Externos/App Mesero de inmediato,
      // en cualquier dispositivo. Best-effort — no bloquea el cierre local.
      await setCajaEstado(false, { closedAt: final.closedAt || new Date().toISOString() })

      // Auditoría (best-effort, no se espera)
      DB.logAudit({
        actorId: user?.uid, actorName: user?.name, action: 'cash_close',
        entity: 'cierres_caja', entityId: final.id,
        detail: {
          historial: !!final.historial, pedidos: final.count, total: final.total,
          fondo_inicial: final.fondoInicial, efectivo_esperado: final.efectivoEsperado,
          efectivo_contado: final.efectivoReal, diferencia: final.diferencia,
        },
      })

      // Guardar el resumen del turno cerrado para mostrarlo en el modal
      setCierreResumen(final)
      if (!resumen && !DEMO_MODE) setCierreAviso(AVISO_SIN_HISTORIAL)
      setCierreMsg('success')

    } catch (err) {
      // Error inesperado no capturado por los try/catch internos
      console.warn('[Cierre de caja] error inesperado:', err?.message || err)
      setCierreMsg('error')
    } finally {
      // Siempre desbloquear el botón, sin importar el resultado
      cierreEnCursoRef.current = false
      setCierreLoading(false)
    }
  }, [
    paid, totalRevenue, byPayment, cajaSession, resetLocalOrders, cierreLoading,
    efectivoVentas, digitalVentas, totalEgresos, efectivoEsperado, efectivoRealNum,
    efectivoRealValido, diferenciaCaja, archiveActive, setCajaEstado, todayExpenses,
    abiertos, envases, user, refreshEstadoCierre,
  ])

  // ── Pantalla de carga ──────────────────────────────────────────────────────
  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10 }}>
        <Loader2 size={22} style={{animation:'spin .8s linear infinite'}}/>
        <span style={{ color: 'var(--fog)', fontSize: 13 }}>Cargando datos de caja...</span>
      </div>
    )
  }

  // ── Pantalla de apertura de caja ───────────────────────────────────────────
  // Persiste entre recargas via localStorage; sólo vuelve a aparecer después
  // de un Cierre de Caja explícito o si el operador limpia el almacenamiento.
  if (!cajaSession) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        height: '100%', background: 'var(--ink)',
      }}>
        <div style={{
          background: 'var(--ink2)', border: '1px solid var(--line2)',
          borderRadius: 20, padding: '36px 32px', maxWidth: 380, width: '100%',
          textAlign: 'center', boxShadow: '0 20px 60px rgba(20,19,17,.15)',
          margin: '0 16px',
        }}>
          <h2 style={{
            fontFamily: 'var(--display)', fontSize: 24,
            color: 'var(--amber)', letterSpacing: 1, marginBottom: 4, lineHeight: 1,
          }}>
            APERTURA DE CAJA
          </h2>
          <p style={{ fontSize: 12, color: 'var(--fog)', marginBottom: 28, lineHeight: 1.7 }}>
            Registra el fondo inicial y abre el turno<br/>
            para comenzar a registrar ventas del día.
          </p>

          <div style={{ textAlign: 'left', marginBottom: 20 }}>
            <label style={{
              display: 'block', fontSize: 9, fontWeight: 700, color: 'var(--fog)',
              letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 6,
            }}>
              Fondo Inicial (S/) — opcional
            </label>
            <input
              type="number"
              min="0"
              step="0.50"
              value={fondoInput}
              onChange={e => setFondoInput(e.target.value)}
              placeholder="0.00"
              onKeyDown={e => e.key === 'Enter' && handleAbrirCaja()}
              style={{
                width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
                borderRadius: 10, padding: '12px 14px', color: 'var(--snow)',
                fontSize: 18, outline: 'none', boxSizing: 'border-box',
                fontFamily: 'var(--mono)', textAlign: 'right',
              }}
              autoFocus
            />
          </div>

          <button
            onClick={handleAbrirCaja}
            style={{
              width: '100%', padding: 14, borderRadius: 12, border: 'none',
              background: '#2E8556',
              color: '#fff', fontSize: 15, fontWeight: 800, cursor: 'pointer',
              boxShadow: '0 4px 16px rgba(46,133,86,.30)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              transition: 'all .2s',
            }}
            onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-1px)'; e.currentTarget.style.boxShadow = '0 6px 20px rgba(46,133,86,.40)' }}
            onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = '0 4px 16px rgba(46,133,86,.30)' }}
          >
            Abrir Turno de Caja
          </button>

          <p style={{ fontSize: 10, color: 'var(--ghost)', marginTop: 16, lineHeight: 1.5 }}>
            {formatFullDate(new Date())} · {user?.name || 'Cajero'}
          </p>
        </div>
      </div>
    )
  }

  // ── Panel principal ────────────────────────────────────────────────────────
  const openTime = cajaSession?.openedAt
    ? new Date(cajaSession.openedAt).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })
    : '--:--'

  // Resumen a mostrar en el modal: usa el snapshot post-cierre si ya existe,
  // o los valores en vivo si el modal se abrió antes de confirmar el cierre.
  const modalTotal            = cierreResumen?.total            ?? totalRevenue
  const modalCount            = cierreResumen?.count            ?? paid.length
  const modalEfectivoVentas   = cierreResumen?.efectivoVentas   ?? efectivoVentas
  const modalDigitalVentas    = cierreResumen?.digitalVentas    ?? digitalVentas
  const modalTotalEgresos     = cierreResumen?.totalEgresos     ?? totalEgresos
  const modalEfectivoEsperado = cierreResumen?.efectivoEsperado ?? efectivoEsperado
  const modalEnvases          = cierreResumen?.envases          ?? envases

  const esAdmin = user?.role === 'admin'
  const bloqueado = abiertos.length > 0 || verificandoAbiertos
  const confirmDisabled = cierreLoading || !efectivoRealValido || bloqueado
  const confirmTitle = abiertos.length > 0
    ? 'Hay pedidos sin cobrar: cóbralos o anúlalos antes de cerrar caja'
    : verificandoAbiertos ? 'Verificando pedidos abiertos…'
    : !efectivoRealValido ? 'Ingresa el efectivo real contado para poder cerrar caja' : undefined
  const hoyKey = limaDateKey()

  // Tarjeta para resolver un pedido abierto: cobrar (servido / externo listo)
  // o, si es admin, avanzar su estado o anularlo (DB.anularPedido, con motivo).
  function renderResolver(o) {
    const cobrable = o.status === 'served' || (o.status === 'ready' && DIRECT_TO_CASHIER_ZONES.includes(o.zone))
    if (cobrable) return <OrderCard order={o} role="cashier" onUpdate={handleUpdate} compact />
    if (esAdmin) return <OrderCard order={o} role="admin" onUpdate={updateAndRefresh} compact />
    return <OrderCard order={o} role="cashier" compact />
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>

      {/* ── Modal Cierre de Caja ── */}
      {showCierre && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(20,19,17,.45)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 20,
        }}>
          <div style={{
            background: 'var(--ink2)', border: '1px solid var(--line2)',
            borderRadius: 16, padding: '24px 20px', maxWidth: 420, width: '100%',
            maxHeight: 'calc(100vh - 40px)', overflowY: 'auto', boxSizing: 'border-box',
            boxShadow: '0 20px 60px rgba(20,19,17,.12)',
          }}>
            <div style={{ textAlign: 'center', marginBottom: 20 }}>
              <h2 style={{ fontFamily: 'var(--display)', fontSize: 20, color: 'var(--amber)', letterSpacing: 1 }}>
                CERRAR CAJA
              </h2>
              <p style={{ fontSize: 12, color: 'var(--fog)', marginTop: 8, lineHeight: 1.5 }}>
                Esta acción guardará el arqueo del turno, generará el reporte
                de cierre, archivará las órdenes cobradas y liberará las mesas.
              </p>
            </div>

            {/* Pedidos sin cobrar — bloquean el cierre (misma regla del servidor) */}
            {cierreMsg !== 'success' && (
              <PendientesCierre
                abiertos={abiertos}
                verificando={verificandoAbiertos}
                error={estadoCierre.error}
                mesasHuerfanas={mesasHuerfanas}
                hoyKey={hoyKey}
                resolverId={resolverId}
                onToggle={id => setResolverId(prev => (prev === id ? null : id))}
                renderResolver={renderResolver}
                onRefresh={refreshEstadoCierre}
                onGoTo={onGoTo ? () => { setShowCierre(false); onGoTo('orders') } : null}
              />
            )}

            {/* Resumen — muestra snapshot si ya se cerró, o datos en vivo si aún no */}
            <div style={{
              background: 'var(--ink3)', border: '1px solid var(--line)',
              borderRadius: 10, padding: '12px 16px', marginBottom: 20, textAlign: 'center',
            }}>
              <div style={{ fontSize: 10, color: 'var(--fog)', letterSpacing: 1, textTransform: 'uppercase' }}>
                Total {cierreMsg === 'success' ? 'cerrado' : 'a cerrar'}
              </div>
              <div style={{ fontFamily: 'var(--display)', fontSize: 30, color: '#2E8556', lineHeight: 1, marginTop: 4 }}>
                {formatPEN(modalTotal)}
              </div>
              <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 4 }}>
                {modalCount} orden{modalCount !== 1 ? 'es' : ''} cobrada{modalCount !== 1 ? 's' : ''}
              </div>
              {(cierreResumen?.fondoInicial ?? cajaSession?.fondoInicial) > 0 && (
                <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 3 }}>
                  Fondo inicial: {formatPEN(cierreResumen?.fondoInicial ?? cajaSession?.fondoInicial)} · Turno desde las {openTime}
                </div>
              )}
            </div>

            {/* Desglose de caja — efectivo, digital, egresos y saldo esperado */}
            <div style={{
              background: 'var(--ink3)', border: '1px solid var(--line)',
              borderRadius: 10, padding: '12px 14px', marginBottom: 16,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--mist)', marginBottom: 6 }}>
                <span>Venta Efectivo</span>
                <span style={{ fontFamily: 'var(--mono)', color: 'var(--snow)' }}>{formatPEN(modalEfectivoVentas)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--mist)', marginBottom: 6 }}>
                <span>Venta Digital (Yape/Plin/Tarjeta)</span>
                <span style={{ fontFamily: 'var(--mono)', color: 'var(--snow)' }}>{formatPEN(modalDigitalVentas)}</span>
              </div>
              {modalEnvases.count > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#5B7A99', marginBottom: 6 }}>
                  <span>🥡 de lo cual, envases ({modalEnvases.count})</span>
                  <span style={{ fontFamily: 'var(--mono)' }}>{formatPEN(modalEnvases.total)}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--mist)', marginBottom: 8 }}>
                <span>Egresos pagados en efectivo</span>
                <span style={{ fontFamily: 'var(--mono)', color: '#C0392B' }}>− {formatPEN(modalTotalEgresos)}</span>
              </div>
              <div style={{
                borderTop: '1px dashed var(--line2)', paddingTop: 8,
                display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
              }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--fog)' }}>Efectivo Esperado</span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 14, fontWeight: 800, color: 'var(--amber)' }}>
                  {formatPEN(modalEfectivoEsperado)}
                </span>
              </div>
            </div>

            {/* Arqueo — conteo físico de efectivo, solo antes de confirmar */}
            {cierreMsg !== 'success' && (
              <div style={{ marginBottom: 16, textAlign: 'left' }}>
                <label style={{
                  display: 'block', fontSize: 9, fontWeight: 700, color: 'var(--fog)',
                  letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 6,
                }}>
                  Efectivo Real Contado (S/) *
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.10"
                  value={efectivoReal}
                  onChange={e => setEfectivoReal(e.target.value)}
                  placeholder="0.00"
                  disabled={cierreLoading}
                  style={{
                    width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
                    borderRadius: 10, padding: '10px 14px', color: 'var(--snow)',
                    fontSize: 16, outline: 'none', boxSizing: 'border-box',
                    fontFamily: 'var(--mono)', textAlign: 'right',
                  }}
                />
                {efectivoRealValido ? (
                  <div style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, fontSize: 11,
                  }}>
                    <span style={{ color: 'var(--fog)' }}>
                      {diferenciaCaja === 0 ? 'Caja cuadra exacto' : diferenciaCaja > 0 ? 'Sobrante' : 'Faltante'}
                    </span>
                    <span style={{
                      fontFamily: 'var(--mono)', fontWeight: 800, fontSize: 13,
                      color: diferenciaCaja === 0 ? 'var(--mist)' : diferenciaCaja > 0 ? '#2E8556' : '#C0392B',
                    }}>
                      {diferenciaCaja > 0 ? '+' : ''}{formatPEN(diferenciaCaja)}
                    </span>
                  </div>
                ) : (
                  <p style={{ fontSize: 9, color: 'var(--fog)', marginTop: 6, lineHeight: 1.4 }}>
                    Ingresa el efectivo contado físicamente para calcular la diferencia y poder cerrar caja.
                  </p>
                )}
              </div>
            )}

            {cierreMsg === 'success' && cierreResumen && (
              <div style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                background: 'var(--ink3)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 11,
              }}>
                <span style={{ color: 'var(--fog)' }}>Efectivo contado: {formatPEN(cierreResumen.efectivoReal)}</span>
                <span style={{
                  fontFamily: 'var(--mono)', fontWeight: 800, fontSize: 13,
                  color: cierreResumen.diferencia === 0 ? 'var(--mist)' : cierreResumen.diferencia > 0 ? '#2E8556' : '#C0392B',
                }}>
                  {cierreResumen.diferencia > 0 ? '+' : ''}{formatPEN(cierreResumen.diferencia)}
                </span>
              </div>
            )}

            {cierreMsg === 'success' && (
              <div style={{
                background: 'rgba(46,133,86,.12)', border: '1px solid rgba(46,133,86,.3)',
                borderRadius: 8, padding: '10px 14px', fontSize: 12,
                color: '#2E8556', textAlign: 'center', marginBottom: 14,
              }}>
                ✓ Caja cerrada exitosamente. El reporte PDF ha sido generado.
                {cierreResumen?.historial && (
                  <div style={{ fontSize: 10, marginTop: 4, color: 'var(--mist)' }}>
                    Arqueo guardado en el historial{cierreResumen.id ? ` · N° ${String(cierreResumen.id).slice(0, 8).toUpperCase()}` : ''}
                  </div>
                )}
              </div>
            )}
            {cierreMsg === 'success' && cierreAviso && (
              <div role="note" style={{
                background: 'rgba(183,121,31,.08)', border: '1px solid rgba(183,121,31,.3)',
                borderRadius: 8, padding: '8px 12px', fontSize: 10,
                color: '#B7791F', textAlign: 'center', marginBottom: 14, lineHeight: 1.4,
              }}>
                {cierreAviso}
              </div>
            )}
            {cierreMsg === 'error' && (
              <div role="alert" style={{
                background: 'rgba(192,57,43,.12)', border: '1px solid rgba(192,57,43,.3)',
                borderRadius: 8, padding: '10px 14px', fontSize: 12,
                color: '#C0392B', textAlign: 'center', marginBottom: 14, lineHeight: 1.4,
              }}>
                ⚠ {cierreError || 'Error al cerrar caja. Verifica la conexión e intenta nuevamente.'}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              {cierreMsg === 'success' ? (
                /* Al cerrar el modal de éxito, limpiar la sesión de caja.
                   El operador verá la pantalla de "Apertura de Caja" para el próximo turno.
                   NO hay redirección automática al login. */
                <button
                  onClick={() => {
                    setShowCierre(false)
                    setCierreMsg('')
                    setCierreResumen(null)
                    setCierreAviso('')
                    setCierreError('')
                    setResolverId(null)
                    setEfectivoReal('')
                    saveCajaSession(null)
                    setCajaSession(null)
                  }}
                  style={{
                    flex: 1, padding: '11px', borderRadius: 10, border: '1px solid rgba(46,133,86,.4)',
                    background: 'rgba(46,133,86,.12)', color: '#2E8556',
                    fontSize: 13, fontWeight: 700, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  }}
                >
                  <LogOut size={14}/> Finalizar turno
                </button>
              ) : (
                <>
                  <button
                    onClick={() => {
                      setShowCierre(false)
                      setCierreMsg('')
                      setCierreError('')
                      setCierreResumen(null)
                      setResolverId(null)
                    }}
                    disabled={cierreLoading}
                    style={{
                      flex: 1, padding: '11px', borderRadius: 10, border: '1px solid var(--line2)',
                      background: 'var(--ink3)', color: 'var(--mist)',
                      fontSize: 13, fontWeight: 700, cursor: cierreLoading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={handleCierreCaja}
                    disabled={confirmDisabled}
                    title={confirmTitle}
                    style={{
                      flex: 2, padding: '11px', borderRadius: 10, border: 'none',
                      background: confirmDisabled ? 'var(--ink3)' : '#C0392B',
                      color: confirmDisabled ? 'var(--fog)' : '#fff',
                      fontSize: 13, fontWeight: 800,
                      cursor: confirmDisabled ? 'not-allowed' : 'pointer',
                      letterSpacing: .5,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                    }}
                  >
                    {cierreLoading
                      ? <><RotateCw size={13} style={{animation:'spin .8s linear infinite'}}/> Cerrando...</>
                      : abiertos.length > 0
                        ? <><Lock size={13}/> Hay pedidos sin cobrar</>
                        : 'Confirmar Cierre'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Resumen de ingresos ── */}
      <div style={{
        padding: '14px 16px', borderBottom: '1px solid var(--line)',
        background: 'var(--ink1)', flexShrink: 0,
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 12 }}>
          <div>
            <p style={{ fontSize: 9, color: 'var(--fog)', letterSpacing: 1.5, textTransform: 'uppercase' }}>
              Ventas del día · {formatFullDate(new Date())}
            </p>
            <p style={{ fontFamily: 'var(--display)', fontSize: 36, color: 'var(--amber)', lineHeight: 1, marginTop: 4 }}>
              {formatPEN(totalRevenue)}
            </p>
            <p style={{ fontSize: 9, color: '#2E8556', marginTop: 3, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
              <Circle size={7} fill="#2E8556" color="#2E8556"/> Turno desde las {openTime}
              {cajaSession?.fondoInicial > 0 && ` · Fondo: ${formatPEN(cajaSession.fondoInicial)}`}
            </p>
            {/* Saldo en efectivo disponible en caja ahora mismo — ya descuenta
                automáticamente cualquier egreso registrado durante el turno. */}
            <p style={{ fontSize: 10, color: 'var(--mist)', marginTop: 4, fontWeight: 700 }}>
              Efectivo disponible en caja:{' '}
              <span style={{ color: efectivoEsperado >= 0 ? 'var(--snow)' : '#C0392B' }}>
                {formatPEN(efectivoEsperado)}
              </span>
              {totalEgresos > 0 && ` (después de ${formatPEN(totalEgresos)} en egresos en efectivo)`}
            </p>
            {envases.count > 0 && (
              <p style={{ fontSize: 10, color: '#5B7A99', marginTop: 2, fontWeight: 700 }}>
                🥡 Envases cobrados: {envases.count} · {formatPEN(envases.total)} (incluidos en las ventas)
              </p>
            )}
            {cobradosAnteriores.length > 0 && (
              <p style={{ fontSize: 10, color: '#B7791F', marginTop: 2, fontWeight: 700 }}>
                Incluye {cobradosAnteriores.length} cobro{cobradosAnteriores.length !== 1 ? 's' : ''} de días anteriores aún sin cerrar
              </p>
            )}
            {abiertos.length > 0 && (
              <p style={{ fontSize: 10, color: '#C0392B', marginTop: 2, fontWeight: 700 }}>
                {abiertos.length} pedido{abiertos.length !== 1 ? 's' : ''} sin cobrar · cóbralos o anúlalos antes de cerrar caja
              </p>
            )}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
            <button
              onClick={handleGenerateReport}
              style={{
                padding: '8px 14px', background: 'var(--ink3)',
                border: '1px solid var(--line2)', borderRadius: 'var(--r2)',
                color: 'var(--mist)', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 6,
              }}
            >
              <FileText size={13}/> Reporte PDF
            </button>
            <button
              onClick={() => { setShowCierre(true); setCierreMsg(''); setCierreError(''); refreshEstadoCierre() }}
              title={abiertos.length > 0 ? `${abiertos.length} pedido(s) sin cobrar bloquean el cierre` : undefined}
              style={{
                padding: '8px 14px',
                background: 'rgba(192,57,43,.10)',
                border: '1px solid rgba(192,57,43,.35)', borderRadius: 'var(--r2)',
                color: '#C0392B', fontSize: 11, fontWeight: 800, cursor: 'pointer',
                display: 'flex', alignItems: 'center', gap: 6, letterSpacing: .5,
              }}
            >
              <Flag size={13}/> Cerrar Caja
              {abiertos.length > 0 && (
                <span aria-label={`${abiertos.length} pedidos sin cobrar`} style={{
                  background: '#C0392B', color: '#fff', borderRadius: 10,
                  fontSize: 9, fontWeight: 800, padding: '1px 6px', lineHeight: 1.4,
                }}>{abiertos.length}</span>
              )}
            </button>
          </div>
        </div>

        {/* ── Banner de impresión + Reimprimir ── */}
        {printBanner && (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            background: 'rgba(46,133,86,.1)', border: '1px solid rgba(46,133,86,.3)',
            borderRadius: 'var(--r2)', padding: '8px 12px', marginBottom: 10,
            animation: 'fadeUp .25s ease forwards',
          }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#2E8556', display: 'flex', alignItems: 'center', gap: 5 }}>
              <Printer size={13}/> {printBanner.msg} — Ticket impreso
            </span>
            <button
              onClick={() => { if (lastPrintRef.current) printReceipt(lastPrintRef.current) }}
              style={{
                padding: '4px 12px', borderRadius: 20, cursor: 'pointer',
                background: 'transparent', border: '1px solid rgba(46,133,86,.5)',
                color: '#2E8556', fontSize: 11, fontWeight: 700,
                display: 'flex', alignItems: 'center', gap: 5,
              }}
            >
              <RotateCw size={12}/> Reimprimir
            </button>
          </div>
        )}

        {/* Desglose por método de pago */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {Object.entries(byPayment).map(([pm, total]) => (
            <div key={pm} style={{
              background: 'var(--ink3)', border: '1px solid var(--line)',
              borderRadius: 'var(--r2)', padding: '6px 12px',
              display: 'flex', alignItems: 'center', gap: 6,
            }}>
              {(() => { const PmIcon = PAYMENT_ICONS[pm] || Wallet; return <PmIcon size={14}/>; })()}
              <div>
                <div style={{ fontSize: 10, color: 'var(--fog)', textTransform: 'capitalize' }}>{pm}</div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--emerald)', fontWeight: 700 }}>
                  {formatPEN(total)}
                </div>
              </div>
            </div>
          ))}
          {Object.keys(byPayment).length === 0 && (
            <span style={{ fontSize: 11, color: 'var(--fog)' }}>
              No hay ventas registradas aún
            </span>
          )}
        </div>

        {/* Contadores */}
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          {[
            { label: 'Por cobrar', val: served.length, color: '#9A6F1F' },
            { label: 'Cobrados',   val: paid.length,   color: '#2E8556' },
          ].map(s => (
            <div key={s.label} style={{
              flex: 1, background: 'var(--ink2)', border: '1px solid var(--line)',
              borderRadius: 'var(--r2)', padding: '8px 10px', textAlign: 'center',
            }}>
              <div style={{ fontFamily: 'var(--display)', fontSize: 22, color: s.color, lineHeight: 1 }}>{s.val}</div>
              <div style={{ fontSize: 9, color: 'var(--fog)', marginTop: 1, letterSpacing: .5 }}>{s.label.toUpperCase()}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Tabs ── */}
      <div style={{
        display: 'flex', gap: 4, padding: '8px 14px',
        borderBottom: '1px solid var(--line)', flexShrink: 0,
      }}>
        {[
          { key: 'pending', label: `Por Cobrar (${served.length})` },
          { key: 'paid',    label: `Cobrados (${paid.length})` },
        ].map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            style={{
              padding: '6px 14px', borderRadius: 20, border: 'none',
              fontWeight: 700, fontSize: 11, cursor: 'pointer', transition: 'all .15s',
              background: tab === t.key ? 'var(--brand-ink)' : 'var(--ink3)',
              color: tab === t.key ? 'var(--on-brand)' : 'var(--mist)',
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── Lista de órdenes ── */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {(tab === 'pending' ? served : paid).map(order => (
          <OrderCard
            key={order.id}
            order={order}
            role="cashier"
            onUpdate={tab === 'pending' ? handleUpdate : updateOrder}
          />
        ))}

        {(tab === 'pending' ? served : paid).length === 0 && (
          <div style={{
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', gap: 8, paddingTop: 40,
          }}>
            {tab === 'pending' ? <Bell size={34} strokeWidth={1.5} style={{opacity:.5}}/> : <CheckCircle2 size={34} strokeWidth={1.5} style={{opacity:.5}}/>}
            <p style={{ color: 'var(--fog)', fontSize: 13 }}>
              {tab === 'pending'
                ? 'No hay pedidos por cobrar'
                : 'No hay ventas cobradas aún'}
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

// ── Pedidos sin cobrar que bloquean el cierre ────────────────────────────────
// "Mesa 4 · Juan · S/ 58.00 · servido" — con la fecha si es de otro día. Cada
// fila se puede abrir para resolverla ahí mismo (cobrar / avanzar / anular).
function PendientesCierre({
  abiertos, verificando, error, mesasHuerfanas, hoyKey,
  resolverId, onToggle, renderResolver, onRefresh, onGoTo,
}) {
  if (!verificando && !error && abiertos.length === 0 && mesasHuerfanas.length === 0) return null

  const fechaCorta = iso => {
    const key = limaDateKey(iso)
    if (!key || key === hoyKey) return ''
    const [, m, d] = key.split('-')
    return ` · ${d}/${m}`
  }

  return (
    <div data-testid="pendientes-cierre" style={{ marginBottom: 16 }}>
      {verificando && abiertos.length === 0 && (
        <div style={{ fontSize: 11, color: 'var(--fog)', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
          <Loader2 size={12} style={{ animation: 'spin .8s linear infinite' }}/> Verificando pedidos abiertos…
        </div>
      )}

      {error && (
        <div style={{ fontSize: 10, color: '#B7791F', marginBottom: 8, lineHeight: 1.4 }}>
          No se pudo verificar en el servidor los pedidos abiertos de otros días; se revisan los de hoy.
        </div>
      )}

      {abiertos.length > 0 && (
        <div style={{
          border: '1px solid rgba(192,57,43,.35)', background: 'rgba(192,57,43,.06)',
          borderRadius: 10, padding: '10px 12px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
            <span style={{ fontSize: 11, fontWeight: 800, color: '#C0392B', display: 'flex', alignItems: 'center', gap: 5 }}>
              <AlertTriangle size={13}/> {abiertos.length} pedido{abiertos.length !== 1 ? 's' : ''} sin cobrar
            </span>
            <button onClick={onRefresh} style={{
              background: 'transparent', border: '1px solid var(--line2)', color: 'var(--mist)',
              borderRadius: 8, padding: '3px 8px', fontSize: 10, fontWeight: 700, cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: 4,
            }}><RotateCw size={11}/> Actualizar</button>
          </div>
          <p style={{ fontSize: 10, color: 'var(--mist)', marginBottom: 8, lineHeight: 1.4 }}>
            No se puede cerrar el turno hasta cobrar o anular estos pedidos.
          </p>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {abiertos.map(o => {
              const open = resolverId === o.id
              return (
                <li key={o.id} style={{ background: 'var(--ink2)', border: '1px solid var(--line)', borderRadius: 8 }}>
                  <button
                    onClick={() => onToggle(o.id)}
                    aria-expanded={open}
                    style={{
                      width: '100%', background: 'transparent', border: 'none', cursor: 'pointer',
                      padding: '8px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      gap: 8, textAlign: 'left', color: 'var(--snow)',
                    }}
                  >
                    <span style={{ fontSize: 11, lineHeight: 1.4, minWidth: 0, overflowWrap: 'anywhere' }}>
                      <strong>{pedidoLabel(o)}</strong>
                      {' · '}{o.waiter_name || 'Sin mesero'}
                      {' · '}<span style={{ fontFamily: 'var(--mono)' }}>{formatPEN(o.total || 0)}</span>
                      {' · '}{statusLabelCorto(o.status)}
                      <span style={{ color: '#B7791F', fontWeight: 700 }}>{fechaCorta(o.created_at)}</span>
                    </span>
                    <span style={{ fontSize: 10, color: 'var(--amber)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                      {open ? <>Ocultar <ChevronUp size={12}/></> : <>Resolver <ChevronDown size={12}/></>}
                    </span>
                  </button>
                  {open && <div style={{ padding: '0 8px 8px' }}>{renderResolver(o)}</div>}
                </li>
              )
            })}
          </ul>
          {onGoTo && (
            <button onClick={onGoTo} style={{
              marginTop: 8, background: 'transparent', border: 'none', padding: 0,
              color: 'var(--amber)', fontSize: 11, fontWeight: 700, cursor: 'pointer',
            }}>Ir a la sección Pedidos →</button>
          )}
        </div>
      )}

      {mesasHuerfanas.length > 0 && (
        <div style={{ fontSize: 10, color: 'var(--mist)', marginTop: 8, lineHeight: 1.4 }}>
          Mesas marcadas ocupadas sin pedido abierto: {mesasHuerfanas.join(', ')}. No bloquean el cierre; se liberarán al cerrar.
        </div>
      )}
    </div>
  )
}
