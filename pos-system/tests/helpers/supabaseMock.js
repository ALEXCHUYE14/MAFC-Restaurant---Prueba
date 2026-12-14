/* ══════════════════════════════════════════════════════════════════
   Supabase SIMULADO para pruebas E2E (nunca toca el proyecto real)
   ══════════════════════════════════════════════════════════════════
   · Intercepta https://<proyecto>.supabase.co/{rest,auth,storage}/v1/**
     y responde con una mini-PostgREST en memoria (GET/POST/PATCH/DELETE
     con filtros eq/neq/gt/gte/lt/lte/in/is/like y order/limit).
   · RPC: /rest/v1/rpc/<nombre> → handlers que define cada prueba.
   · Realtime (websocket) queda anulado.
   · Deja una sesión de admin en localStorage antes de cargar la app.
   · `calls` registra cada petición para verificar qué se llamó y qué no.
   ══════════════════════════════════════════════════════════════════ */

// Mismo proyecto que la app (src/config/supabaseProject.js): al cambiar de cuenta las pruebas siguen interceptando las llamadas
import { SUPABASE_PROJECT_REF } from '../../src/config/supabaseProject.js'
export const PROJECT_REF = SUPABASE_PROJECT_REF
export const ADMIN_UID = '11111111-1111-4111-8111-111111111111'

const b64url = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')

function fakeSession() {
  const now = Math.floor(Date.now() / 1000)
  const payload = { sub: ADMIN_UID, role: 'authenticated', aud: 'authenticated', email: 'admin@test.pe', exp: now + 3600, iat: now }
  const user = { id: ADMIN_UID, aud: 'authenticated', role: 'authenticated', email: 'admin@test.pe', app_metadata: {}, user_metadata: { name: 'Ana Admin' } }
  return {
    access_token: `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.firma`,
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600,
    refresh_token: 'refresh-de-prueba', user,
  }
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T/
function cmp(a, b) {
  if (a == null || b == null) return NaN
  if (typeof a === 'string' && ISO_RE.test(a) && ISO_RE.test(b)) return Date.parse(a) - Date.parse(b)
  const na = Number(a), nb = Number(b)
  if (a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb) && typeof a !== 'boolean') return na - nb
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}
function parseList(v) {
  const inner = v.replace(/^\(/, '').replace(/\)$/, '')
  const out = []
  let cur = '', q = false
  for (const ch of inner) {
    if (ch === '"') { q = !q; continue }
    if (ch === ',' && !q) { out.push(cur); cur = ''; continue }
    cur += ch
  }
  out.push(cur)
  return out
}
function matchOne(row, col, expr) {
  let neg = false
  let e = expr
  if (e.startsWith('not.')) { neg = true; e = e.slice(4) }
  const dot = e.indexOf('.')
  const op = e.slice(0, dot), val = e.slice(dot + 1)
  const v = row[col]
  let r
  switch (op) {
    case 'eq':  r = String(v) === val; break
    case 'neq': r = v != null && String(v) !== val; break
    case 'gt':  r = cmp(v, val) > 0; break
    case 'gte': r = cmp(v, val) >= 0; break
    case 'lt':  r = cmp(v, val) < 0; break
    case 'lte': r = cmp(v, val) <= 0; break
    case 'in':  r = v != null && parseList(val).includes(String(v)); break
    case 'is':  r = val === 'null' ? v == null : String(v) === val; break
    case 'like': {
      const re = new RegExp('^' + val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
      r = v != null && re.test(String(v)); break
    }
    default: r = true
  }
  return neg ? !r : r
}
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns', 'or', 'and'])
function applyFilters(rows, params) {
  return rows.filter(row => {
    for (const key of new Set(params.keys())) {
      if (RESERVED.has(key)) continue
      for (const expr of params.getAll(key)) if (!matchOne(row, key, expr)) return false
    }
    return true
  })
}
function applyOrder(rows, params) {
  const o = params.get('order')
  if (!o) return rows
  const [col, dir] = o.split(',')[0].split('.')
  const sorted = rows.slice().sort((a, b) => {
    const c = cmp(a[col], b[col])
    return Number.isNaN(c) ? 0 : c
  })
  return dir === 'desc' ? sorted.reverse() : sorted
}

/**
 * @param page   Playwright page
 * @param opts.db     { orders: [], egresos: [], mesas: [], users: [], ... }
 * @param opts.rpc    { nombre: async (args, ctx) => ({ status, body }) | valor }
 * @param opts.caja   sesión de caja local (o null para la pantalla de apertura)
 */
export async function installSupabaseMock(page, { db = {}, rpc = {}, caja } = {}) {
  const calls = []
  const state = { db: { users: [{ id: ADMIN_UID, email: 'admin@test.pe', name: 'Ana Admin', role: 'admin', avatar: '👑' }], ...db } }

  const session = fakeSession()
  await page.addInitScript(([key, sess, cajaSession]) => {
    try {
      localStorage.setItem(key, JSON.stringify(sess))
      localStorage.setItem('antojitos_theme', 'light')
      if (cajaSession) localStorage.setItem('antojitos_caja_session', JSON.stringify(cajaSession))
    } catch { /* ignore */ }
  }, [`sb-${PROJECT_REF}-auth-token`, session, caja === undefined ? null : caja])

  await page.routeWebSocket(/realtime\/v1\/websocket/, () => { /* sin Realtime */ })

  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,PUT,OPTIONS,HEAD',
    'access-control-expose-headers': 'content-range',
  }
  const json = (route, status, body) => route.fulfill({
    status, headers: { ...cors, 'content-type': 'application/json' },
    body: body === undefined ? '' : JSON.stringify(body),
  })

  await page.route(new RegExp(`https://${PROJECT_REF}\\.supabase\\.co/`), async route => {
    const req = route.request()
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const url = new URL(req.url())
    const path = url.pathname

    if (path.startsWith('/auth/v1/')) {
      if (path.endsWith('/user')) return json(route, 200, session.user)
      return json(route, 200, {})
    }
    if (!path.startsWith('/rest/v1/')) return json(route, 200, [])

    let body = null
    try { body = req.postData() ? JSON.parse(req.postData()) : null } catch { body = null }
    const accept = req.headers()['accept'] || ''
    const wantsObject = accept.includes('vnd.pgrst.object')

    // ── RPC ──
    if (path.startsWith('/rest/v1/rpc/')) {
      const name = path.slice('/rest/v1/rpc/'.length)
      calls.push({ kind: 'rpc', name, args: body })
      const h = rpc[name]
      if (!h) return json(route, 200, null)
      const res = await h(body || {}, { db: state.db, calls })
      if (res && typeof res === 'object' && 'status' in res) return json(route, res.status, res.body)
      return json(route, 200, res ?? null)
    }

    // ── Tablas ──
    const table = path.slice('/rest/v1/'.length)
    const rows = state.db[table] || (state.db[table] = [])
    const params = url.searchParams
    calls.push({ kind: 'table', method, table, query: url.search, body })

    if (method === 'GET' || method === 'HEAD') {
      let out = applyOrder(applyFilters(rows, params), params)
      if (params.get('limit')) out = out.slice(0, Number(params.get('limit')))
      if (wantsObject) {
        if (out.length !== 1) return json(route, 406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' })
        return json(route, 200, out[0])
      }
      return json(route, 200, out)
    }
    if (method === 'POST') {
      const list = (Array.isArray(body) ? body : [body]).map(r => ({ id: r?.id || `mock-${Math.random().toString(16).slice(2)}`, ...r }))
      rows.push(...list)
      return json(route, 201, wantsObject ? list[0] : list)
    }
    if (method === 'PATCH') {
      const hit = applyFilters(rows, params)
      for (const r of hit) Object.assign(r, body || {})
      return json(route, 200, wantsObject ? hit[0] : hit)
    }
    if (method === 'DELETE') {
      const hit = new Set(applyFilters(rows, params))
      state.db[table] = rows.filter(r => !hit.has(r))
      return json(route, 200, [])
    }
    return json(route, 200, [])
  })

  return { calls, db: state.db }
}
