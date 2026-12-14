import { test, expect } from '@playwright/test'
import { limaDateKey, limaDayRange, limaStartOfDay, addDaysToKey } from '../src/utils/dates.js'
import {
  buildDayReport, summarizeSales, toCents, isPedidoAbierto, isPedidoCobrado,
  isMissingRpcError, parseCierreError, mapCierreResumen,
} from '../src/utils/cashReport.js'

/* ══════════════════════════════════════════════════════════════════
   Pruebas unitarias (Node, sin navegador) — día de Lima y cálculos del
   reporte del día / cierre de turno. Montos verificados al céntimo.
   ══════════════════════════════════════════════════════════════════ */

test.describe('Día calendario de Lima (UTC−5)', () => {
  test('rango [00:00, 24:00) hora Perú en UTC', () => {
    expect(limaDayRange('2026-11-14')).toEqual({
      desde: '2026-11-14T05:00:00.000Z',
      hasta: '2026-11-15T05:00:00.000Z',
    })
    // Fin de año y bisiesto
    expect(limaDayRange('2026-12-31').hasta).toBe('2027-01-01T05:00:00.000Z')
    expect(limaDayRange('2028-02-29').desde).toBe('2028-02-29T05:00:00.000Z')
  })

  test('fechas inválidas → null', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '14/11/2026', '', null, undefined, '2026-1-1']) {
      expect(limaDayRange(bad)).toBeNull()
    }
  })

  test('23:30 hora Lima cae en ese día, no en el siguiente', () => {
    const t2330 = '2026-11-15T04:30:00.000Z' // = 14/11 23:30 en Lima
    expect(limaDateKey(t2330)).toBe('2026-11-14')
    const r = limaDayRange('2026-11-14')
    expect(t2330 >= r.desde && t2330 < r.hasta).toBe(true)
    const next = limaDayRange('2026-11-15')
    expect(t2330 >= next.desde && t2330 < next.hasta).toBe(false)
    // Bordes exactos
    expect(limaDateKey('2026-11-15T04:59:59.999Z')).toBe('2026-11-14')
    expect(limaDateKey('2026-11-15T05:00:00.000Z')).toBe('2026-11-15')
  })

  test('no depende de la zona horaria del navegador/proceso', () => {
    // Las funciones solo usan getTime()/toISOString (UTC): mismo resultado siempre.
    expect(limaStartOfDay(new Date('2026-11-14T12:00:00Z')).toISOString()).toBe('2026-11-14T05:00:00.000Z')
    expect(limaStartOfDay(new Date('2026-11-14T03:00:00Z')).toISOString()).toBe('2026-11-13T05:00:00.000Z')
    expect(addDaysToKey('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDaysToKey('2026-03-01', -1)).toBe('2026-02-28')
  })
})

test.describe('Reglas de pedido abierto / cobrado (= servidor)', () => {
  test('clasificación de estados', () => {
    for (const s of ['pending', 'preparing', 'in_progress', 'ready', 'served', '', null]) expect(isPedidoAbierto(s)).toBe(true)
    for (const s of ['Pagado - Efectivo', 'Pagado - Mixto', 'paid', 'archivado', 'anulado', 'Cancelado']) expect(isPedidoAbierto(s)).toBe(false)
    expect(isPedidoCobrado('Pagado - Yape')).toBe(true)
    expect(isPedidoCobrado('served')).toBe(false)
  })

  test('solo "función inexistente" habilita el cierre de respaldo', () => {
    expect(isMissingRpcError({ code: 'PGRST202', message: 'Could not find the function public.cerrar_turno_caja' }, 'cerrar_turno_caja')).toBe(true)
    expect(isMissingRpcError({ code: '42883', message: 'function public.cerrar_turno_caja(numeric) does not exist' }, 'cerrar_turno_caja')).toBe(true)
    // 42883 de OTRA función dentro de la RPC: no es "migración pendiente"
    expect(isMissingRpcError({ code: '42883', message: 'function public.get_user_role() does not exist' }, 'cerrar_turno_caja')).toBe(false)
    expect(isMissingRpcError({ code: 'P0001', message: 'TURNO_CON_PEDIDOS_ABIERTOS' }, 'cerrar_turno_caja')).toBe(false)
    expect(isMissingRpcError({ message: 'Failed to fetch' }, 'cerrar_turno_caja')).toBe(false)
    expect(isMissingRpcError(null)).toBe(false)
  })

  test('error TURNO_CON_PEDIDOS_ABIERTOS trae el detalle', () => {
    const info = parseCierreError({
      message: 'TURNO_CON_PEDIDOS_ABIERTOS', hint: '1',
      details: JSON.stringify([{ id: 'x', mesa: 4, mesero: 'Juan', total: 58, status: 'served' }]),
    })
    expect(info.code).toBe('ABIERTOS')
    expect(info.abiertos[0].mesa).toBe(4)
    expect(info.message).toContain('1 pedido sin cobrar')
  })

  test('mapCierreResumen toma los montos del servidor', () => {
    const r = mapCierreResumen({ id: 'c1', total_ventas: 123.45, pedidos_count: 3, por_metodo: { efectivo: 100.45, yape: 23 },
      efectivo_ventas: 100.45, digital_ventas: 23, total_egresos: 5, efectivo_esperado: 195.45, efectivo_contado: 190, diferencia: -5.45,
      envases_count: 2, envases_total: 2, egresos: [{ concepto: 'Gas', monto: 5, metodo_pago: null }] })
    expect(r.total).toBe(123.45)
    expect(r.diferencia).toBe(-5.45)
    expect(r.egresos[0]).toMatchObject({ concepto: 'Gas', monto: 5, metodoPago: null })
  })
})

test.describe('Reporte del día: 3 turnos + mixto + envases + egresos', () => {
  // Día 2026-11-14 (Lima). Turnos: 08:00–14:00, 14:00–19:00, 19:00–23:59.
  const C1 = 'c1', C2 = 'c2', C3 = 'c3'
  const raw = {
    cierres: [
      // (orden desordenado a propósito: el reporte los ordena por cierre)
      { id: C2, opened_at: '2026-11-14T19:00:00Z', closed_at: '2026-11-15T00:00:00Z', opened_by: 'Luis', closed_by: 'Luis',
        fondo_inicial: 50, pedidos_count: 2, total_ventas: 70.2, total_egresos: 0, efectivo_esperado: 70.1, efectivo_contado: 70.1, diferencia: 0,
        por_metodo: { efectivo: 20.1, tarjeta: 50.1 } },
      { id: C1, opened_at: '2026-11-14T13:00:00Z', closed_at: '2026-11-14T19:00:00Z', opened_by: 'Ana', closed_by: 'Ana Admin',
        fondo_inicial: 100, pedidos_count: 3, total_ventas: 112.85, total_egresos: 17.4, efectivo_esperado: 144.85,
        efectivo_contado: 140, diferencia: -4.85, por_metodo: { efectivo: 62.25, yape: 50.6 } },
      { id: C3, opened_at: '2026-11-15T00:00:00Z', closed_at: '2026-11-15T04:59:00Z', opened_by: 'Rosa', closed_by: 'Rosa',
        fondo_inicial: 0, pedidos_count: 1, total_ventas: 0.3, total_egresos: 0, efectivo_esperado: 0.3, efectivo_contado: 0.5, diferencia: 0.2,
        por_metodo: { efectivo: 0.3 } },
    ],
    pedidos: [
      // Turno 1: efectivo 52 (con 2 envases de 1.00), mixto 30.50 (10.25 ef + 20.25 yape), yape 30.35
      { id: 'p1', cierre_id: C1, total: 52, payment_method: 'efectivo', packaging_count: 2, packaging_total: 2, paid_at: '2026-11-14T14:00:00Z' },
      { id: 'p2', cierre_id: C1, total: 30.5, payment_method: 'mixto', payment_breakdown: [{ metodo: 'efectivo', monto: 10.25 }, { metodo: 'yape', monto: 20.25 }], paid_at: '2026-11-14T15:00:00Z' },
      { id: 'p3', cierre_id: C1, total: 30.35, payment_method: 'yape', paid_at: '2026-11-14T16:00:00Z' },
      // Turno 2: 0.1 + 0.2 en flotante = 0.30000000000000004 → al céntimo 0.30
      { id: 'p4', cierre_id: C2, total: 20.1, payment_method: 'efectivo', paid_at: '2026-11-14T20:00:00Z' },
      { id: 'p5', cierre_id: C2, total: 50.1, payment_method: 'tarjeta', packaging_count: 1, packaging_total: 1.5, paid_at: '2026-11-14T21:00:00Z' },
      // Turno 3
      { id: 'p6', cierre_id: C3, total: 0.3, payment_method: 'efectivo', paid_at: '2026-11-15T01:00:00Z' },
      // Sin cierre: cobrado 23:30 Lima (04:30 UTC del 15)
      { id: 'p7', cierre_id: null, total: 10.1, payment_method: 'plin', paid_at: '2026-11-15T04:30:00Z' },
      // Anulado colado por error: se ignora
      { id: 'p8', cierre_id: null, total: 999, status: 'anulado', paid_at: '2026-11-14T18:00:00Z' },
    ],
    egresos: [
      { monto: 15, metodo_pago: 'efectivo', archived: true },
      { monto: 2.4, metodo_pago: null, archived: true },
      { monto: 7, metodo_pago: 'yape', archived: true },
      { monto: 0.1, metodo_pago: 'efectivo', archived: false },
      { monto: 0.2, metodo_pago: null, archived: false },
    ],
    anulados: { count: 1, total: 8 },
  }

  test('totales por turno y consolidado al céntimo', () => {
    const rep = buildDayReport(raw)
    expect(rep.turnos.map(t => t.id)).toEqual([C1, C2, C3])
    expect(rep.turnos.map(t => t.n)).toEqual([1, 2, 3])

    const [t1, t2, t3] = rep.turnos
    expect(t1.ventas).toMatchObject({ count: 3, totalCents: 11285, efectivoCents: 6225, digitalCents: 5060, envasesCount: 2, envasesCents: 200 })
    expect(t1.ventas.porMetodo).toEqual({ efectivo: 6225, yape: 5060 })
    expect(t1).toMatchObject({ fondoCents: 10000, egresosCents: 1740, esperadoCents: 14485, contadoCents: 14000, diferenciaCents: -485 })
    expect(t2.ventas).toMatchObject({ count: 2, totalCents: 7020, envasesCount: 1, envasesCents: 150 })
    expect(t2.ventas.porMetodo).toEqual({ efectivo: 2010, tarjeta: 5010 })
    expect(t3.ventas.totalCents).toBe(30)
    expect(t3.diferenciaCents).toBe(20)

    expect(rep.sinCierre.ventas).toMatchObject({ count: 1, totalCents: 1010 })
    expect(rep.sinCierre.ventas.porMetodo).toEqual({ plin: 1010 })
    expect(rep.sinCierre.egresosEfectivoCents).toBe(30)

    const c = rep.consolidado
    expect(c.count).toBe(7)
    expect(c.totalCents).toBe(11285 + 7020 + 30 + 1010)        // 193.45
    expect(c.porMetodo).toEqual({ efectivo: 6225 + 2010 + 30, yape: 5060, tarjeta: 5010, plin: 1010 })
    expect(c.ticketCents).toBe(Math.round(19345 / 7))           // 27.64
    expect(c.envasesCount).toBe(3)
    expect(c.envasesCents).toBe(350)
    expect(c.egresosTotalCents).toBe(2470)                      // 15 + 2.40 + 7 + 0.10 + 0.20
    expect(c.egresosEfectivoCents).toBe(1770)                   // sin el de yape
    expect(c.netoCents).toBe(19345 - 2470)                      // 168.75
    expect(c.sumaDiferenciasCents).toBe(-485 + 0 + 20)          // -4.65
    expect(c.turnosConArqueo).toBe(3)
    expect(c.anuladosCount).toBe(1)
    expect(c.anuladosCents).toBe(800)
  })

  test('cierre sin pedidos cargados usa los montos guardados del cierre', () => {
    const rep = buildDayReport({ cierres: [raw.cierres[1]], pedidos: [], egresos: [] })
    expect(rep.turnos[0].ventas).toMatchObject({ count: 3, totalCents: 11285, efectivoCents: 6225 })
  })

  test('vacío y sin migración no rompen', () => {
    expect(buildDayReport(null).consolidado.totalCents).toBe(0)
    expect(buildDayReport({ pedidos: [{ id: 'a', total: '12.30', payment_method: '' }] }).consolidado.porMetodo).toEqual({ efectivo: 1230 })
    expect(summarizeSales([{ total: 0.1 }, { total: 0.2 }]).totalCents).toBe(30)
    expect(toCents('abc')).toBe(0)
  })
})
