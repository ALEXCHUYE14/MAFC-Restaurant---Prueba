import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import { installSupabaseMock } from './helpers/supabaseMock.js'
import { limaDateKey, limaDayRange, addDaysToKey } from '../src/utils/dates.js'

/* ══════════════════════════════════════════════════════════════════
   E2E del cierre de turno y del Reporte del día — Supabase SIMULADO
   (tests/helpers/supabaseMock.js). Nunca toca el proyecto real.
   ══════════════════════════════════════════════════════════════════ */

const H = 3600 * 1000
const iso = ms => new Date(ms).toISOString()
const NOW = Date.now()

function cajaSession() {
  return { openedAt: iso(NOW - 5 * H), openedBy: 'Ana', fondoInicial: 100 }
}

function paidOrders() {
  return [
    { id: '00000000-0000-4000-8000-000000000001', table_number: 1, zone: 'Salón', waiter_name: 'Juan',
      items: [{ name: 'Lomo', price: 25, qty: 2 }], status: 'Pagado - Efectivo', total: 52, payment_method: 'efectivo',
      packaging_count: 2, packaging_unit: 1, packaging_total: 2, paid_at: iso(NOW - 2 * H), created_at: iso(NOW - 3 * H) },
    { id: '00000000-0000-4000-8000-000000000002', table_number: 0, zone: 'Para Llevar', waiter_name: 'Ana',
      items: [{ name: 'Ceviche', price: 30.5, qty: 1 }], status: 'Pagado - Mixto', total: 30.5, payment_method: 'mixto',
      payment_breakdown: [{ metodo: 'efectivo', monto: 10.25 }, { metodo: 'yape', monto: 20.25 }],
      paid_at: iso(NOW - 1 * H), created_at: iso(NOW - 1.5 * H) },
  ]
}

function egresos() {
  return [{ id: 'e1', concepto: 'Gas', monto: 15, categoria: 'Servicios', metodo_pago: 'efectivo', fecha: iso(NOW - H), archived: false }]
}

// Respuesta del servidor con montos DISTINTOS a los del navegador, para
// comprobar que el modal y el PDF usan los del servidor.
function serverSnapshot() {
  return {
    id: 'c0ffee00-0000-4000-8000-000000000001', opened_at: iso(NOW - 5 * H), closed_at: iso(NOW), opened_by: 'Ana',
    closed_by: 'Ana Admin', fondo_inicial: 100, pedidos_count: 2, total_ventas: 777.77,
    por_metodo: { efectivo: 700, yape: 77.77 }, efectivo_ventas: 700, digital_ventas: 77.77, total_egresos: 15,
    efectivo_esperado: 785, efectivo_contado: 140, diferencia: -645, envases_count: 2, envases_total: 2,
    order_ids: paidOrders().map(o => o.id),
    pedidos: paidOrders(), egresos: [{ id: 'e1', concepto: 'Gas', categoria: 'Servicios', metodo_pago: 'efectivo', monto: 15 }],
  }
}

async function openCaja(page) {
  await page.goto('/admin')
  await page.locator('nav.admin-sidebar button[title="Caja"]').click()
  await expect(page.getByText(/Ventas del día/)).toBeVisible({ timeout: 15_000 })
}

async function openCierreModal(page) {
  await page.getByRole('button', { name: /Cerrar Caja/ }).click()
  await expect(page.getByRole('heading', { name: 'CERRAR CAJA' })).toBeVisible()
}

const writesTo = (calls, table) => calls.filter(c => c.kind === 'table' && c.table === table && ['PATCH', 'DELETE'].includes(c.method))
const rpcCalls = (calls, name) => calls.filter(c => c.kind === 'rpc' && c.name === name)

test.describe('Cierre de turno (Supabase simulado)', () => {
  test.use({ timezoneId: 'America/Lima', viewport: { width: 1280, height: 900 } })

  test('0 pedidos abiertos → se guarda el cierre; modal y PDF usan los montos del servidor', async ({ page }) => {
    const pageErrors = []
    page.on('pageerror', e => pageErrors.push(e.message))
    const { calls } = await installSupabaseMock(page, {
      caja: cajaSession(),
      db: { orders: paidOrders(), egresos: egresos(), mesas: [] },
      rpc: { cerrar_turno_caja: () => serverSnapshot() },
    })
    await openCaja(page)
    await openCierreModal(page)

    const confirmar = page.getByRole('button', { name: 'Confirmar Cierre' })
    await expect(confirmar).toBeDisabled()                       // falta el arqueo
    await page.getByPlaceholder('0.00').fill('140')
    await expect(confirmar).toBeEnabled()

    const [download] = await Promise.all([page.waitForEvent('download'), confirmar.click()])
    await expect(page.getByText('Caja cerrada exitosamente', { exact: false })).toBeVisible()
    await expect(page.getByText('S/ 777.77')).toBeVisible()      // total del SERVIDOR (local = 82.50)
    await expect(page.getByText('S/ 785.00')).toBeVisible()      // efectivo esperado del servidor
    await expect(page.getByText(/Arqueo guardado en el historial/)).toBeVisible()
    await expect(page.getByText(/Ejecuta migracion-cierres-turno\.sql/)).toHaveCount(0)

    const pdf = fs.readFileSync(await download.path(), 'latin1')
    expect(pdf.startsWith('%PDF')).toBe(true)
    expect(pdf).toContain('777.77')
    expect(pdf).toContain('Arqueo de Caja')
    expect(pdf).not.toContain('82.50')

    const [rpc] = rpcCalls(calls, 'cerrar_turno_caja')
    expect(rpc.args).toMatchObject({ p_fondo: 100, p_efectivo_contado: 140, p_opened_by: 'Ana' })
    expect(rpcCalls(calls, 'ejecutar_cierre_caja_total')).toHaveLength(0)
    expect(writesTo(calls, 'orders')).toHaveLength(0)            // ni archiveOrders()
    expect(writesTo(calls, 'mesas')).toHaveLength(0)             // ni liberarTodasMesas()
    const audit = calls.filter(c => c.table === 'audit_log' && c.method === 'POST').map(c => c.body?.action)
    expect(audit).toContain('cash_close')

    await page.getByRole('button', { name: /Finalizar turno/ }).click()
    await expect(page.getByText('APERTURA DE CAJA')).toBeVisible()
    expect(pageErrors).toEqual([])
  })

  test('mesa abierta (y pedido viejo) → lista visible y botón de cierre deshabilitado', async ({ page }) => {
    const { calls } = await installSupabaseMock(page, {
      caja: cajaSession(),
      db: {
        orders: [
          ...paidOrders(),
          { id: '00000000-0000-4000-8000-000000000004', table_number: 4, zone: 'Salón', waiter_name: 'Juan',
            items: [{ name: 'Chaufa', price: 58, qty: 1 }], status: 'served', total: 58, created_at: iso(NOW - H) },
          // de hace 2 días, nunca se cerró: igual debe aparecer (con su fecha)
          { id: '00000000-0000-4000-8000-000000000005', table_number: 0, zone: 'Para Llevar', waiter_name: 'Ana',
            items: [{ name: 'Jugo', price: 20, qty: 1 }], status: 'preparing', total: 20, created_at: iso(NOW - 48 * H) },
        ],
        mesas: [
          { id: 't4', numero_mesa: 4, estado: 'ocupada', mesero_nombre: 'Juan' },
          { id: 't9', numero_mesa: 9, estado: 'ocupada', mesero_nombre: 'Ana' },   // huérfana
        ],
        egresos: [],
      },
      rpc: { cerrar_turno_caja: () => serverSnapshot() },
    })
    await openCaja(page)
    await openCierreModal(page)

    const box = page.getByTestId('pendientes-cierre')
    await expect(box.getByText('2 pedidos sin cobrar')).toBeVisible()
    await expect(box.getByText(/Mesa 4 · Juan · S\/ 58\.00 · servido/)).toBeVisible()
    const viejo = limaDateKey(NOW - 48 * H).split('-')
    await expect(box.getByText(new RegExp(`Para Llevar · Ana · S/ 20\\.00 · en cocina · ${viejo[2]}/${viejo[1]}`))).toBeVisible()
    await expect(box.getByText(/sin pedido abierto: 9\./)).toBeVisible()

    await page.getByPlaceholder('0.00').fill('140')
    const bloqueado = page.getByRole('button', { name: /Hay pedidos sin cobrar/ })
    await expect(bloqueado).toBeDisabled()

    // "Resolver" abre la tarjeta para cobrarlo ahí mismo
    await box.getByRole('button', { name: /Mesa 4/ }).click()
    await expect(box.getByRole('combobox')).toBeVisible()        // selector "Cobrar…"

    // Aunque se fuerce el clic, no se llama a la RPC ni se archiva nada
    await bloqueado.click({ force: true }).catch(() => {})
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find(x => /Hay pedidos sin cobrar/.test(x.textContent))
      b?.removeAttribute('disabled'); b?.click()
    })
    await page.waitForTimeout(400)
    expect(rpcCalls(calls, 'cerrar_turno_caja')).toHaveLength(0)
    expect(writesTo(calls, 'orders')).toHaveLength(0)
    expect(writesTo(calls, 'mesas')).toHaveLength(0)
  })

  test('el servidor rechaza con TURNO_CON_PEDIDOS_ABIERTOS → no se archiva nada y la lista se refresca', async ({ page }) => {
    const { calls } = await installSupabaseMock(page, {
      caja: cajaSession(),
      db: { orders: paidOrders(), egresos: egresos(), mesas: [] },
      rpc: {
        // Un mesero envía un pedido justo durante el cierre
        cerrar_turno_caja: (_args, { db }) => {
          const nuevo = { id: '00000000-0000-4000-8000-000000000007', table_number: 7, zone: 'Salón', waiter_name: 'Rosa',
            items: [], status: 'pending', total: 33, created_at: new Date().toISOString() }
          db.orders.push(nuevo)
          return { status: 400, body: {
            code: 'P0001', message: 'TURNO_CON_PEDIDOS_ABIERTOS', hint: '1',
            details: JSON.stringify([{ id: nuevo.id, mesa: 7, zona: 'Salón', mesero: 'Rosa', total: 33, status: 'pending' }]),
          } }
        },
      },
    })
    await openCaja(page)
    await openCierreModal(page)
    await page.getByPlaceholder('0.00').fill('140')
    let downloads = 0
    page.on('download', () => { downloads++ })
    await page.getByRole('button', { name: 'Confirmar Cierre' }).click()

    await expect(page.getByRole('alert')).toContainText('1 pedido sin cobrar')
    await expect(page.getByRole('alert')).toContainText('No se archivó nada')
    await expect(page.getByTestId('pendientes-cierre').getByText(/Mesa 7 · Rosa · S\/ 33\.00 · pendiente/)).toBeVisible()
    await expect(page.getByRole('button', { name: /Hay pedidos sin cobrar/ })).toBeDisabled()

    expect(rpcCalls(calls, 'cerrar_turno_caja')).toHaveLength(1)
    expect(rpcCalls(calls, 'ejecutar_cierre_caja_total')).toHaveLength(0)
    expect(writesTo(calls, 'orders')).toHaveLength(0)            // archiveOrders() NO
    expect(writesTo(calls, 'mesas')).toHaveLength(0)             // liberarTodasMesas() NO
    expect(writesTo(calls, 'egresos')).toHaveLength(0)
    expect(writesTo(calls, 'caja_estado')).toHaveLength(0)       // la caja sigue abierta
    expect(downloads).toBe(0)
    expect(await page.evaluate(() => localStorage.getItem('antojitos_caja_session'))).not.toBeNull()
  })

  test('migración no ejecutada (RPC inexistente) → cierre como antes + aviso', async ({ page }) => {
    const { calls } = await installSupabaseMock(page, {
      caja: cajaSession(),
      db: { orders: paidOrders(), egresos: egresos(), mesas: [] },
      rpc: {
        cerrar_turno_caja: () => ({ status: 404, body: {
          code: 'PGRST202', hint: null, details: 'Searched for the function public.cerrar_turno_caja',
          message: 'Could not find the function public.cerrar_turno_caja(p_efectivo_contado, p_fondo, p_opened_at, p_opened_by) in the schema cache',
        } }),
        ejecutar_cierre_caja_total: () => null,
      },
    })
    await openCaja(page)
    await openCierreModal(page)
    await page.getByPlaceholder('0.00').fill('150')
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Confirmar Cierre' }).click()])

    await expect(page.getByText('Caja cerrada exitosamente', { exact: false })).toBeVisible()
    await expect(page.getByText('Ejecuta migracion-cierres-turno.sql para guardar el historial de cierres')).toBeVisible()
    await expect(page.getByText('S/ 82.50').first()).toBeVisible() // montos locales (también puede verse en el fondo)
    expect(rpcCalls(calls, 'ejecutar_cierre_caja_total')).toHaveLength(1)
    const pdf = fs.readFileSync(await download.path(), 'latin1')
    expect(pdf).toContain('82.50')
  })

  test('doble clic en "Confirmar Cierre" → un solo cierre', async ({ page }) => {
    const { calls } = await installSupabaseMock(page, {
      caja: cajaSession(),
      db: { orders: paidOrders(), egresos: egresos(), mesas: [] },
      rpc: { cerrar_turno_caja: async () => { await new Promise(r => setTimeout(r, 700)); return serverSnapshot() } },
    })
    await openCaja(page)
    await openCierreModal(page)
    await page.getByPlaceholder('0.00').fill('140')
    // Dos clics en la misma tarea (antes de que React vuelva a pintar): solo el ref los frena
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Confirmar Cierre')
      b.click(); b.click(); b.click()
    })
    // y un doble clic real mientras el primero sigue en curso
    await page.getByRole('button', { name: /Confirmar Cierre|Cerrando/ }).dblclick({ force: true, timeout: 1000 }).catch(() => {})
    await expect(page.getByText('Caja cerrada exitosamente', { exact: false })).toBeVisible()
    await page.waitForTimeout(500)
    expect(rpcCalls(calls, 'cerrar_turno_caja')).toHaveLength(1)
  })
})

test.describe('Reporte del día (Supabase simulado)', () => {
  // Navegador en Tokio a propósito: el día debe calcularse en hora de Lima igual.
  test.use({ timezoneId: 'Asia/Tokyo', viewport: { width: 1280, height: 900 } })

  const hoy = limaDateKey()
  const R = limaDayRange(hoy)
  const at = h => iso(Date.parse(R.desde) + h * H)      // h = hora Lima del día
  const C1 = 'aaaa0000-0000-4000-8000-000000000001'
  const C2 = 'aaaa0000-0000-4000-8000-000000000002'
  const C3 = 'aaaa0000-0000-4000-8000-000000000003'
  function rawReport() {
    return {
      cierres: [
        { id: C1, opened_at: at(8), closed_at: at(14), opened_by: 'Ana', closed_by: 'Ana Admin', fondo_inicial: 100,
          pedidos_count: 3, total_ventas: 112.85, por_metodo: { efectivo: 62.25, yape: 50.6 }, efectivo_ventas: 62.25,
          digital_ventas: 50.6, total_egresos: 17.4, efectivo_esperado: 144.85, efectivo_contado: 140, diferencia: -4.85 },
        { id: C2, opened_at: at(14), closed_at: at(19), opened_by: 'Luis', closed_by: 'Luis', fondo_inicial: 50,
          pedidos_count: 2, total_ventas: 70.2, por_metodo: { efectivo: 20.1, tarjeta: 50.1 }, efectivo_ventas: 20.1,
          digital_ventas: 50.1, total_egresos: 0, efectivo_esperado: 70.1, efectivo_contado: 70.1, diferencia: 0 },
        { id: C3, opened_at: at(19), closed_at: at(23), opened_by: 'Rosa', closed_by: 'Rosa', fondo_inicial: 0,
          pedidos_count: 1, total_ventas: 0.3, por_metodo: { efectivo: 0.3 }, efectivo_ventas: 0.3, digital_ventas: 0,
          total_egresos: 0, efectivo_esperado: 0.3, efectivo_contado: 0.5, diferencia: 0.2 },
      ],
      pedidos: [
        { id: 'p1', cierre_id: C1, total: 52, payment_method: 'efectivo', packaging_count: 2, packaging_total: 2, paid_at: at(9) },
        { id: 'p2', cierre_id: C1, total: 30.5, payment_method: 'mixto', payment_breakdown: [{ metodo: 'efectivo', monto: 10.25 }, { metodo: 'yape', monto: 20.25 }], paid_at: at(10) },
        { id: 'p3', cierre_id: C1, total: 30.35, payment_method: 'yape', paid_at: at(11) },
        { id: 'p4', cierre_id: C2, total: 20.1, payment_method: 'efectivo', paid_at: at(15) },
        { id: 'p5', cierre_id: C2, total: 50.1, payment_method: 'tarjeta', packaging_count: 1, packaging_total: 1.5, paid_at: at(16) },
        { id: 'p6', cierre_id: C3, total: 0.3, payment_method: 'efectivo', paid_at: at(20) },
        { id: 'p7', cierre_id: null, total: 10.1, payment_method: 'plin', paid_at: at(23.5) },   // 23:30 Lima
      ],
      egresos: [
        { id: 'e1', concepto: 'Gas', monto: 15, metodo_pago: 'efectivo', fecha: at(9), archived: true },
        { id: 'e2', concepto: 'Hielo', monto: 2.4, metodo_pago: null, fecha: at(10), archived: true },
        { id: 'e3', concepto: 'Proveedor', monto: 7, metodo_pago: 'yape', fecha: at(11), archived: true },
      ],
      anulados: { count: 1, total: 8 },
    }
  }

  async function openReport(page) {
    await page.goto('/admin')
    await page.locator('nav.admin-sidebar button[title="Reporte del día"]').click()
    await expect(page.getByRole('heading', { level: 1, name: 'REPORTE DEL DÍA' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByLabel('Fecha del reporte')).toBeVisible()
  }
  const val = (page, id) => page.getByTestId(id).locator('[data-value]')

  test('3 turnos + pago mixto + envases + egresos: totales al céntimo y PDF', async ({ page }) => {
    const pageErrors = []
    page.on('pageerror', e => pageErrors.push(e.message))
    const { calls } = await installSupabaseMock(page, { rpc: { reporte_caja_dia: () => rawReport() } })
    await openReport(page)
    await expect(page.getByTestId('turno-3')).toBeVisible()

    const [args] = rpcCalls(calls, 'reporte_caja_dia').map(c => c.args)
    expect(args).toEqual({ p_desde: R.desde, p_hasta: R.hasta })   // día de Lima, aunque el navegador esté en Tokio

    await expect(val(page, 'cons-total')).toHaveText('S/ 193.45')
    await expect(val(page, 'cons-count')).toHaveText('7')
    await expect(val(page, 'cons-egresos')).toHaveText('S/ 24.40')
    await expect(val(page, 'cons-neto')).toHaveText('S/ 169.05')
    await expect(val(page, 'cons-envases')).toHaveText('S/ 3.50')
    await expect(val(page, 'cons-dif')).toHaveText('S/ -4.65')
    await expect(page.getByTestId('cons-pm-efectivo')).toContainText('S/ 82.65')
    await expect(page.getByTestId('cons-pm-yape')).toContainText('S/ 50.60')
    await expect(page.getByTestId('cons-pm-plin')).toContainText('S/ 10.10')
    await expect(page.getByTestId('cons-pm-tarjeta')).toContainText('S/ 50.10')

    await expect(val(page, 't1-total')).toHaveText('S/ 112.85')
    await expect(page.getByTestId('t1-pm-efectivo')).toContainText('S/ 62.25')
    await expect(val(page, 't1-esperado')).toHaveText('S/ 144.85')
    await expect(val(page, 't1-dif')).toHaveText('S/ -4.85')
    await expect(page.getByTestId('turno-1')).toContainText('Abrió: Ana · Cerró: Ana Admin')
    await expect(val(page, 't2-total')).toHaveText('S/ 70.20')
    await expect(val(page, 't3-dif')).toHaveText('+S/ 0.20')
    await expect(val(page, 'sin-total')).toHaveText('S/ 10.10')    // el cobro de 23:30 cae HOY
    await expect(page.getByText(/Pedidos anulados \(informativo\): 1 · S\/ 8\.00/)).toBeVisible()

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Descargar PDF del día/ }).click()])
    expect(download.suggestedFilename()).toBe(`reporte-del-dia-${hoy}.pdf`)
    const pdf = fs.readFileSync(await download.path(), 'latin1')
    for (const s of ['193.45', '112.85', '70.20', '144.85', 'Turno 3', 'sin cierre registrado']) expect(pdf).toContain(s)
    expect(pageErrors).toEqual([])
  })

  test('sin la migración: ventas del día igual, con aviso; 23:30 Lima de ayer no cae hoy', async ({ page }) => {
    const ayer = addDaysToKey(hoy, -1)
    const RA = limaDayRange(ayer)
    const { calls } = await installSupabaseMock(page, {
      rpc: { reporte_caja_dia: () => ({ status: 404, body: { code: 'PGRST202', message: 'Could not find the function public.reporte_caja_dia(p_desde, p_hasta) in the schema cache' } }) },
      db: {
        orders: [
          { id: 'o1', status: 'archivado', total: 40, payment_method: 'efectivo', paid_at: at(10), created_at: at(9) },
          { id: 'o2', status: 'Pagado - Yape', total: 12.5, payment_method: 'yape', paid_at: at(12), created_at: at(11) },
          // ayer 23:30 Lima = hoy 04:30 UTC
          { id: 'o3', status: 'archivado', total: 99, payment_method: 'efectivo', paid_at: iso(Date.parse(RA.desde) + 23.5 * H), created_at: iso(Date.parse(RA.desde) + 23 * H) },
        ],
        egresos: [{ id: 'e1', concepto: 'Gas', monto: 5, metodo_pago: 'efectivo', fecha: at(10), archived: true }],
      },
    })
    await openReport(page)
    await expect(page.getByText(/Falta ejecutar/)).toBeVisible()
    await expect(val(page, 'cons-total')).toHaveText('S/ 52.50')
    await expect(val(page, 'cons-egresos')).toHaveText('S/ 5.00')
    expect(calls.some(c => c.table === 'orders' && decodeURIComponent(c.query).includes(`paid_at=gte.${R.desde}`)
      && decodeURIComponent(c.query).includes(`paid_at=lt.${R.hasta}`))).toBe(true)

    await page.getByRole('button', { name: 'Día anterior' }).click()
    await expect(page.getByLabel('Fecha del reporte')).toHaveValue(ayer)
    await expect(val(page, 'cons-total')).toHaveText('S/ 99.00')
  })

  test('móvil: sin scroll horizontal en el reporte ni en el modal de cierre', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 })
    await installSupabaseMock(page, {
      caja: cajaSession(),
      rpc: { reporte_caja_dia: () => rawReport() },
      db: { orders: [
        ...paidOrders(),
        { id: '00000000-0000-4000-8000-000000000004', table_number: 4, zone: 'Salón', waiter_name: 'Juan Carlos de la Cruz',
          items: [], status: 'served', total: 58, created_at: iso(NOW - H) },
      ], egresos: [], mesas: [] },
    })
    await page.goto('/admin')
    const nav = page.locator('nav.admin-bottomnav button[title="Reporte del día"]')
    await nav.click()
    await expect(page.getByTestId('turno-1')).toBeVisible({ timeout: 15_000 })
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(await overflow()).toBeLessThanOrEqual(0)

    await page.locator('nav.admin-bottomnav button[title="Caja"]').click()
    await expect(page.getByText(/Ventas del día/)).toBeVisible()
    await page.getByRole('button', { name: /Cerrar Caja/ }).click()
    await expect(page.getByTestId('pendientes-cierre')).toBeVisible()
    expect(await overflow()).toBeLessThanOrEqual(0)
  })
})
