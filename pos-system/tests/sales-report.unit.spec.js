import { test, expect } from '@playwright/test'
import { normalizeSalesReport, centsToSoles, peakHour, hourLabel, salesReportSheets } from '../src/utils/salesReport.js'
import { xmlEsc, colName, safeSheetName, sheetXml, workbookFiles } from '../src/utils/xlsx.js'

/* Pruebas unitarias — reportes del admin (normalización y exportación Excel) */

const RAW = {
  desde: '2026-12-01', hasta: '2026-12-07',
  resumen: { pedidos: 3, ventas_c: 10001 },
  top_platos: [{ nombre: 'Ceviche', cantidad: 4, ventas_c: 8000 }, null, 'x'],
  horas: [{ hora: 20, pedidos: 2, ventas_c: 7000 }, { hora: 13, pedidos: 2, ventas_c: 3001 }, { hora: 99, pedidos: 9, ventas_c: 1 }],
  meseros: [{ mesero: 'Luis', pedidos: 2, ventas_c: 7000 }, { mesero: null, pedidos: 1, ventas_c: 3001 }],
  margen: [
    { nombre: 'Ceviche', cantidad: 4, ventas_c: 8000, con_costo: true, costo_unit_c: 750, costo_total_c: 3000, margen_c: 5000 },
    { nombre: 'Chicha', cantidad: 2, ventas_c: 1000, con_costo: false, costo_unit_c: null, margen_c: null },
  ],
}

test.describe('Reporte de ventas', () => {
  test('normaliza en céntimos y calcula ticket y margen %', () => {
    const r = normalizeSalesReport(RAW)
    expect(r.resumen).toEqual({ pedidos: 3, ventasC: 10001, ticketC: 3334 })
    expect(r.topPlatos).toHaveLength(1)
    expect(r.horas.map(h => h.hora)).toEqual([13, 20]) // ordenado; hora 99 descartada
    expect(r.meseros[1].mesero).toBe('Caja')
    expect(r.margen[0].margenPct).toBe(62.5)
    expect(r.margen[1]).toMatchObject({ conCosto: false, margenC: null, margenPct: null })
  })

  test('respuesta vacía o basura no rompe', () => {
    for (const raw of [null, undefined, 'x', 5, {}, { resumen: 'x', horas: 'y' }]) {
      const r = normalizeSalesReport(raw)
      expect(r.resumen.ticketC).toBe(0)
      expect(r.topPlatos).toEqual([])
    }
  })

  test('formato y hora pico', () => {
    expect(centsToSoles(10001)).toBe('100.01')
    expect(centsToSoles('abc')).toBe('0.00')
    const r = normalizeSalesReport(RAW)
    expect(peakHour(r.horas).hora).toBe(20) // empate en pedidos → más ventas
    expect(peakHour([])).toBeNull()
    expect(hourLabel(23)).toBe('23:00–00:00')
  })

  test('hojas de Excel con números reales y sin costo marcado', () => {
    const sheets = salesReportSheets(normalizeSalesReport(RAW))
    expect(sheets.map(s => s.name)).toEqual(['Resumen', 'Platos', 'Horas', 'Meseros', 'Margen'])
    expect(sheets[0].rows[3]).toEqual(['Ventas (S/)', 100.01])
    expect(sheets[4].rows[2][3]).toBe('sin receta/costo')
  })
})

test.describe('Exportador XLSX', () => {
  test('escapa XML y quita controles', () => {
    expect(xmlEsc('<a & "b">\x01')).toBe('&lt;a &amp; &quot;b&quot;&gt;')
  })

  test('nombres de columna y de hoja', () => {
    expect([0, 25, 26, 27, 701].map(colName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ'])
    const used = new Set()
    expect(safeSheetName('a/b:c', used)).toBe('a b c')
    expect(safeSheetName('A/B:C', used)).toBe('A B C (2)')
    expect(safeSheetName('', used)).toBe('Hoja')
    expect(safeSheetName('x'.repeat(40), used)).toHaveLength(31)
  })

  test('texto con fórmula queda como texto (inlineStr), números como número', () => {
    const x = sheetXml([['=HYPERLINK("http://mal")', 12.5, null]])
    expect(x).toContain('t="inlineStr"')
    expect(x).toContain('&quot;http://mal&quot;')
    expect(x).toContain('<c r="B1"><v>12.5</v></c>')
    expect(x).not.toContain('<f>')
  })

  test('paquete con todas las partes', () => {
    const f = workbookFiles([{ name: 'Uno', rows: [['a']] }, { name: 'Dos', rows: [] }])
    expect(Object.keys(f).sort()).toEqual([
      '[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels',
      'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml',
    ].sort())
    expect(f['xl/workbook.xml']).toContain('name="Dos"')
  })
})
