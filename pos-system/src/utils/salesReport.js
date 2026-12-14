/* Reporte de ventas del admin — normalización PURA de lo que devuelve
   reporte_ventas() (migracion-reportes.sql) y armado de filas para
   Excel/PDF. Todo en CÉNTIMOS enteros; el formato a soles es solo de
   presentación. Probado en tests/sales-report.unit.spec.js. */

const int = v => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? n : 0
}
const num = v => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const txt = (v, max = 80) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max)

export function centsToSoles(c) {
  return (int(c) / 100).toFixed(2)
}

// Respuesta del servidor → forma segura para la UI (tolera nulos y basura)
export function normalizeSalesReport(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const arr = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [])
  const resumen = r.resumen && typeof r.resumen === 'object' ? r.resumen : {}
  const pedidos = int(resumen.pedidos)
  const ventasC = int(resumen.ventas_c)
  return {
    desde: txt(r.desde, 10),
    hasta: txt(r.hasta, 10),
    resumen: { pedidos, ventasC, ticketC: pedidos > 0 ? Math.round(ventasC / pedidos) : 0 },
    topPlatos: arr(r.top_platos).map(x => ({ nombre: txt(x.nombre) || '?', cantidad: num(x.cantidad), ventasC: int(x.ventas_c) })),
    horas: arr(r.horas)
      .map(x => ({ hora: int(x.hora), pedidos: int(x.pedidos), ventasC: int(x.ventas_c) }))
      .filter(x => x.hora >= 0 && x.hora <= 23)
      .sort((a, b) => a.hora - b.hora),
    meseros: arr(r.meseros).map(x => ({ mesero: txt(x.mesero, 60) || 'Caja', pedidos: int(x.pedidos), ventasC: int(x.ventas_c) })),
    margen: arr(r.margen).map(x => {
      const conCosto = x.con_costo === true
      const ventasC = int(x.ventas_c)
      const margenC = conCosto ? int(x.margen_c) : null
      return {
        nombre: txt(x.nombre) || '?',
        cantidad: num(x.cantidad),
        ventasC,
        conCosto,
        costoUnitC: conCosto ? int(x.costo_unit_c) : null,
        costoTotalC: conCosto ? int(x.costo_total_c) : null,
        margenC,
        margenPct: conCosto && ventasC > 0 ? Math.round((margenC / ventasC) * 1000) / 10 : null,
      }
    }),
  }
}

// Hora pico = la de más pedidos (empate → más ventas)
export function peakHour(horas) {
  let best = null
  for (const h of Array.isArray(horas) ? horas : []) {
    if (!best || h.pedidos > best.pedidos || (h.pedidos === best.pedidos && h.ventasC > best.ventasC)) best = h
  }
  return best
}

export const hourLabel = h => `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00`

// Hojas para Excel: [{ name, rows: [[...]] }] — números como number, textos como string
export function salesReportSheets(rep) {
  const s = c => Number(centsToSoles(c))
  return [
    { name: 'Resumen', rows: [
      ['Desde', rep.desde], ['Hasta', rep.hasta],
      ['Pedidos cobrados', rep.resumen.pedidos],
      ['Ventas (S/)', s(rep.resumen.ventasC)],
      ['Ticket promedio (S/)', s(rep.resumen.ticketC)],
    ] },
    { name: 'Platos', rows: [['Plato', 'Cantidad', 'Ventas (S/)'], ...rep.topPlatos.map(p => [p.nombre, p.cantidad, s(p.ventasC)])] },
    { name: 'Horas', rows: [['Hora', 'Pedidos', 'Ventas (S/)'], ...rep.horas.map(h => [hourLabel(h.hora), h.pedidos, s(h.ventasC)])] },
    { name: 'Meseros', rows: [['Mesero', 'Pedidos', 'Ventas (S/)'], ...rep.meseros.map(m => [m.mesero, m.pedidos, s(m.ventasC)])] },
    { name: 'Margen', rows: [['Plato', 'Cantidad', 'Ventas (S/)', 'Costo unit. (S/)', 'Costo total (S/)', 'Margen (S/)', 'Margen %'],
      ...rep.margen.map(m => m.conCosto
        ? [m.nombre, m.cantidad, s(m.ventasC), s(m.costoUnitC), s(m.costoTotalC), s(m.margenC), m.margenPct]
        : [m.nombre, m.cantidad, s(m.ventasC), 'sin receta/costo', '', '', ''])] },
  ]
}
