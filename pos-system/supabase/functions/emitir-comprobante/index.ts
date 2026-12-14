// ══════════════════════════════════════════════════════════════════
// Edge Function: emitir-comprobante  (Supabase, Deno)
// Boletas y facturas electrónicas SUNAT vía Nubefact.
//
// Secretos (Supabase → Edge Functions → Secrets; NUNCA en el código):
//   NUBEFACT_RUTA   → la "RUTA" de tu cuenta Nubefact (https://api.nubefact.com/api/v1/…)
//   NUBEFACT_TOKEN  → el "TOKEN" de tu cuenta Nubefact
//   ALLOWED_ORIGINS → (opcional) dominios del panel separados por coma
//                     p. ej. https://tu-dominio.vercel.app
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo.
//
// Acciones (POST JSON):
//   { accion: 'emitir', order_id, tipo: 'boleta'|'factura', cliente: {tipo_doc,num_doc,nombre,direccion} }
//   { accion: 'consultar', comprobante_id }   → reintento seguro / actualizar estado SUNAT
//   { accion: 'anular', comprobante_id, motivo }  (solo admin)
//
// Seguridad: exige sesión de un usuario con rol admin o cashier (tabla users).
// Los montos los arma la base (fe_preparar_comprobante) desde el pedido; el
// cliente solo manda el id del pedido y los datos del comprador.
// ══════════════════════════════════════════════════════════════════
import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const RUTA         = (Deno.env.get('NUBEFACT_RUTA') ?? '').trim()
const TOKEN        = (Deno.env.get('NUBEFACT_TOKEN') ?? '').trim()
const ALLOWED      = (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map(s => s.trim()).filter(Boolean)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function cors(origin: string | null): Record<string, string> {
  const allow = ALLOWED.length === 0 ? '*' : (origin && ALLOWED.includes(origin) ? origin : ALLOWED[0])
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...cors(origin), 'Content-Type': 'application/json' },
  })
}

// Solo se acepta una RUTA de Nubefact (evita mandar el token a otro servidor
// si el secreto se configuró mal).
function rutaValida(r: string) {
  try {
    const u = new URL(r)
    return u.protocol === 'https:' && (u.hostname === 'nubefact.com' || u.hostname.endsWith('.nubefact.com'))
  } catch { return false }
}

type Nf = { ok: boolean; network: boolean; status: number; data: Record<string, unknown> | null }

async function nubefact(body: Record<string, unknown>): Promise<Nf> {
  try {
    const res = await fetch(RUTA, {
      method: 'POST',
      headers: { 'Authorization': `Token token="${TOKEN}"`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    })
    let data: Record<string, unknown> | null = null
    try { data = await res.json() } catch { data = null }
    return { ok: res.ok && !!data && !data.errors, network: res.status >= 500 || !data, status: res.status, data }
  } catch {
    return { ok: false, network: true, status: 0, data: null }
  }
}

// Estado a partir de la respuesta de Nubefact
function estadoDe(d: Record<string, unknown>): 'aceptado' | 'rechazado' | 'enviado' {
  if (d.aceptada_por_sunat === true) return 'aceptado'
  const code = String(d.sunat_responsecode ?? '')
  // Códigos SUNAT 2000–3999 = rechazo; 4000+ = observaciones (aceptado con obs.)
  if (/^[23]\d{3}$/.test(code)) return 'rechazado'
  if (/^4\d{3}$/.test(code)) return 'aceptado'
  return 'enviado'
}

const yaExiste = (d: Record<string, unknown> | null) =>
  !!d && (Number(d.codigo) === 23 || /ya existe/i.test(String(d.errors ?? '')))

const respuestaPublica = (row: Record<string, unknown>) => ({
  id: row.id, estado: row.estado, serie: row.serie, numero: row.numero,
  enlace_pdf: row.enlace_pdf ?? null, sunat_descripcion: row.sunat_descripcion ?? null, error: row.error ?? null,
})

Deno.serve(async (req) => {
  const origin = req.headers.get('Origin')
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) })
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405, origin)

  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: 'Función mal configurada' }, 500, origin)
  if (!RUTA || !TOKEN || !rutaValida(RUTA)) {
    return json({ error: 'Falta configurar NUBEFACT_RUTA / NUBEFACT_TOKEN en los secretos de la función' }, 500, origin)
  }

  // ── Quién llama ──
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!jwt) return json({ error: 'Sin sesión' }, 401, origin)
  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: u, error: uErr } = await admin.auth.getUser(jwt)
  if (uErr || !u?.user) return json({ error: 'Sesión inválida' }, 401, origin)
  const { data: perfil } = await admin.from('users').select('role, name').eq('id', u.user.id).maybeSingle()
  const rol = perfil?.role ?? ''
  if (!['admin', 'cashier'].includes(rol)) return json({ error: 'Solo caja o administración pueden emitir comprobantes' }, 403, origin)

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'JSON inválido' }, 400, origin) }
  const accion = String(body.accion ?? '')

  // ── EMITIR ──
  if (accion === 'emitir') {
    const orderId = String(body.order_id ?? '')
    const tipo = String(body.tipo ?? '')
    const c = (body.cliente && typeof body.cliente === 'object') ? body.cliente as Record<string, unknown> : {}
    if (!UUID_RE.test(orderId) || !['boleta', 'factura'].includes(tipo)) return json({ error: 'Datos inválidos' }, 400, origin)
    const cliente = {
      tipo_doc: String(c.tipo_doc ?? '').slice(0, 2),
      num_doc: String(c.num_doc ?? '').slice(0, 15),
      nombre: String(c.nombre ?? '').slice(0, 200),
      direccion: String(c.direccion ?? '').slice(0, 250),
    }
    const { data: prep, error: pErr } = await admin.rpc('fe_preparar_comprobante', {
      p_order_id: orderId, p_tipo: tipo, p_cliente: cliente, p_user: u.user.id, p_user_name: perfil?.name ?? '',
    })
    if (pErr) return json({ error: pErr.message, codigo: pErr.message }, 422, origin)
    const id = String(prep.id)
    return await enviar(admin, id, prep.payload, origin)
  }

  // ── CONSULTAR / REINTENTAR ──
  if (accion === 'consultar') {
    const id = String(body.comprobante_id ?? '')
    if (!UUID_RE.test(id)) return json({ error: 'Datos inválidos' }, 400, origin)
    const { data: row } = await admin.from('comprobantes').select('*').eq('id', id).maybeSingle()
    if (!row) return json({ error: 'No existe' }, 404, origin)
    if (['aceptado', 'rechazado', 'anulado', 'error'].includes(row.estado)) return json(respuestaPublica(row), 200, origin)
    const tipoNum = row.tipo === 'factura' ? 1 : 2
    const q = await nubefact({ operacion: 'consultar_comprobante', tipo_de_comprobante: tipoNum, serie: row.serie, numero: row.numero })
    if (q.ok && q.data) {
      await admin.rpc('fe_registrar_respuesta', { p_id: id, p_estado: estadoDe(q.data), p_respuesta: q.data, p_error: null })
    } else if (!q.network && row.estado === 'pendiente') {
      // Nubefact no lo tiene: nunca llegó → se reenvía con el MISMO número
      return await enviar(admin, id, row.payload, origin)
    }
    const { data: fin } = await admin.from('comprobantes').select('*').eq('id', id).maybeSingle()
    return json(respuestaPublica(fin ?? row), 200, origin)
  }

  // ── ANULAR (solo admin) ──
  if (accion === 'anular') {
    if (rol !== 'admin') return json({ error: 'Solo el administrador puede anular comprobantes' }, 403, origin)
    const id = String(body.comprobante_id ?? '')
    if (!UUID_RE.test(id)) return json({ error: 'Datos inválidos' }, 400, origin)
    const { data: pay, error: aErr } = await admin.rpc('fe_preparar_anulacion', { p_id: id, p_motivo: String(body.motivo ?? '').slice(0, 100) })
    if (aErr) return json({ error: aErr.message }, 422, origin)
    const r = await nubefact(pay as Record<string, unknown>)
    if (!r.ok) {
      const msg = r.network ? 'Sin respuesta de Nubefact. Intenta de nuevo.' : String(r.data?.errors ?? 'Nubefact rechazó la anulación')
      return json({ error: msg }, 502, origin)
    }
    await admin.rpc('fe_registrar_respuesta', { p_id: id, p_estado: 'anulado', p_respuesta: r.data, p_error: null })
    const { data: fin } = await admin.from('comprobantes').select('*').eq('id', id).maybeSingle()
    return json(respuestaPublica(fin ?? { id, estado: 'anulado' }), 200, origin)
  }

  return json({ error: 'Acción no válida' }, 400, origin)
})

// Envía el comprobante ya reservado y guarda el resultado.
// deno-lint-ignore no-explicit-any
async function enviar(admin: any, id: string, payload: Record<string, unknown>, origin: string | null) {
  const r = await nubefact(payload)
  let estado: string
  let resp: Record<string, unknown> | null = r.data
  let err: string | null = null

  if (r.ok && r.data) {
    estado = estadoDe(r.data)
  } else if (yaExiste(r.data)) {
    // Ya se había creado (reintento tras un corte): se consulta en vez de duplicar
    const q = await nubefact({
      operacion: 'consultar_comprobante', tipo_de_comprobante: payload.tipo_de_comprobante,
      serie: payload.serie, numero: payload.numero,
    })
    if (q.ok && q.data) { estado = estadoDe(q.data); resp = q.data } else { estado = 'pendiente'; err = 'Ya existe en Nubefact; pulsa Actualizar' }
  } else if (r.network) {
    estado = 'pendiente'          // no se sabe si llegó: NO se libera el número
    err = 'Sin respuesta de Nubefact. Pulsa "Reintentar" (no se duplicará).'
  } else {
    estado = 'error'              // Nubefact lo rechazó por datos: no se creó
    err = String(r.data?.errors ?? `Nubefact respondió ${r.status}`).slice(0, 500)
  }

  await admin.rpc('fe_registrar_respuesta', { p_id: id, p_estado: estado, p_respuesta: resp, p_error: err })
  const { data: fin } = await admin.from('comprobantes').select('*').eq('id', id).maybeSingle()
  return json(respuestaPublica(fin ?? { id, estado, error: err }), estado === 'error' ? 422 : 200, origin)
}
