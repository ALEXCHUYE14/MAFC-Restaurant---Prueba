import { test, expect } from '@playwright/test'
import { clampAlertaMin, urgencyLevel, prepTimesByDish, overdueToAlert, ALERTA_MIN_DEFAULT } from '../src/utils/kitchenTiming.js'

/* Pruebas unitarias — alerta de demora en cocina y tiempos por plato */

test.describe('Umbral de alerta de cocina', () => {
  test('clampAlertaMin: rango 5–120, basura → 20', () => {
    expect(clampAlertaMin(undefined)).toBe(ALERTA_MIN_DEFAULT)
    expect(clampAlertaMin('abc')).toBe(20)
    expect(clampAlertaMin(0)).toBe(20)
    expect(clampAlertaMin(-4)).toBe(20)
    expect(clampAlertaMin(2)).toBe(5)
    expect(clampAlertaMin(500)).toBe(120)
    expect(clampAlertaMin('15')).toBe(15)
    expect(clampAlertaMin(12.9)).toBe(12)
  })

  test('urgencyLevel: aviso a la mitad, crítico al umbral', () => {
    expect(urgencyLevel(0, 20)).toBe('normal')
    expect(urgencyLevel(9, 20)).toBe('normal')
    expect(urgencyLevel(10, 20)).toBe('warning')
    expect(urgencyLevel(19, 20)).toBe('warning')
    expect(urgencyLevel(20, 20)).toBe('critical')
    expect(urgencyLevel(8, 15)).toBe('warning') // ceil(7.5) = 8
    expect(urgencyLevel(NaN, 20)).toBe('normal')
    expect(urgencyLevel(-3, 20)).toBe('normal')
  })

  test('overdueToAlert: una vez al cruzar y luego cada 5 min', () => {
    const alerted = new Map()
    const items = [{ key: 'a', level: 'critical' }, { key: 'b', level: 'warning' }, { key: '', level: 'critical' }]
    const t0 = 1_000_000
    expect(overdueToAlert(items, alerted, t0)).toEqual(['a'])
    alerted.set('a', t0)
    expect(overdueToAlert(items, alerted, t0 + 60_000)).toEqual([])
    expect(overdueToAlert(items, alerted, t0 + 5 * 60_000)).toEqual(['a'])
  })
})

test.describe('Tiempo de preparación por plato', () => {
  const T = m => new Date(Date.UTC(2026, 11, 13, 17, 0) + m * 60000).toISOString()

  test('promedio ponderado por cantidad; ítem listo por separado gana', () => {
    const orders = [
      { status: 'pending', rounds: [
        { n: 1, status: 'listo', sentAt: T(0), readyAt: T(10), items: [{ name: 'Ceviche', qty: 2 }, { name: 'Chicha', qty: 1, readyAt: T(2) }] },
      ] },
      { status: 'Pagado - Efectivo', rounds: [
        { n: 1, status: 'listo', sentAt: T(0), readyAt: T(20), items: [{ name: 'ceviche', qty: 1 }] },
      ] },
    ]
    const r = prepTimesByDish(orders)
    const cev = r.find(x => x.name.toLowerCase() === 'ceviche')
    expect(cev.n).toBe(3)
    expect(cev.avgMin).toBeCloseTo((10 * 2 + 20) / 3, 1)
    expect(cev.maxMin).toBe(20)
    expect(r.find(x => x.name === 'Chicha').avgMin).toBe(2)
    expect(r[0].name.toLowerCase()).toBe('ceviche') // más lento primero
  })

  test('ignora rondas sin terminar, anulados, datos rotos y outliers', () => {
    const orders = [
      { status: 'anulado', rounds: [{ status: 'listo', sentAt: T(0), readyAt: T(5), items: [{ name: 'X', qty: 1 }] }] },
      { status: 'pending', rounds: [{ status: 'en_cocina', sentAt: T(0), readyAt: null, items: [{ name: 'Y', qty: 1 }] }] },
      { status: 'pending', rounds: [{ status: 'listo', sentAt: T(10), readyAt: T(5), items: [{ name: 'Z', qty: 1 }] }] },
      { status: 'pending', rounds: [{ status: 'listo', sentAt: T(0), readyAt: T(7 * 60), items: [{ name: 'W', qty: 1 }] }] },
      { status: 'pending', rounds: [{ status: 'listo', sentAt: 'basura', readyAt: T(5), items: [{ name: 'V' }] }] },
      { status: 'pending', rounds: null }, null, { rounds: [null, { items: 'x' }] },
    ]
    expect(prepTimesByDish(orders)).toEqual([])
    expect(prepTimesByDish(null)).toEqual([])
  })
})
