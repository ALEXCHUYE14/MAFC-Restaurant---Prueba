import { test, expect } from '@playwright/test'
import { installSupabaseMock } from './helpers/supabaseMock.js'
import { zoneNameError, groupTablesByZone } from '../src/data/zones.js'

/* Ajustes → Mesas del Local (migracion-zonas-mesas.sql) — Supabase SIMULADO */

const caja = () => ({ openedAt: new Date(Date.now() - 3600e3).toISOString(), openedBy: 'Ana', fondoInicial: 100 })
const zonaDe = n => n <= 12 ? ['z1', 'Salón Principal'] : n <= 22 ? ['z2', 'Terraza'] : ['z3', 'Privados']
const mesas = (extra = {}) => Array.from({ length: 30 }, (_, i) => {
  const n = i + 1, [zona_id, zona] = zonaDe(n)
  return { id: `table-${n}`, numero_mesa: n, estado: 'libre', zona, zona_id, activa: true, ...(extra[n] || {}) }
})
const rpcs = calls => calls.filter(c => c.kind === 'rpc' && /^(zona_|mesas_)/.test(c.name))

async function abrir(page, opts) {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const mock = await installSupabaseMock(page, { caja: caja(), ...opts })
  await page.goto('/admin')
  await page.locator('nav.admin-sidebar button[title="Ajustes"]').click()
  await expect(page.getByRole('region', { name: 'Zona Terraza' })).toBeVisible({ timeout: 15_000 })
  return { ...mock, errors }
}

test.describe('Zonas: reglas de nombre y orden', () => {
  test('valida vacíos, duplicados, reservados, largo y caracteres', () => {
    expect(zoneNameError('  ')).toBeTruthy()
    expect(zoneNameError('SALON  principal', ['Salón Principal'])).toContain('Ya existe')
    expect(zoneNameError('delivery')).toContain('reservado')
    expect(zoneNameError('a'.repeat(31))).toContain('largo')
    expect(zoneNameError('<img src=x>')).toContain('caracteres')
    expect(zoneNameError('Patio & Jardín 2')).toBe('')
  })
  test('una zona renombrada conserva su lugar', () => {
    const t = [[1, 'Salón Principal'], [13, 'Zeta'], [23, 'Privados']].map(([number, zone]) => ({ number, zone }))
    expect(groupTablesByZone(t).map(z => z.name)).toEqual(['Salón Principal', 'Zeta', 'Privados'])
  })
})

test.describe('Ajustes → Mesas del Local', () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test('renombra una zona de fábrica enviando su ID', async ({ page }) => {
    const { calls, errors } = await abrir(page, {
      db: { mesas: mesas(), orders: [] },
      rpc: { zona_renombrar: (a, { db }) => {
        db.mesas.filter(m => m.zona_id === a.p_zona).forEach(m => { m.zona = a.p_nuevo })
        return { status: 200, body: a.p_nuevo }
      } },
    })
    const z = page.getByRole('region', { name: 'Zona Terraza' })
    await z.getByRole('button', { name: 'Editar' }).click()
    await z.getByLabel('Nombre de la zona').fill('privados')
    await z.getByRole('button', { name: 'Renombrar' }).click()
    await expect(page.getByText('Ya existe una zona llamada')).toBeVisible()
    expect(rpcs(calls)).toHaveLength(0)
    await z.getByLabel('Nombre de la zona').fill('  Jardín   Norte ')
    await z.getByRole('button', { name: 'Renombrar' }).dblclick()
    await expect(page.getByRole('region', { name: 'Zona Jardín Norte' })).toBeVisible()
    expect(rpcs(calls).map(c => c.args)).toEqual([{ p_zona: 'z2', p_actual: 'Terraza', p_nuevo: 'Jardín Norte' }])
    expect(errors).toEqual([])
  })

  test('reduce mesas originales; una ocupada no se puede marcar', async ({ page }) => {
    const { calls } = await abrir(page, {
      db: { mesas: mesas({ 22: { estado: 'ocupada', mesero_nombre: 'Juan' } }), orders: [] },
      rpc: { mesas_quitar: (a, { db }) => {
        db.mesas.filter(m => a.p_numeros.includes(m.numero_mesa)).forEach(m => { m.activa = false })
        return { ok: true }
      } },
    })
    const z = page.getByRole('region', { name: 'Zona Terraza' })
    await z.getByRole('button', { name: 'Editar' }).click()
    await expect(z.getByRole('button', { name: 'Mesa 22, ocupada' })).toBeDisabled()
    await z.getByRole('button', { name: 'Una mesa menos' }).click()
    await z.getByRole('button', { name: 'Una mesa menos' }).click()
    await z.getByRole('button', { name: 'Quitar 2 mesas' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancelar' }).click()
    expect(rpcs(calls)).toHaveLength(0)
    await z.getByRole('button', { name: 'Quitar 2 mesas' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Sí, quitar' }).click()
    await expect(page.getByText('28 mesas en 3 zonas')).toBeVisible()
    expect(rpcs(calls)[0].args.p_numeros).toEqual([20, 21])
    // al agregar se proponen primero los números que quedaron libres
    await page.locator('#cfg-mesas-cantidad').fill('3')
    await expect(page.getByText('Se crearán las mesas 20–21, 31')).toBeVisible()
  })

  test('con reservas pide una segunda confirmación y envía sus IDs', async ({ page }) => {
    const reservas = [{ id: 'r1', mesa: 30, cliente: '<b>Rosa</b>', fecha: new Date().toISOString() }]
    const { calls } = await abrir(page, {
      db: { mesas: mesas(), orders: [] },
      rpc: { mesas_quitar: (a, { db }) => {
        if (!a.p_reservas_ok.length) return { ok: false, motivo: 'RESERVAS', reservas }
        db.mesas.find(m => m.numero_mesa === 30).activa = false
        return { ok: true }
      } },
    })
    const z = page.getByRole('region', { name: 'Zona Privados' })
    await z.getByRole('button', { name: 'Editar' }).click()
    await z.getByRole('button', { name: 'Mesa 30' }).click()
    await z.getByRole('button', { name: 'Quitar 1 mesa' }).click()
    await page.getByRole('button', { name: 'Sí, quitar' }).click()
    await expect(page.getByText('<b>Rosa</b>')).toBeVisible()
    await page.getByRole('button', { name: 'Quitar de todos modos' }).click()
    await expect(page.getByText('1 reserva quedó sin mesa asignada')).toBeVisible()
    expect(rpcs(calls).map(c => c.args.p_reservas_ok)).toEqual([[], ['r1']])
  })

  test('pedido sin cerrar: el servidor lo impide y se explica', async ({ page }) => {
    await abrir(page, {
      db: { mesas: mesas(), orders: [] },
      rpc: { mesas_quitar: () => ({ ok: false, motivo: 'OCUPADAS', mesas: [13] }) },
    })
    const z = page.getByRole('region', { name: 'Zona Terraza' })
    await z.getByRole('button', { name: 'Editar' }).click()
    await z.getByRole('button', { name: 'Marcar todas' }).click()
    await z.getByRole('button', { name: 'Quitar 10 mesas' }).click()
    await page.getByRole('button', { name: 'Sí, quitar' }).click()
    await expect(page.getByText(/No se quitó ninguna mesa: la mesa 13/)).toBeVisible()
    await expect(page.getByText('30 mesas en 3 zonas')).toBeVisible()
  })

  test('sin la migración: avisa y no ofrece renombrar ni quitar las originales', async ({ page }) => {
    const viejas = mesas().map(m => { const v = { ...m }; delete v.zona_id; delete v.activa; return v })
    await abrir(page, { db: { mesas: viejas, orders: [] } })
    await expect(page.getByText(/falta correr/)).toBeVisible()
    const z = page.getByRole('region', { name: 'Zona Terraza' })
    await z.getByRole('button', { name: 'Editar' }).click()
    await expect(z.getByRole('button', { name: 'Renombrar' })).toHaveCount(0)
    await expect(z.getByRole('button', { name: 'Mesa 13' })).toBeDisabled()
  })

  test('móvil y modo oscuro: sin desborde horizontal', async ({ page }) => {
    await abrir(page, { db: { mesas: mesas({ 14: { estado: 'ocupada' } }), orders: [] } })
    await page.getByTitle('Cambiar a modo oscuro').click()
    const z = page.getByRole('region', { name: 'Zona Terraza' })
    await z.getByRole('button', { name: 'Editar' }).click()
    await z.getByRole('button', { name: 'Mesa 15' }).click()
    await page.setViewportSize({ width: 375, height: 800 })
    await z.scrollIntoViewIfNeeded()
    const box = await z.boundingBox()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(375)
    if (process.env.SHOTS) {
      await page.screenshot({ path: `${process.env.SHOTS}/movil.png` })
      await page.setViewportSize({ width: 1280, height: 900 })
      await z.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${process.env.SHOTS}/pc.png` })
    }
  })
})

/* La app del mesero lee la misma tabla: respeta nombres nuevos y mesas quitadas */
test('mesero: usa la zona renombrada y no muestra mesas quitadas, tampoco sin conexión', async ({ page }) => {
  await installSupabaseMock(page, {
    db: {
      mesas: mesas({ 13: { zona: 'Jardín' }, 30: { activa: false } }),
      meseros: [{ id: 'w1', name: 'Carlos', color: '#f5a623', active: true, sort_order: 1 }],
    },
  })
  await page.goto('/mesero.html')
  const leer = () => page.evaluate(() => ({
    layout: JSON.parse(localStorage.getItem('antojitos_mesas_layout_v1') || '[]'),
    quitadas: JSON.parse(localStorage.getItem('antojitos_mesas_quitadas_v1') || 'null'),
  }))
  await expect.poll(async () => (await leer()).quitadas, { timeout: 15_000 }).toEqual([30])
  const { layout } = await leer()
  expect(layout).toHaveLength(29)
  expect(layout.find(x => x.n === 13).zona).toBe('Jardín')
})
