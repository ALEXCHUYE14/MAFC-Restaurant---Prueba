import { test, expect } from '@playwright/test'
import {
  isMissingRpcError, openWaiterSession, openKitchenSession, currentDeviceSession, deviceAuthOptions,
} from '../src/services/deviceSession.js'

/* Pruebas unitarias — sesión de dispositivo de mesero/cocina con un cliente
   Supabase simulado. Serie: el módulo recuerda que la fase A ya existe, así
   que los casos "sin migración" van primero. */
test.describe.configure({ mode: 'serial' })

const MISSING = { code: 'PGRST202', message: 'Could not find the function public.x' }

function fakeSb({ session = null, rpc = {}, anon = { ok: true } } = {}) {
  const calls = { rpc: [], signIn: 0 }
  let sess = session
  return {
    calls,
    auth: {
      async getSession() { return { data: { session: sess } } },
      async signInAnonymously() {
        calls.signIn++
        if (anon.error) return { data: {}, error: anon.error }
        sess = { user: { id: 'anon-1' }, access_token: 'tok' }
        return { data: { session: sess }, error: null }
      },
    },
    async rpc(name, args) {
      calls.rpc.push(name)
      const h = rpc[name]
      if (!h) return { data: null, error: MISSING }
      return h(args)
    },
  }
}

test('isMissingRpcError reconoce función inexistente', () => {
  expect(isMissingRpcError(MISSING)).toBe(true)
  expect(isMissingRpcError({ code: '42883', message: 'function x does not exist' })).toBe(true)
  expect(isMissingRpcError({ code: '42501', message: 'permission denied' })).toBe(false)
  expect(isMissingRpcError(null)).toBe(false)
})

test('opciones de auth: sesión persistente con clave propia y sin navigator.locks', async () => {
  const o = deviceAuthOptions('k1')
  expect(o).toMatchObject({ persistSession: true, autoRefreshToken: true, storageKey: 'k1' })
  expect(await o.lock('x', 1, async () => 42)).toBe(42)
})

test('sin migración: modo anterior y el equipo NO pasa a authenticated', async () => {
  const sb = fakeSb()
  expect(await openWaiterSession(sb, 'w1', '1234')).toEqual({ status: 'legacy' })
  expect(sb.calls.signIn).toBe(0)
  expect(await currentDeviceSession(sb)).toEqual({ status: 'legacy' })
})

test('sin conexión al comprobar la migración: error, no modo anterior', async () => {
  const sb = fakeSb({ rpc: { mi_sesion_dispositivo: () => { throw new TypeError('Failed to fetch') } } })
  const r = await openWaiterSession(sb, 'w1', '1234')
  expect(r.status).toBe('error')
  expect(sb.calls.signIn).toBe(0)
})

test('anonymous sign-ins desactivado: modo anterior', async () => {
  const sb = fakeSb({
    rpc: { mi_sesion_dispositivo: () => ({ data: null, error: null }) },
    anon: { error: { message: 'Anonymous sign-ins are disabled' } },
  })
  expect(await openWaiterSession(sb, 'w1', '1234')).toEqual({ status: 'legacy' })
})

test('fase A: PIN correcto, incorrecto y bloqueado', async () => {
  const mk = result => fakeSb({ rpc: {
    mi_sesion_dispositivo: () => ({ data: null, error: null }),
    abrir_sesion_mesero: ({ p_pin }) => result(p_pin),
  } })
  const ok = mk(() => ({ data: true, error: null }))
  expect(await openWaiterSession(ok, 'w1', '1234')).toEqual({ status: 'ok' })
  expect(ok.calls.signIn).toBe(1)

  expect(await openWaiterSession(mk(() => ({ data: false, error: null })), 'w1', '0000')).toEqual({ status: 'bad' })
  const bl = await openWaiterSession(mk(() => ({ data: null, error: { message: 'PIN_BLOQUEADO' } })), 'w1', '0000')
  expect(bl.status).toBe('blocked')
})

test('fase A: cocina devuelve la versión de acceso', async () => {
  const sb = fakeSb({ rpc: {
    mi_sesion_dispositivo: () => ({ data: null, error: null }),
    abrir_sesion_cocina: () => ({ data: 3, error: null }),
  } })
  expect(await openKitchenSession(sb, 'cocina', 'x')).toEqual({ status: 'ok', version: 3 })
  const bad = fakeSb({ rpc: { mi_sesion_dispositivo: () => ({ data: null, error: null }), abrir_sesion_cocina: () => ({ data: null, error: null }) } })
  expect(await openKitchenSession(bad, 'cocina', 'mal')).toEqual({ status: 'bad' })
})

test('sesión vigente / vencida / sin red', async () => {
  const s = { user: { id: 'u' } }
  const vig = fakeSb({ session: s, rpc: { mi_sesion_dispositivo: () => ({ data: { rol: 'mesero', waiter_id: 'w1' }, error: null }) } })
  expect(await currentDeviceSession(vig)).toMatchObject({ status: 'ok', session: { rol: 'mesero' } })
  const venc = fakeSb({ session: s, rpc: { mi_sesion_dispositivo: () => ({ data: null, error: null }) } })
  expect(await currentDeviceSession(venc)).toEqual({ status: 'none' })
  const red = fakeSb({ session: s, rpc: { mi_sesion_dispositivo: () => ({ data: null, error: { message: 'Failed to fetch' } }) } })
  expect(await currentDeviceSession(red)).toEqual({ status: 'unknown' })
})
