import { useState, useMemo, useCallback, useRef, useEffect, Suspense } from 'react'
import ErrorBoundary from '@/components/ErrorBoundary'
import { useAuth } from '@/features/auth/AuthContext'
import { useOrders } from '@/features/orders/OrdersContext'
import { useTables } from '@/features/tables/TablesContext'
import { useInventory } from '@/features/inventory/InventoryContext'
import { useExpenses } from '@/features/expenses/ExpensesContext'
import { useCaja } from '@/features/cashier/CajaContext'
import { useBusiness, startBusinessSync, getBusiness, isSoloTiquetera } from '@/services/businessConfig'
import { tryAutoReconnect } from '@/services/btPrinter'
import { groupTablesByZone } from '@/data/zones'
import { PAYMENT_METHODS, validateBreakdown, buildOrderPaymentFields, buildPayStatus } from '@/utils/payments'
import { CAT_ICONS } from '@/data/menu'
import { IMG_PLACEHOLDER, handleImgError } from '@/utils/image'
import { hasVariants, makeVariantItem, variantLineId, priceLabel } from '@/utils/variants'
import { clampPackagingCount, normalizePackagingUnit, packagingTotal, itemsTotal, packagingFields } from '@/utils/packaging'
import { formatPEN } from '@/utils/currency'
import { formatFullDate } from '@/utils/dates'
import { escHtml, printReceipt } from '@/utils/print'
import { sendComandaToKitchen, COMANDA_VIA_LABEL } from '@/utils/comanda'
import { DB } from '@/services/supabase'
import { lazyPanel } from '@/utils/lazyPanel'
import { useGuardedClose, UnsavedNudge, DiscardChangesDialog } from '@/components/GuardedClose'
import {
  UtensilsCrossed, Bike, LayoutDashboard, ClipboardList, Map, CalendarDays,
  Package, Wallet, Users, Contact, ShoppingCart, Receipt, ShieldCheck, Settings,
  Store, Lock, Printer, Banknote, CreditCard, Smartphone,
  X, Split, AlertTriangle, Check, Loader2, Flame, Keyboard, Moon, Sun,
  Inbox, Phone, MapPin, Clock, ShoppingBag, Trash2,
  Palette, ChefHat, Bluetooth, Info, Wrench,
  Bell, CheckCircle2, Armchair, Calculator, FileText, ChevronDown, LogOut, QrCode,
  Carrot, KeyRound, CalendarCheck, ChartColumn,
} from 'lucide-react'

/* Pestañas en trozos de JS aparte (React.lazy): el panel abre más rápido y
   cada sección se descarga recién al entrar. jsPDF también se carga a pedido. */
const OrderPanel = lazyPanel(() => import('@/features/orders/OrderPanel'))
const TableMap = lazyPanel(() => import('@/features/tables/TableMap'))
const InventoryPanel = lazyPanel(() => import('@/features/inventory/InventoryPanel'))
/* Estado inicial de un pedido Para Llevar / Delivery / Recojo creado desde
   el panel. Normal: 'pending' (cocina lo ve en pantalla y lo marca "Listo").
   Modo solo tiquetera (Ajustes): nace "Listo" — así pasa directo a "Por
   Cobrar" en caja y se archiva normalmente al cerrar caja (el cierre solo
   archiva externos con kitchen_status = 'ready'). Se lee al momento de crear.
   `solo` se pasa ya leído para que el estado y la marca de `notes` (ver
   marcaSoloTiquetera) salgan de la MISMA lectura del modo. */
function estadoInicialExterno(solo = isSoloTiquetera()) {
  return solo === true
    ? { status: 'ready',   kitchen_status: 'ready' }
    : { status: 'pending', kitchen_status: 'pending' }
}

/* Marca en `notes` de un externo creado en modo solo tiquetera. Como nace
   con kitchen_status='ready', el UPDATE del cobro coincide con el filtro
   "pedido listo" de la app del mesero; con esta marca el mesero sabe que
   ese "listo" NO significa que la comida esté terminada y no avisa. Va en
   el propio pedido (no solo en el modo global) para que cambiar el modo en
   Ajustes con pedidos abiertos no genere avisos falsos. Las demás pantallas
   leen solo sus claves de `notes` y la ignoran. */
function marcaSoloTiquetera(solo) {
  return solo === true ? { soloTiquetera: true } : {}
}

const CashierPanel = lazyPanel(() => import('@/features/cashier/CashierPanel'))
const DailyReportPanel = lazyPanel(() => import('@/features/cashier/DailyReportPanel'))
const ExpensesPanel = lazyPanel(() => import('@/features/expenses/ExpensesPanel'))
const StaffPanel = lazyPanel(() => import('@/features/staff/StaffPanel'))
const AuditPanel = lazyPanel(() => import('@/features/audit/AuditPanel'))
const ReportsPanel = lazyPanel(() => import('@/features/reports/ReportsPanel'))
const CustomersPanel = lazyPanel(() => import('@/features/customers/CustomersPanel'))
const ReservationsPanel = lazyPanel(() => import('@/features/reservations/ReservationsPanel'))
const PurchasesPanel = lazyPanel(() => import('@/features/purchases/PurchasesPanel'))
const InsumosPanel = lazyPanel(() => import('@/features/insumos/InsumosPanel'))
const BusinessSettings = lazyPanel(() => import('@/features/settings/BusinessSettings'))
const PrinterSettings = lazyPanel(() => import('@/features/settings/PrinterSettings'))
const TablesSettings = lazyPanel(() => import('@/features/settings/TablesSettings'))
const WaitersSettings = lazyPanel(() => import('@/features/settings/WaitersSettings'))
const KitchenAccessSettings = lazyPanel(() => import('@/features/settings/KitchenAccessSettings'))
const NetworkPrintSettings = lazyPanel(() => import('@/features/settings/NetworkPrintSettings'))
const DigitalMenuSettings = lazyPanel(() => import('@/features/settings/DigitalMenuSettings'))
const FacturacionSettings = lazyPanel(() => import('@/features/settings/FacturacionSettings'))
const ComandaModoSettings = lazyPanel(() => import('@/features/settings/ComandaModoSettings'))
const generateDailySalesReport = (...a) => import('@/utils/pdf').then(m => m.generateDailySalesReport(...a))

// ── Dark Mode — persiste en localStorage, transición suave vía clase CSS ──────
function useDarkMode() {
  const [dark, setDark] = useState(() => localStorage.getItem('antojitos_theme') === 'dark')
  const toggle = useCallback(() => {
    document.documentElement.classList.add('color-theme-in-transition')
    setDark(prev => {
      const next = !prev
      document.documentElement.setAttribute('data-theme', next ? 'dark' : 'light')
      localStorage.setItem('antojitos_theme', next ? 'dark' : 'light')
      return next
    })
    setTimeout(() => document.documentElement.classList.remove('color-theme-in-transition'), 450)
  }, [])
  useEffect(() => {
    // Aplica el tema guardado al montar (sincroniza DOM con estado React)
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return [dark, toggle]
}

// El campo `icon` (emoji) de PAYMENT_METHODS sigue usándose en texto plano
// (resúmenes de pago, tickets) — este mapa es solo para los botones/tarjetas
// visuales (JSX) de los modales de cobro.
// Efectivo, Yape y Plin usan sus imágenes reales (img/pagos/, las mismas de
// mesero.html); Tarjeta sigue con el ícono de línea. Misma interfaz que un
// ícono de lucide-react (size, style; color/strokeWidth se ignoran en las
// imágenes). Ruta ABSOLUTA: el panel vive en /admin y una relativa no cargaría.
const payImgIcon = (src, kind) => function PayImgIcon({ size = 16, style }) {
  return <img className={`pay-icon ${kind}`} src={src} alt="" width={size} height={size} style={style} draggable={false} />
}
const PAYMENT_ICON_SVG = {
  efectivo: payImgIcon('/img/pagos/efectivo.png', 'mono'),
  tarjeta:  CreditCard,
  yape:     payImgIcon('/img/pagos/yape.png', 'brand'),
  plin:     payImgIcon('/img/pagos/plin.png', 'brand'),
}

// Nombre legible por pestaña — solo para el mensaje del ErrorBoundary,
// no afecta la navegación ni el estado.
const TAB_LABELS = {
  pos: 'POS', external: 'Pedidos Externos', dashboard: 'Resumen',
  orders: 'Pedidos', tables: 'Mesas', reservations: 'Reservas', inventory: 'Stock',
  cashier: 'Caja', dayreport: 'Reporte del día', staff: 'Personal', customers: 'Clientes', purchases: 'Compras', insumos: 'Insumos', expenses: 'Egresos', reports: 'Reportes', audit: 'Auditoría', settings: 'Configuración',
}

// ── Reporte diario de ventas ──────────────────────────────────────────────────
// Usa el mismo generador PDF corporativo del Panel de Caja para mantener
// consistencia visual (logo, tablas, pie de página) en todos los reportes.
async function printDailyReport(todaySales) {
  try {
    await generateDailySalesReport(todaySales, new Date())
  } catch {
    // Fallback: si jsPDF falla (sin soporte del navegador), abrir versión imprimible
    const total = todaySales.reduce((s, o) => s + (o.total || 0), 0)
    const now   = new Date()
    const html  = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Reporte del Día</title>
      <style>
        @page{size:A4;margin:14mm 18mm}
        *{margin:0;padding:0;box-sizing:border-box}
        body{font-family:Arial,sans-serif;font-size:11px;color:#111}
        .hdr{text-align:center;border-bottom:2px solid #111;padding-bottom:8px;margin-bottom:12px}
        table{width:100%;border-collapse:collapse;font-size:10px}
        th{background:#222;color:#fff;padding:5px 6px;text-align:left}
        td{padding:4px 6px;border-bottom:1px solid #eee}
        .footer{margin-top:14px;text-align:center;font-size:9px;color:#aaa}
      </style></head><body>
      <div class="hdr">
        <h1 style="font-size:20px">${escHtml(getBusiness().nombre.toUpperCase())}</h1>
        ${getBusiness().direccion ? `<div>${escHtml(getBusiness().direccion)}</div>` : ''}
        <div style="font-weight:bold;margin-top:6px">REPORTE DE VENTAS · ${now.toLocaleDateString('es-PE', { weekday:'long', year:'numeric', month:'long', day:'numeric' }).toUpperCase()}</div>
        <div style="font-size:10px;color:#666">Generado a las ${now.toLocaleTimeString('es-PE', { hour:'2-digit', minute:'2-digit' })}</div>
      </div>
      <p style="margin-bottom:8px"><strong>Total del día: S/${total.toFixed(2)}</strong> · ${todaySales.length} ventas</p>
      ${todaySales.length === 0 ? '<p style="color:#999">Sin ventas registradas hoy.</p>' : `
      <table>
        <thead><tr><th>#</th><th>Zona</th><th>Mesa</th><th>Mesero</th><th>Productos</th><th>Total</th><th>Pago</th></tr></thead>
        <tbody>${todaySales.map((o, i) => `<tr>
          <td>${i+1}</td><td>${escHtml(o.zone||'—')}</td><td>${escHtml(o.table_number||'—')}</td>
          <td>${escHtml(o.waiter_name||'Admin')}</td>
          <td>${(Array.isArray(o.items) ? o.items : []).map(it=>`${escHtml(it?.qty)}× ${escHtml(it?.name)}`).join(', ')}</td>
          <td>S/${(Number(o.total)||0).toFixed(2)}</td>
          <td>${escHtml(o.status||'—')}</td>
        </tr>`).join('')}</tbody>
      </table>`}
      <div class="footer">Sistema POS · ${escHtml(getBusiness().nombre)}</div>
      </body></html>`
    const win = window.open('', '_blank', 'width=920,height=700,toolbar=1,scrollbars=1')
    if (!win) return
    win.document.write(html)
    win.document.close()
    win.focus()
    win.onload = () => win.print()
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENTE PRINCIPAL
// ═══════════════════════════════════════════════════════════════════════════════
const NAV = [
  { key: 'pos',       icon: UtensilsCrossed, label: 'POS'      },
  { key: 'external',  icon: Bike,            label: 'Externos' },
  { key: 'dashboard', icon: LayoutDashboard, label: 'Panel'    },
  { key: 'orders',    icon: ClipboardList,   label: 'Pedidos'  },
  { key: 'tables',    icon: Map,             label: 'Mesas'    },
  { key: 'reservations', icon: CalendarDays, label: 'Reservas' },
  { key: 'inventory', icon: Package,         label: 'Stock'    },
  { key: 'cashier',   icon: Wallet,          label: 'Caja'     },
  { key: 'dayreport', icon: CalendarCheck,   label: 'Reporte del día' },
  { key: 'staff',     icon: Users,           label: 'Personal' },
  { key: 'customers', icon: Contact,         label: 'Clientes' },
  { key: 'purchases', icon: ShoppingCart,    label: 'Compras'  },
  { key: 'insumos',   icon: Carrot,          label: 'Insumos'  },
  { key: 'expenses',  icon: Receipt,         label: 'Egresos'  },
  { key: 'reports',   icon: ChartColumn,     label: 'Reportes' },
  { key: 'audit',     icon: ShieldCheck,     label: 'Auditoría' },
  { key: 'settings',  icon: Settings,        label: 'Ajustes' },
]

export default function AdminDashboard() {
  const { user, logout } = useAuth()
  const { orders, pending, inProgress, ready, todaySales } = useOrders()
  const { tables, available, occupied } = useTables()
  const { unavailable } = useInventory()
  const [darkMode, toggleDark] = useDarkMode()

  // Datos del negocio (Ajustes) y impresora Bluetooth: se cargan UNA vez al
  // abrir el panel para que el primer ticket ya salga con el nombre/RUC
  // vigentes y, si hay una impresora recordada, ya esté reconectada.
  // Ambas son idempotentes y "best-effort": si fallan, todo sigue como antes.
  useEffect(() => { startBusinessSync(); tryAutoReconnect() }, [])

  const [tab,         setTab]         = useState('pos')
  // Barra inferior (móvil): al cambiar de sección se desplaza para que la
  // sección activa quede siempre a la vista.
  const bottomNavRef = useRef(null)
  useEffect(() => {
    const nav = bottomNavRef.current
    if (!nav) return
    const btn = nav.querySelector(`[data-tab="${tab}"]`)
    if (!btn) return
    const left = btn.offsetLeft - (nav.clientWidth - btn.offsetWidth) / 2
    try { nav.scrollTo({ left: Math.max(0, left), behavior: 'smooth' }) } catch (_) { nav.scrollLeft = Math.max(0, left) }
  }, [tab])
  const [showKeyboard, setShowKeyboard] = useState(false)

  const totalRevenue = useMemo(() =>
    todaySales.reduce((s, o) => s + (o.total || 0), 0), [todaySales])
  const alertCount = pending.length + unavailable.length

  return (
    <div style={{ display: 'flex', height: '100vh', background: 'var(--ink)', overflow: 'hidden' }}>

      {/* ── Sidebar (oculto en móvil, visible en desktop) ── */}
      <nav className="admin-sidebar" style={{
        width: 64, flexShrink: 0, background: 'var(--ink1)',
        borderRight: '1px solid var(--line)',
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        padding: '12px 0', gap: 2, position: 'relative', zIndex: 10,
      }}>
        <div style={{
          width: 38, height: 38, borderRadius: '50%', marginBottom: 8,
          background: 'radial-gradient(circle at 35% 35%, var(--amber), var(--flame) 60%, var(--crimson))',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          boxShadow: '0 0 12px rgba(154,111,31,.2)', flexShrink: 0,
        }}><Flame size={16} color="#fff" fill="#fff" strokeWidth={0}/></div>

        {NAV.map(n => {
          const badge = n.key === 'orders' ? pending.length : n.key === 'external' ? orders.filter(o => ['Delivery','Recojo en Local'].includes(o.zone) && o.status === 'pending').length : 0
          return (
            <button key={n.key} onClick={() => setTab(n.key)} title={n.label} style={{
              width: 48, height: 46, borderRadius: 'var(--r2)',
              display: 'flex', flexDirection: 'column', alignItems: 'center',
              justifyContent: 'center', gap: 2, border: 'none', cursor: 'pointer',
              transition: 'all .18s', position: 'relative',
              background: tab === n.key ? 'rgba(154,111,31,.12)' : 'transparent',
              borderLeft: `2px solid ${tab === n.key ? 'var(--amber)' : 'transparent'}`,
            }}>
              <n.icon size={17} strokeWidth={1.75}/>
              <span style={{ fontSize: 7, color: tab === n.key ? 'var(--amber)' : 'var(--fog)', fontWeight: 700 }}>
                {n.label.toUpperCase().substring(0, 5)}
              </span>
              {badge > 0 && (
                <span style={{
                  position: 'absolute', top: 3, right: 3,
                  background: 'var(--crimson)', color: '#fff',
                  fontSize: 8, fontWeight: 800, width: 14, height: 14,
                  borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>{badge}</span>
              )}
            </button>
          )
        })}
      </nav>

      {/* ── Contenido ── */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{
          background: 'var(--ink1)', borderBottom: '1px solid var(--line)',
          padding: 'env(safe-area-inset-top, 0px) 16px 0',
          minHeight: 'calc(50px + env(safe-area-inset-top, 0px))',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          flexShrink: 0, position: 'relative',
        }} className="topline">
          <div>
            <h1 style={{ fontSize: 17, fontWeight: 600, color: 'var(--snow)', letterSpacing: '-0.01em', lineHeight: 1.2 }}>
              {NAV.find(n => n.key === tab)?.label}
            </h1>
            <p style={{ fontSize: 12, color: 'var(--mist)', marginTop: 1 }}>
              {formatFullDate(new Date())}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {alertCount > 0 && (
              <div className="anim-blink" style={{
                background: 'rgba(192,57,43,.12)', border: '1px solid rgba(192,57,43,.3)',
                borderRadius: 20, padding: '3px 8px',
                fontSize: 10, fontWeight: 700, color: 'var(--crimson)',
              }}><AlertTriangle size={11} style={{verticalAlign:-2,marginRight:3}}/>{alertCount}</div>
            )}
            <button
              onClick={toggleDark}
              title={darkMode ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              style={{
                padding: '3px 10px', borderRadius: 20, cursor: 'pointer',
                border: '1px solid var(--line2)',
                background: darkMode ? 'rgba(168,161,150,.1)' : 'transparent',
                color: darkMode ? 'var(--mist)' : 'var(--fog)',
                fontSize: 14, fontWeight: 700, transition: 'all .15s',
                display: 'inline-flex', alignItems: 'center', gap: 4,
              }}
            >{darkMode ? <Moon size={13}/> : <Sun size={13}/>} <span style={{ fontSize: 10 }}>{darkMode ? 'Oscuro' : 'Claro'}</span></button>
            <AdminUserMenu user={user} onLogout={logout} />
          </div>
        </div>

        <div className={`admin-content-area${showKeyboard ? ' keyboard-open' : ''}`}>
          {/* ErrorBoundary por pestaña, con `key={tab}` — si una sección
              falla al renderizar, solo se rompe ESA pestaña; el header y
              la navegación siguen vivos y cambiar de pestaña limpia el
              error automáticamente (el key distinto remonta el boundary). */}
          <ErrorBoundary key={tab} label={TAB_LABELS[tab] || tab}>
           <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: 'var(--fog)', fontSize: 13 }}>Cargando…</div>}>
            {tab === 'pos'       && <POSSection />}
            {tab === 'external'  && <ExternalOrdersSection />}
            {tab === 'dashboard' && (
              <DashboardOverview
                orders={orders} pending={pending} inProgress={inProgress}
                ready={ready} todaySales={todaySales} totalRevenue={totalRevenue}
                tables={tables} available={available} occupied={occupied} unavailable={unavailable}
              />
            )}
            {tab === 'orders'    && <OrderPanel role="admin" />}
            {tab === 'tables'    && <TableMap />}
            {tab === 'reservations' && <ReservationsPanel />}
            {tab === 'inventory' && <InventoryPanel />}
            {tab === 'cashier'   && <CashierPanel onGoTo={setTab} />}
            {tab === 'dayreport' && <DailyReportPanel />}
            {tab === 'staff'     && <StaffPanel />}
            {tab === 'customers' && <CustomersPanel />}
            {tab === 'purchases' && <PurchasesPanel />}
            {tab === 'insumos'   && <InsumosPanel />}
            {tab === 'expenses'  && <ExpensesPanel />}
            {tab === 'reports'   && <ReportsPanel />}
            {tab === 'audit'     && <AuditPanel />}
            {tab === 'settings'  && <SettingsSection darkMode={darkMode} onToggleDark={toggleDark} />}
           </Suspense>
          </ErrorBoundary>
        </div>
      </div>

      {/* ── Bottom Nav (solo móvil, oculto en desktop) ── */}
      {/* Deslizable a los lados: con 15 secciones no caben todas en un
          celular, así cada botón conserva un tamaño cómodo para el dedo.
          Cerrar sesión está en el menú del usuario (arriba a la derecha). */}
      <nav ref={bottomNavRef} className="admin-bottomnav admin-bottomnav-scroll" aria-label="Secciones" style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        height: 62, zIndex: 200,
        background: 'var(--ink1)',
        borderTop: '1px solid var(--line)',
        boxShadow: '0 -4px 20px rgba(0,0,0,.08)',
        justifyContent: 'flex-start', alignItems: 'stretch',
        padding: 0,
      }}>
        {NAV.map(n => {
          const badge = n.key === 'orders'
            ? pending.length
            : n.key === 'external'
              ? orders.filter(o => ['Delivery','Recojo en Local'].includes(o.zone) && o.status === 'pending').length
              : 0
          const isActive = tab === n.key
          return (
            <button
              key={n.key}
              data-tab={n.key}
              onClick={() => setTab(n.key)}
              title={n.label}
              aria-current={isActive ? 'page' : undefined}
              style={{
                flex: '0 0 auto', minWidth: 64, display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: 3,
                border: 'none', background: 'transparent', cursor: 'pointer',
                color: isActive ? 'var(--amber)' : 'var(--fog)',
                borderTop: `2px solid ${isActive ? 'var(--amber)' : 'transparent'}`,
                transition: 'all .15s',
                padding: '6px 2px 8px',
                position: 'relative',
                minHeight: 44,
              }}
            >
              <n.icon size={20} strokeWidth={1.75}/>
              <span style={{
                fontSize: 8, fontWeight: 700, letterSpacing: .4,
                lineHeight: 1, textTransform: 'uppercase',
                color: isActive ? 'var(--amber)' : 'var(--fog)',
              }}>
                {n.label.substring(0, 6)}
              </span>
              {badge > 0 && (
                <span style={{
                  position: 'absolute', top: 6, left: '50%',
                  transform: 'translateX(4px)',
                  background: 'var(--crimson)', color: '#fff',
                  fontSize: 8, fontWeight: 800,
                  width: 15, height: 15, borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  boxShadow: '0 0 0 2px var(--ink1)',
                }}>{badge > 9 ? '9+' : badge}</span>
              )}
            </button>
          )
        })}
      </nav>

      {showKeyboard && <VirtualKeyboard onClose={() => setShowKeyboard(false)} />}
    </div>
  )
}

// ── Menú del usuario (chip "Nombre · ADMIN" del header) ──────────────────────
// Al tocar el chip se despliega un panel con los datos de la sesión y el botón
// "Cerrar sesión". Pensado sobre todo para móvil, donde el botón SALIR del
// bottom nav queda al final de la barra desplazable y no se ve. Se cierra al
// tocar fuera, con Escape o al volver a tocar el chip.
function AdminUserMenu({ user, onLogout }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const wrapRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = e => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    const onKey = e => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function handleLogout() {
    if (busy) return
    setBusy(true)
    try {
      await onLogout()
      // Al cerrar sesión la ruta protegida desmonta este componente.
    } catch (e) {
      console.error('[Admin] Error al cerrar sesión:', e)
      setBusy(false)
    }
  }

  const color = user?.color || '#9A6F1F'

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className="admin-user-chip"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Opciones de la cuenta"
        style={{
          display: 'flex', alignItems: 'center', gap: 6,
          background: 'var(--ink3)',
          border: `1px solid ${open ? 'var(--amber)' : 'var(--line2)'}`,
          borderRadius: 30, padding: '3px 8px 3px 4px',
          cursor: 'pointer', color: 'inherit', font: 'inherit',
          transition: 'border-color .15s', maxWidth: '100%',
        }}
      >
        <div style={{
          width: 24, height: 24, borderRadius: '50%', flexShrink: 0,
          background: color + '22', color,
          display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12,
        }}>{user?.avatar}</div>
        <span className="admin-user-name" style={{ fontSize: 11, fontWeight: 700 }}>{user?.name}</span>
        <span style={{ fontSize: 9, color: 'var(--amber)', fontWeight: 800, letterSpacing: 1, background: 'rgba(154,111,31,.1)', borderRadius: 10, padding: '1px 6px', flexShrink: 0 }}>
          ADMIN
        </span>
        <ChevronDown size={13} style={{
          flexShrink: 0, color: 'var(--fog)',
          transition: 'transform .2s', transform: open ? 'rotate(180deg)' : 'none',
        }}/>
      </button>

      {open && (
        <div role="menu" className="admin-user-menu" style={{
          position: 'absolute', top: 'calc(100% + 8px)', right: 0, zIndex: 300,
          width: 220, maxWidth: 'calc(100vw - 24px)',
          background: 'var(--ink1)', border: '1px solid var(--line2)',
          borderRadius: 14, boxShadow: '0 12px 32px rgba(0,0,0,.18)',
          padding: 8,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 6px 10px', borderBottom: '1px solid var(--line)' }}>
            <div style={{
              width: 34, height: 34, borderRadius: '50%', flexShrink: 0,
              background: color + '22', color,
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16,
            }}>{user?.avatar}</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {user?.name || 'Administrador'}
              </div>
              <div style={{ fontSize: 10, color: 'var(--fog)' }}>Administrador</div>
            </div>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={handleLogout}
            disabled={busy}
            style={{
              marginTop: 8, width: '100%', minHeight: 42,
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              borderRadius: 10, border: '1px solid rgba(192,57,43,.3)',
              background: 'rgba(192,57,43,.08)', color: 'var(--crimson)',
              fontSize: 13, fontWeight: 700,
              cursor: busy ? 'wait' : 'pointer', opacity: busy ? .7 : 1,
            }}
          >
            {busy ? <Loader2 size={15} className="anim-spin"/> : <LogOut size={15}/>}
            {busy ? 'Cerrando sesión…' : 'Cerrar sesión'}
          </button>
        </div>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// POS — Para Llevar
// ═══════════════════════════════════════════════════════════════════════════════
const TAKEAWAY_KEY = '__TAKEAWAY__'

function POSSection() {
  const { orders, addOrder, updateOrder, anularOrder } = useOrders()
  const { deductStock }           = useInventory()
  const { cajaAbierta }           = useCaja()
  const { user: authUser }        = useAuth()

  const [cartsByTable,           setCartsByTable]           = useState({})
  const [showPayModal,           setShowPayModal]           = useState(false)
  const [mobileTab,              setMobileTab]              = useState('menu')
  const [successMsg,             setSuccessMsg]             = useState('')
  const [takeawayCustomerName,   setTakeawayCustomerName]   = useState('')
  const [takeawayNameError,      setTakeawayNameError]      = useState(false)
  const [takeawayKitchenOrderId, setTakeawayKitchenOrderId] = useState(null)
  // Evita el doble pedido por doble clic: el estado de arriba recién cambia
  // DESPUÉS del await, así que un segundo clic rápido pasaba el guard.
  const sendingRef  = useRef(false)
  const comandaRef  = useRef(null)   // datos de la última comanda (para reimprimir)

  const cart      = cartsByTable[TAKEAWAY_KEY] || {}
  const cartItems = useMemo(() => Object.values(cart).filter(c => c.qty > 0), [cart])
  // Envases descartables (utils/packaging.js): contador en el carrito × precio
  // fijo de Ajustes. NO es un producto: no toca stock. El precio por envase
  // se congela al agregar el primero (si el dueño lo cambia, este pedido no).
  const { business: bizCfg } = useBusiness()
  const pkAvailable = !!bizCfg?.envasesDisponibles
  const [packaging, setPackaging] = useState({ count: 0, unit: null })
  const pkUnit  = packaging.unit ?? normalizePackagingUnit(bizCfg?.envasePrecio)
  const pkTotal = packagingTotal(packaging.count, pkUnit)
  const platosTotal = itemsTotal(cartItems.map(c => ({ price: c.item.price, qty: c.qty })))
  const changePackaging = n => setPackaging(p => ({
    count: clampPackagingCount(n),
    unit:  p.unit ?? normalizePackagingUnit(bizCfg?.envasePrecio),
  }))
  const cartTotal = Math.round((platosTotal + pkTotal) * 100) / 100
  const cartCount = cartItems.reduce((s, c) => s + c.qty, 0)

  // Ya enviado a cocina: el pedido guardado NO cambia, así que el carrito
  // tampoco (si no, se cobraría un total distinto y se descontaría stock de
  // platos que cocina nunca recibió). Para agregar algo: cobrar y hacer otro pedido.
  function lockedMsg() { setSuccessMsg('⚠ Pedido ya enviado a cocina — cóbralo y crea otro pedido para agregar productos'); setTimeout(() => setSuccessMsg(''), 4000) }

  function addToCart(item) {
    if (item.available === false) return // defensa extra — el grid ya bloquea el click
    if (takeawayKitchenOrderId) { lockedMsg(); return }
    setCartsByTable(prev => {
      const tc  = prev[TAKEAWAY_KEY] || {}
      const cur = tc[item.id]?.qty || 0
      return { ...prev, [TAKEAWAY_KEY]: { ...tc, [item.id]: { item, qty: cur + 1 } } }
    })
    if (mobileTab !== 'menu') setMobileTab('menu')
  }

  function changeQty(itemId, delta) {
    if (takeawayKitchenOrderId) { lockedMsg(); return }
    setCartsByTable(prev => {
      const tc   = prev[TAKEAWAY_KEY] || {}
      const cur  = tc[itemId]?.qty || 0
      const next = Math.max(0, cur + delta)
      if (next === 0) {
        const { [itemId]: _, ...rest } = tc
        return { ...prev, [TAKEAWAY_KEY]: rest }
      }
      return { ...prev, [TAKEAWAY_KEY]: { ...tc, [itemId]: { ...tc[itemId], qty: next } } }
    })
  }

  async function clearCart() {
    setCartsByTable(prev => { const { [TAKEAWAY_KEY]: _, ...rest } = prev; return rest })
    setTakeawayKitchenOrderId(null)
    setTakeawayCustomerName('')
    setTakeawayNameError(false)
    setPackaging({ count: 0, unit: null })
  }

  async function handleSendToKitchen() {
    // Defensa extra — el botón ya queda deshabilitado con caja cerrada,
    // pero esto cubre cualquier otra vía de invocación.
    if (!cajaAbierta) { setSuccessMsg('🔒 Caja Cerrada — se requiere abrir la caja para enviar el pedido a cocina'); return }
    if (cartItems.length === 0) { alert('Agrega al menos un producto al pedido'); return }
    if (!takeawayCustomerName.trim()) { setTakeawayNameError(true); return }
    if (takeawayKitchenOrderId || sendingRef.current) return  // ya enviado / enviándose, no duplicar
    sendingRef.current = true

    const solo = isSoloTiquetera()  // una sola lectura: estado y marca coinciden
    let orderId = null
    try {
    orderId = await addOrder({
      table_number:   0,
      zone:           'Para Llevar',
      waiter_name:    null,
      items: cartItems.map(c => ({ id: c.item.id, name: c.item.name, price: c.item.price, qty: c.qty })),
      ...estadoInicialExterno(solo),
      total:          cartTotal,
      ...packagingFields(packaging.count, pkUnit),
      payment_method: null,
      paid_at:        null,
      notes:          JSON.stringify({ customerName: takeawayCustomerName.trim(), ...marcaSoloTiquetera(solo) }),
    }).catch(() => null)
    } finally {
      sendingRef.current = false
    }

    if (!orderId) { setSuccessMsg('⚠ Error al enviar a cocina — intenta de nuevo'); return }

    setTakeawayKitchenOrderId(orderId)
    const name = takeawayCustomerName.trim()
    setSuccessMsg(`✓ Enviado a cocina · ${name} — Ahora puedes cobrar`)
    setTimeout(() => setSuccessMsg(''), 5000)

    // Ticket de comanda (red → Bluetooth → navegador). La pantalla de cocina
    // ya lo recibió; si el ticket falla, se avisa y queda "Reimprimir comanda".
    comandaRef.current = {
      orderId, zone: 'Para Llevar', customerName: name,
      items: cartItems.map(c => ({ name: c.item.name, qty: c.qty })),
      packagingCount: packaging.count,
    }
    const via = await sendComandaToKitchen(comandaRef.current, {
      onLate: () => setSuccessMsg(`⚠ La comanda de ${name} aún no sale en la tiketera — revisa la impresora o la PC del local`),
    })
    setSuccessMsg(via === 'bloqueado'
      ? `⚠ Enviado a cocina · ${name} — ${COMANDA_VIA_LABEL.bloqueado}`
      : `✓ Enviado a cocina · ${name} — ${COMANDA_VIA_LABEL[via]}`)
    setTimeout(() => setSuccessMsg(''), 6000)
  }

  async function handleReprintComanda() {
    if (!comandaRef.current) return
    const via = await sendComandaToKitchen({ ...comandaRef.current, reprint: true }, { forceLocal: true })
    setSuccessMsg(via === 'bloqueado' ? `⚠ ${COMANDA_VIA_LABEL.bloqueado}` : `✓ Reimpresión: ${COMANDA_VIA_LABEL[via]}`)
    setTimeout(() => setSuccessMsg(''), 5000)
  }

  async function handlePay(methodOrSplit) {
    const items = cartItems
    const total = cartTotal
    // methodOrSplit: string (pago simple) o { mixto:true, legs } (pago dividido,
    // ya validado en el modal — se revalida igual aquí por si el total cambió
    // entre que se abrió el modal y se confirmó).
    const isSplit = methodOrSplit && typeof methodOrSplit === 'object'
    if (isSplit) {
      const check = validateBreakdown(methodOrSplit.legs, total)
      if (!check.ok) { setSuccessMsg(`⚠ ${check.message}`); return }
    }
    const { paymentMethod, paymentBreakdown } = isSplit
      ? buildOrderPaymentFields(methodOrSplit.legs)
      : { paymentMethod: methodOrSplit, paymentBreakdown: null }
    const payStatus = buildPayStatus(paymentMethod)

    if (!takeawayKitchenOrderId) return
    // Si el admin anuló este pedido (pestaña Pedidos) antes de cobrarlo, no se
    // cobra sobre un pedido anulado: se suelta para poder reenviarlo a cocina.
    if (orders.find(o => o.id === takeawayKitchenOrderId)?.status === 'anulado') {
      setTakeawayKitchenOrderId(null)
      setSuccessMsg('⚠ Este pedido fue ANULADO. Si el cliente aún lo quiere, envíalo a cocina de nuevo.')
      return
    }

    // Si el servidor RECHAZA el cobro (ya cobrado, anulado, desglose que no
    // cuadra) se avisa y NO se imprime ni se limpia. Sin conexión, el cobro
    // queda guardado en la cola local y se envía solo (updateOrder no falla).
    try {
      await updateOrder(takeawayKitchenOrderId, {
        status:             payStatus,
        payment_method:     paymentMethod,
        payment_breakdown:  paymentBreakdown,
        paid_at:            new Date().toISOString(),
      })
    } catch (err) {
      setShowPayModal(false)
      setSuccessMsg('⚠ ' + (err?.message || 'No se pudo registrar el cobro — intenta de nuevo'))
      return
    }

    deductStock(items.map(c => ({ id: c.item.id, qty: c.qty })))

    printReceipt({
      mesa: null, zone: 'Para Llevar', waiterName: null,
      items: items.map(c => ({ name: c.item.name, price: c.item.price, qty: c.qty })),
      total, paymentMethod,
      paymentBreakdown,
      customerName: takeawayCustomerName.trim() || null,
      packaging: { count: packaging.count, unit: pkUnit, total: pkTotal },
    })

    const name = takeawayCustomerName.trim()
    setCartsByTable(prev => { const { [TAKEAWAY_KEY]: _, ...rest } = prev; return rest })
    setTakeawayKitchenOrderId(null)
    setPackaging({ count: 0, unit: null })
    setShowPayModal(false)
    setMobileTab('menu')
    setTakeawayCustomerName('')
    setTakeawayNameError(false)
    setSuccessMsg(`✓ Cobrado · ${name ? name + ' · ' : ''}S/${total.toFixed(2)}`)
    setTimeout(() => setSuccessMsg(''), 3000)
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

      {/* Encabezado Para Llevar */}
      <div style={{
        background: 'var(--ink2)', borderBottom: '1px solid var(--line)',
        padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap',
      }}>
        <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--amber)', display: 'inline-flex', alignItems: 'center', gap: 5 }}><ShoppingBag size={14}/> Para Llevar</span>
        <div style={{ width: 1, height: 20, background: 'var(--line2)', margin: '0 4px' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, maxWidth: 320 }}>
          <input
            value={takeawayCustomerName}
            onChange={e => { setTakeawayCustomerName(e.target.value); setTakeawayNameError(false) }}
            placeholder="👤 Nombre del cliente (obligatorio)"
            style={{
              flex: 1,
              background: takeawayNameError ? 'rgba(192,57,43,.08)' : 'var(--ink3)',
              border: `1px solid ${takeawayNameError ? '#C0392B' : 'var(--line2)'}`,
              borderRadius: 20, padding: '5px 14px',
              color: 'var(--snow)', fontSize: 12, outline: 'none',
              fontFamily: 'var(--body)',
            }}
            maxLength={60}
          />
        </div>
        {successMsg && (
          <div style={{
            marginLeft: 'auto', background: 'rgba(46,133,86,.15)',
            border: '1px solid rgba(46,133,86,.35)', borderRadius: 20,
            padding: '3px 12px', fontSize: 11, fontWeight: 800, color: '#2E8556',
          }}>{successMsg}</div>
        )}
      </div>

      {/* Mobile tabs */}
      <div style={{ display: 'flex', background: 'var(--ink1)', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
        {[
          { key: 'menu', icon: UtensilsCrossed, label: 'Menú' },
          { key: 'cart', icon: ShoppingCart, label: `Pedido${cartCount > 0 ? ` (${cartCount})` : ''}` },
        ].map(t => (
          <button key={t.key} onClick={() => setMobileTab(t.key)} style={{
            flex: 1, padding: '9px 4px', border: 'none', cursor: 'pointer',
            fontWeight: 700, fontSize: 11, transition: 'all .15s',
            background: mobileTab === t.key ? 'rgba(154,111,31,.08)' : 'transparent',
            color: mobileTab === t.key ? 'var(--amber)' : 'var(--fog)',
            borderBottom: `2px solid ${mobileTab === t.key ? 'var(--amber)' : 'transparent'}`,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
          }}><t.icon size={13}/>{t.label}</button>
        ))}
      </div>

      {/* 2 paneles */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

        {/* PANEL MENÚ */}
        <div style={{
          flex: 1, display: mobileTab === 'menu' ? 'flex' : 'none',
          flexDirection: 'column', overflow: 'hidden',
        }} className="pos-panel-menu">
          <MenuGrid cart={cart} onAdd={addToCart} />
        </div>

        {/* PANEL CARRITO */}
        <div style={{
          width: 280, flexShrink: 0,
          borderLeft: '1px solid var(--line)', background: 'var(--ink1)',
          display: mobileTab === 'cart' ? 'flex' : 'none',
          flexDirection: 'column', overflow: 'hidden',
        }} className="pos-panel-cart">
          <CartPanel
            cartItems={cartItems}
            cartTotal={cartTotal}
            label="Para Llevar"
            subLabel={takeawayCustomerName || null}
            subColor="#5B7A99"
            onChangeQty={changeQty}
            onClear={async () => {
              const ok = await confirmarLimpiezaPedidoEnviado({
                orderId: takeawayKitchenOrderId, orders, anularOrder, user: authUser,
                onMsg: m => { setSuccessMsg(m); setTimeout(() => setSuccessMsg(''), 5000) },
              })
              if (ok) clearCart()
            }}
            takeawayMode={true}
            kitchenSent={!!takeawayKitchenOrderId}
            cajaAbierta={cajaAbierta}
            packaging={pkAvailable ? { count: packaging.count, unit: pkUnit, total: pkTotal, platos: platosTotal, onChange: changePackaging } : null}
            onSendToKitchen={handleSendToKitchen}
            onReprintComanda={takeawayKitchenOrderId ? handleReprintComanda : null}
            onPay={() => {
              if (cartItems.length === 0) { alert('Agrega productos al pedido'); return }
              if (!takeawayCustomerName.trim()) { setTakeawayNameError(true); return }
              if (!takeawayKitchenOrderId) {
                alert('⚠ Primero debes enviar el pedido a cocina antes de proceder al cobro')
                return
              }
              setShowPayModal(true)
            }}
          />
        </div>
      </div>

      <style>{`
        @media (min-width: 768px) {
          .pos-panel-menu { display: flex !important; }
          .pos-panel-cart { display: flex !important; }
        }
      `}</style>

      {showPayModal && (
        <PaymentModal
          mesa={null}
          zone="Para Llevar"
          waiter={null}
          customerName={takeawayCustomerName.trim() || null}
          total={cartTotal}
          onConfirm={handlePay}
          onClose={() => setShowPayModal(false)}
        />
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// PEDIDOS EXTERNOS — Delivery + Recojo en Local
// ═══════════════════════════════════════════════════════════════════════════════
function ExternalOrdersSection() {
  const { orders, addOrder, updateOrder, anularOrder } = useOrders()
  const { deductStock }                   = useInventory()
  const { cajaAbierta }                   = useCaja()
  const { user: authUser }                = useAuth()

  const [orderType,      setOrderType]      = useState('delivery')
  const [form,           setForm]           = useState({ customerName: '', phone: '', address: '', pickupTime: '' })
  const [cart,           setCart]           = useState({})
  const [kitchenOrderId, setKitchenOrderId] = useState(null)  // null = aún no enviado a cocina
  const sendingRef = useRef(false)   // guard anti doble clic (ver POSSection)
  const comandaRef = useRef(null)
  const [showPayModal,   setShowPayModal]   = useState(false)
  const [error,          setError]          = useState('')
  const [mobileTab,      setMobileTab]      = useState('form')
  const [savedMsg,       setSavedMsg]       = useState('')

  const cartItems = useMemo(() => Object.values(cart).filter(c => c.qty > 0), [cart])
  // Envases descartables (utils/packaging.js) — mismo control que el POS
  const { business: bizCfg } = useBusiness()
  const pkAvailable = !!bizCfg?.envasesDisponibles
  const [packaging, setPackaging] = useState({ count: 0, unit: null })
  const pkUnit  = packaging.unit ?? normalizePackagingUnit(bizCfg?.envasePrecio)
  const pkTotal = packagingTotal(packaging.count, pkUnit)
  const platosTotal = itemsTotal(cartItems.map(c => ({ price: c.item.price, qty: c.qty })))
  const changePackaging = n => setPackaging(p => ({
    count: clampPackagingCount(n),
    unit:  p.unit ?? normalizePackagingUnit(bizCfg?.envasePrecio),
  }))
  const cartTotal = Math.round((platosTotal + pkTotal) * 100) / 100
  const cartCount = cartItems.reduce((s, c) => s + c.qty, 0)

  const pendingExternal = useMemo(() =>
    orders.filter(o => {
      const s = String(o.status || '')
      return (
        ['Delivery', 'Recojo en Local'].includes(o.zone) &&
        !s.startsWith('Pagado') &&
        o.status !== 'paid' &&
        o.status !== 'anulado' &&
        !s.startsWith('archivado')
      )
    })
  , [orders])

  const typeConfig = {
    delivery: { icon: '🛵', label: 'Delivery', zone: 'Delivery',       color: '#9A6F1F' },
    pickup:   { icon: '🏪', label: 'Recojo',   zone: 'Recojo en Local', color: '#5B7A99' },
  }
  const cfg = typeConfig[orderType]

  function setField(key, val) {
    setForm(p => ({ ...p, [key]: val }))
    setError('')
  }

  function addToCart(item) {
    if (item.available === false) return // defensa extra — el grid ya bloquea el click
    if (kitchenOrderId) { setSavedMsg('⚠ Pedido ya enviado a cocina — cóbralo y crea otro pedido para agregar productos'); return }
    setCart(prev => {
      const cur = prev[item.id]?.qty || 0
      return { ...prev, [item.id]: { item, qty: cur + 1 } }
    })
    setMobileTab('form')
  }

  function changeQty(itemId, delta) {
    if (kitchenOrderId) return
    setCart(prev => {
      const cur  = prev[itemId]?.qty || 0
      const next = Math.max(0, cur + delta)
      if (next === 0) { const { [itemId]: _, ...r } = prev; return r }
      return { ...prev, [itemId]: { ...prev[itemId], qty: next } }
    })
  }

  function validate() {
    if (!form.customerName.trim()) { setError('Ingresa el nombre del cliente'); return false }
    if (!form.phone.trim())        { setError('Ingresa el teléfono');           return false }
    const digits = form.phone.replace(/\D/g, '')
    if (digits.length < 7 || digits.length > 15) { setError('Teléfono inválido — ingresa entre 7 y 15 dígitos'); return false }
    if (orderType === 'delivery' && !form.address.trim()) { setError('Ingresa la dirección'); return false }
    if (cartItems.length === 0)    { setError('Agrega al menos un producto');   return false }
    return true
  }

  function clearForm() {
    setCart({})
    setPackaging({ count: 0, unit: null })
    setForm({ customerName: '', phone: '', address: '', pickupTime: '' })
    setKitchenOrderId(null)
    setError('')
  }

  // Paso 1 — Enviar a cocina (crea el pedido en Supabase con kitchen_status:'pending')
  async function handleSendToKitchen() {
    // Defensa extra — el botón ya queda deshabilitado con caja cerrada,
    // pero esto cubre cualquier otra vía de invocación.
    if (!cajaAbierta) { setError('🔒 Caja Cerrada — se requiere abrir la caja para enviar el pedido a cocina'); return }
    if (!validate()) { setMobileTab('form'); return }
    if (kitchenOrderId || sendingRef.current) return  // ya enviado / enviándose, no duplicar
    sendingRef.current = true

    const solo = isSoloTiquetera()  // una sola lectura: estado y marca coinciden
    const notes = JSON.stringify({
      customerName: form.customerName,
      phone:        form.phone,
      address:      form.address || null,
      pickupTime:   form.pickupTime || null,
      ...marcaSoloTiquetera(solo),
    })

    let orderId = null
    try {
    orderId = await addOrder({
      table_number:   0,
      zone:           cfg.zone,
      waiter_name:    'Admin',
      items: cartItems.map(c => ({ id: c.item.id, name: c.item.name, price: c.item.price, qty: c.qty })),
      ...estadoInicialExterno(solo),
      total:          cartTotal,
      ...packagingFields(packaging.count, pkUnit),
      payment_method: null,
      paid_at:        null,
      notes,
    }).catch(() => null)
    } finally {
      sendingRef.current = false
    }

    if (!orderId) { setError('Error al enviar a cocina. Intenta de nuevo.'); return }

    setKitchenOrderId(orderId)
    const name = form.customerName
    setSavedMsg(`✓ Enviado a cocina · ${name}`)

    comandaRef.current = {
      orderId, zone: cfg.zone, customerName: name,
      phone:      orderType === 'delivery' ? form.phone : null,
      address:    orderType === 'delivery' ? form.address : null,
      pickupTime: orderType === 'pickup' ? (form.pickupTime || null) : null,
      items: cartItems.map(c => ({ name: c.item.name, qty: c.qty })),
      packagingCount: packaging.count,
    }
    const via = await sendComandaToKitchen(comandaRef.current, {
      onLate: () => setSavedMsg(`⚠ La comanda de ${name} aún no sale en la tiketera — revisa la impresora o la PC del local`),
    })
    setSavedMsg(via === 'bloqueado'
      ? `⚠ Enviado a cocina · ${name} — ${COMANDA_VIA_LABEL.bloqueado}`
      : `✓ Enviado a cocina · ${name} — ${COMANDA_VIA_LABEL[via]}`)
    setTimeout(() => setSavedMsg(''), 6000)
  }

  async function handleReprintComanda() {
    if (!comandaRef.current) return
    const via = await sendComandaToKitchen({ ...comandaRef.current, reprint: true }, { forceLocal: true })
    setSavedMsg(via === 'bloqueado' ? `⚠ ${COMANDA_VIA_LABEL.bloqueado}` : `✓ Reimpresión: ${COMANDA_VIA_LABEL[via]}`)
    setTimeout(() => setSavedMsg(''), 5000)
  }

  // Paso 2 — Cobrar (actualiza el pedido ya existente en cocina)
  async function handleConfirm(method) {
    if (!kitchenOrderId) return  // guard — no debería llegar aquí
    if (orders.find(o => o.id === kitchenOrderId)?.status === 'anulado') {
      setKitchenOrderId(null)
      setSavedMsg('⚠ Este pedido fue ANULADO. Si el cliente aún lo quiere, envíalo a cocina de nuevo.')
      return
    }

    const items = cartItems
    const total = cartTotal
    const zone  = cfg.zone
    const isSplit = method && typeof method === 'object'
    if (isSplit) {
      const check = validateBreakdown(method.legs, total)
      if (!check.ok) { setSavedMsg(`⚠ ${check.message}`); return }
    }
    const { paymentMethod, paymentBreakdown } = isSplit
      ? buildOrderPaymentFields(method.legs)
      : { paymentMethod: method, paymentBreakdown: null }
    const payStatus = buildPayStatus(paymentMethod)

    // Solo actualiza status/pago — kitchen_status NO se toca (cocina lo ve hasta marcarlo 'Listo')
    // Rechazo del servidor → se avisa y no se imprime ni se limpia (ver arriba).
    try {
      await updateOrder(kitchenOrderId, {
        status:             payStatus,
        payment_method:     paymentMethod,
        payment_breakdown:  paymentBreakdown,
        paid_at:            new Date().toISOString(),
      })
    } catch (err) {
      setShowPayModal(false)
      setSavedMsg('⚠ ' + (err?.message || 'No se pudo registrar el cobro — intenta de nuevo'))
      return
    }

    deductStock(items.map(c => ({ id: c.item.id, qty: c.qty })))

    printReceipt({
      mesa: null, zone, waiterName: null,
      items: items.map(c => ({ name: c.item.name, price: c.item.price, qty: c.qty })),
      total, paymentMethod,
      paymentBreakdown,
      customerName: form.customerName, customerPhone: form.phone,
      packaging: { count: packaging.count, unit: pkUnit, total: pkTotal },
    })

    const name = form.customerName
    clearForm()
    setShowPayModal(false)
    setMobileTab('orders')
    setSavedMsg(`✓ ${cfg.label} cobrado · ${name}`)
    setTimeout(() => setSavedMsg(''), 4000)
  }

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

      {/* Header */}
      <div style={{
        background: 'var(--ink2)', borderBottom: '1px solid var(--line)',
        padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0, flexWrap: 'wrap',
      }}>
        {Object.entries(typeConfig).map(([key, c]) => {
          const TypeIcon = key === 'delivery' ? Bike : Store
          return (
            <button key={key} onClick={() => { setOrderType(key); setError('') }} style={{
              padding: '5px 16px', borderRadius: 20, fontWeight: 700, fontSize: 12,
              border: `1px solid ${orderType === key ? c.color : 'var(--line2)'}`,
              background: orderType === key ? c.color + '20' : 'transparent',
              color: orderType === key ? c.color : 'var(--fog)', cursor: 'pointer', transition: 'all .15s',
              display: 'inline-flex', alignItems: 'center', gap: 6,
            }}><TypeIcon size={13}/> {c.label}</button>
          )
        })}
        {pendingExternal.length > 0 && (
          <div style={{
            background: 'rgba(192,57,43,.12)', border: '1px solid rgba(192,57,43,.3)',
            borderRadius: 20, padding: '3px 10px', fontSize: 11, fontWeight: 700, color: 'var(--crimson)',
          }}><Package size={11} style={{verticalAlign:-2,marginRight:3}}/>{pendingExternal.length} pendiente{pendingExternal.length !== 1 ? 's' : ''}</div>
        )}
        {savedMsg && (
          <div style={{
            marginLeft: 'auto', background: 'rgba(46,133,86,.15)',
            border: '1px solid rgba(46,133,86,.35)', borderRadius: 20,
            padding: '3px 12px', fontSize: 11, fontWeight: 800, color: '#2E8556',
          }}>{savedMsg}</div>
        )}
      </div>

      {/* Mobile tabs */}
      <div style={{ display: 'flex', background: 'var(--ink1)', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
        {[
          { key: 'form',   icon: orderType === 'delivery' ? Bike : Store, label: cfg.label },
          { key: 'menu',   icon: UtensilsCrossed, label: 'Menú' },
          { key: 'cart',   icon: ShoppingCart, label: `Carrito${cartCount > 0 ? ` (${cartCount})` : ''}` },
          { key: 'orders', icon: Package, label: `Pedidos${pendingExternal.length > 0 ? ` (${pendingExternal.length})` : ''}` },
        ].map(t => (
          <button key={t.key} onClick={() => setMobileTab(t.key)} style={{
            flex: 1, padding: '9px 2px', border: 'none', cursor: 'pointer',
            fontWeight: 700, fontSize: 10, transition: 'all .15s',
            background: mobileTab === t.key ? 'rgba(154,111,31,.08)' : 'transparent',
            color: mobileTab === t.key ? 'var(--amber)' : 'var(--fog)',
            borderBottom: `2px solid ${mobileTab === t.key ? 'var(--amber)' : 'transparent'}`,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
          }}><t.icon size={13}/>{t.label}</button>
        ))}
      </div>

      {/* Paneles */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

        {/* LEFT — Formulario + Menú */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRight: '1px solid var(--line)' }}>

          {/* Formulario */}
          <div style={{
            padding: '12px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0,
            display: mobileTab === 'form' || mobileTab === 'menu' ? 'block' : 'none',
          }} className="ext-form-panel">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
              <div>
                <label style={labelStyle}>Nombre del cliente *</label>
                <input
                  value={form.customerName}
                  onChange={e => setField('customerName', e.target.value)}
                  placeholder="Ej: Juan Pérez"
                  style={inputStyle}
                  maxLength={80}
                  autoComplete="off"
                />
              </div>
              <div>
                <label style={labelStyle}>Teléfono *</label>
                <input
                  value={form.phone}
                  onChange={e => setField('phone', e.target.value)}
                  placeholder="9XX XXX XXX"
                  style={inputStyle}
                  type="tel"
                  inputMode="numeric"
                  maxLength={15}
                />
              </div>
            </div>

            {orderType === 'delivery' && (
              <div style={{ marginBottom: 8 }}>
                <label style={labelStyle}>Dirección de entrega *</label>
                <input
                  value={form.address}
                  onChange={e => setField('address', e.target.value)}
                  placeholder="Av. Principal 123, Catacaos"
                  style={inputStyle}
                  maxLength={150}
                  autoComplete="street-address"
                />
              </div>
            )}
            {orderType === 'pickup' && (
              <div style={{ marginBottom: 8 }}>
                <label style={labelStyle}>Hora estimada de llegada</label>
                <input
                  value={form.pickupTime}
                  onChange={e => setField('pickupTime', e.target.value)}
                  type="time"
                  style={inputStyle}
                />
              </div>
            )}

            {error && (
              <div style={{
                background: 'rgba(192,57,43,.12)', border: '1px solid rgba(192,57,43,.3)',
                borderRadius: 8, padding: '8px 12px', fontSize: 12, color: '#C0392B', marginBottom: 4,
                display: 'flex', alignItems: 'center', gap: 5,
              }}><AlertTriangle size={13}/>{error}</div>
            )}
          </div>

          {/* Grid menú */}
          <div style={{
            flex: 1, overflow: 'hidden',
            display: mobileTab === 'menu' || mobileTab === 'form' ? 'flex' : 'none',
            flexDirection: 'column',
          }} className="ext-menu-panel">
            <MenuGrid cart={cart} onAdd={addToCart} />
          </div>
        </div>

        {/* RIGHT — Carrito + Pedidos pendientes */}
        <div style={{
          width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column', overflowY: 'auto', overflowX: 'hidden',
        }} className="ext-right-panel">

          {/* Carrito — minHeight garantiza que los platos agregados siempre sean visibles;
              maxHeight evita que crezca sin límite si se agregan muchos platos (scroll interno). */}
          <div style={{
            flexShrink: 0, minHeight: 420, maxHeight: 600,
            display: 'flex', flexDirection: 'column', overflow: 'hidden',
            borderBottom: '1px solid var(--line)',
          }} className="ext-cart-panel">
            <CartPanel
              cartItems={cartItems}
              cartTotal={cartTotal}
              label={cfg.label}
              subLabel={form.customerName || 'Sin nombre'}
              subColor={cfg.color}
              onChangeQty={changeQty}
              onClear={async () => {
                const ok = await confirmarLimpiezaPedidoEnviado({
                  orderId: kitchenOrderId, orders, anularOrder, user: authUser,
                  onMsg: m => { setSavedMsg(m); setTimeout(() => setSavedMsg(''), 5000) },
                })
                if (ok) clearForm()
              }}
              takeawayMode={true}
              kitchenSent={!!kitchenOrderId}
              cajaAbierta={cajaAbierta}
              onReprintComanda={kitchenOrderId ? handleReprintComanda : null}
              packaging={pkAvailable ? { count: packaging.count, unit: pkUnit, total: pkTotal, platos: platosTotal, onChange: changePackaging } : null}
              onSendToKitchen={handleSendToKitchen}
              onPay={() => {
                if (!validate()) { setMobileTab('form'); return }
                if (!kitchenOrderId) {
                  alert('⚠ Primero debes enviar el pedido a cocina antes de proceder al cobro')
                  return
                }
                setShowPayModal(true)
              }}
            />
          </div>

          {/* Pedidos pendientes */}
          <div style={{
            flex: '1 1 auto', minHeight: 120, overflowY: 'auto',
            display: mobileTab === 'orders' || mobileTab === 'cart' ? 'block' : 'block',
          }} className="ext-orders-panel">
            <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
              <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--fog)', letterSpacing: 1.5 }}>
                PENDIENTES DE ENTREGA
              </span>
            </div>
            {pendingExternal.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '30px 20px', color: 'var(--fog)', fontSize: 12 }}>
                <Inbox size={32} strokeWidth={1.5} style={{marginBottom: 8, opacity: .6}}/>
                Sin pedidos pendientes
              </div>
            ) : pendingExternal.map(order => {
              let info = {}
              try { info = JSON.parse(order.notes || '{}') } catch (_) { /* notas sin JSON */ }
              return (
                <div key={order.id} style={{
                  margin: '8px 10px', padding: '10px 12px',
                  background: 'var(--ink2)', border: '1px solid var(--line)',
                  borderLeft: `3px solid ${order.zone === 'Delivery' ? '#9A6F1F' : '#5B7A99'}`,
                  borderRadius: 10,
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontWeight: 800, fontSize: 12, color: 'var(--snow)', display: 'flex', alignItems: 'center', gap: 5 }}>
                      {order.zone === 'Delivery' ? <Bike size={13}/> : <Store size={13}/>} {info.customerName || '—'}
                    </span>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--amber)', fontWeight: 700 }}>
                      S/{(order.total || 0).toFixed(2)}
                    </span>
                  </div>
                  {info.phone && (
                    <div style={{ fontSize: 10, color: 'var(--mist)', display: 'flex', alignItems: 'center', gap: 4 }}><Phone size={10}/> {info.phone}</div>
                  )}
                  {info.address && (
                    <div style={{ fontSize: 10, color: 'var(--mist)', marginTop: 1, display: 'flex', alignItems: 'center', gap: 4 }}><MapPin size={10}/> {info.address}</div>
                  )}
                  {info.pickupTime && (
                    <div style={{ fontSize: 10, color: 'var(--mist)', marginTop: 1, display: 'flex', alignItems: 'center', gap: 4 }}><Clock size={10}/> Llega: {info.pickupTime}</div>
                  )}
                  <div style={{ fontSize: 10, color: 'var(--fog)', marginTop: 4 }}>
                    {(order.items || []).map(i => `${i.qty}× ${i.name}`).join(', ')}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <style>{`
        @media (min-width: 768px) {
          .ext-form-panel   { display: block !important; }
          .ext-menu-panel   { display: flex !important; }
          .ext-cart-panel   { display: flex !important; }
          .ext-orders-panel { display: block !important; }
          .ext-right-panel  { display: flex !important; }
        }
        @media (max-width: 767px) {
          .ext-right-panel  { width: 100% !important; position: absolute; inset: 0; top: auto; }
        }
      `}</style>

      {showPayModal && (
        <PaymentModal
          mesa={null}
          zone={cfg.zone}
          waiter={null}
          total={cartTotal}
          customerName={form.customerName}
          externalType={orderType}
          onConfirm={handleConfirm}
          onClose={() => setShowPayModal(false)}
        />
      )}
    </div>
  )
}

const labelStyle = {
  display: 'block', fontSize: 9, fontWeight: 700, letterSpacing: 1.5,
  textTransform: 'uppercase', color: 'var(--fog)', marginBottom: 4,
}
const inputStyle = {
  width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
  borderRadius: 8, padding: '9px 12px', color: 'var(--snow)',
  fontSize: 13, outline: 'none', boxSizing: 'border-box',
}

// ── MenuGrid — componente compartido entre POS y Externos ─────────────────────
// Consume effectiveMenu (InventoryContext): precio, imagen y disponibilidad
// que edita el admin en Stock se reflejan aquí al instante, sin recargar.
function MenuGrid({ cart, onAdd }) {
  const { effectiveMenu, effectiveCategories } = useInventory()
  const [cat,    setCat]    = useState('Todos')
  const [search, setSearch] = useState('')
  // Plato con tamaños (Fuente P./M./G.) cuyo selector está abierto.
  const [pickId, setPickId] = useState(null)
  const pickItem = pickId ? effectiveMenu.find(m => m.id === pickId) || null : null

  // Unidades en el carrito por plato BASE (suma todos sus tamaños).
  const qtyByBase = useMemo(() => {
    const m = {}
    for (const c of Object.values(cart || {})) {
      if (!c?.item) continue
      const base = c.item.baseId ?? c.item.id
      m[base] = (m[base] || 0) + (c.qty || 0)
    }
    return m
  }, [cart])

  function handlePick(item) {
    if (item.available === false) return
    if (hasVariants(item)) { setPickId(item.id); return }
    onAdd(item)
  }

  const filtered = useMemo(() =>
    effectiveMenu.filter(m =>
      (cat === 'Todos' || m.cat === cat) &&
      (!search || m.name.toLowerCase().includes(search.toLowerCase()))
    ), [effectiveMenu, cat, search])

  // Si el admin borró/renombró la categoría seleccionada mientras el filtro
  // seguía activo, evita quedarse "atascado" mostrando 0 resultados.
  useEffect(() => {
    if (!effectiveCategories.includes(cat)) setCat('Todos')
  }, [effectiveCategories, cat])

  return (
    <>
      <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="🔍 Buscar plato..."
          style={{
            width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
            borderRadius: 8, padding: '7px 12px', color: 'var(--snow)',
            fontSize: 13, outline: 'none', marginBottom: 8,
          }}
        />
        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
          {effectiveCategories.map(c => (
            <button key={c} onClick={() => setCat(c)} style={{
              padding: '4px 12px', borderRadius: 20, border: 'none', cursor: 'pointer',
              fontWeight: 700, fontSize: 11, whiteSpace: 'nowrap', transition: 'all .15s',
              background: cat === c ? 'var(--brand-ink)' : 'var(--ink3)',
              color: cat === c ? 'var(--on-brand)' : 'var(--mist)',
            }}>{(() => { const Icon = CAT_ICONS[c] || CAT_ICONS.Todos; return <Icon size={13} style={{verticalAlign:-2, marginRight:3}}/>; })()}{c}</button>
          ))}
        </div>
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: 10 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 10 }}>
          {filtered.map(item => {
            const qty = qtyByBase[item.id] || 0
            const isAvailable = item.available !== false
            return (
              <div key={item.id} onClick={() => handlePick(item)} style={{
                background: qty > 0 ? 'rgba(154,111,31,.07)' : 'var(--ink2)',
                border: `1px solid ${qty > 0 ? 'rgba(154,111,31,.3)' : 'var(--line)'}`,
                borderRadius: 12, overflow: 'hidden', cursor: isAvailable ? 'pointer' : 'not-allowed',
                transition: 'all .15s', position: 'relative',
                opacity: isAvailable ? 1 : 0.6,
              }}>
                <div style={{ height: 90, overflow: 'hidden', position: 'relative' }}>
                  <img src={item.img || IMG_PLACEHOLDER} alt={item.name}
                    loading="lazy" decoding="async"
                    style={{
                      width: '100%', height: '100%', objectFit: 'cover',
                      filter: isAvailable ? 'none' : 'grayscale(75%)',
                    }}
                    onError={handleImgError}
                  />
                  <div style={{
                    position: 'absolute', top: 3, right: 3,
                    background: 'var(--ink4)', borderRadius: 4,
                    padding: '1px 5px', fontSize: 7, color: 'var(--amber)', fontFamily: 'var(--mono)', fontWeight: 700,
                  }}>{item.portionTag}</div>
                  {!isAvailable && (
                    <div style={{
                      position: 'absolute', inset: 0, display: 'flex',
                      alignItems: 'center', justifyContent: 'center',
                      background: 'rgba(20,19,17,.45)',
                    }}>
                      <span style={{
                        background: '#C0392B', color: '#fff', fontSize: 9, fontWeight: 800,
                        padding: '3px 9px', borderRadius: 6, letterSpacing: .5,
                      }}>AGOTADO</span>
                    </div>
                  )}
                </div>
                <div style={{ padding: '6px 8px 8px' }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--snow)', lineHeight: 1.3, marginBottom: 3 }}>
                    {item.name}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: hasVariants(item) ? 10 : 13, color: 'var(--amber)', fontWeight: 700 }}>
                      {priceLabel(item)}
                    </span>
                    {qty > 0 && (
                      <span style={{
                        background: 'var(--brand-ink)', color: 'var(--on-brand)',
                        borderRadius: '50%', width: 18, height: 18,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontSize: 10, fontWeight: 800,
                      }}>{qty}</span>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>
      {pickItem && (
        <SizePicker
          item={pickItem}
          cart={cart}
          onPick={v => { onAdd(makeVariantItem(pickItem, v)); setPickId(null) }}
          onClose={() => setPickId(null)}
        />
      )}
    </>
  )
}

// ── Selector de tamaño (Fuente P./M./G.) ──────────────────────────────────────
function SizePicker({ item, cart, onPick, onClose }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(20,19,17,.5)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }}>
      <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Tamaño de ${item.name}`} style={{
        background: 'var(--ink2)', border: '1px solid var(--line2)', borderRadius: 14,
        padding: 16, width: '100%', maxWidth: 340, boxShadow: '0 20px 60px rgba(20,19,17,.3)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--snow)' }}>{item.name}</div>
          <button onClick={onClose} aria-label="Cerrar" style={{ background: 'transparent', border: 'none', color: 'var(--fog)', cursor: 'pointer' }}><X size={16}/></button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--fog)', marginBottom: 12 }}>Elige el tamaño</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {item.variants.map(v => {
            const inCart = cart?.[variantLineId(item.id, v.k)]?.qty || 0
            return (
              <button key={v.k} onClick={() => onPick(v)} style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                padding: '11px 12px', borderRadius: 10, cursor: 'pointer',
                border: `1px solid ${inCart ? 'rgba(154,111,31,.4)' : 'var(--line2)'}`,
                background: inCart ? 'rgba(154,111,31,.08)' : 'var(--ink3)', color: 'var(--snow)',
                fontSize: 13, fontWeight: 700, textAlign: 'left',
              }}>
                <span>{v.label}{inCart > 0 && <span style={{ fontSize: 10, color: 'var(--amber)', marginLeft: 6 }}>×{inCart} en el pedido</span>}</span>
                <span style={{ fontFamily: 'var(--mono)', color: 'var(--amber)' }}>S/{v.price.toFixed(2)}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// ── TableGrid — compartido entre POS y Dashboard ──────────────────────────────
export function TableGrid({ tables, selected, onSelect }) {
  // Las zonas salen de las propias mesas (las 30 de siempre por rango + las
  // agregadas desde Ajustes con su zona) — ya no de una lista fija de 30.
  const zones = groupTablesByZone(tables)
  return (
    <div style={{ padding: 10 }}>
      {zones.map(zone => (
        <div key={zone.name} style={{ marginBottom: 14 }}>
          <div style={{
            fontSize: 9, fontWeight: 700, color: 'var(--fog)',
            letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 6, paddingLeft: 2,
          }}>{zone.name}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
            {zone.tables.map(tid => {
              const t     = tables.find(x => x.number === tid) || {}
              const isOcc = t.status === 'occupied'
              const isSel = selected === tid
              return (
                <button key={tid} onClick={() => onSelect?.(tid)} style={{
                  padding: '7px 2px', borderRadius: 7, border: 'none',
                  cursor: onSelect ? 'pointer' : 'default',
                  transition: 'all .15s', textAlign: 'center',
                  background: isSel ? 'var(--gold-soft)' : isOcc ? 'rgba(192,57,43,.08)' : 'var(--ink2)',
                  borderWidth: isSel ? 2 : 1, borderStyle: 'solid',
                  borderColor: isSel ? 'var(--gold)' : isOcc ? 'rgba(192,57,43,.35)' : 'var(--line)',
                  boxShadow: 'none',
                }}>
                  <div style={{
                    fontSize: 15, fontWeight: 600, lineHeight: 1.1,
                    color: isSel ? 'var(--amber)' : isOcc ? 'var(--crimson)' : 'var(--snow)',
                  }}>{tid}</div>
                  <div style={{ fontSize: 9, color: isSel ? 'var(--amber)' : isOcc ? 'var(--crimson)' : 'var(--emerald)', marginTop: 2, fontWeight: 600 }}>
                    {isSel ? 'SEL' : isOcc ? 'OCUP' : 'LIBRE'}
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── CartPanel ─────────────────────────────────────────────────────────────────
// cajaAbierta por defecto true: si el llamador no lo pasa (p.ej. algún uso
// futuro del modo "Mesa a Mesa"), el carrito se comporta como siempre — sin
// bloqueo — en vez de quedar deshabilitado por un valor undefined/falsy.
// ── Envases descartables: contador − N + en el carrito (utils/packaging.js) ──
// Se bloquea al enviar a cocina: el pedido ya quedó guardado con esa cantidad
// (así el ticket, la caja y la base de datos cuadran siempre).
function PackagingControl({ packaging, locked }) {
  const { count, unit, total, onChange } = packaging
  return (
    <div style={{
      marginTop: 8, padding: '8px 8px', borderRadius: 8,
      border: `1px dashed ${count > 0 ? '#5B7A99' : 'var(--line2)'}`,
      background: count > 0 ? 'rgba(91,122,153,.06)' : 'transparent',
      display: 'flex', alignItems: 'center', gap: 6, opacity: locked ? .7 : 1,
    }} title={locked ? 'El pedido ya se envió a cocina con esta cantidad' : 'Envases descartables para llevar'}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--snow)' }}>🥡 Envases para llevar</div>
        <div style={{ fontSize: 10, color: 'var(--fog)', fontFamily: 'var(--mono)' }}>
          {count} × S/{unit.toFixed(2)} = <strong style={{ color: count > 0 ? '#5B7A99' : 'var(--fog)' }}>S/{total.toFixed(2)}</strong>
        </div>
      </div>
      <button disabled={locked || count <= 0} onClick={() => onChange(count - 1)} style={{ ...qtyBtnStyle('#C0392B'), opacity: locked || count <= 0 ? .4 : 1 }}>−</button>
      <span style={{ fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 700, color: 'var(--amber)', minWidth: 18, textAlign: 'center' }}>{count}</span>
      <button disabled={locked} onClick={() => onChange(count + 1)} style={{ ...qtyBtnStyle('#2E8556'), opacity: locked ? .4 : 1 }}>+</button>
    </div>
  )
}

/* "Limpiar" un pedido que YA está en cocina y no se cobró: antes solo se
   vaciaba la pantalla y el pedido quedaba huérfano (en cocina, sin cobrar,
   sin nadie que lo siguiera). Ahora se pregunta: anularlo (con motivo, que
   queda en Auditoría y devuelve stock/insumos) o dejarlo pendiente de cobro
   en Caja. Devuelve true si se puede vaciar el carrito. */
async function confirmarLimpiezaPedidoEnviado({ orderId, orders, anularOrder, user, onMsg }) {
  if (!orderId) return true
  const st = String(orders.find(o => o.id === orderId)?.status || '')
  if (st === 'anulado' || st.startsWith('Pagado') || st === 'paid' || st === 'archivado') return true
  const anular = window.confirm(
    'Este pedido YA fue enviado a cocina y no está cobrado.\n\n' +
    'Aceptar → ANULAR el pedido (cocina deja de prepararlo).\n' +
    'Cancelar → no anularlo (podrás decidir si solo limpias la pantalla).')
  if (!anular) {
    const soloLimpiar = window.confirm(
      '¿Limpiar solo la pantalla?\n\nEl pedido seguirá en cocina y quedará PENDIENTE DE COBRO en la pestaña Caja.')
    if (soloLimpiar) onMsg?.('⚠ Pedido pendiente de cobro: búscalo en Caja → Por cobrar')
    return soloLimpiar
  }
  const motivo = (window.prompt('Motivo de la anulación (mínimo 3 letras):') || '').trim()
  if (motivo.length < 3) { onMsg?.('⚠ Anulación cancelada: falta el motivo'); return false }
  try {
    const res = await anularOrder(orderId, motivo)
    const o = orders.find(x => x.id === orderId)
    DB.logAudit({
      actorId: user?.uid, actorName: user?.name, action: 'order_cancel',
      entity: 'orders', entityId: orderId,
      detail: { motivo, zona: o?.zone || null, total: o?.total || 0, origen: 'limpiar_carrito',
                platos_devueltos: res?.platos_devueltos ?? null },
    })
    onMsg?.('✓ Pedido anulado')
    return true
  } catch (err) {
    onMsg?.('⚠ ' + (err?.message || 'No se pudo anular el pedido'))
    return false
  }
}

function CartPanel({ cartItems, cartTotal, label, subLabel, subColor, onChangeQty, onClear, onPay, onSendToKitchen, takeawayMode, kitchenSent, cajaAbierta = true, packaging = null, onReprintComanda = null }) {
  const bloqueadoPorCaja = takeawayMode && !cajaAbierta && !kitchenSent
  return (
    <>
      <div style={{ padding: '10px 12px 8px', borderBottom: '1px solid var(--line)', flexShrink: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--snow)', display: 'flex', alignItems: 'center', gap: 5 }}><ShoppingCart size={13}/> {label}</div>
        {subLabel && (
          <div style={{ fontSize: 10, color: subColor || 'var(--mist)', marginTop: 2 }}>● {subLabel}</div>
        )}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 10px' }}>
        {cartItems.length === 0 ? (
          <div style={{ textAlign: 'center', paddingTop: 30 }}>
            <ShoppingCart size={32} strokeWidth={1.5} style={{opacity: .3}}/>
            <p style={{ fontSize: 12, color: 'var(--fog)', marginTop: 8 }}>Sin productos</p>
          </div>
        ) : cartItems.map(c => (
          <div key={c.item.id} style={{
            display: 'flex', alignItems: 'center', gap: 8,
            padding: '6px 0', borderBottom: '1px solid var(--line)',
          }}>
            <img src={c.item.img || IMG_PLACEHOLDER} alt={c.item.name} style={{
              width: 34, height: 34, borderRadius: 6, objectFit: 'cover', flexShrink: 0,
            }} onError={handleImgError} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--snow)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.item.name}
              </div>
              <div style={{ fontSize: 10, color: 'var(--amber)', fontFamily: 'var(--mono)' }}>
                S/{(c.item.price * c.qty).toFixed(2)}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
              <button onClick={() => onChangeQty(c.item.id, -1)} disabled={kitchenSent} title={kitchenSent ? 'Ya enviado a cocina' : undefined} style={{ ...qtyBtnStyle('#C0392B'), ...(kitchenSent ? { opacity: .35, cursor: 'not-allowed' } : null) }}>−</button>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 700, color: 'var(--amber)', minWidth: 16, textAlign: 'center' }}>
                {c.qty}
              </span>
              <button onClick={() => onChangeQty(c.item.id, 1)} disabled={kitchenSent} title={kitchenSent ? 'Ya enviado a cocina' : undefined} style={{ ...qtyBtnStyle('#2E8556'), ...(kitchenSent ? { opacity: .35, cursor: 'not-allowed' } : null) }}>+</button>
            </div>
          </div>
        ))}
        {packaging && cartItems.length > 0 && (
          <PackagingControl packaging={packaging} locked={kitchenSent} />
        )}
      </div>

      <div style={{ padding: '10px 12px', borderTop: '1px solid var(--line)', flexShrink: 0 }}>
        {cartItems.length > 0 && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--mist)', fontWeight: 700 }}>
                {cartItems.reduce((s, c) => s + c.qty, 0)} ítem(s)
                {packaging?.count > 0 && (
                  <span style={{ display: 'block', fontSize: 10, fontWeight: 600, color: 'var(--fog)', marginTop: 2 }}>
                    Platos S/{packaging.platos.toFixed(2)} · Envases ({packaging.count}) S/{packaging.total.toFixed(2)}
                  </span>
                )}
              </span>
              <span style={{ fontFamily: 'var(--display)', fontSize: 20, color: 'var(--amber)', lineHeight: 1 }}>
                S/{cartTotal.toFixed(2)}
              </span>
            </div>

            {takeawayMode ? (
              /* Para Llevar — flujo de 2 pasos con validación visual */
              <>
                {/* Aviso — caja cerrada bloquea el envío a cocina (armar el
                    carrito sigue permitido; solo se bloquea este paso). */}
                {bloqueadoPorCaja && (
                  <div style={{
                    background: 'rgba(192,57,43,.1)', border: '1px solid rgba(192,57,43,.3)',
                    borderRadius: 8, padding: '8px 10px', marginBottom: 8,
                    fontSize: 10.5, color: '#C0392B', textAlign: 'center', lineHeight: 1.4,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
                  }}>
                    <Lock size={12}/> Caja Cerrada — para enviar el pedido a cocina se requiere abrir la caja
                  </div>
                )}

                {/* Paso 1: Enviar a Cocina */}
                <button
                  onClick={(!kitchenSent && cajaAbierta) ? onSendToKitchen : undefined}
                  disabled={bloqueadoPorCaja}
                  style={{
                    width: '100%', padding: '12px', marginBottom: 6,
                    background: kitchenSent
                      ? 'rgba(46,133,86,.12)'
                      : bloqueadoPorCaja
                        ? 'var(--ink3)'
                        : '#5B7A99',
                    border: kitchenSent
                      ? '1px solid rgba(46,133,86,.35)'
                      : bloqueadoPorCaja ? '1px solid var(--line2)' : 'none',
                    borderRadius: 'var(--r2)',
                    color: kitchenSent ? '#2E8556' : bloqueadoPorCaja ? 'var(--fog)' : '#FFFFFF',
                    fontWeight: 800, fontSize: kitchenSent ? 12 : 14,
                    cursor: kitchenSent ? 'default' : bloqueadoPorCaja ? 'not-allowed' : 'pointer',
                    boxShadow: (kitchenSent || bloqueadoPorCaja) ? 'none' : '0 4px 16px rgba(91,122,153,.35)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                    letterSpacing: .3, opacity: kitchenSent ? 0.9 : 1,
                  }}
                >
                  {kitchenSent ? <><Check size={14}/> Enviado a Cocina</> : bloqueadoPorCaja ? <><Lock size={14}/> Caja Cerrada</> : <><Flame size={14}/> Enviar a Cocina</>}
                </button>

                {/* Paso 2: Cobrar */}
                <button
                  onClick={onPay}
                  style={{
                    width: '100%', padding: '12px', marginBottom: 6,
                    background: kitchenSent
                      ? '#8A6418'
                      : 'var(--ink3)',
                    border: kitchenSent ? 'none' : '1px solid var(--line2)',
                    borderRadius: 'var(--r2)',
                    color: kitchenSent ? '#FFFFFF' : 'var(--fog)',
                    fontWeight: 800, fontSize: 14, cursor: 'pointer',
                    boxShadow: kitchenSent ? '0 4px 16px rgba(154,111,31,.2)' : 'none',
                    opacity: kitchenSent ? 1 : 0.55,
                    letterSpacing: .3,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  }}
                >
                  <CreditCard size={15}/> Cobrar S/{cartTotal.toFixed(2)}
                </button>

                {!kitchenSent && (
                  <div style={{
                    fontSize: 10, color: 'var(--fog)', textAlign: 'center',
                    padding: '2px 0 4px', lineHeight: 1.4,
                  }}>
                    ↑ Envía a cocina primero para habilitar el cobro
                  </div>
                )}

                {kitchenSent && onReprintComanda && (
                  <button onClick={onReprintComanda} style={{
                    width: '100%', padding: '8px', marginBottom: 6,
                    background: 'transparent', border: '1px dashed var(--line2)',
                    borderRadius: 'var(--r2)', color: 'var(--mist)',
                    fontWeight: 700, fontSize: 12, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                  }} title="Imprime de nuevo la comanda en este equipo (Bluetooth o ventana de impresión)">
                    <Printer size={13}/> Reimprimir comanda
                  </button>
                )}
              </>
            ) : (
              /* Mesa a Mesa: "Enviar a Cocina" opcional + "Cobrar" */
              <>
                {onSendToKitchen && (
                  <button onClick={onSendToKitchen} style={{
                    width: '100%', padding: '11px', marginBottom: 6,
                    background: 'rgba(154,111,31,.12)',
                    border: '1px solid rgba(154,111,31,.35)',
                    borderRadius: 'var(--r2)',
                    color: 'var(--amber)', fontWeight: 800, fontSize: 13, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                    transition: 'all .15s',
                  }}>
                    <Flame size={14}/> Enviar a Cocina
                  </button>
                )}
                <button onClick={onPay} style={{
                  width: '100%', padding: '12px', marginBottom: 6,
                  background: '#8A6418',
                  border: 'none', borderRadius: 'var(--r2)',
                  color: '#FFFFFF', fontWeight: 800, fontSize: 14, cursor: 'pointer',
                  boxShadow: '0 4px 16px rgba(154,111,31,.2)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                }}>
                  <CreditCard size={15}/> Cobrar S/{cartTotal.toFixed(2)}
                </button>
              </>
            )}

            <button onClick={onClear} style={{
              width: '100%', padding: 9, background: 'transparent',
              border: '1px solid var(--line2)', borderRadius: 'var(--r2)',
              color: 'var(--fog)', fontSize: 12, cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
            }}><Trash2 size={13}/> Limpiar</button>
          </>
        )}
      </div>
    </>
  )
}

function qtyBtnStyle(color) {
  return {
    width: 22, height: 22, borderRadius: 5, border: `1px solid ${color}44`,
    background: color + '18', color, fontWeight: 800, fontSize: 14,
    cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
    lineHeight: 1,
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// AJUSTES DEL SISTEMA
// ═══════════════════════════════════════════════════════════════════════════════
function SettingsSection({ darkMode, onToggleDark }) {
  const [printMsg, setPrintMsg] = useState('')
  const { business } = useBusiness()

  function handleTestPrint() {
    printReceipt({
      mesa:         null,
      zone:         'PRUEBA DE IMPRESIÓN',
      waiterName:   null,
      items: [
        { name: 'Pollo a la Brasa (1/4)', price: 22.00, qty: 1 },
        { name: 'Papas Fritas',           price:  8.00, qty: 2 },
        { name: 'Inca Kola 500ml',        price:  5.00, qty: 2 },
      ],
      total:         48.00,
      paymentMethod: 'efectivo',
      customerName:  'Ticket de Prueba',
    })
    setPrintMsg('✓ Ticket enviado — verifica la impresora')
    setTimeout(() => setPrintMsg(''), 4000)
  }

  const sCard = (title, children) => (
    <div style={{
      background: 'var(--ink1)', border: '1px solid var(--line)',
      borderRadius: 'var(--r)', padding: '20px 24px', marginBottom: 16,
      boxShadow: 'var(--shadow-card)',
    }}>
      <h3 style={{
        fontSize: 10, fontWeight: 800, letterSpacing: 2, color: 'var(--fog)',
        textTransform: 'uppercase', marginBottom: 14,
        paddingBottom: 10, borderBottom: '1px solid var(--line)',
      }}>{title}</h3>
      {children}
    </div>
  )

  const sRow = (label, desc, action) => (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '11px 0', borderBottom: '1px solid var(--line)',
    }}>
      <div style={{ flex: 1, paddingRight: 16 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--snow)' }}>{label}</div>
        {desc && <div style={{ fontSize: 11, color: 'var(--fog)', marginTop: 2 }}>{desc}</div>}
      </div>
      <div style={{ flexShrink: 0 }}>{action}</div>
    </div>
  )

  const chip = (text, color) => (
    <span style={{
      fontSize: 10, fontWeight: 700, color,
      background: color + '18', padding: '3px 10px', borderRadius: 10,
    }}>{text}</span>
  )

  return (
    <div style={{ padding: '20px 16px', overflowY: 'auto', height: '100%' }}>
      <div style={{ maxWidth: 680, margin: '0 auto' }}>

        <div style={{ marginBottom: 24 }}>
          <h2 style={{
            fontFamily: 'var(--display)', fontSize: 22, color: 'var(--snow)', letterSpacing: 1, lineHeight: 1,
          }}>Ajustes del Sistema</h2>
          <p style={{ fontSize: 11, color: 'var(--fog)', marginTop: 4 }}>
            Configuración del Panel Administrativo · {business.nombre}
          </p>
        </div>

        {sCard(<><Palette size={13} style={{verticalAlign:-2,marginRight:5}}/>Apariencia</>, <>
          {sRow(
            'Modo de Visualización',
            'Alterna entre tema claro y oscuro. El ajuste se guarda automáticamente.',
            <button
              onClick={onToggleDark}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '8px 18px',
                borderRadius: 20, cursor: 'pointer',
                border: '1px solid var(--line2)',
                background: 'var(--ink3)', color: 'var(--snow)',
                fontSize: 13, fontWeight: 700, transition: 'all .2s',
              }}
            >{darkMode ? <><Moon size={14}/> Modo Oscuro</> : <><Sun size={14}/> Modo Claro</>}</button>
          )}
        </>)}

        {sCard(<><Store size={13} style={{verticalAlign:-2,marginRight:5}}/>Datos del Negocio y Yape</>, <BusinessSettings />)}

        {sCard(<><FileText size={13} style={{verticalAlign:-2,marginRight:5}}/>Facturación electrónica (SUNAT · Nubefact)</>, <FacturacionSettings />)}

        {sCard(<><QrCode size={13} style={{verticalAlign:-2,marginRight:5}}/>Carta Digital y QR</>, <DigitalMenuSettings />)}

        {sCard(<><UtensilsCrossed size={13} style={{verticalAlign:-2,marginRight:5}}/>Mesas del Local</>, <TablesSettings />)}

        {sCard(<><ChefHat size={13} style={{verticalAlign:-2,marginRight:5}}/>Perfiles de Meseros</>, <WaitersSettings />)}

        {sCard(<><Printer size={13} style={{verticalAlign:-2,marginRight:5}}/>Comandas: pantalla de cocina o solo tiquetera</>, <ComandaModoSettings />)}

        {sCard(<><KeyRound size={13} style={{verticalAlign:-2,marginRight:5}}/>Acceso de Cocina</>, <KitchenAccessSettings />)}

        {sCard(<><Printer size={13} style={{verticalAlign:-2,marginRight:5}}/>Impresión por red (Wi-Fi / LAN)</>, <NetworkPrintSettings />)}

        {sCard(<><Bluetooth size={13} style={{verticalAlign:-2,marginRight:5}}/>Impresora Bluetooth</>, <PrinterSettings />)}

        {sCard(<><Printer size={13} style={{verticalAlign:-2,marginRight:5}}/>Impresión y Tickets</>, <>
          {sRow(
            'Prueba de Impresión',
            'Imprime un ticket de prueba con los datos del negocio: por Bluetooth si la impresora está conectada, si no por la ventana de impresión.',
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {printMsg && (
                <span style={{ fontSize: 11, color: '#2E8556', fontWeight: 700, whiteSpace: 'nowrap' }}>
                  {printMsg}
                </span>
              )}
              <button
                onClick={handleTestPrint}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  padding: '8px 16px', borderRadius: 20, cursor: 'pointer',
                  background: 'var(--brand-ink)', border: 'none',
                  color: 'var(--on-brand)', fontSize: 12, fontWeight: 800,
                  boxShadow: 'none',
                  transition: 'all .2s', whiteSpace: 'nowrap',
                }}
              ><Printer size={13}/> Imprimir Prueba</button>
            </div>
          )}
          {sRow(
            'Formato del Ticket',
            'Papel térmico 80mm · Fuente Courier New · IGV 18% incluido automáticamente.',
            chip('80 mm', 'var(--fog)')
          )}
        </>)}

        {sCard(<><Info size={13} style={{verticalAlign:-2,marginRight:5}}/>Información del Sistema</>, <>
          {sRow('Versión', `Panel Administrativo — ${business.nombre}`,
            chip('v2.0 Pro', 'var(--amber)')
          )}
          {sRow('Base de Datos', 'Supabase · PostgreSQL · Realtime activo',
            chip('● Conectado', '#2E8556')
          )}
          {sRow('Zona Horaria', 'América/Lima (UTC−5) · Formato 24h',
            chip('PE / PEN', 'var(--fog)')
          )}
          {sRow('Roles disponibles', 'Administrador, Mesero, Cocina, Caja',
            chip('4 roles', 'var(--sapphire)')
          )}
        </>)}

        {sCard(<><Wrench size={13} style={{verticalAlign:-2,marginRight:5}}/>Configuración Avanzada — Próximamente</>, (
          <div style={{ padding: '8px 0', lineHeight: 2.2 }}>
            {[
              '· Configuración de impresora por dirección IP (gateway TCP)',
              '· Personalización del logo en tickets',
              '· Horario de apertura y cierre de caja automático',
              '· Notificaciones push para meseros y cocina',
              '· Exportación y respaldo de datos (CSV / PDF)',
              '· Gestión de categorías y precios del menú',
            ].map((item, i) => (
              <div key={i} style={{ fontSize: 12, color: 'var(--fog)' }}>{item}</div>
            ))}
          </div>
        ))}

      </div>
    </div>
  )
}

// ── PaymentModal ──────────────────────────────────────────────────────────────
// onConfirm recibe: un string ('efectivo'|'tarjeta'|'yape'|'plin' — pago simple,
// comportamiento de siempre) o { mixto: true, legs: [{metodo, monto}, ...] }
// (pago dividido — ver migracion-pago-mixto.sql). Quien llama decide qué
// columnas escribir en cada caso (ver buildOrderPaymentFields en utils/payments).
function PaymentModal({ mesa, zone, waiter, total, onConfirm, onClose, customerName, externalType }) {
  const [method,  setMethod]  = useState(null)
  const [loading, setLoading] = useState(false)
  const [split,   setSplit]   = useState(false)       // "Dividir pago" activado
  const [legAmounts, setLegAmounts] = useState({})     // { efectivo: '30', yape: '20' }
  const [splitError, setSplitError] = useState('')
  const [payError,   setPayError]   = useState('')
  const { business } = useBusiness() // número/titular/QR de Yape — se editan en Ajustes
  // Candado síncrono: un doble clic en "Confirmar pago" no cobra dos veces
  // (el estado `loading` recién se ve en el siguiente render).
  const payingRef = useRef(false)

  // ── Cierre protegido ── Con un método elegido, pago dividido abierto o
  // montos escritos, tocar fuera o Escape NO cierra; Cancelar pide confirmar.
  // Mientras se procesa el cobro no se puede cerrar de ninguna forma. Cerrar
  // nunca toca el pedido: sigue en el carrito, listo para cobrarlo después.
  const payInProgress = !!method || split ||
    Object.values(legAmounts).some(v => String(v ?? '').trim() !== '')
  const guard = useGuardedClose({ dirty: payInProgress, busy: loading, onClose })

  const title = mesa ? `Cobrar Mesa ${mesa}` : `Cobrar · ${zone}`

  const efectivoLabel = externalType === 'delivery' ? <><Package size={14}/> Cobrar al entregar</>
    : externalType === 'pickup'   ? <><Store size={14}/> Cobrar a la llegada</>
    : <><Check size={14}/> Confirmar pago en Efectivo</>

  const legs = Object.entries(legAmounts)
    .filter(([, v]) => v !== '' && v != null)
    .map(([metodo, monto]) => ({ metodo, monto: Number(monto) }))
  const splitSum = legs.reduce((s, l) => s + (Number(l.monto) || 0), 0)
  const splitCheck = legs.length ? validateBreakdown(legs, total) : { ok: false, message: '' }

  function toggleSplit() {
    setSplit(s => !s)
    setMethod(null)
    setSplitError('')
  }

  async function confirm() {
    if (payingRef.current) return
    let payload
    if (split) {
      const check = validateBreakdown(legs, total)
      if (!check.ok) { setSplitError(check.message); return }
      payload = { mixto: true, legs: check.legs }
    } else {
      if (!method) return
      payload = method
    }
    payingRef.current = true
    setPayError('')
    setLoading(true)
    try {
      await onConfirm(payload)
    } catch (err) {
      // Quien llama ya maneja sus errores; esto es la red de seguridad para
      // que la ventana nunca quede trabada en "Procesando…".
      setPayError(err?.message || 'No se pudo registrar el cobro — intenta de nuevo')
    } finally {
      payingRef.current = false
      setLoading(false)
    }
  }

  return (
    <div onClick={guard.softClose} style={{
      position: 'fixed', inset: 0, background: 'rgba(20,19,17,.45)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 16, zIndex: 1000, backdropFilter: 'blur(4px)',
    }}>
      <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title} style={{
        background: 'var(--ink2)', border: '1px solid var(--line2)',
        borderRadius: 20, padding: '24px 20px 32px',
        width: '100%', maxWidth: 420,
        animation: 'slideUp .3s cubic-bezier(0.22,1,0.36,1)',
        maxHeight: '90vh', overflowY: 'auto',
      }}>
        <div style={{ width: 36, height: 3, background: 'var(--line2)', borderRadius: 2, margin: '0 auto 20px' }} />

        <div style={{ fontFamily: 'var(--display)', fontSize: 20, color: 'var(--amber)', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 7 }}>
          <CreditCard size={18}/> {title}
        </div>
        <div style={{ fontSize: 11, color: 'var(--mist)', marginBottom: 16 }}>
          {customerName ? `${customerName} · ${zone}` : (waiter ? `${zone} · ${waiter.name}` : zone)}
        </div>

        <div style={{
          background: 'rgba(154,111,31,.06)', border: '1px solid rgba(154,111,31,.18)',
          borderRadius: 12, padding: '12px 16px', marginBottom: 20,
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <span style={{ fontSize: 11, color: 'var(--mist)', fontWeight: 700, letterSpacing: 1 }}>TOTAL</span>
          <span style={{ fontFamily: 'var(--display)', fontSize: 28, color: 'var(--amber)', lineHeight: 1 }}>
            S/ {total.toFixed(2)}
          </span>
        </div>

        {!split && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14 }}>
            {PAYMENT_METHODS.map(m => {
              const sel = method === m.key
              const MIcon = PAYMENT_ICON_SVG[m.key] || Banknote
              return (
                <button type="button" key={m.key} onClick={() => setMethod(m.key)} aria-pressed={sel} style={{
                  minHeight: 58, padding: '10px 12px', borderRadius: 12, cursor: 'pointer',
                  display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left',
                  border: sel ? '2px solid var(--brand-ink)' : '1px solid var(--line2)',
                  background: 'var(--ink2)', color: 'var(--snow)',
                  fontSize: 14, fontWeight: sel ? 600 : 500, transition: 'border-color .15s',
                }}>
                  <MIcon size={28} strokeWidth={1.75} color="var(--snow)" />
                  <span style={{ flex: 1 }}>{m.label}</span>
                  {sel && <Check size={18} strokeWidth={2.4} aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        )}

        {/* Dividir pago — oculto para Para Llevar/Delivery/Recojo "cobrar al
            entregar/llegar" (externalType): ahí todavía no se cobra de verdad,
            solo se marca la intención — dividir no tiene sentido sin un cobro real. */}
        {!externalType && (
          <button
            onClick={toggleSplit}
            style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
              width: '100%', padding: '9px 0', marginBottom: 16, borderRadius: 10,
              border: `1px solid ${split ? 'var(--amber)' : 'var(--line2)'}`,
              background: split ? 'rgba(183,121,31,.10)' : 'transparent',
              color: split ? 'var(--amber)' : 'var(--mist)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
            }}
          >{split ? <><X size={14}/> Cancelar pago dividido</> : <><Split size={14}/> Dividir pago entre varios métodos</>}</button>
        )}

        {split && (
          <div style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {PAYMENT_METHODS.map(m => (
                <div key={m.key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ width: 104, fontSize: 13, fontWeight: 500, color: 'var(--snow)', display: 'flex', alignItems: 'center', gap: 8 }}>
                    {(() => { const MIcon = PAYMENT_ICON_SVG[m.key] || Banknote; return <MIcon size={22}/>; })()} {m.label}
                  </span>
                  <span style={{ color: 'var(--fog)', fontSize: 12 }}>S/</span>
                  <input
                    type="number" min="0" step="0.10" inputMode="decimal"
                    aria-label={`Monto en ${m.label}`}
                    value={legAmounts[m.key] ?? ''}
                    onChange={e => { setLegAmounts(prev => ({ ...prev, [m.key]: e.target.value })); setSplitError('') }}
                    placeholder="0.00"
                    style={{
                      flex: 1, background: 'var(--ink3)', border: '1px solid var(--line2)', borderRadius: 8,
                      padding: '7px 10px', color: 'var(--snow)', fontSize: 13, outline: 'none', boxSizing: 'border-box',
                    }}
                  />
                </div>
              ))}
            </div>
            <div style={{
              display: 'flex', justifyContent: 'space-between', marginTop: 10, padding: '8px 12px',
              borderRadius: 8, fontSize: 12, fontWeight: 700,
              background: splitCheck.ok ? 'rgba(46,133,86,.10)' : 'var(--ink3)',
              color: splitCheck.ok ? '#2E8556' : 'var(--mist)',
            }}>
              <span>Suma: S/ {splitSum.toFixed(2)}</span>
              <span>Total: S/ {total.toFixed(2)}</span>
            </div>
            {(splitError || (legs.length > 0 && !splitCheck.ok)) && (
              <div style={{ marginTop: 8, fontSize: 11, color: '#C0392B', display: 'flex', alignItems: 'center', gap: 4 }}><AlertTriangle size={12}/> {splitError || splitCheck.message}</div>
            )}
          </div>
        )}

        {!split && method === 'yape' && (
          <div className="anim-scale-in" style={{
            background: 'rgba(91,122,153,.08)', border: '1px solid rgba(91,122,153,.3)',
            borderRadius: 12, padding: 14, marginBottom: 16, textAlign: 'center',
          }}>
            {business.yapeQrUrl ? (
              // QR real subido en Ajustes → Datos del Negocio y Yape
              <div style={{
                width: 200, height: 200, maxWidth: '100%', margin: '0 auto 10px', background: '#fff',
                borderRadius: 10, padding: 8, display: 'flex', alignItems: 'center', justifyContent: 'center',
                boxShadow: '0 4px 20px rgba(91,122,153,.2)',
              }}>
                <img
                  src={business.yapeQrUrl} alt="QR de Yape" onError={handleImgError}
                  style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                />
              </div>
            ) : (
            <div style={{
              width: 140, height: 140, margin: '0 auto 10px', background: '#fff',
              borderRadius: 10, padding: 8, display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: '0 4px 20px rgba(91,122,153,.2)',
            }}>
              <svg viewBox="0 0 100 100" width="124" height="124" xmlns="http://www.w3.org/2000/svg">
                <rect width="100" height="100" fill="white"/>
                <rect x="5"  y="5"  width="35" height="35" rx="3" fill="none" stroke="#7C3AED" strokeWidth="4"/>
                <rect x="13" y="13" width="19" height="19" rx="1" fill="#7C3AED"/>
                <rect x="60" y="5"  width="35" height="35" rx="3" fill="none" stroke="#7C3AED" strokeWidth="4"/>
                <rect x="68" y="13" width="19" height="19" rx="1" fill="#7C3AED"/>
                <rect x="5"  y="60" width="35" height="35" rx="3" fill="none" stroke="#7C3AED" strokeWidth="4"/>
                <rect x="13" y="68" width="19" height="19" rx="1" fill="#7C3AED"/>
                <rect x="60" y="60" width="8" height="8" fill="#7C3AED"/>
                <rect x="72" y="60" width="8" height="8" fill="#7C3AED"/>
                <rect x="84" y="60" width="8" height="8" fill="#7C3AED"/>
                <rect x="60" y="72" width="8" height="8" fill="#7C3AED"/>
                <rect x="84" y="72" width="8" height="8" fill="#7C3AED"/>
                <rect x="60" y="84" width="8" height="8" fill="#7C3AED"/>
                <rect x="72" y="84" width="8" height="8" fill="#7C3AED"/>
                <rect x="84" y="84" width="8" height="8" fill="#7C3AED"/>
                <rect x="44" y="5"  width="8" height="8" fill="#7C3AED"/>
                <rect x="44" y="17" width="8" height="8" fill="#7C3AED"/>
                <rect x="44" y="29" width="8" height="8" fill="#7C3AED"/>
                <rect x="5"  y="44" width="8" height="8" fill="#7C3AED"/>
                <rect x="17" y="44" width="8" height="8" fill="#7C3AED"/>
                <rect x="29" y="44" width="8" height="8" fill="#7C3AED"/>
                <rect x="44" y="44" width="8" height="8" fill="#7C3AED"/>
                <rect x="56" y="44" width="8" height="8" fill="#7C3AED"/>
              </svg>
            </div>
            )}
            <div style={{ fontSize: 13, color: 'var(--mist)', marginBottom: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              <img className="pay-icon brand" src="/img/pagos/yape.png" alt="" width={18} height={18} /> Escanea con Yape
            </div>
            {business.yapeNumero && (
              <div style={{ fontSize: 20, color: 'var(--snow)', fontWeight: 600, letterSpacing: '0.04em', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                {business.yapeNumero}
              </div>
            )}
            {business.yapeTitular && (
              <div style={{ fontSize: 11, color: 'var(--mist)', marginTop: 4 }}>
                Titular: <strong style={{ color: 'var(--snow)' }}>{business.yapeTitular}</strong>
              </div>
            )}
            <div style={{ fontFamily: 'var(--display)', fontSize: 24, color: 'var(--amber)', marginTop: 8 }}>
              S/ {total.toFixed(2)}
            </div>
          </div>
        )}

        {payError && (
          <div role="alert" style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 8, fontSize: 12, color: '#C0392B', background: 'rgba(192,57,43,.10)', border: '1px solid rgba(192,57,43,.3)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={13}/> {payError}
          </div>
        )}
        <UnsavedNudge show={guard.nudge} text={loading
          ? 'Procesando el cobro… espera un momento.'
          : 'Cobro en curso. Confírmalo o usa Cancelar.'} />

        {(split ? legs.length > 0 : !!method) && (
          <button
            onClick={confirm}
            disabled={loading || (split && !splitCheck.ok)}
            style={{
              width: '100%', minHeight: 50, padding: 13, border: 'none', borderRadius: 12,
              cursor: (loading || (split && !splitCheck.ok)) ? 'not-allowed' : 'pointer',
              fontWeight: 600, fontSize: 15, marginBottom: 10,
              opacity: loading ? .7 : (split && !splitCheck.ok) ? .5 : 1,
              background: 'var(--brand-ink)',
              color: 'var(--on-brand)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
            }}
          >
            {loading ? <><Loader2 size={16} style={{animation:'spin .8s linear infinite'}}/> Procesando...</>
              : split ? <><Check size={16}/> Confirmar pago dividido (S/ {splitSum.toFixed(2)})</>
              : method === 'yape' ? <><Check size={16}/> Pago por Yape confirmado</>
              : method === 'efectivo' ? efectivoLabel
              : <><Check size={16}/> Confirmar pago en {PAYMENT_METHODS.find(m => m.key === method)?.label}</>}
          </button>
        )}
        <button onClick={guard.requestClose} disabled={loading} style={{
          width: '100%', padding: 11, background: 'transparent',
          border: '1px solid var(--line2)', borderRadius: 10,
          color: 'var(--fog)', fontSize: 13, cursor: loading ? 'not-allowed' : 'pointer',
          opacity: loading ? .5 : 1,
        }}>Cancelar</button>
      </div>
      <DiscardChangesDialog
        open={guard.asking}
        onKeep={guard.keepEditing}
        onDiscard={guard.discard}
        title="¿Cancelar el cobro?"
        message="No se registrará ningún pago. El pedido no se pierde: queda tal cual para cobrarlo después."
        keepLabel="Seguir cobrando"
        discardLabel="Sí, cancelar"
      />
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// DASHBOARD OVERVIEW — Mobile First
// ═══════════════════════════════════════════════════════════════════════════════
function DashboardOverview({ orders, pending, inProgress, ready, todaySales, totalRevenue, tables, available, occupied, unavailable }) {
  const recentOrders = [...orders].slice(0, 6)
  const { totalToday: egresosHoy } = useExpenses()
  const netoHoy = totalRevenue - egresosHoy

  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '16px 12px' }}>
      <style>{`
        .dash-stat-grid  { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); margin-bottom: 16px; }
        .dash-two-col    { display: grid; gap: 14px; grid-template-columns: 1fr 1fr; }
        .dash-order-row  { display: flex; align-items: center; gap: 8px; padding: 8px 10px;
                           background: var(--ink2); border: 1px solid var(--line);
                           border-radius: 10px; }
        @media (max-width: 640px) {
          .dash-stat-grid { grid-template-columns: repeat(2, 1fr) !important; }
          .dash-two-col   { grid-template-columns: 1fr !important; }
          .dash-order-row { flex-wrap: wrap; }
        }
      `}</style>

      {/* Acciones rápidas */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        <button
          onClick={() => { printDailyReport(todaySales).catch(() => {}) }}
          style={{
            padding: '8px 16px', borderRadius: 20, border: '1px solid rgba(154,111,31,.3)',
            background: 'rgba(154,111,31,.08)', color: 'var(--amber)',
            fontWeight: 700, fontSize: 11, cursor: 'pointer', transition: 'all .15s',
            display: 'inline-flex', alignItems: 'center', gap: 5,
          }}
        ><FileText size={13}/> Reporte del Día ({todaySales.length} ventas)</button>
      </div>

      {/* Stats */}
      <div className="dash-stat-grid">
        <StatCard icon={Banknote}       label="Ventas hoy"     value={formatPEN(totalRevenue)} color="var(--amber)" />
        <StatCard icon={ClipboardList}  label="Pedidos"         value={orders.length}          color="var(--mist)"  />
        <StatCard icon={Bell}          label="Pendientes"      value={pending.length}         color="#B7791F"      pulse={pending.length > 0} />
        <StatCard icon={ChefHat}       label="En preparación"  value={inProgress.length}      color="#B5651D"      pulse={inProgress.length > 0} />
        <StatCard icon={CheckCircle2}  label="Listos"           value={ready.length}           color="#9A6F1F"      />
        <StatCard icon={UtensilsCrossed} label="Mesas ocupadas"  value={`${occupied.length}/${tables.length}`} color="#C0392B"     />
        <StatCard icon={Armchair}      label="Mesas libres"    value={available.length}       color="#2E8556"      />
        <StatCard icon={AlertTriangle} label="Stock agotado"  value={unavailable.length}     color="#C0392B"      pulse={unavailable.length > 0} />
        <StatCard icon={Receipt}       label="Egresos hoy"     value={formatPEN(egresosHoy)}  color="#C0392B"      />
        <StatCard icon={Calculator}    label="Neto del día"    value={formatPEN(netoHoy)}     color={netoHoy >= 0 ? '#2E8556' : '#C0392B'} />
      </div>

      <div className="dash-two-col">
        {/* Actividad reciente */}
        <div>
          <h2 style={{ fontSize: 15, fontWeight: 600, color: 'var(--snow)', marginBottom: 10 }}>
            Actividad reciente
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {recentOrders.length === 0
              ? <p style={{ color: 'var(--fog)', fontSize: 13 }}>No hay actividad aún</p>
              : recentOrders.map(order => {
                let info = {}
                try { info = JSON.parse(order.notes || '{}') } catch (_) { /* notas sin JSON */ }
                const isExternal = ['Para Llevar', 'Delivery', 'Recojo en Local'].includes(order.zone)
                return (
                  <div key={order.id} className="dash-order-row">
                    <div style={{
                      background: 'var(--ink3)', borderRadius: 6, padding: '2px 7px',
                      fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--amber)', fontWeight: 700,
                      whiteSpace: 'nowrap', display: 'flex', alignItems: 'center',
                    }}>
                      {isExternal
                        ? (order.zone === 'Delivery' ? <Bike size={13}/> : order.zone === 'Para Llevar' ? <ShoppingBag size={13}/> : <Store size={13}/>)
                        : `M${order.table_number || order.tableNumber}`}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 11, color: 'var(--snow)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {info.customerName ? `${info.customerName} · ` : ''}
                        {(order.items || []).map(i => `${i.quantity || i.qty}× ${i.name}`).join(', ')}
                      </div>
                      <div style={{ fontSize: 10, color: 'var(--mist)', marginTop: 1 }}>
                        {order.waiterName || order.waiter_name || order.zone} · {formatPEN(order.total)}
                      </div>
                    </div>
                    <StatusBadge status={order.status} order={order} />
                  </div>
                )
              })
            }
          </div>
        </div>

        {/* Mesas en tiempo real */}
        <div>
          <h2 style={{ fontSize: 15, fontWeight: 600, color: 'var(--snow)', marginBottom: 6 }}>
            Mesas en tiempo real
          </h2>
          <div style={{ display: 'flex', gap: 10, marginBottom: 8 }}>
            <span style={{ fontSize: 11, color: '#2E8556', fontWeight: 700 }}>{available.length} libres</span>
            <span style={{ fontSize: 11, color: '#C0392B', fontWeight: 700 }}>{occupied.length} ocupadas</span>
          </div>
          <div style={{ maxHeight: 380, overflowY: 'auto' }}>
            <TableGrid tables={tables} selected={null} onSelect={null} />
          </div>
        </div>
      </div>
    </div>
  )
}

function StatCard({ icon: Icon, label, value, color = 'var(--amber)', pulse }) {
  return (
    // containerType: el tamaño del monto se ajusta al ancho real de la tarjeta
    // (15cqi) — así "S/ 2024.50" cabe aunque las 10 tarjetas vayan en una fila.
    <div style={{ background: 'var(--ink2)', border: '1px solid var(--line)', borderRadius: 'var(--r)', padding: '14px 14px', display: 'flex', flexDirection: 'column', gap: 5, containerType: 'inline-size', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Icon size={18} color={color} strokeWidth={1.75}/>
        {pulse && <span className="anim-blink" style={{ width: 7, height: 7, borderRadius: '50%', background: color }} />}
      </div>
      <div title={String(value)} style={{ fontSize: 'clamp(15px, 15cqi, 24px)', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--snow)', lineHeight: 1.15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--mist)', fontWeight: 500 }}>{label}</div>
    </div>
  )
}

// Método de pago de un pedido YA COBRADO → 'efectivo' | 'yape' | 'plin' |
// 'tarjeta' | 'mixto' | null. Primero payment_method (dato real); si falta,
// se deduce del texto del estado ("Pagado - Yape"). Solo lectura: no cambia nada.
const PAY_LABELS = { efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin', tarjeta: 'Tarjeta', mixto: 'Mixto' }
function paidMethodOf(order) {
  if (!order) return null
  const st = String(order.status || '')
  if (!(st.startsWith('Pagado') || st === 'paid')) return null
  const pm = String(order.payment_method || order.paymentMethod || '').toLowerCase()
  if (PAY_LABELS[pm]) return pm
  const fromStatus = st.toLowerCase().replace('pagado - ', '').trim()
  return PAY_LABELS[fromStatus] ? fromStatus : null
}

function StatusBadge({ status, order }) {
  // Pedido cobrado → ícono real del método (y de cada método si fue dividido)
  const paid = paidMethodOf(order || { status })
  if (paid) {
    const legs = paid === 'mixto' && Array.isArray(order?.payment_breakdown)
      ? [...new Set(order.payment_breakdown.map(l => String(l?.metodo || '').toLowerCase()).filter(k => PAYMENT_ICON_SVG[k]))]
      : [paid]
    const label = PAY_LABELS[paid]
    return (
      <div title={`Pagado con ${label}`} aria-label={`Pagado con ${label}`} style={{
        display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0,
        padding: '3px 9px 3px 4px', borderRadius: 999,
        background: 'var(--ink3)', border: '1px solid var(--line)',
        fontSize: 12, fontWeight: 600, color: 'var(--snow)', whiteSpace: 'nowrap',
      }}>
        <span style={{ display: 'inline-flex', alignItems: 'center' }}>
          {legs.map((k, i) => {
            const Icon = PAYMENT_ICON_SVG[k] || Banknote
            return <Icon key={k} size={20} color="var(--snow)" style={i ? { marginLeft: -5 } : undefined} />
          })}
        </span>
        {label}
      </div>
    )
  }

  const map = {
    pending:           { c: '#B7791F', l: 'PEND'    },
    in_progress:       { c: '#B5651D', l: 'COCINA'  },
    ready:             { c: '#9A6F1F', l: 'LISTO'   },
    served:            { c: '#5B7A99', l: 'SERV'    },
    paid:              { c: '#2E8556', l: 'PAGADO'  },
    'Pagado - Efectivo': { c: '#2E8556', l: 'EFECT' },
    'Pagado - Yape':     { c: '#7C3AED', l: 'YAPE'  },
  }
  const m = map[status] || { c: 'var(--mist)', l: (status || '—').substring(0, 6).toUpperCase() }
  return (
    <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: .5, padding: '3px 7px', borderRadius: 12, background: m.c.startsWith('#') ? m.c + '25' : 'var(--ink3)', color: m.c, whiteSpace: 'nowrap' }}>
      {m.l}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════════════
// TECLADO VIRTUAL — On-Screen Keyboard · Estilo Windows
// ═══════════════════════════════════════════════════════════════════════════════
function VirtualKeyboard({ onClose }) {
  const [shifted,    setShifted]    = useState(false)
  const [caps,       setCaps]       = useState(false)
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 })
  const drag = useRef({ on: false, sx: 0, sy: 0, ox: 0, oy: 0 })

  // XOR: mayúsculas cuando Shift O CapsLock está activo, no ambos
  const upper = shifted !== caps

  // ── Definición de filas ──────────────────────────────────────────────────────
  // ch: [minúscula, mayúscula]  |  id: tecla especial  |  w: factor flex-grow
  const ROWS = [
    [
      { ch:['`','~'] }, { ch:['1','!'] }, { ch:['2','@'] }, { ch:['3','#'] },
      { ch:['4','$'] }, { ch:['5','%'] }, { ch:['6','^'] }, { ch:['7','&'] },
      { ch:['8','*'] }, { ch:['9','('] }, { ch:['0',')'] }, { ch:['-','_'] },
      { ch:['=','+'] }, { id:'BS',    lbl:'⌫ Retroceso', w:2.2 },
    ],
    [
      { id:'TAB',   lbl:'⇥ Tab',      w:1.6 },
      ...['q','w','e','r','t','y','u','i','o','p'].map(c => ({ ch:[c,c.toUpperCase()] })),
      { ch:['[','{'] }, { ch:[']','}'] }, { ch:['\\','|'] },
    ],
    [
      { id:'CAPS',  lbl:'⇪ Blog.M',   w:1.9 },
      ...['a','s','d','f','g','h','j','k','l'].map(c => ({ ch:[c,c.toUpperCase()] })),
      { ch:[';',':'] }, { ch:["'",'"'] },
      { id:'ENTER', lbl:'↵ Enter',    w:2.4 },
    ],
    [
      { id:'SHL',   lbl:'⇧ Mayús',    w:2.6 },
      ...['z','x','c','v','b','n','m'].map(c => ({ ch:[c,c.toUpperCase()] })),
      { ch:[',','<'] }, { ch:['.','>'] }, { ch:['/','?'] },
      { id:'SHR',   lbl:'⇧',          w:2.6 },
    ],
    [
      { id:'CTL',   lbl:'Ctrl',        w:1.3 },
      { id:'ALT',   lbl:'Alt',         w:1.3 },
      { id:'SPC',   lbl:'',            w:7.5 },
      { id:'ALR',   lbl:'Alt',         w:1.3 },
      { id:'ARR_L', lbl:'◀',           w:1.1 },
      { id:'ARR_R', lbl:'▶',           w:1.1 },
      { id:'CTR',   lbl:'Ctrl',        w:1.3 },
    ],
  ]

  // ── Lógica de teclas ─────────────────────────────────────────────────────────
  function pressKey(k) {
    const { id } = k
    if (id === 'BS') {
      document.execCommand('delete', false)
    } else if (id === 'SPC') {
      document.execCommand('insertText', false, ' ')
    } else if (id === 'TAB') {
      document.execCommand('insertText', false, '\t')
    } else if (id === 'ENTER') {
      const el = document.activeElement
      if (el?.tagName === 'TEXTAREA') document.execCommand('insertText', false, '\n')
      else el?.form?.requestSubmit?.()
    } else if (id === 'SHL' || id === 'SHR') {
      setShifted(p => !p)
    } else if (id === 'CAPS') {
      setCaps(p => !p)
      setShifted(false)
    } else if (id === 'ARR_L') {
      const el = document.activeElement
      if (el?.selectionStart != null) { const s = el.selectionStart; el.setSelectionRange(Math.max(0,s-1), Math.max(0,s-1)) }
    } else if (id === 'ARR_R') {
      const el = document.activeElement
      if (el?.selectionStart != null) { const s = el.selectionStart; el.setSelectionRange(s+1, s+1) }
    } else if (k.ch) {
      document.execCommand('insertText', false, upper ? k.ch[1] : k.ch[0])
      if (shifted) setShifted(false)
    }
  }

  // ── Arrastre ─────────────────────────────────────────────────────────────────
  function onDragStart(e) {
    if (e.button !== 0) return
    e.preventDefault()
    drag.current = { on:true, sx:e.clientX, sy:e.clientY, ox:dragOffset.x, oy:dragOffset.y }
  }
  useEffect(() => {
    const mv = e => {
      if (!drag.current.on) return
      setDragOffset({
        x: drag.current.ox + (e.clientX - drag.current.sx),
        y: Math.min(0, drag.current.oy + (e.clientY - drag.current.sy)),
      })
    }
    const up = () => { drag.current.on = false }
    window.addEventListener('mousemove', mv)
    window.addEventListener('mouseup',   up)
    return () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up) }
  }, [])

  const isShiftActive = shifted
  const isCapsActive  = caps

  return (
    <div className="admin-vkb" style={{
      position: 'fixed', bottom: 0, right: 0, zIndex: 9999,
      transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)`,
      background: 'rgba(15,15,20,0.97)',
      backdropFilter: 'blur(18px)',
      borderTop: '1px solid rgba(255,255,255,.1)',
      boxShadow: '0 -10px 50px rgba(0,0,0,.7)',
      fontFamily: "'Segoe UI','SF Pro Display',system-ui,sans-serif",
    }}>

      {/* ── CSS local: hover/active son imposibles de lograr bien con inline styles ── */}
      <style>{`
        .osk-key {
          height: 50px; min-width: 0; box-sizing: border-box;
          border-radius: 7px;
          border: 1px solid rgba(255,255,255,.08);
          border-bottom: 3px solid rgba(0,0,0,.6);
          background: #2d2d34;
          color: #dcdce8;
          font-family: 'Segoe UI','SF Pro Display',system-ui,sans-serif;
          font-size: 16px; font-weight: 400;
          cursor: pointer;
          user-select: none; -webkit-user-select: none;
          touch-action: manipulation;
          display: flex; align-items: center; justify-content: center;
          white-space: nowrap; overflow: hidden;
          outline: none;
          transition: background .07s, border-color .07s, transform .05s, color .07s;
          -webkit-tap-highlight-color: transparent;
        }
        .osk-key:hover  { background: #3a3a42; border-color: rgba(255,255,255,.14); }
        .osk-key:active { background: #1c1c23; transform: translateY(2px) !important; border-bottom-width: 1px; }

        .osk-sp {
          background: #202028;
          font-size: 12px; font-weight: 600;
          color: #9494a8; letter-spacing: .4px;
        }
        .osk-sp:hover  { background: #28282f; }
        .osk-sp:active { background: #13131a; }

        .osk-lit {
          background: rgba(0,120,212,.22) !important;
          color: #5bc4ff !important;
          border-color: rgba(0,120,212,.5) !important;
          border-bottom-color: rgba(0,70,150,.7) !important;
        }
        .osk-lit:hover  { background: rgba(0,120,212,.36) !important; }
        .osk-lit:active { background: rgba(0,120,212,.14) !important; }

        .osk-drag { cursor: grab; }
        .osk-drag:active { cursor: grabbing; }
      `}</style>

      {/* ── Barra de arrastre ────────────────────────────────────────────────── */}
      <div
        className="osk-drag"
        onMouseDown={onDragStart}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '8px 14px 7px',
          borderBottom: '1px solid rgba(255,255,255,.06)',
        }}
      >
        <span style={{ fontSize: 10, color: 'rgba(255,255,255,.25)', letterSpacing: 2, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Keyboard size={12}/> TECLADO EN PANTALLA · RESTAURANTE POS
        </span>
        <div style={{ display:'flex', alignItems:'center', gap: 10 }}>
          <span style={{ fontSize: 9, color:'rgba(255,255,255,.18)', letterSpacing: 1 }}>
            {isCapsActive ? '⇪ CAPS' : ''}{isShiftActive ? '⇧ SHIFT' : ''}
          </span>
          <button
            onMouseDown={e => { e.stopPropagation(); onClose() }}
            style={{
              background:'transparent', border:'none', color:'rgba(255,255,255,.3)',
              cursor:'pointer', padding:'2px 7px', borderRadius:5,
              lineHeight:1, transition:'color .12s, background .12s', fontFamily:'inherit',
              display:'flex', alignItems:'center',
            }}
            onMouseEnter={e => { e.currentTarget.style.color='#fff'; e.currentTarget.style.background='rgba(255,50,50,.25)' }}
            onMouseLeave={e => { e.currentTarget.style.color='rgba(255,255,255,.3)'; e.currentTarget.style.background='transparent' }}
          ><X size={14}/></button>
        </div>
      </div>

      {/* ── Filas de teclas ──────────────────────────────────────────────────── */}
      <div style={{ padding:'9px 10px 14px', display:'flex', flexDirection:'column', gap:5 }}>
        {ROWS.map((row, ri) => (
          <div key={ri} style={{ display:'flex', gap:4 }}>
            {row.map((k, ki) => {
              const isShiftKey  = k.id === 'SHL' || k.id === 'SHR'
              const isCapsKey   = k.id === 'CAPS'
              const isSpecial   = !!k.id
              const isModLit    = (isShiftKey && isShiftActive) || (isCapsKey && isCapsActive)
              const label       = k.ch ? (upper ? k.ch[1] : k.ch[0]) : k.lbl

              return (
                <button
                  key={ki}
                  className={[
                    'osk-key',
                    isSpecial ? 'osk-sp' : '',
                    isModLit  ? 'osk-lit' : '',
                  ].join(' ')}
                  style={{ flex: k.w || 1 }}
                  onMouseDown={e => { e.preventDefault(); pressKey(k) }}
                  onTouchStart={e => { e.preventDefault(); pressKey(k) }}
                >{label}</button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
