/* ══════════════════════════════════════════════════════════════════
   SESIÓN DE DISPOSITIVO — mesero.html y cocina.html
   (migracion-seguridad-fase-a-sesiones.sql)
   ──────────────────────────────────────────────────────────────────
   Cada teléfono/tablet obtiene una identidad propia con "anonymous
   sign-in" de Supabase Auth (sin correo ni contraseña). Al ingresar el PIN
   del mesero (o la clave de cocina) el SERVIDOR lo valida y ata ese equipo
   al mesero/cocina por unas horas. Las políticas de la base solo dejan
   operar a equipos con sesión vigente (modo estricto, fase B).

   Degradación segura (status 'legacy'): si el proyecto aún no tiene la
   migración o no se activó "Allow anonymous sign-ins", la app sigue con
   el método anterior (clave pública) — nunca deja a nadie afuera por una
   configuración pendiente.
   ══════════════════════════════════════════════════════════════════ */

// Opciones de auth para createClient() en mesero/cocina. La sesión se
// guarda en el equipo (sobrevive a recargas) con su propia clave. `lock`
// sin navigator.locks: evita el error "Lock ... was released because another
// request stole it" con la app abierta en varias pestañas (motivo por el que
// antes se desactivó la sesión por completo).
export function deviceAuthOptions(storageKey) {
  return {
    persistSession:     true,
    autoRefreshToken:   true,
    detectSessionInUrl: false,
    storageKey,
    lock: async (_name, _acquireTimeout, fn) => fn(),
  }
}

export function isMissingRpcError(error) {
  const msg = String((error && (error.message || error.details)) || '')
  return !!error && (error.code === 'PGRST202' || error.code === '42883' ||
    /could not find the function|function .* does not exist/i.test(msg))
}

function isNetworkError(error) {
  const msg = `${error?.name || ''} ${error?.message || ''}`
  return /AbortError|TimeoutError|Failed to fetch|NetworkError|Load failed|network|timed? ?out/i.test(msg)
}

// Anonymous sign-in deshabilitado en el proyecto (u otra configuración que
// impide crear la identidad): se trabaja en modo anterior.
function isAnonDisabled(error) {
  const msg = String(error?.message || '')
  return /anonymous sign-ins are disabled|signups not allowed|signup.*disabled/i.test(msg) ||
    error?.code === 'anonymous_provider_disabled' || error?.code === 'signup_disabled'
}

/* ¿El servidor ya tiene la fase A? Se pregunta ANTES de crear la identidad:
   si la app nueva se publica antes que la migración, el equipo NO debe pasar
   a "authenticated" (las guardas antiguas solo reconocen a la clave anon).
   → true | false | null (sin conexión). Se recuerda solo el "sí". */
let _phaseA = false
async function phaseAInstalled(sb) {
  if (_phaseA) return true
  try {
    const { error } = await sb.rpc('mi_sesion_dispositivo')
    if (!error) { _phaseA = true; return true }
    if (isMissingRpcError(error)) return false
    return isNetworkError(error) ? null : false
  } catch (e) {
    return isNetworkError(e) ? null : false
  }
}

/* Garantiza que el equipo tenga identidad (usuario anónimo de Supabase).
   → { ok:true } | { ok:false, legacy:true } | { ok:false, network:true, message } */
export async function ensureDeviceIdentity(sb) {
  try {
    const { data } = await sb.auth.getSession()
    if (data?.session?.user) return { ok: true }
    const ph = await phaseAInstalled(sb)
    if (ph === null) return { ok: false, network: true, message: 'Sin conexión' }
    if (!ph) return { ok: false, legacy: true }
    const { data: d2, error } = await sb.auth.signInAnonymously()
    if (!error && d2?.session) return { ok: true }
    if (error && isAnonDisabled(error)) return { ok: false, legacy: true }
    if (error && isNetworkError(error)) return { ok: false, network: true, message: 'Sin conexión' }
    console.warn('[Sesión] No se pudo crear la identidad del equipo:', error?.message)
    return { ok: false, legacy: true }
  } catch (e) {
    return isNetworkError(e) ? { ok: false, network: true, message: 'Sin conexión' } : { ok: false, legacy: true }
  }
}

/* Mesero: PIN → sesión del equipo.
   → { status:'ok' } | { status:'bad' } | { status:'blocked', message }
     | { status:'error', message } | { status:'legacy' } */
export async function openWaiterSession(sb, waiterId, pin) {
  const id = await ensureDeviceIdentity(sb)
  if (id.network) return { status: 'error', message: 'Sin conexión — no se pudo verificar el PIN. Intenta de nuevo.' }
  if (!id.ok) return { status: 'legacy' }
  try {
    const { data, error } = await sb.rpc('abrir_sesion_mesero', { p_waiter_id: String(waiterId), p_pin: String(pin ?? '') })
    if (!error) return data === true ? { status: 'ok' } : { status: 'bad' }
    if (isMissingRpcError(error)) return { status: 'legacy' }
    const m = String(error.message || '')
    if (/PIN_BLOQUEADO/.test(m)) return { status: 'blocked', message: 'Demasiados intentos fallidos. Espera 5 minutos o pide al administrador que restablezca tu PIN.' }
    if (isNetworkError(error)) return { status: 'error', message: 'Sin conexión — no se pudo verificar el PIN. Intenta de nuevo.' }
    return { status: 'error', message: 'No se pudo iniciar sesión: ' + m }
  } catch (e) {
    return { status: 'error', message: 'Sin conexión — no se pudo verificar el PIN. Intenta de nuevo.' }
  }
}

/* Cocina: usuario/clave → sesión del equipo.
   → { status:'ok', version } | { status:'bad' } | { status:'blocked' }
     | { status:'error', message } | { status:'legacy' } */
export async function openKitchenSession(sb, usuario, clave) {
  const id = await ensureDeviceIdentity(sb)
  if (id.network) return { status: 'error', message: 'Sin conexión. Intenta de nuevo.' }
  if (!id.ok) return { status: 'legacy' }
  try {
    const { data, error } = await sb.rpc('abrir_sesion_cocina', { p_usuario: usuario, p_clave: clave })
    if (!error) return Number.isInteger(data) ? { status: 'ok', version: data } : { status: 'bad' }
    if (isMissingRpcError(error)) return { status: 'legacy' }
    const m = String(error.message || '')
    if (/COCINA_BLOQUEADA/.test(m)) return { status: 'blocked' }
    if (isNetworkError(error)) return { status: 'error', message: 'Sin conexión. Intenta de nuevo.' }
    return { status: 'error', message: m }
  } catch (e) {
    return { status: 'error', message: 'Sin conexión. Intenta de nuevo.' }
  }
}

/* ¿Sesión vigente de este equipo?
   → { status:'ok', session:{ rol, waiter_id, expira_at } }
     | { status:'none' }    → hay identidad y migración, pero sin sesión: pedir PIN
     | { status:'legacy' }  → modo anterior (sin migración / sin anonymous sign-in)
     | { status:'unknown' } → sin conexión: no decidir nada */
export async function currentDeviceSession(sb) {
  try {
    const { data: s } = await sb.auth.getSession()
    if (!s?.session?.user) {
      // Equipo que venía del modo anterior: se intenta crear su identidad;
      // si se puede, hay que pedirle el PIN (status 'none').
      const id = await ensureDeviceIdentity(sb)
      if (id.network) return { status: 'unknown' }
      if (!id.ok) return { status: 'legacy' }
    }
    const { data, error } = await sb.rpc('mi_sesion_dispositivo')
    if (error) {
      if (isMissingRpcError(error)) return { status: 'legacy' }
      return { status: 'unknown' }
    }
    return data && data.rol ? { status: 'ok', session: data } : { status: 'none' }
  } catch (_) {
    return { status: 'unknown' }
  }
}

// Cierra la sesión del equipo en el servidor (best-effort; nunca lanza).
export async function closeDeviceSession(sb) {
  try {
    const { data } = await sb.auth.getSession()
    if (!data?.session?.user) return
    const { error } = await sb.rpc('cerrar_sesion_dispositivo')
    if (error && !isMissingRpcError(error)) console.warn('[Sesión] cerrar:', error.message)
  } catch (_) { /* sin conexión: la sesión vence sola */ }
}

// Token de acceso vigente (para el service worker del mesero) o null.
export async function currentAccessToken(sb) {
  try {
    const { data } = await sb.auth.getSession()
    return data?.session?.access_token || null
  } catch (_) { return null }
}
