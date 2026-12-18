import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_KEY } from '@/config/supabaseProject'
import { defaultZoneOf } from '@/data/zones'
import { normalizeVariants } from '@/utils/variants'

// ── Env ───────────────────────────────────────────────────────────────────────
// DEMO_MODE deshabilitado: siempre usar Supabase real.
export const DEMO_MODE = false

// Credenciales: ÚNICO lugar → src/config/supabaseProject.js (fijas a propósito, no import.meta.env)
// Datos PÚBLICOS (ya visibles en la app): se muestran en Ajustes para
// configurar el agente de impresión por red (print-agent.js).
export const SUPABASE_PUBLIC_URL = SUPABASE_URL
export const SUPABASE_PUBLIC_KEY = SUPABASE_KEY

// ── Cliente Supabase ──────────────────────────────────────────────────────────
export let supabase = null

if (!DEMO_MODE) {
  try {
    supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
      realtime: { params: { eventsPerSecond: 10 } },
    })
  } catch (e) {
    console.warn('[Supabase] Error al inicializar cliente:', e.message)
    supabase = null
  }
}

// ── Auth ──────────────────────────────────────────────────────────────────────

export async function loginWithEmail(email, password) {
  if (!supabase) {
    throw new Error('Supabase no está inicializado. Contacta al administrador del sistema.')
  }

  let authResult
  try {
    // Timeout de 12 s: si Supabase no responde, el botón "Verificando" no queda atascado.
    const authPromise = supabase.auth.signInWithPassword({ email, password })
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), 12000)
    )
    authResult = await Promise.race([authPromise, timeoutPromise])
  } catch (err) {
    if (err.message === 'timeout') {
      throw new Error('El servidor tardó demasiado en responder. Verifica tu internet e inténtalo de nuevo.')
    }
    console.error('[Auth] Error de red:', err)
    throw new Error('No se puede conectar con el servidor. Verifica tu conexión a internet e inténtalo de nuevo.')
  }

  const { data: auth, error: authErr } = authResult

  if (authErr) {
    console.error('[Auth] Error Supabase:', authErr.message, authErr)
    const msg = authErr.message || ''
    if (msg === 'Failed to fetch' || msg.toLowerCase().includes('fetch') || msg.toLowerCase().includes('network')) {
      throw new Error('Error de conexión con Supabase. Verifica tu internet o que el proyecto Supabase esté activo.')
    }
    if (msg.toLowerCase().includes('invalid') || msg.toLowerCase().includes('credentials') || msg === 'Invalid login credentials') {
      throw new Error('Correo o contraseña incorrectos. Verifica tus credenciales.')
    }
    throw new Error(msg || 'Error al iniciar sesión.')
  }

  if (!auth?.user) {
    throw new Error('No se recibieron datos de usuario. Inténtalo de nuevo.')
  }

  const { data: profile, error: profileErr } = await supabase
    .from('users')
    .select('*')
    .eq('id', auth.user.id)
    .single()

  if (profileErr) {
    console.error('[Auth] Error perfil:', profileErr.message, profileErr)
    if (profileErr.code === 'PGRST116') {
      throw new Error('Perfil no encontrado en la base de datos. Ejecuta el SQL de inserción de usuario en Supabase.')
    }
    throw new Error('Error al cargar el perfil: ' + profileErr.message)
  }

  if (!profile) {
    throw new Error('Perfil de usuario no encontrado. Ejecuta el SQL de inserción en Supabase.')
  }

  if (profile.role !== 'admin') {
    await supabase.auth.signOut()
    throw new Error('Acceso denegado — este usuario no tiene rol de Administrador.')
  }

  return { uid: profile.id, ...profile }
}

export async function signOut() {
  if (DEMO_MODE || !supabase) return
  await supabase.auth.signOut()
}

export function subscribeAuth(callback) {
  if (DEMO_MODE || !supabase) {
    callback(null)
    return () => {}
  }

  // ── Paso 1: Inicialización con getSession() ───────────────────────────────
  // Lee la sesión desde localStorage (sin red si el token no expiró).
  // Si el token expiró pero el refresh token es válido, Supabase lo renueva solo.
  // Si no hay sesión en absoluto → callback(null) muestra el login.
  supabase.auth.getSession().then(async ({ data: { session } }) => {
    if (!session) {
      return callback(null)
    }

    const fallback = {
      uid:   session.user.id,
      id:    session.user.id,
      email: session.user.email,
      role:  'admin',
      name:  session.user.user_metadata?.name || session.user.email,
    }

    try {
      const { data: profile, error } = await supabase
        .from('users')
        .select('*')
        .eq('id', session.user.id)
        .single()

      if (error || !profile) {
        console.warn('[Auth] Perfil no disponible — sesión conservada:', error?.message)
        return callback(fallback)
      }

      callback({ uid: profile.id, ...profile })
    } catch (err) {
      console.warn('[Auth] Error cargando perfil — sesión conservada:', err.message)
      callback(fallback)
    }
  }).catch(err => {
    console.warn('[Auth] getSession falló — sin sesión activa:', err.message)
    callback(null)
  })

  // ── Paso 2: Escuchar ÚNICAMENTE el cierre de sesión explícito ────────────
  // SIGNED_OUT → el usuario presionó "Salir" o "Cerrar Caja" → limpiar estado.
  // TOKEN_REFRESHED, SIGNED_IN, INITIAL_SESSION, USER_UPDATED → IGNORADOS.
  // Ninguno de esos eventos debe nunca redirigir al login automáticamente.
  const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') {
      callback(null)
    }
  })

  return () => subscription.unsubscribe()
}

// ── Errores de las funciones de zonas y mesas → mensaje para el admin ─────────
const MESAS_ERRORES = {
  ZONA_VACIA:        'Escribe el nombre de la zona',
  ZONA_LARGA:        'El nombre de la zona es muy largo (máx. 30 caracteres)',
  ZONA_CARACTERES:   'El nombre tiene caracteres no permitidos',
  ZONA_RESERVADA:    'Ese nombre está reservado para pedidos sin mesa. Usa otro.',
  ZONA_DUPLICADA:    'Ya existe una zona con ese nombre',
  ZONA_CAMBIO:       'Otro dispositivo cambió esta zona. La lista se actualizó: revisa e inténtalo de nuevo.',
  ZONA_NO_EXISTE:    'Esa zona ya no existe. La lista se actualizó.',
  CANTIDAD_INVALIDA: 'La cantidad de mesas no es válida',
  MESAS_YA_EXISTEN:  'Otro dispositivo agregó esas mesas. La lista se actualizó: inténtalo de nuevo.',
  MESAS_CAMBIARON:   'Otro dispositivo cambió esas mesas. La lista se actualizó: inténtalo de nuevo.',
  ULTIMA_MESA:       'El local debe tener al menos una mesa',
  NO_AUTORIZADO:     'Solo un administrador puede cambiar zonas y mesas',
}
function _mesasError(error) {
  const msg = String(error?.message || '')
  const code = Object.keys(MESAS_ERRORES).find(c => msg.includes(c))
  if (code) return new Error(MESAS_ERRORES[code])
  if (error?.code === 'PGRST202') return new Error('Falta correr migracion-zonas-mesas.sql en Supabase.')
  if (error?.code === '42501') return new Error(MESAS_ERRORES.NO_AUTORIZADO)
  if (/failed to fetch|network|load failed/i.test(msg)) return new Error('Sin conexión: no se pudo confirmar el cambio. Revisa la lista antes de reintentar.')
  return new Error(msg || 'No se pudo guardar el cambio')
}

// ── Helper: row de mesas → shape interna ─────────────────────────────────────
function mesaToTable(m) {
  const statusMap = { libre: 'available', ocupada: 'occupied', pendiente: 'cleaning' }
  const isLibre = m.estado === 'libre'
  return {
    id: `table-${m.numero_mesa}`,
    number: m.numero_mesa,
    capacity: m.numero_mesa <= 4 ? 2 : m.numero_mesa <= 12 ? 4 : 6,
    // zona guardada (mesas agregadas desde Ajustes) o la de siempre por rango
    zone: (m.zona || '').trim() || defaultZoneOf(m.numero_mesa),
    zoneId: m.zona_id || null,
    // migracion-zonas-mesas.sql: false = quitada en Ajustes. undefined = sin la migración
    active: m.activa,
    status: statusMap[m.estado] || 'available',
    waiterId:       null,
    waiterName:     isLibre ? null : (m.mesero_nombre || null),
    waiterColor:    isLibre ? null : (m.mesero_color  || null),
    // Mesa unida a otra (familias grandes) — migracion-mejoras-local.sql
    unidaA:         isLibre ? null : (m.unida_a ?? null),
    openedAt:       null,
    currentOrderId: null,
  }
}

// ── Helper: row de inventory → shape interna (precio/imagen editables) ───────
function mapInventoryRow(r) {
  if (!r) return null
  return {
    id:        r.id,
    menuId:    r.menu_id,
    name:      r.name,
    cat:       r.cat,
    available: r.available ?? true,
    stock:     r.stock ?? null,
    alertAt:   r.alert_at ?? null,
    // price/imgUrl pueden ser null (columna no migrada o sin editar) → el
    // contexto usa el default del menú estático en ese caso.
    price:     r.price != null ? Number(r.price) : null,
    imgUrl:    r.img_url || null,
    // hidden = true → "eliminado" del catálogo (no puede borrarse de verdad
    // porque el plato vive en el código fuente); columna nueva, default false
    // si aún no se migró.
    hidden:    r.hidden ?? false,
  }
}

// ── Helper: row de menu_items → shape interna (catálogo dinámico) ────────────
function mapMenuItemRow(r) {
  if (!r) return null
  return {
    id:          r.id,
    name:        r.name,
    cat:         r.cat,
    price:       Number(r.price) || 0,
    imgUrl:      r.img_url || null,
    description: r.description || null,
    available:   r.available ?? true,
    stock:       r.stock ?? null,
    alertAt:     r.alert_at ?? null, // migracion-stock-alertas-ingresos.sql (sin ella: null)
    // Tamaños (Fuente P./M./G.) — migracion-tamanos-platos.sql (sin ella: null)
    variants:    normalizeVariants(r.variants),
    createdAt:   r.created_at,
  }
}

// ── Helpers "parciales" para eventos Realtime de UPDATE ───────────────────────
// Postgres/Supabase puede omitir del payload columnas grandes (TOAST, como una
// imagen en base64 en img_url) que no cambiaron en ESA actualización puntual
// (p.ej. al marcar un plato "agotado" solo cambia `available`). mapInventoryRow
// / mapMenuItemRow normales convertirían esa ausencia en `null`, borrando la
// imagen del estado local aunque en la base de datos siga intacta. Estos
// helpers solo incluyen las claves que realmente vienen en el payload, para
// poder hacer merge sin pisar campos que no cambiaron.
function mapInventoryRowPartial(r) {
  if (!r) return {}
  const out = { id: r.id }
  if ('menu_id'   in r) out.menuId    = r.menu_id
  if ('name'      in r) out.name      = r.name
  if ('cat'       in r) out.cat       = r.cat
  if ('available' in r) out.available = r.available ?? true
  if ('stock'     in r) out.stock     = r.stock ?? null
  if ('alert_at'  in r) out.alertAt   = r.alert_at ?? null
  if ('price'     in r) out.price     = r.price != null ? Number(r.price) : null
  if ('img_url'   in r) out.imgUrl    = r.img_url || null
  if ('hidden'    in r) out.hidden    = r.hidden ?? false
  return out
}
function mapMenuItemRowPartial(r) {
  if (!r) return {}
  const out = { id: r.id }
  if ('name'        in r) out.name        = r.name
  if ('cat'         in r) out.cat         = r.cat
  if ('price'       in r) out.price       = Number(r.price) || 0
  if ('img_url'     in r) out.imgUrl      = r.img_url || null
  if ('description' in r) out.description = r.description || null
  if ('available'   in r) out.available   = r.available ?? true
  if ('stock'       in r) out.stock       = r.stock ?? null
  if ('alert_at'    in r) out.alertAt     = r.alert_at ?? null
  if ('variants'    in r) out.variants    = normalizeVariants(r.variants)
  return out
}

// ── Helper: row de egresos → shape interna ────────────────────────────────────
function mapEgresoRow(r) {
  if (!r) return null
  return {
    id:         r.id,
    concepto:   r.concepto,
    monto:      Number(r.monto) || 0,
    categoria:  r.categoria || 'Otros',
    metodoPago: r.metodo_pago || null,
    notas:      r.notas || null,
    createdBy:  r.created_by || null,
    fecha:      r.fecha || r.created_at,
    createdAt:  r.created_at,
    // archived = true → egreso de un turno de caja ya cerrado (queda en el
    // historial, pero ya no cuenta como "activo" del turno en curso). Si la
    // columna aún no existe (migración no aplicada), r.archived es undefined
    // → ?? false lo trata como activo, igual que el comportamiento previo.
    archived:   r.archived ?? false,
  }
}

// ── Helpers: insumos / recetas / movimientos → shape interna ─────────────────
function mapInsumoRow(r) {
  if (!r) return null
  return {
    id:        r.id,
    nombre:    r.nombre,
    unidad:    r.unidad || 'kg',
    stock:     Number(r.stock) || 0,
    minimo:    r.minimo == null ? null : Number(r.minimo),
    // Costo por unidad (S/) para el margen por plato — migracion-reportes.sql
    costo:     r.costo_unitario == null ? null : Number(r.costo_unitario),
    costoDisponible: 'costo_unitario' in r,
    updatedAt: r.updated_at || r.created_at,
  }
}
function mapRecetaRow(r) {
  if (!r) return null
  return {
    id:        r.id,
    productId: String(r.product_id || '').toLowerCase(),
    insumoId:  r.insumo_id,
    cantidad:  Number(r.cantidad) || 0,
  }
}
function mapInsumoMovRow(r) {
  if (!r) return null
  return {
    id:              r.id,
    insumoId:        r.insumo_id,
    tipo:            r.tipo,
    cantidad:        Number(r.cantidad) || 0,
    stockResultante: r.stock_resultante == null ? null : Number(r.stock_resultante),
    referencia:      r.referencia || null,
    createdBy:       r.created_by || null,
    orderId:         r.order_id || null,
    egresoId:        r.egreso_id || null,
    createdAt:       r.created_at,
  }
}

// ── Helper: row de caja_estado → shape interna (fila única, id=1) ────────────
function mapCajaEstadoRow(r) {
  if (!r) return null
  return {
    isOpen:       r.is_open ?? false,
    openedAt:     r.opened_at || null,
    openedBy:     r.opened_by || null,
    fondoInicial: r.fondo_inicial != null ? Number(r.fondo_inicial) : 0,
    closedAt:     r.closed_at || null,
  }
}

// ── Pedidos CRUD + Realtime ───────────────────────────────────────────────────

// Guard reutilizable: lanza un error descriptivo si Supabase no está configurado
const _requireSB = () => {
  if (!supabase) throw new Error('Supabase no configurado — agrega VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en Vercel.')
  return supabase
}
// No-op unsubscribe para cuando Supabase no está disponible
const _noop = () => {}

// Si se intenta guardar tamaños sin haber ejecutado la migración, el error
// técnico de Postgres se cambia por una instrucción clara.
function _variantsColumnError(error) {
  const msg = String(error?.message || '')
  if ((error?.code === '42703' || error?.code === 'PGRST204') && /variants/.test(msg)) {
    return new Error('Para usar tamaños (Fuente P./M./G.) primero ejecuta migracion-tamanos-platos.sql en Supabase.')
  }
  return error
}

export const DB = {
  async addOrder(data) {
    const sb  = _requireSB()
    const now = new Date().toISOString()
    // Eliminar _pendingSync: es un flag interno de React, no es columna de BD
    // eslint-disable-next-line no-unused-vars
    const { _pendingSync, ...cleanData } = data
    const { data: row, error } = await sb
      .from('orders')
      .insert({ created_at: now, updated_at: now, ...cleanData })
      .select()
      .single()
    if (error) throw error
    return row.id
  },

  async updateOrder(id, data) {
    const sb = _requireSB()
    const { error } = await sb
      .from('orders')
      .update({ ...data, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (error) throw error
  },

  // Cobro desde Caja/admin: solo se aplica si el pedido AÚN NO está pagado.
  // Evita que un cobro de Caja pise el del mesero (o al revés) cuando ambos
  // cobran la misma cuenta casi a la vez, o cuando la cola offline reenvía
  // un cobro que ya había llegado. Si no se actualizó ninguna fila, lanza
  // ORDER_ALREADY_PAID (o ORDER_NOT_FOUND si el pedido no existe).
  async payOrder(id, data) {
    const sb = _requireSB()
    const { data: rows, error } = await sb
      .from('orders')
      .update({ ...data, updated_at: new Date().toISOString() })
      .eq('id', id)
      .not('status', 'like', 'Pagado%')
      .not('status', 'in', '("paid","archivado","anulado")')
      .select('id')
    if (error) throw error
    if (!rows || rows.length === 0) {
      const { data: cur, error: e2 } = await sb.from('orders').select('status').eq('id', id).maybeSingle()
      if (e2) throw e2
      const err = new Error(cur ? (cur.status === 'anulado' ? 'ORDER_CANCELLED' : 'ORDER_ALREADY_PAID') : 'ORDER_NOT_FOUND')
      err.code = 'P0001'
      err.status = cur?.status
      throw err
    }
  },

  async deleteOrder(id) {
    const sb = _requireSB()
    const { error } = await sb.from('orders').delete().eq('id', id)
    if (error) throw error
  },

  async getOrdersToday() {
    if (!supabase) return []   // sin Supabase → lista vacía, no crash
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .gte('created_at', today.toISOString())
      .neq('status', 'archivado')
      .order('created_at', { ascending: false })
    if (error) throw error
    return data || []
  },

  // Histórico por rango de fechas — a diferencia de getOrdersToday() NO excluye
  // status='archivado' (el cierre de caja archiva los pedidos del día, pero
  // siguen existiendo en la tabla) — usado para reportes que necesitan ver
  // días anteriores, como el panel de Personal/evaluación de meseros.
  async getOrdersInRange(startISO, endISO) {
    if (!supabase) return []
    // Columnas acotadas a lo que consumen sus dos únicos lectores hoy
    // (CustomersPanel y StaffPanel) — ninguno toca items/mesa/payment_method,
    // así que no viajan en esta consulta histórica de reportes.
    const { data, error } = await supabase
      .from('orders')
      .select('id, zone, notes, status, total, created_at, paid_at, waiter_id, waiter_name, is_modified')
      .gte('created_at', startISO)
      .lt('created_at', endISO)
      .order('created_at', { ascending: false })
    if (error) throw error
    return data || []
  },

  // Pedidos COBRADOS en el rango (por fecha de pago, paid_at) — incluye los que
  // un cierre de caja ya pasó a 'archivado'. Lo usa el panel Personal para que
  // las ventas de cada mesero se cuenten por el momento del cobro (igual que su
  // reporte de turno en la app del mesero) y no desaparezcan tras un cierre.
  async getOrdersPaidInRange(startISO, endISO) {
    if (!supabase) return []
    // Paginado: PostgREST corta en 1000 filas por consulta y un mes de cobros
    // puede superarlo (sin esto, el ranking mensual quedaría incompleto).
    const PAGE = 1000, MAX_PAGES = 50
    const out = []
    for (let p = 0; p < MAX_PAGES; p++) {
      const { data, error } = await supabase
        .from('orders')
        .select('id, status, total, created_at, paid_at, waiter_id, waiter_name')
        .gte('paid_at', startISO)
        .lt('paid_at', endISO)
        .order('paid_at', { ascending: false })
        .order('id', { ascending: true })
        .range(p * PAGE, p * PAGE + PAGE - 1)
      if (error) throw error
      const rows = data || []
      out.push(...rows)
      if (rows.length < PAGE) break
    }
    return out
  },

  // Suscripción Realtime — devuelve noop si Supabase no está disponible
  subscribeOrders(onInsert, onUpdate, onDelete) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`orders-rt-${Date.now()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders' },
        payload => onInsert(payload.new))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'orders' },
        payload => onUpdate(payload.new))
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'orders' },
        payload => onDelete(payload.old))
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') console.log('[Realtime] orders: conectado ✓')
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] orders ERROR:', err)
        if (status === 'TIMED_OUT')     console.warn('[Realtime] orders: timeout — reintentando…')
      })
    return () => supabase.removeChannel(channel)
  },

  // Tablas
  async getTablesInit() {
    if (!supabase) return []
    const { data } = await supabase.from('tables').select('*').order('number')
    return data || []
  },
  async updateTable(id, data) {
    const sb = _requireSB()
    const { error } = await sb
      .from('tables')
      .update({ ...data, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (error) throw error
  },
  subscribeTables(onChange) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`tables-rt-${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' },
        payload => onChange(payload))
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') console.log('[Realtime] tables: conectado ✓')
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] tables ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  // Inventario
  async getInventory() {
    if (!supabase) return []
    const { data, error } = await supabase.from('inventory').select('*').order('name')
    if (error) {
      // Puede fallar si el usuario aún no ejecutó la migración de price/img_url —
      // no rompemos la app, devolvemos vacío y el contexto usa sus defaults.
      console.warn('[Inventory] getInventory:', error.message)
      return []
    }
    return (data || []).map(mapInventoryRow)
  },
  async updateInventoryItem(id, data) {
    const sb = _requireSB()
    const payload = {}
    if ('available' in data) payload.available = data.available
    if ('stock'     in data) payload.stock     = data.stock
    if ('alertAt'   in data) payload.alert_at  = data.alertAt
    if ('price'     in data) payload.price     = data.price
    if ('imgUrl'    in data) payload.img_url   = data.imgUrl
    if ('hidden'    in data) payload.hidden    = data.hidden
    const { error } = await sb.from('inventory').update(payload).eq('id', id)
    if (error) throw error
  },
  async deductInventoryItem(id, qty) {
    if (!supabase) return
    const { data } = await supabase.from('inventory').select('stock').eq('id', id).single()
    if (!data || data.stock === null) return
    const newStock = Math.max(0, (data.stock || 0) - qty)
    const update   = { stock: newStock, ...(newStock === 0 ? { available: false } : {}) }
    const { error } = await supabase.from('inventory').update(update).eq('id', id)
    if (error) throw error
  },
  // Realtime — propaga a POS/Externos/App Mesero cualquier cambio hecho desde
  // el AdminDashboard (precio, imagen, disponibilidad, stock) al instante.
  // Usa mapInventoryRowPartial (no el mapeo completo): así el llamador puede
  // hacer merge sobre el estado previo sin arriesgarse a borrar img_url u
  // otra columna grande que Postgres haya omitido del payload por ser TOAST.
  subscribeInventory(onChange) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`inventory-rt-${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory' },
        payload => {
          if (payload.eventType === 'DELETE') return onChange(null, payload.old)
          onChange(mapInventoryRowPartial(payload.new), null)
        })
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') console.log('[Realtime] inventory: conectado ✓')
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] inventory ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  // ── Menu Items — platos/bebidas creados desde el AdminDashboard ──────────────
  // (catálogo dinámico, separado del menú estático de 17 platos + su tabla
  // `inventory`; usa uuid como id → nunca colisiona con los ids numéricos 1-17)
  async getMenuItems() {
    if (!supabase) return []
    const { data, error } = await supabase.from('menu_items').select('*').order('created_at')
    if (error) {
      // Tabla aún no migrada — no rompemos la app, el catálogo dinámico queda vacío.
      console.warn('[MenuItems] getMenuItems:', error.message)
      return []
    }
    return (data || []).map(mapMenuItemRow)
  },
  async addMenuItem(data) {
    const sb = _requireSB()
    const { data: row, error } = await sb
      .from('menu_items')
      .insert({
        name:        data.name,
        cat:         data.cat,
        price:       data.price,
        img_url:     data.imgUrl || null,
        description: data.description || null,
        available:   data.available ?? true,
        // Solo se envía si el plato tiene tamaños: así crear un plato normal
        // funciona igual aunque la migración de tamaños no se haya ejecutado.
        ...(data.variants ? { variants: data.variants } : {}),
      })
      .select()
      .single()
    if (error) throw _variantsColumnError(error)
    return mapMenuItemRow(row)
  },
  async updateMenuItem(id, data) {
    const sb = _requireSB()
    const payload = {}
    if ('name'        in data) payload.name        = data.name
    if ('cat'         in data) payload.cat          = data.cat
    if ('price'       in data) payload.price        = data.price
    if ('imgUrl'      in data) payload.img_url      = data.imgUrl
    if ('description' in data) payload.description  = data.description
    if ('available'   in data) payload.available    = data.available
    if ('stock'       in data) payload.stock        = data.stock
    if ('alertAt'     in data) payload.alert_at     = data.alertAt
    if ('variants'    in data) payload.variants     = data.variants
    payload.updated_at = new Date().toISOString()
    const { error } = await sb.from('menu_items').update(payload).eq('id', id)
    if (error) throw _variantsColumnError(error)
  },
  // Descuento ATÓMICO de stock (migracion-descuento-stock.sql): la base de
  // datos resta en una sola operación, así dos ventas simultáneas no se
  // pisan. items = [{ id, qty }]. Devuelve true si se aplicó; false si la
  // función aún no existe (el llamador usa entonces el método anterior).
  async deductMenuStock(items) {
    const sb = _requireSB()
    const { error } = await sb.rpc('deduct_menu_stock', { p_items: items })
    if (!error) return true
    const msg = String(error.message || error.details || '')
    if (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(msg)) return false
    throw error
  },
  // Ajuste ATÓMICO de stock de UN producto (migracion-stock-alertas-ingresos.sql):
  // la base de datos suma/resta `delta` en una sola operación, así un ingreso
  // o un +/- nunca pisa una venta simultánea. Devuelve { id, stock, available }
  // si se aplicó; false si la función aún no existe (el llamador usa entonces
  // el método anterior).
  async adjustMenuStock(id, delta) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('adjust_menu_stock', { p_item_id: id, p_delta: delta })
    if (!error) return data || true
    const msg = String(error.message || error.details || '')
    if (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(msg)) return false
    throw error
  },
  async deleteMenuItem(id) {
    const sb = _requireSB()
    const { error } = await sb.from('menu_items').delete().eq('id', id)
    if (error) throw error
  },
  // onUpdate recibe un objeto PARCIAL (solo las claves presentes en el
  // payload) — el llamador debe hacer merge sobre el estado previo, nunca
  // reemplazar el plato completo, para no perder img_url u otra columna
  // grande que Postgres pudo omitir del evento por ser TOAST. onInsert sí
  // recibe el objeto completo: un INSERT siempre trae todas las columnas.
  subscribeMenuItems(onInsert, onUpdate, onDelete) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`menu-items-rt-${Date.now()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'menu_items' },
        payload => onInsert(mapMenuItemRow(payload.new)))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'menu_items' },
        payload => onUpdate(mapMenuItemRowPartial(payload.new)))
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'menu_items' },
        payload => onDelete(payload.old))
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') console.log('[Realtime] menu_items: conectado ✓')
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] menu_items ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  // ── Egresos / Gastos ─────────────────────────────────────────────────────────
  async getEgresos() {
    if (!supabase) return []
    const { data, error } = await supabase.from('egresos').select('*').order('fecha', { ascending: false })
    if (error) throw error
    return (data || []).map(mapEgresoRow)
  },
  async addEgreso(data) {
    const sb = _requireSB()
    const { data: row, error } = await sb
      .from('egresos')
      .insert({
        concepto:    data.concepto,
        monto:       data.monto,
        categoria:   data.categoria || 'Otros',
        metodo_pago: data.metodoPago || null,
        notas:       data.notas || null,
        created_by:  data.createdBy || null,
        fecha:       data.fecha || new Date().toISOString(),
      })
      .select()
      .single()
    if (error) throw error
    return row.id
  },
  async updateEgreso(id, data) {
    const sb = _requireSB()
    const payload = {}
    if ('concepto'   in data) payload.concepto    = data.concepto
    if ('monto'      in data) payload.monto       = data.monto
    if ('categoria'  in data) payload.categoria   = data.categoria
    if ('metodoPago' in data) payload.metodo_pago = data.metodoPago
    if ('notas'      in data) payload.notas       = data.notas
    if ('fecha'      in data) payload.fecha       = data.fecha
    const { error } = await sb.from('egresos').update(payload).eq('id', id)
    if (error) throw error
  },
  async deleteEgreso(id) {
    const sb = _requireSB()
    const { error } = await sb.from('egresos').delete().eq('id', id)
    if (error) throw error
  },
  // Marca todos los egresos activos como archivados (Cierre de Caja). No
  // borra nada — quedan en el historial, solo dejan de contar como "activos"
  // del turno en curso. Si la columna `archived` no existe aún (migración
  // pendiente), lanza — el llamador (Cierre de Caja) debe capturarlo como
  // best-effort para no bloquear el cierre por esto.
  async archiveAllEgresos() {
    const sb = _requireSB()
    const { error } = await sb.from('egresos').update({ archived: true }).eq('archived', false)
    if (error) throw error
  },
  subscribeEgresos(onInsert, onUpdate, onDelete) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`egresos-rt-${Date.now()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'egresos' },
        payload => onInsert(mapEgresoRow(payload.new)))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'egresos' },
        payload => onUpdate(mapEgresoRow(payload.new)))
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'egresos' },
        payload => onDelete(payload.old))
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') console.log('[Realtime] egresos: conectado ✓')
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] egresos ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  // ── Insumos / Recetas (migracion-insumos-recetas.sql) ────────────────────────
  // Materia prima con stock en decimales + receta por plato. Si la migración
  // no se ejecutó, las lecturas lanzan y InsumosContext muestra un aviso;
  // deductInsumosVenta devuelve false en silencio (la venta nunca se bloquea).
  async getInsumos() {
    if (!supabase) return []
    const { data, error } = await supabase.from('insumos').select('*').order('nombre')
    if (error) throw error
    return (data || []).map(mapInsumoRow)
  },
  async addInsumo({ nombre, unidad, minimo }) {
    const sb = _requireSB()
    const { data, error } = await sb.from('insumos')
      .insert({ nombre, unidad, minimo: minimo ?? null })
      .select().single()
    if (error) throw error
    return mapInsumoRow(data)
  },
  async updateInsumo(id, { nombre, unidad, minimo, costo }) {
    const sb = _requireSB()
    const payload = { updated_at: new Date().toISOString() }
    if (nombre !== undefined) payload.nombre = nombre
    if (unidad !== undefined) payload.unidad = unidad
    if (minimo !== undefined) payload.minimo = minimo
    // costo_unitario existe solo con migracion-reportes.sql (la UI lo manda solo entonces)
    if (costo !== undefined) payload.costo_unitario = costo
    const { error } = await sb.from('insumos').update(payload).eq('id', id)
    if (error) throw error
  },
  async deleteInsumo(id) {
    const sb = _requireSB()
    const { error } = await sb.from('insumos').delete().eq('id', id)
    if (error) throw error
  },
  // egresoId (opcional, solo para 'compra'): enlaza el movimiento con la
  // compra registrada en Compras — si esa compra se elimina, la base de
  // datos resta sola lo que había sumado.
  async insumoMovimiento(insumoId, tipo, cantidad, referencia, by, egresoId) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('insumo_movimiento', {
      p_insumo_id: insumoId, p_tipo: tipo, p_cantidad: cantidad,
      p_referencia: referencia || null, p_by: by || null,
      p_egreso_id: egresoId || null,
    })
    if (error) throw error
    return data
  },
  // Anula un pedido NO cobrado (migracion-insumos-recetas.sql → anular_pedido).
  // La base de datos devuelve insumos y Stock de platos y libera la mesa.
  async anularPedido(orderId, motivo) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('anular_pedido', { p_order_id: orderId, p_motivo: motivo || null })
    if (error) throw error
    return data
  },
  // Cambio de turno: pasa una mesa abierta a otro mozo SIN anular ni reenviar
  // comandas (migracion-produccion-traspaso-mesas.sql → transferir_mesa).
  // La base valida el rol (admin/cajero), bloquea el pedido y registra la
  // auditoría en la misma transacción.
  async transferirMesa(orderId, waiterId, motivo) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('transferir_mesa', {
      p_order_id: orderId, p_waiter_id: waiterId, p_motivo: motivo || null,
    })
    if (error) throw error
    return data
  },
  async getRecetas() {
    if (!supabase) return []
    const { data, error } = await supabase.from('recetas').select('*')
    if (error) throw error
    return (data || []).map(mapRecetaRow)
  },
  async upsertReceta(productId, insumoId, cantidad) {
    const sb = _requireSB()
    const { data, error } = await sb.from('recetas')
      .upsert({ product_id: String(productId).toLowerCase(), insumo_id: insumoId, cantidad },
              { onConflict: 'product_id,insumo_id' })
      .select().single()
    if (error) throw error
    return mapRecetaRow(data)
  },
  async deleteReceta(id) {
    const sb = _requireSB()
    const { error } = await sb.from('recetas').delete().eq('id', id)
    if (error) throw error
  },
  async getInsumoMovimientos(sinceISO, limit = 3000) {
    if (!supabase) return []
    const { data, error } = await supabase.from('insumo_movimientos')
      .select('*').gte('created_at', sinceISO)
      .order('created_at', { ascending: false }).limit(limit)
    if (error) throw error
    return (data || []).map(mapInsumoMovRow)
  },
  subscribeInsumos({ onInsumo, onInsumoDelete, onMovimiento, onReceta, onRecetaDelete }) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`insumos-rt-${Date.now()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'insumos' },
        payload => onInsumo(mapInsumoRow(payload.new)))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'insumos' },
        payload => onInsumo(mapInsumoRow(payload.new)))
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'insumos' },
        payload => onInsumoDelete(payload.old))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'insumo_movimientos' },
        payload => onMovimiento(mapInsumoMovRow(payload.new)))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'recetas' },
        payload => onReceta(mapRecetaRow(payload.new)))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'recetas' },
        payload => onReceta(mapRecetaRow(payload.new)))
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'recetas' },
        payload => onRecetaDelete(payload.old))
      .subscribe((status, err) => {
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] insumos ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  // ── Caja — estado global compartido (abierta/cerrada) ────────────────────────
  // Fila única (id=1). A diferencia de la sesión de caja local del cajero
  // (localStorage, con todo el detalle del turno), esta tabla existe solo
  // para que POS, Externos y la app del mesero (mesero.html, en otro
  // dispositivo) sepan si hay una caja abierta ahora mismo. CashierPanel
  // escribe aquí al abrir/cerrar turno; nadie más escribe.
  async getCajaEstado() {
    if (!supabase) return null
    const { data, error } = await supabase.from('caja_estado').select('*').eq('id', 1).maybeSingle()
    if (error || !data) return null
    return mapCajaEstadoRow(data)
  },
  async updateCajaEstado(isOpen, meta = {}) {
    const sb = _requireSB()
    const nowIso = new Date().toISOString()
    const payload = { is_open: isOpen, updated_at: nowIso }
    if (isOpen) {
      payload.opened_at     = meta.openedAt || nowIso
      payload.opened_by     = meta.openedBy || null
      payload.fondo_inicial = Number(meta.fondoInicial) || 0
      payload.closed_at     = null
    } else {
      payload.closed_at = meta.closedAt || nowIso
    }
    const { error } = await sb.from('caja_estado').update(payload).eq('id', 1)
    if (error) throw error
  },
  subscribeCajaEstado(onChange) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`caja-estado-rt-${Date.now()}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'caja_estado' },
        payload => onChange(mapCajaEstadoRow(payload.new)))
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') console.log('[Realtime] caja_estado: conectado ✓')
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] caja_estado ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  // ── Mesas ─────────────────────────────────────────────────────────────────
  async getMesas() {
    if (!supabase) return []
    const { data, error } = await supabase.from('mesas').select('*').order('numero_mesa')
    // Sin esto una falla de red parecía "no hay mesas" y se mostraban las 30 de
    // fábrica (con mesas ya quitadas) en vez de la copia guardada en el equipo.
    if (error) throw error
    return (data || []).map(mesaToTable)
  },
  async updateMesaEstado(numero_mesa, estado, extra = {}) {
    const sb = _requireSB()
    const { error } = await sb
      .from('mesas')
      .update({ estado, ultima_actualizacion: new Date().toISOString(), ...extra })
      .eq('numero_mesa', numero_mesa)
    if (error) throw error
  },
  subscribeMesas(onChange) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`mesas-rt-${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mesas' },
        payload => onChange(payload))
      .subscribe((status, err) => {
        if (status === 'SUBSCRIBED') console.log('[Realtime] mesas: conectado ✓')
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] mesas ERROR:', err)
        if (status === 'TIMED_OUT')     console.warn('[Realtime] mesas: timeout — reintentando…')
      })
    return () => supabase.removeChannel(channel)
  },

  // ── Cierre de Caja ────────────────────────────────────────────────────────

  /**
   * RPC atómica con SECURITY DEFINER — bypasa RLS y corre en una sola transacción.
   * Archiva pedidos de salón y externos YA completados; libera todas las mesas.
   * Para Llevar/Delivery con kitchen_status != 'ready' NO se archivan: el cocinero
   * los sigue viendo hasta marcarlos "Listo".
   * Requiere ejecutar el script SQL incluido en este archivo.
   */
  async cerrarCajaReset() {
    const sb = _requireSB()
    const { error } = await sb.rpc('cerrar_caja_reset')
    if (error) throw error
  },

  async cerrarCajaYReiniciarDia() {
    const sb = _requireSB()
    const { error } = await sb.rpc('cerrar_caja_y_reiniciar_dia')
    if (error) throw error
  },

  async reiniciarJornadaDiaria() {
    const sb = _requireSB()
    const { error } = await sb.rpc('cerrar_caja_y_reiniciar_jornada')
    if (error) throw error
  },

  async ejecutarCierreCajaTotal() {
    const sb = _requireSB()
    const { error } = await sb.rpc('ejecutar_cierre_caja_total')
    if (error) throw error
  },

  // ── Cierre de turno con historial (migracion-cierres-turno.sql) ─────────────
  // Atómico y calculado en el servidor. Rechaza con TURNO_CON_PEDIDOS_ABIERTOS
  // si queda algún pedido sin cobrar (en ese caso no toca nada). Si la
  // migración no se ejecutó, lanza PGRST202 y el panel usa el cierre de siempre.
  async cerrarTurnoCaja({ fondo, efectivoContado, openedAt, openedBy }) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('cerrar_turno_caja', {
      p_fondo:            Number(fondo) || 0,
      p_efectivo_contado: Number(efectivoContado),
      p_opened_at:        openedAt || null,
      p_opened_by:        openedBy || null,
    })
    if (error) throw error
    return data
  },

  // Lo que el panel necesita para anticipar el cierre: todos los pedidos aún
  // no archivados (de cualquier fecha — un pedido abierto de ayer también
  // bloquea el cierre) y las mesas que figuran ocupadas.
  async getEstadoCierre() {
    const sb = _requireSB()
    const [ped, mes] = await Promise.all([
      sb.from('orders').select('*').neq('status', 'archivado')
        .order('created_at', { ascending: true }).limit(2000),
      sb.from('mesas').select('*').neq('estado', 'libre'),
    ])
    if (ped.error) throw ped.error
    return { pedidos: ped.data || [], mesas: mes.error ? [] : (mes.data || []) }
  },

  // Reporte del día (solo admin) — rango UTC [desde, hasta) del día de Lima
  async getReporteCajaDia(desdeISO, hastaISO) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('reporte_caja_dia', { p_desde: desdeISO, p_hasta: hastaISO })
    if (error) throw error
    return data || {}
  },

  // Misma forma que reporte_caja_dia pero sin historial de cierres (la
  // migración no se ejecutó): todos los cobros del día quedan "sin cierre".
  async getReporteCajaDiaSinHistorial(desdeISO, hastaISO) {
    const sb = _requireSB()
    const [ped, egr, anu] = await Promise.all([
      sb.from('orders').select('*').gte('paid_at', desdeISO).lt('paid_at', hastaISO)
        .order('paid_at', { ascending: true }),
      sb.from('egresos').select('*').gte('fecha', desdeISO).lt('fecha', hastaISO)
        .order('fecha', { ascending: true }),
      sb.from('orders').select('id, total, status').gte('created_at', desdeISO).lt('created_at', hastaISO)
        .in('status', ['anulado', 'anulada', 'cancelado', 'cancelada', 'cancelled', 'canceled']),
    ])
    if (ped.error) throw ped.error
    const pedidos = (ped.data || [])
      .filter(o => !['anulado', 'anulada', 'cancelado', 'cancelada', 'cancelled', 'canceled'].includes(String(o.status || '').toLowerCase()))
      .filter(o => { const s = String(o.status || ''); return s.startsWith('Pagado') || s === 'paid' || s === 'archivado' })
      .map(o => ({ ...o, cierre_id: null }))
    if (egr.error) console.warn('[Reporte del día] egresos no disponibles:', egr.error.message)
    const anulados = anu.error ? [] : (anu.data || [])
    return {
      cierres:  [],
      pedidos,
      egresos:  egr.error ? [] : (egr.data || []),
      anulados: { count: anulados.length, total: anulados.reduce((s, o) => s + (Number(o.total) || 0), 0) },
    }
  },

  async archiveOrders() {
    const sb = _requireSB()
    const now = new Date().toISOString()
    // No archivar pedidos externos (Para Llevar, Delivery, Recojo) que el cocinero
    // aún no marcó como "Listo" — solo desaparecen de cocina cuando kitchen_status='ready'
    const { error } = await sb
      .from('orders')
      .update({ status: 'archivado', updated_at: now })
      .neq('status', 'archivado')
      .or('zone.is.null,zone.not.in.(Para Llevar,Delivery,Recojo en Local),kitchen_status.eq.ready')
    if (error) throw error
  },

  // ── Personal — bitácora de turnos de meseros (mesero_sesiones) ──────────────
  // Tabla creada por migracion-seguridad-pines-sesiones.sql, ya escrita por
  // mesero.html en cada inicio/cierre de turno. Si la migración aún no se
  // corrió en este proyecto, la tabla no existe — degrada a [] en vez de
  // romper el panel de Personal (mismo patrón defensivo que usa el propio
  // mesero.html para el PIN individual).
  async getMeseroSesiones(startISO, endISO) {
    if (!supabase) return []
    try {
      const { data, error } = await supabase
        .from('mesero_sesiones')
        .select('*')
        .gte('login_at', startISO)
        .lt('login_at', endISO)
        .order('login_at', { ascending: false })
      if (error) throw error
      return data || []
    } catch (e) {
      console.warn('[Personal] mesero_sesiones no disponible (¿falta migracion-seguridad-pines-sesiones.sql?):', e?.message)
      return []
    }
  },

  // ── Auditoría — bitácora de acciones administrativas (best-effort) ──────────
  // Se llama SIEMPRE DESPUÉS de que la operación real ya tuvo éxito — nunca
  // antes, nunca bloquea ni cambia el resultado de quien la invoca (los
  // call-sites en los Contexts no la esperan/awaitean por esta misma razón).
  // Si audit_log no existe todavía (migracion-auditoria.sql no corrida) o el
  // insert falla por cualquier motivo, solo se registra un warning — la
  // operación que se estaba auditando YA SE GUARDÓ y sigue intacta.
  async logAudit({ actorId, actorName, action, entity, entityId, detail } = {}) {
    if (!supabase || !action) return
    try {
      const { error } = await supabase.from('audit_log').insert({
        actor_id:   actorId || null,
        actor_name: actorName || null,
        action,
        entity:     entity || null,
        entity_id:  entityId != null ? String(entityId) : null,
        detail:     detail || {},
      })
      if (error) throw error
    } catch (e) {
      console.warn('[Auditoría] no se pudo registrar (¿falta migracion-auditoria.sql?):', e?.message)
    }
  },

  async getAuditLog({ limit = 300 } = {}) {
    if (!supabase) return []
    try {
      // Acotado a lo que pinta AuditPanel hoy (no usa actor_id/entity/entity_id)
      const { data, error } = await supabase
        .from('audit_log')
        .select('id, actor_name, action, detail, created_at')
        .order('created_at', { ascending: false })
        .limit(limit)
      if (error) throw error
      return data || []
    } catch (e) {
      console.warn('[Auditoría] no se pudo leer (¿falta migracion-auditoria.sql?):', e?.message)
      return []
    }
  },

  // ── Personal — calificación de turno (mesero_evaluaciones) ──────────────────
  // A diferencia de logAudit() (best-effort, silenciosa), ESTA es la acción
  // principal que el admin está tomando al calificar a un mesero — si falla,
  // el error debe llegar a la UI (el botón "Evaluar turno" lo muestra), no
  // perderse en silencio. Por eso lanza el error en vez de atraparlo.
  async addEvaluacionMesero({ waiterId, waiterName, rating, comentario, evaluadoPor }) {
    const sb = _requireSB()
    const { error } = await sb.from('mesero_evaluaciones').insert({
      waiter_id:    waiterId,
      waiter_name:  waiterName || null,
      rating,
      comentario:   comentario || null,
      evaluado_por: evaluadoPor || null,
    })
    if (error) throw error
  },

  // Lectura sí es defensiva (igual que getMeseroSesiones): si la migración no
  // se corrió, el panel de Personal debe seguir funcionando sin esta columna
  // en vez de romperse.
  async getEvaluacionesMesero(startISO, endISO) {
    if (!supabase) return []
    try {
      const { data, error } = await supabase
        .from('mesero_evaluaciones')
        .select('*')
        .gte('created_at', startISO)
        .lt('created_at', endISO)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data || []
    } catch (e) {
      console.warn('[Personal] mesero_evaluaciones no disponible (¿falta migracion-evaluaciones-mesero.sql?):', e?.message)
      return []
    }
  },

  // ── Reservas de mesa ─────────────────────────────────────────────────────────
  // CRUD normal (no best-effort): si algo falla, el panel de Reservas debe
  // enterarse y mostrar el error, igual que Egresos o Catálogo.
  async getReservas({ startISO, endISO } = {}) {
    if (!supabase) return []
    try {
      let query = supabase.from('reservas').select('*').order('fecha_hora', { ascending: true })
      if (startISO) query = query.gte('fecha_hora', startISO)
      if (endISO)   query = query.lt('fecha_hora', endISO)
      const { data, error } = await query
      if (error) throw error
      return data || []
    } catch (e) {
      console.warn('[Reservas] tabla no disponible (¿falta migracion-reservas.sql?):', e?.message)
      return []
    }
  },

  async addReserva(data) {
    const sb = _requireSB()
    const { data: row, error } = await sb.from('reservas').insert({
      cliente_nombre: data.clienteNombre,
      telefono:       data.telefono || null,
      personas:       data.personas || 1,
      fecha_hora:     data.fechaHora,
      mesa_numero:    data.mesaNumero || null,
      notas:          data.notas || null,
      created_by:     data.createdBy || null,
    }).select().single()
    if (error) throw error
    return row.id
  },

  async updateReservaEstado(id, estado) {
    const sb = _requireSB()
    const { error } = await sb.from('reservas')
      .update({ estado, updated_at: new Date().toISOString() })
      .eq('id', id)
    if (error) throw error
  },

  async deleteReserva(id) {
    const sb = _requireSB()
    const { error } = await sb.from('reservas').delete().eq('id', id)
    if (error) throw error
  },

  // ── Configuración del negocio (negocio_config, fila única id = 1) ────────────
  // Mismo patrón que caja_estado. Devuelve la fila cruda (snake_case) — el
  // mapeo a la forma interna vive en services/businessConfig.js. Degrada a
  // null si la tabla no existe (migracion-config-negocio.sql sin correr).
  async getNegocioConfig() {
    if (!supabase) return null
    try {
      const { data, error } = await supabase.from('negocio_config').select('*').eq('id', 1).maybeSingle()
      if (error || !data) return null
      return data
    } catch (e) {
      console.warn('[Negocio] negocio_config no disponible (¿falta migracion-config-negocio.sql?):', e?.message)
      return null
    }
  },
  // `columns` ya viene en snake_case. Lanza si no se pudo guardar — quien
  // llama (saveBusiness) lo atrapa y avisa; el cambio local no se pierde.
  async saveNegocioConfig(columns, updatedBy) {
    const sb = _requireSB()
    const { data, error } = await sb
      .from('negocio_config')
      .update({ ...columns, updated_at: new Date().toISOString(), updated_by: updatedBy || null })
      .eq('id', 1)
      .select('id')
    if (error) throw error
    // RLS que bloquea el UPDATE no da error — solo devuelve 0 filas. Sin este
    // chequeo parecería que guardó cuando en realidad no escribió nada.
    if (!data || data.length === 0) {
      throw new Error('No se guardó en la base de datos: falta correr migracion-config-negocio.sql o tu usuario no es admin.')
    }
  },
  subscribeNegocioConfig(onChange) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`negocio-config-rt-${Date.now()}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'negocio_config' },
        payload => { if (payload.new) onChange(payload.new) })
      .subscribe((status, err) => {
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] negocio_config ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  // ── Mesas agregadas desde Ajustes ────────────────────────────────────────────
  // rows = [{ numero, zona }]. Las políticas RLS de `mesas` (migracion-mesas-
  // meseros.sql) solo dejan INSERTAR a un admin. Un INSERT bloqueado por RLS da
  // error; si falta la columna `zona` (migración sin correr) también — ambos
  // casos se traducen a un mensaje que dice qué hacer.
  async addMesas(rows) {
    const sb  = _requireSB()
    const now = new Date().toISOString()
    const build = withId => rows.map(r => ({
      ...(withId ? { id: `table-${r.numero}` } : {}),
      numero_mesa: r.numero, estado: 'libre', zona: r.zona || null, ultima_actualizacion: now,
    }))
    // El esquema base define mesas.id como TEXT sin valor por defecto ('table-1', 'table-2'…),
    // pero una base creada con la versión anterior del README lo tiene autogenerado. Se prueba
    // primero sin id y, si la base exige uno (not-null en "id"), se reintenta con 'table-N'.
    let { data, error } = await sb.from('mesas').insert(build(false)).select('numero_mesa')
    if (error && (error.code === '23502' || /null value in column "?id"?/i.test(error.message || ''))) {
      ;({ data, error } = await sb.from('mesas').insert(build(true)).select('numero_mesa'))
    }
    if (error) {
      if (/zona/i.test(error.message || '')) throw new Error('Falta correr migracion-mesas-meseros.sql en Supabase.')
      if (/duplicate|unique/i.test(error.message || '')) throw new Error('Alguien más agregó mesas al mismo tiempo. Recarga e inténtalo de nuevo.')
      throw error
    }
    if (!data || data.length !== rows.length) {
      throw new Error('No se pudieron agregar las mesas: falta correr migracion-mesas-meseros.sql o tu usuario no es admin.')
    }
    return data.map(r => r.numero_mesa)
  },
  // Solo mesas AGREGADAS (> 30) y libres — así lo impone también la política RLS.
  async deleteMesa(numero) {
    const sb = _requireSB()
    const { data, error } = await sb.from('mesas').delete().eq('numero_mesa', numero).select('numero_mesa')
    if (error) throw error
    if (!data || data.length === 0) {
      throw new Error('No se pudo quitar la mesa: debe estar libre y ser una mesa agregada (mayor a 30).')
    }
  },

  // ── Zonas y capacidad (migracion-zonas-mesas.sql) ────────────────────────────
  // Cada llamada es UNA transacción en la base, que valida rol, nombres, pedidos
  // abiertos y reservas. Devuelven lo que quedó guardado.
  async renameZone({ id, current, name }) {
    const { data, error } = await _requireSB().rpc('zona_renombrar', { p_zona: id, p_actual: current, p_nuevo: name })
    if (error) throw _mesasError(error)
    return data
  },
  async addTablesToZone({ zoneId, newZone, numbers }) {
    const { data, error } = await _requireSB().rpc('mesas_agregar', {
      p_zona: zoneId || null, p_zona_nueva: zoneId ? null : newZone, p_numeros: numbers,
    })
    if (error) throw _mesasError(error)
    return data
  },
  // → { ok } | { ok:false, motivo:'OCUPADAS', mesas } | { ok:false, motivo:'RESERVAS', reservas }
  async removeTables(numbers, reservasOk = []) {
    const { data, error } = await _requireSB().rpc('mesas_quitar', { p_numeros: numbers, p_reservas_ok: reservasOk })
    if (error) throw _mesasError(error)
    if (!data) throw new Error('No hubo respuesta del servidor. Revisa la lista de mesas antes de reintentar.')
    return data
  },

  // ── Perfiles de meseros (tabla `meseros`) ────────────────────────────────────
  // Devuelve filas crudas (snake_case) o null si la tabla no existe todavía.
  async getMeseros() {
    if (!supabase) return null
    try {
      const { data, error } = await supabase
        .from('meseros').select('*').order('sort_order').order('created_at')
      if (error || !data) return null
      return data
    } catch (e) {
      console.warn('[Meseros] tabla no disponible (¿falta migracion-mesas-meseros.sql?):', e?.message)
      return null
    }
  },
  async addMesero(row) {
    const sb = _requireSB()
    const { data, error } = await sb.from('meseros').insert(row).select('id')
    if (error) {
      if (/duplicate|unique/i.test(error.message || '')) throw new Error('Ya existe un mesero con ese nombre.')
      throw error
    }
    if (!data || data.length === 0) throw new Error('No se pudo crear el mesero: falta correr migracion-mesas-meseros.sql o tu usuario no es admin.')
  },
  async updateMesero(id, patch) {
    const sb = _requireSB()
    const { data, error } = await sb.from('meseros').update(patch).eq('id', id).select('id')
    if (error) {
      if (/duplicate|unique/i.test(error.message || '')) throw new Error('Ya existe un mesero con ese nombre.')
      throw error
    }
    if (!data || data.length === 0) throw new Error('No se guardó el cambio: tu usuario no es admin o el perfil no existe.')
  },
  // Cambiar el nombre de un mesero. mesero.html identifica las MESAS ABIERTAS por
  // nombre (mesas.mesero_nombre), así que mientras tenga una mesa abierta no se
  // permite: cambiarlo la dejaría "huérfana" (dejaría de ser suya). La comprobación
  // se hace contra la base — no contra lo que muestra la pantalla del admin.
  // Todo lo demás (ventas, pedidos, sesiones, PIN) se enlaza por id y no se ve afectado.
  // Los registros históricos conservan el nombre que tenían en su momento a propósito:
  // reescribir miles de pedidos archivados dispararía eventos Realtime hacia cocina.
  async renameMesero(id, oldName, newName) {
    const sb = _requireSB()
    const { data: open, error: openErr } = await sb
      .from('mesas').select('numero_mesa').eq('mesero_nombre', oldName).neq('estado', 'libre')
    if (openErr) throw openErr
    if (open && open.length) {
      const nums = open.map(m => m.numero_mesa).sort((a, b) => a - b).join(', ')
      throw new Error(`${oldName} tiene ${open.length === 1 ? 'la mesa' : 'las mesas'} ${nums} abierta${open.length === 1 ? '' : 's'}. Espera a que ${open.length === 1 ? 'la cierre' : 'las cierre'} para cambiarle el nombre.`)
    }
    // El avatar toma la inicial del nombre nuevo (el "K" de Carmen era solo un valor sembrado)
    await DB.updateMesero(id, { name: newName, initial: newName.charAt(0).toUpperCase() })
    // Red de seguridad para la ventana de milisegundos entre la comprobación y el cambio:
    // si justo se abrió una mesa con el nombre anterior, pasa al nuevo. Best-effort.
    try {
      await sb.from('mesas').update({ mesero_nombre: newName }).eq('mesero_nombre', oldName).neq('estado', 'libre')
    } catch { /* no crítico */ }
  },
  // PIN individual — set_mesero_pin() (migracion-seguridad-pines-sesiones.sql)
  // guarda solo el HASH; el PIN nunca queda en texto plano ni en esta tabla.
  async setMeseroPin(id, pin) {
    const sb = _requireSB()
    const { error } = await sb.rpc('set_mesero_pin', { p_waiter_id: id, p_pin: pin })
    if (error) throw error
  },
  // ── Impresión por red (migracion-mejoras-local.sql) ──
  async getImpresorasRed() {
    const sb = _requireSB()
    const { data, error } = await sb.from('impresoras_red').select('*').order('created_at')
    if (error) throw error
    return data || []
  },
  async saveImpresoraRed(row) {
    const sb = _requireSB()
    const payload = {
      nombre: row.nombre, ip: row.ip, puerto: row.puerto, ancho: row.ancho,
      categorias: row.categorias, principal: row.principal, activa: row.activa,
      updated_at: new Date().toISOString(),
    }
    // Solo una principal: se desmarca la anterior antes de marcar esta.
    if (row.principal) {
      const q = sb.from('impresoras_red').update({ principal: false }).eq('principal', true)
      const { error: e0 } = row.id ? await q.neq('id', row.id) : await q
      if (e0) throw e0
    }
    const { error } = row.id
      ? await sb.from('impresoras_red').update(payload).eq('id', row.id)
      : await sb.from('impresoras_red').insert(payload)
    if (error) throw error
  },
  async deleteImpresoraRed(id) {
    const sb = _requireSB()
    const { error } = await sb.from('impresoras_red').delete().eq('id', id)
    if (error) throw error
  },
  async getAgenteEstado() {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('get_agente_estado')
    if (error) throw error
    return data
  },
  async setAgenteToken(token) {
    const sb = _requireSB()
    const { error } = await sb.rpc('set_agente_token', { p_token: token })
    if (error) throw error
  },
  async getTrabajosImpresion(limit = 25) {
    const sb = _requireSB()
    const { data, error } = await sb.from('trabajos_impresion')
      .select('id, tipo, round_n, estado, intentos, error, created_at, impreso_at, impresora_id, order_id')
      .order('created_at', { ascending: false }).limit(limit)
    if (error) throw error
    return data || []
  },
  async reintentarTrabajoImpresion(id) {
    const sb = _requireSB()
    const { error } = await sb.rpc('reintentar_trabajo_impresion', { p_trabajo: id })
    if (error) throw error
  },
  // ¿Hay impresora de red activa + agente con señal (< 90 s)?
  // Reportes del admin (migracion-reportes.sql). Montos en CÉNTIMOS enteros.
  // Lanza con .code = 'NO_MIGRADO' si la función no existe todavía.
  async reporteVentas(desdeKey, hastaKey) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('reporte_ventas', { p_desde: desdeKey, p_hasta: hastaKey })
    if (error) {
      const msg = String(error.message || '')
      if (error.code === 'PGRST202' || /could not find the function/i.test(msg)) {
        const e = new Error('Falta ejecutar migracion-reportes.sql en Supabase'); e.code = 'NO_MIGRADO'; throw e
      }
      if (/NO_AUTORIZADO/.test(msg)) throw new Error('Solo el administrador puede ver los reportes')
      if (/RANGO_MUY_LARGO/.test(msg)) throw new Error('El rango máximo es de 92 días')
      if (/RANGO_INVALIDO/.test(msg)) throw new Error('Rango de fechas inválido')
      throw error
    }
    return data || null
  },

  // ── Facturación electrónica (migracion-facturacion-nubefact.sql + Edge
  //    Function emitir-comprobante). El token de Nubefact NUNCA pasa por aquí.
  async getFacturacionConfig() {
    if (!supabase) return null
    const { data, error } = await supabase.from('facturacion_config').select('*').eq('id', 1).maybeSingle()
    if (error) return null // sin migración o sin permiso → la UI lo trata como "no disponible"
    return data || null
  },
  async saveFacturacionConfig(patch, updatedBy) {
    const sb = _requireSB()
    const { data, error } = await sb.from('facturacion_config')
      .update({ ...patch, updated_at: new Date().toISOString(), updated_by: updatedBy || null }).eq('id', 1)
      .select('id')
    if (error) throw error
    // RLS sin permiso = 0 filas sin error: no se debe informar "guardado"
    if (!data || !data.length) throw new Error('Solo el administrador puede cambiar la facturación')
  },
  async getComprobantesPedido(orderId) {
    if (!supabase || !orderId) return []
    const { data, error } = await supabase.from('comprobantes')
      .select('id, tipo, serie, numero, estado, cliente_nombre, cliente_num_doc, total_c, enlace_pdf, sunat_descripcion, error, created_at')
      .eq('order_id', orderId).order('created_at', { ascending: false })
    if (error) return []
    return data || []
  },
  // accion: 'emitir' | 'consultar' | 'anular'. Nunca lanza: { ok, data } | { ok:false, error }
  async comprobanteAccion(body) {
    const sb = _requireSB()
    try {
      const { data, error } = await sb.functions.invoke('emitir-comprobante', { body })
      if (error) {
        let msg = error.message || 'Error'
        try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; else if (j?.estado) return { ok: true, data: j } } catch (_) { /* sin cuerpo */ }
        if (/Failed to send|FunctionsFetchError|404/i.test(msg)) msg = 'La función emitir-comprobante no está desplegada o no hay conexión'
        return { ok: false, error: msg }
      }
      return { ok: true, data }
    } catch (e) {
      return { ok: false, error: e?.message || 'Sin conexión' }
    }
  },

  async impresionRedActiva() {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('impresion_red_activa')
    if (error) throw error
    return data === true
  },
  // Encola la comanda/pre-cuenta de un pedido REAL guardado. El servidor arma
  // el ticket con los datos de la base (nunca con texto del cliente) y no
  // duplica una comanda ya encolada (índice único por pedido/ronda/impresora).
  async encolarImpresion(orderId, tipo, roundN = null) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('encolar_impresion', { p_order_id: orderId, p_tipo: tipo, p_round_n: roundN })
    if (error) throw error
    return Number(data) || 0
  },
  async estadoImpresion(orderId, tipo, roundN = null) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('estado_impresion', { p_order_id: orderId, p_tipo: tipo, p_round_n: roundN })
    if (error) throw error
    return data
  },
  // ── Acceso de cocina (migracion-acceso-cocina.sql) ──
  // Devuelve { usuario, es_inicial, updated_at, bloqueado } o lanza error.
  async getCocinaAcceso() {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('get_cocina_acceso')
    if (error) throw error
    return data
  },
  // Cambia usuario y clave de cocina. Cierra todas las pantallas de cocina abiertas.
  async setCocinaAcceso(usuario, clave) {
    const sb = _requireSB()
    const { data, error } = await sb.rpc('set_cocina_acceso', { p_usuario: usuario, p_clave: clave })
    if (error) throw error
    return data
  },
  // ¿este mesero ya tiene PIN propio? true/false, o null si la función no existe.
  async getMeseroPinConfigured(id) {
    if (!supabase) return null
    try {
      const { data, error } = await supabase.rpc('mesero_pin_configured', { p_waiter_id: id })
      if (error) return null
      return !!data
    } catch { return null }
  },
  subscribeMeseros(onChange) {
    if (!supabase) return _noop
    const channel = supabase
      .channel(`meseros-rt-${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meseros' }, () => onChange())
      .subscribe((status, err) => {
        if (status === 'CHANNEL_ERROR') console.error('[Realtime] meseros ERROR:', err)
      })
    return () => supabase.removeChannel(channel)
  },

  async liberarTodasMesas() {
    if (!supabase) return
    const now = new Date().toISOString()
    const { error } = await supabase
      .from('mesas')
      .update({ estado: 'libre', mesero_nombre: null, mesero_color: null, ultima_actualizacion: now })
      .neq('estado', 'libre')
    if (!error) return

    const { error: err2 } = await supabase
      .from('mesas')
      .update({ estado: 'libre', ultima_actualizacion: now })
      .neq('estado', 'libre')
    if (err2) console.warn('[liberarTodasMesas]', err2.message)
  },
}

// ── Demo data ─────────────────────────────────────────────────────────────────
// ADVERTENCIA DE SEGURIDAD: Las contraseñas de administrador NO deben estar en el
// código fuente en producción. Migra estas credenciales a variables de entorno
// (VITE_ADMIN_USER, VITE_ADMIN_PASS) o usa Supabase Auth con usuarios reales.
export const DEMO_USERS = [
  // Credencial principal del dueño (hardcoded — mover a .env en producción)
  { uid: 'owner-leo', username: 'leo', email: 'leo@antojitos.com', password: 'antojitos26', role: 'admin', name: 'Leonidas', avatar: '🔥', color: '#f5a623' },
  // Credencial admin de respaldo
  { uid: 'demo-admin', email: 'admin@antojitos.com', password: 'Admin2024!', role: 'admin', name: 'Miguel Admin', avatar: '👑', color: '#f5a623' },
  { uid: 'demo-waiter1', email: 'luis@antojitos.com',   password: 'Luis2024!',   role: 'waiter',  name: 'Luis',   avatar: '🧑', color: '#3b9eff' },
  { uid: 'demo-waiter2', email: 'maria@antojitos.com',  password: 'Maria2024!',  role: 'waiter',  name: 'María',  avatar: '👩', color: '#9b59b6' },
  { uid: 'demo-kitchen', email: 'cocina@antojitos.com', password: 'Cocina2024!', role: 'kitchen', name: 'Cocina', avatar: '👨‍🍳', color: '#ff6b35' },
  { uid: 'demo-cashier', email: 'caja@antojitos.com',   password: 'Caja2024!',   role: 'cashier', name: 'Cajero', avatar: '💼', color: '#2ecc71' },
]

export const DEMO_WAITERS = DEMO_USERS.filter(u => u.role === 'waiter')

/*
 * ── SQL para crear tablas en Supabase ─────────────────────────────────────────
 *
 * Ejecuta esto en el SQL Editor de tu proyecto Supabase:
 *
 * create table public.orders (
 *   id          uuid    default gen_random_uuid() primary key,
 *   table_number integer not null,
 *   zone        text,
 *   waiter_id   text,
 *   waiter_name text,
 *   waiter_avatar text,
 *   waiter_color  text,
 *   items       jsonb   not null default '[]',
 *   status      text    not null default 'pending',
 *   total       numeric(10,2) default 0,
 *   subtotal    numeric(10,2) default 0,
 *   payment_method text,
 *   paid_at     timestamptz,
 *   notes       text,
 *   created_at  timestamptz default now(),
 *   updated_at  timestamptz default now()
 * );
 *
 * create table public.tables (
 *   id          text    primary key,
 *   number      integer not null,
 *   capacity    integer default 4,
 *   status      text    default 'available',
 *   current_order_id uuid references orders(id),
 *   waiter_id   text,
 *   waiter_name text,
 *   opened_at   timestamptz,
 *   updated_at  timestamptz default now()
 * );
 *
 * create table public.inventory (
 *   id          text    primary key,
 *   menu_id     integer,
 *   name        text    not null,
 *   cat         text,
 *   available   boolean default true,
 *   stock       integer,
 *   alert_at    integer
 * );
 *
 * create table public.users (
 *   id          uuid    references auth.users(id) primary key,
 *   email       text    not null,
 *   name        text,
 *   role        text    not null default 'waiter',
 *   avatar      text,
 *   color       text
 * );
 *
 * -- Habilitar Realtime para pedidos
 * alter publication supabase_realtime add table public.orders;
 * alter publication supabase_realtime add table public.tables;
 *
 * -- ══════════════════════════════════════════════════════════════
 * -- ROW LEVEL SECURITY — Políticas basadas en rol (ejecutar en SQL Editor)
 * -- ══════════════════════════════════════════════════════════════
 *
 * -- 1. Habilitar RLS en todas las tablas
 * alter table public.orders         enable row level security;
 * alter table public.tables         enable row level security;
 * alter table public.inventory      enable row level security;
 * alter table public.users          enable row level security;
 * alter table public.mesas          enable row level security;
 * alter table public.ventas_meseros enable row level security;
 *
 * -- 2. Función helper: obtiene el rol del usuario autenticado
 * create or replace function public.get_user_role()
 * returns text language sql stable security definer as $$
 *   select role from public.users where id = auth.uid();
 * $$;
 *
 * -- 3. ORDERS — Admin ve todo; mesero solo inserta sus propias órdenes
 * create policy "admin_orders_all"
 *   on public.orders for all
 *   using (public.get_user_role() = 'admin');
 *
 * create policy "waiter_orders_insert"
 *   on public.orders for insert
 *   with check (
 *     public.get_user_role() = 'waiter'
 *     and waiter_id = auth.uid()::text
 *   );
 *
 * create policy "waiter_orders_select_own"
 *   on public.orders for select
 *   using (
 *     public.get_user_role() = 'waiter'
 *     and waiter_id = auth.uid()::text
 *   );
 *
 * -- 4. MESAS — Todos los autenticados pueden leer; solo admin o el mesero asignado puede actualizar
 * create policy "auth_mesas_select"
 *   on public.mesas for select
 *   using (auth.role() = 'authenticated');
 *
 * create policy "auth_mesas_update"
 *   on public.mesas for update
 *   using (auth.role() = 'authenticated');
 *
 * -- 5. VENTAS_MESEROS — Cada mesero solo ve y escribe sus propias ventas
 * create policy "waiter_ventas_insert"
 *   on public.ventas_meseros for insert
 *   with check (mesero_id = auth.uid()::text);
 *
 * create policy "waiter_ventas_select"
 *   on public.ventas_meseros for select
 *   using (
 *     mesero_id = auth.uid()::text
 *     or public.get_user_role() = 'admin'
 *   );
 *
 * -- 6. INVENTORY — Solo admin puede modificar; todos los autenticados pueden leer
 * create policy "auth_inventory_select"
 *   on public.inventory for select
 *   using (auth.role() = 'authenticated');
 *
 * create policy "admin_inventory_modify"
 *   on public.inventory for all
 *   using (public.get_user_role() = 'admin');
 *
 * -- 7. USERS — Cada usuario solo ve su propio perfil; admin ve todos
 * create policy "users_select_own"
 *   on public.users for select
 *   using (
 *     id = auth.uid()
 *     or public.get_user_role() = 'admin'
 *   );
 *
 * -- 8. Habilitar Realtime con las tablas necesarias
 * alter publication supabase_realtime add table public.orders;
 * alter publication supabase_realtime add table public.mesas;
 * alter publication supabase_realtime add table public.ventas_meseros;
 *
 * -- ══════════════════════════════════════════════════════════════
 * -- MIGRACIÓN — Precio/Imagen editables + Egresos (ejecutar en SQL Editor)
 * -- Requerido para: AdminDashboard → Stock (precio, imagen, disponibilidad)
 * -- y el nuevo módulo de Egresos. Sin esto, el admin verá los precios e
 * -- imágenes por defecto del menú y el panel de Egresos mostrará un aviso.
 * -- ══════════════════════════════════════════════════════════════
 *
 * -- 9. Ampliar inventory con precio e imagen editables desde el AdminDashboard
 * alter table public.inventory add column if not exists price   numeric(10,2);
 * alter table public.inventory add column if not exists img_url text;
 * alter publication supabase_realtime add table public.inventory;
 *
 * -- 10. Nueva tabla de Egresos / Gastos
 * create table if not exists public.egresos (
 *   id          uuid primary key default gen_random_uuid(),
 *   concepto    text not null,
 *   monto       numeric(10,2) not null,
 *   categoria   text not null default 'Otros',
 *   metodo_pago text,
 *   notas       text,
 *   created_by  text,
 *   fecha       timestamptz not null default now(),
 *   created_at  timestamptz not null default now()
 * );
 * alter table public.egresos enable row level security;
 *
 * create policy "admin_egresos_all"
 *   on public.egresos for all
 *   using (public.get_user_role() = 'admin');
 *
 * alter publication supabase_realtime add table public.egresos;
 *
 * -- ══════════════════════════════════════════════════════════════
 * -- MIGRACIÓN — Catálogo de platos editable (CRUD) desde AdminDashboard
 * -- Requerido para: crear platos/bebidas nuevos, editar/eliminar existentes.
 * -- Usa bloques DO...EXCEPTION para poder re-ejecutar el script sin errores
 * -- si ya se corrió antes (a diferencia de "create policy" simple).
 * -- ══════════════════════════════════════════════════════════════
 *
 * -- 11. "Eliminar" un plato del catálogo estático (no se puede borrar del
 * --     código fuente en tiempo real, así que se oculta de todos los menús)
 * alter table public.inventory add column if not exists hidden boolean not null default false;
 *
 * -- 12. Nueva tabla de platos/bebidas creados desde el AdminDashboard
 * --     (id uuid → nunca colisiona con los ids 1-17 del menú estático)
 * create table if not exists public.menu_items (
 *   id          uuid primary key default gen_random_uuid(),
 *   name        text not null,
 *   cat         text not null,
 *   price       numeric(10,2) not null check (price >= 0),
 *   img_url     text,
 *   description text,
 *   available   boolean not null default true,
 *   stock       integer,
 *   created_at  timestamptz not null default now(),
 *   updated_at  timestamptz not null default now()
 * );
 * alter table public.menu_items enable row level security;
 *
 * do $$ begin
 *   create policy "auth_menu_items_select"
 *     on public.menu_items for select
 *     using (auth.role() = 'authenticated');
 * exception when duplicate_object then null;
 * end $$;
 *
 * do $$ begin
 *   create policy "admin_menu_items_modify"
 *     on public.menu_items for all
 *     using (public.get_user_role() = 'admin');
 * exception when duplicate_object then null;
 * end $$;
 *
 * do $$ begin
 *   alter publication supabase_realtime add table public.menu_items;
 * exception when duplicate_object then null;
 * end $$;
 *
 * -- ══════════════════════════════════════════════════════════════
 * -- MIGRACIÓN — Estado global de Caja + archivado de Egresos por turno
 * -- Requerido para: bloquear "Enviar a Cocina" en POS/Externos/App Mesero
 * -- cuando la caja está cerrada, y reiniciar los egresos "activos" al
 * -- cerrar caja (quedan archivados en el historial, no se borran).
 * -- ══════════════════════════════════════════════════════════════
 *
 * -- 13. Egresos — columna de archivado por cierre de caja
 * alter table public.egresos add column if not exists archived boolean not null default false;
 *
 * -- 14. Estado global de caja — fila única (id=1), visible desde POS,
 * --     Externos y app mesero.html (en cualquier dispositivo)
 * create table if not exists public.caja_estado (
 *   id            int primary key default 1,
 *   is_open       boolean not null default false,
 *   opened_at     timestamptz,
 *   opened_by     text,
 *   fondo_inicial numeric(10,2),
 *   closed_at     timestamptz,
 *   updated_at    timestamptz not null default now(),
 *   constraint caja_estado_singleton check (id = 1)
 * );
 * insert into public.caja_estado (id, is_open) values (1, false)
 *   on conflict (id) do nothing;
 * alter table public.caja_estado enable row level security;
 *
 * do $$ begin
 *   create policy "auth_caja_estado_select"
 *     on public.caja_estado for select
 *     using (auth.role() = 'authenticated');
 * exception when duplicate_object then null;
 * end $$;
 *
 * do $$ begin
 *   create policy "admin_caja_estado_modify"
 *     on public.caja_estado for update
 *     using (public.get_user_role() = 'admin');
 * exception when duplicate_object then null;
 * end $$;
 *
 * do $$ begin
 *   alter publication supabase_realtime add table public.caja_estado;
 * exception when duplicate_object then null;
 * end $$;
 */
