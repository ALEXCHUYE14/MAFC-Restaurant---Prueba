import { test, expect } from '@playwright/test'
import { installSupabaseMock } from './helpers/supabaseMock.js'

/* Modo solo tiquetera (migracion-modo-solo-tiquetera.sql): con el modo
   activo cocina.html muestra un aviso y NO monta el tablero (no pide
   pedidos); con el modo apagado — o sin la columna — todo sigue igual. */

async function abrirCocina(page, negocio) {
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  // Pantalla de cocina ya autenticada en este equipo (clave versión 1)
  await page.addInitScript(() => {
    try { localStorage.setItem('antojitos_kitchen_auth_v1', JSON.stringify({ ok: true, v: 1 })) } catch { /* ignore */ }
  })
  const mock = await installSupabaseMock(page, {
    db: { negocio_config: [negocio], orders: [] },
  })
  await page.goto('/cocina.html')
  return { ...mock, errors }
}

const pidioPedidos = calls => calls.some(c => c.kind === 'table' && c.table === 'orders')

test.describe('Modo solo tiquetera — cocina.html', () => {
  test('modo activo: muestra el aviso y no carga pedidos', async ({ page }) => {
    const { calls, errors } = await abrirCocina(page, { id: 1, nombre: 'Local Prueba', solo_tiquetera: true })
    await expect(page.getByRole('heading', { name: 'Modo solo tiquetera activo' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible()
    await page.waitForTimeout(1500)
    expect(pidioPedidos(calls), 'con el modo activo el tablero no debe pedir pedidos').toBe(false)
    expect(errors).toEqual([])
  })

  test('modo apagado: el tablero de cocina funciona como siempre', async ({ page }) => {
    const { calls, errors } = await abrirCocina(page, { id: 1, nombre: 'Local Prueba', solo_tiquetera: false })
    await expect.poll(() => pidioPedidos(calls), { timeout: 15_000 }).toBe(true)
    await expect(page.getByRole('heading', { name: 'Modo solo tiquetera activo' })).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('sin la migración (columna inexistente): tablero normal', async ({ page }) => {
    const { calls, errors } = await abrirCocina(page, { id: 1, nombre: 'Local Prueba' })
    await expect.poll(() => pidioPedidos(calls), { timeout: 15_000 }).toBe(true)
    await expect(page.getByRole('heading', { name: 'Modo solo tiquetera activo' })).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
