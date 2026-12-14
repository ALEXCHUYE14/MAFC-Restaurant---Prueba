import jsPDF from 'jspdf'
import autoTable from 'jspdf-autotable'
import { formatPEN } from './currency'
import { formatFullDate, tsToDate, formatLimaTime, formatLimaDateKey, limaDateKey } from './dates'
import { fromCents, metodoLabel, metodosOrdenados } from './cashReport'
import { getBusiness } from '../services/businessConfig'

// jsPDF usa fuentes estándar (Latin-1): un emoji o carácter fuera de ese rango
// saldría como basura en el PDF. Los datos del negocio (editables en Ajustes) se limpian.
const pdfSafe = s => Array.from(String(s ?? '')).filter(ch => { const c = ch.codePointAt(0); return (c >= 32 && c <= 126) || (c >= 160 && c <= 255) }).join('')
const bizName = () => pdfSafe(getBusiness().nombre)
const bizAddr = () => pdfSafe(getBusiness().direccion)

// Carga el logo como DataURL para incrustar en el PDF
// Color único para encabezados de tarjetas, montos y línea divisoria del
// reporte del día: negro (presentación formal, sin verde/rojo/azul/ámbar).
const REPORT_BLACK = [0, 0, 0]

async function loadLogoDataUrl() {
  try {
    const resp = await fetch('/img/logo/logo.png')
    if (!resp.ok) return null
    const blob = await resp.blob()
    return await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload  = () => resolve(reader.result)
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

// options.cierre (opcional): resumen del cierre de turno ya CONFIRMADO por el
// servidor (cerrar_turno_caja). Si viene, los totales, el desglose por método y
// los envases salen de ahí (fuente de verdad) y se agrega la sección "Arqueo".
export async function generateDailySalesReport(sales, date = new Date(), expenses = [], options = {}) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  sales = Array.isArray(sales) ? sales : []
  const cierre = options && options.cierre ? options.cierre : null

  const totalRevenue = cierre ? (Number(cierre.total) || 0) : sales.reduce((s, o) => s + (o.total || 0), 0)
  // Envases descartables cobrados (ya incluidos en el total) — desglose
  const envasesCount = cierre?.envases ? (Number(cierre.envases.count) || 0) : sales.reduce((s, o) => s + (Math.floor(Number(o.packaging_count) || 0)), 0)
  const envasesTotal = cierre?.envases ? (Number(cierre.envases.total) || 0) : sales.reduce((s, o) => s + (Number(o.packaging_total) || 0), 0)
  // Un pedido 'mixto' (pago dividido — ver migracion-pago-mixto.sql) reparte su
  // monto entre los métodos reales de payment_breakdown en vez de sumarlo entero
  // a un bucket genérico "mixto" — el reporte sigue mostrando cuánto entró de
  // verdad en efectivo/yape/tarjeta/plin, que es lo que le importa al dueño.
  const byPayment = cierre?.byPayment ? { ...cierre.byPayment } : sales.reduce((acc, o) => {
    const breakdown = Array.isArray(o.payment_breakdown) ? o.payment_breakdown : null
    if (breakdown && breakdown.length) {
      for (const leg of breakdown) acc[leg.metodo] = (acc[leg.metodo] || 0) + (Number(leg.monto) || 0)
    } else {
      const pm = o.payment_method || o.paymentMethod || 'efectivo'
      acc[pm] = (acc[pm] || 0) + (o.total || 0)
    }
    return acc
  }, {})
  // Cuenta un pedido en cada método que realmente usó (uno solo, o varios si fue mixto).
  const countForMethod = pm => sales.filter(s => {
    const breakdown = Array.isArray(s.payment_breakdown) ? s.payment_breakdown : null
    if (breakdown && breakdown.length) return breakdown.some(leg => leg.metodo === pm)
    return (s.payment_method || s.paymentMethod || 'efectivo') === pm
  }).length
  // Egresos del día — protegido contra monto null/undefined/NaN
  const safeExpenses = Array.isArray(expenses) ? expenses : []
  const totalExpenses = safeExpenses.reduce((s, e) => s + (Number(e?.monto) || 0), 0)
  const netoDia       = totalRevenue - totalExpenses

  const pageW    = 210
  const margin   = 16
  const contentW = pageW - margin * 2

  // ── Encabezado blanco (limpio, sin franja de color) ────
  doc.setFillColor(255, 255, 255)
  doc.rect(0, 0, pageW, 40, 'F')

  // Logo corporativo (carga asíncrona — si falla, se omite sin crashear)
  const logoDataUrl = await loadLogoDataUrl()
  if (logoDataUrl) {
    doc.addImage(logoDataUrl, 'PNG', margin, 14, 22, 22)
  }

  // Nombre empresa (desplazado a la derecha del logo) — negro, look corporativo
  const textStartX = logoDataUrl ? margin + 26 : margin
  doc.setTextColor(0, 0, 0)
  doc.setFontSize(20)
  doc.setFont('helvetica', 'bold')
  doc.text(bizName().toUpperCase(), textStartX, 24)

  doc.setTextColor(100, 116, 139)
  doc.setFontSize(8)
  doc.setFont('helvetica', 'normal')
  doc.text('REPORTE DE VENTAS DIARIAS' + (bizAddr() ? '  ·  ' + bizAddr() : ''), textStartX, 31)

  doc.setTextColor(71, 85, 105)
  doc.setFontSize(7.5)
  doc.setFont('helvetica', 'bold')
  doc.text('FECHA', pageW - margin, 24, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(100, 116, 139)
  doc.text(formatFullDate(date), pageW - margin, 30, { align: 'right' })
  doc.text(`Generado: ${new Date().toLocaleString('es-PE')}`, pageW - margin, 36, { align: 'right' })

  // Línea divisoria (negra: presentación formal)
  doc.setDrawColor(...REPORT_BLACK)
  doc.setLineWidth(0.4)
  doc.line(margin, 47, pageW - margin, 47)

  // ── Tarjetas de resumen ────────────────────────────────
  const cardY = 52
  const cardH = 26
  const gap   = 5
  const cardW = (contentW - gap * 2) / 3

  const metrics = [
    // Presentación formal: franja de encabezado y monto en NEGRO (sin colores)
    { label: 'TOTAL RECAUDADO', value: formatPEN(totalRevenue),                                   accent: REPORT_BLACK },
    { label: 'N° PEDIDOS',      value: String(sales.length),                                      accent: REPORT_BLACK },
    { label: 'PROMEDIO/PEDIDO', value: formatPEN(sales.length ? totalRevenue / sales.length : 0), accent: REPORT_BLACK },
  ]

  metrics.forEach((m, i) => {
    const x = margin + i * (cardW + gap)
    doc.setFillColor(248, 250, 252)
    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.3)
    doc.roundedRect(x, cardY, cardW, cardH, 2, 2, 'FD')
    doc.setFillColor(...m.accent)
    doc.rect(x, cardY, cardW, 2.5, 'F')
    doc.setTextColor(100, 116, 139)
    doc.setFontSize(6.5)
    doc.setFont('helvetica', 'bold')
    doc.text(m.label, x + cardW / 2, cardY + 10, { align: 'center' })
    doc.setTextColor(...m.accent)
    doc.setFontSize(12)
    doc.setFont('helvetica', 'bold')
    doc.text(m.value, x + cardW / 2, cardY + 21, { align: 'center' })
    if (i === 0 && envasesCount > 0) {
      doc.setTextColor(100, 116, 139)
      doc.setFontSize(5.5)
      doc.setFont('helvetica', 'normal')
      doc.text(`Incluye envases: ${formatPEN(envasesTotal)} (${envasesCount} und.)`, x + cardW / 2, cardY + 24.6, { align: 'center' })
    }
  })

  // ── Segunda fila: Egresos y Neto del día ────────────────
  const card2Y = cardY + cardH + 6
  const card2H = 24
  const card2W = (contentW - gap) / 2

  const metrics2 = [
    { label: 'TOTAL EGRESOS',  value: formatPEN(totalExpenses), accent: REPORT_BLACK },
    { label: 'NETO DEL DÍA',   value: formatPEN(netoDia),       accent: REPORT_BLACK },
  ]

  metrics2.forEach((m, i) => {
    const x = margin + i * (card2W + gap)
    doc.setFillColor(248, 250, 252)
    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.3)
    doc.roundedRect(x, card2Y, card2W, card2H, 2, 2, 'FD')
    doc.setFillColor(...m.accent)
    doc.rect(x, card2Y, card2W, 2.5, 'F')
    doc.setTextColor(100, 116, 139)
    doc.setFontSize(6.5)
    doc.setFont('helvetica', 'bold')
    doc.text(m.label, x + card2W / 2, card2Y + 9, { align: 'center' })
    doc.setTextColor(...m.accent)
    doc.setFontSize(12)
    doc.setFont('helvetica', 'bold')
    doc.text(m.value, x + card2W / 2, card2Y + 19, { align: 'center' })
  })

  // ── Sección: Métodos de pago ───────────────────────────
  const pmY = card2Y + card2H + 10
  doc.setTextColor(30, 41, 59)
  doc.setFontSize(10)
  doc.setFont('helvetica', 'bold')
  doc.text('Métodos de Pago', margin, pmY)
  doc.setDrawColor(226, 232, 240)
  doc.setLineWidth(0.3)
  doc.line(margin, pmY + 2, pageW - margin, pmY + 2)

  autoTable(doc, {
    startY: pmY + 5,
    margin: { left: margin, right: margin },
    head: [['Método de Pago', 'N° Transacciones', 'Monto Total']],
    body: Object.entries(byPayment).length
      ? Object.entries(byPayment).map(([pm, total]) => [
          pm.charAt(0).toUpperCase() + pm.slice(1),
          String(countForMethod(pm)),
          formatPEN(total),
        ])
      : [['Sin ventas', '0', formatPEN(0)]],
    styles: {
      font: 'helvetica', fontSize: 9,
      cellPadding: { top: 5, right: 8, bottom: 5, left: 8 },
      textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2,
    },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    bodyStyles: { fillColor: [255, 255, 255] },
    columnStyles: {
      0: { fontStyle: 'bold' },
      1: { halign: 'center' },
      2: { halign: 'right', fontStyle: 'bold', textColor: REPORT_BLACK },
    },
  })

  // ── Sección: Arqueo de caja (solo si hay cierre confirmado) ─
  if (cierre) {
    const arqY = doc.lastAutoTable.finalY + 10
    doc.setTextColor(30, 41, 59)
    doc.setFontSize(10)
    doc.setFont('helvetica', 'bold')
    doc.text('Arqueo de Caja', margin, arqY)
    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.3)
    doc.line(margin, arqY + 2, pageW - margin, arqY + 2)
    const dif = cierre.diferencia == null ? null : Number(cierre.diferencia)
    const turnoTxt = pdfSafe(
      `Abierto ${cierre.openedAt ? formatLimaTime(cierre.openedAt) : '--:--'}${cierre.openedBy ? ' por ' + cierre.openedBy : ''}` +
      ` · Cerrado ${formatLimaTime(cierre.closedAt || new Date())}${cierre.closedBy ? ' por ' + cierre.closedBy : ''}`)
    autoTable(doc, {
      startY: arqY + 5,
      margin: { left: margin, right: margin },
      head: [['Concepto', 'Monto']],
      body: [
        ['Turno', turnoTxt],
        ...(cierre.id ? [['N° de cierre', pdfSafe(String(cierre.id).slice(0, 8).toUpperCase())]] : []),
        ['Fondo inicial', formatPEN(cierre.fondoInicial)],
        ['Ventas en efectivo', formatPEN(cierre.efectivoVentas)],
        ['Ventas digitales (Yape/Plin/Tarjeta)', formatPEN(cierre.digitalVentas)],
        ['Egresos pagados en efectivo', '- ' + formatPEN(cierre.totalEgresos)],
        ['Efectivo esperado', formatPEN(cierre.efectivoEsperado)],
        ['Efectivo contado', cierre.efectivoReal == null ? '-' : formatPEN(cierre.efectivoReal)],
        ['Diferencia', dif == null ? '-' : `${dif > 0 ? '+' : ''}${formatPEN(dif)} ${dif === 0 ? '(cuadra)' : dif > 0 ? '(sobrante)' : '(faltante)'}`],
      ],
      styles: {
        font: 'helvetica', fontSize: 9,
        cellPadding: { top: 4, right: 8, bottom: 4, left: 8 },
        textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2,
      },
      headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      bodyStyles: { fillColor: [255, 255, 255] },
      columnStyles: {
        0: { fontStyle: 'bold' },
        1: { halign: 'right', fontStyle: 'bold', textColor: REPORT_BLACK },
      },
    })
  }

  // ── Sección: Egresos del día ────────────────────────────
  const expY = doc.lastAutoTable.finalY + 10
  doc.setTextColor(30, 41, 59)
  doc.setFontSize(10)
  doc.setFont('helvetica', 'bold')
  doc.text(`Egresos del Día (${safeExpenses.length})`, margin, expY)
  doc.setDrawColor(226, 232, 240)
  doc.setLineWidth(0.3)
  doc.line(margin, expY + 2, pageW - margin, expY + 2)

  autoTable(doc, {
    startY: expY + 5,
    margin: { left: margin, right: margin },
    head: [['Concepto', 'Categoría', 'Método', 'Monto']],
    body: safeExpenses.length
      ? safeExpenses.map(e => [
          e?.concepto || '—',
          e?.categoria || 'Otros',
          e?.metodoPago ? e.metodoPago.charAt(0).toUpperCase() + e.metodoPago.slice(1) : '—',
          formatPEN(e?.monto),
        ])
      : [['Sin egresos registrados', '—', '—', formatPEN(0)]],
    styles: {
      font: 'helvetica', fontSize: 9,
      cellPadding: { top: 5, right: 8, bottom: 5, left: 8 },
      textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2,
    },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    bodyStyles: { fillColor: [255, 255, 255] },
    columnStyles: {
      0: { fontStyle: 'bold' },
      3: { halign: 'right', fontStyle: 'bold', textColor: REPORT_BLACK },
    },
  })

  // ── Sección: Detalle de pedidos ────────────────────────
  const ordersY = doc.lastAutoTable.finalY + 10
  doc.setTextColor(30, 41, 59)
  doc.setFontSize(10)
  doc.setFont('helvetica', 'bold')
  doc.text(`Detalle de Pedidos (${sales.length})`, margin, ordersY)
  doc.setDrawColor(226, 232, 240)
  doc.setLineWidth(0.3)
  doc.line(margin, ordersY + 2, pageW - margin, ordersY + 2)

  autoTable(doc, {
    startY: ordersY + 5,
    margin: { left: margin, right: margin },
    showHead: 'everyPage',
    head: [['Mesa / Zona', 'Mesero', 'Artículos', 'Pago', 'Total', 'Hora']],
    body: sales.length
      ? sales.map(o => {
          const mesaNum   = o.table_number ?? o.tableNumber ?? 0
          const mesaLabel = mesaNum > 0 ? `Mesa ${mesaNum}` : (o.zone || 'Externo')
          const pm        = o.payment_method || o.paymentMethod || 'efectivo'
          // Normalizar campos Supabase (snake_case) y legado (camelCase)
          const tsField   = o.paid_at || o.closed_at || o.closedAt || o.created_at || o.createdAt
          const d         = tsToDate(tsField)
          const horaStr   = d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false })
          return [
            mesaLabel,
            o.waiter_name || o.waiterName || '–',
            (o.items || []).map(i => {
              const qty = i.qty ?? i.quantity ?? 1
              return `${qty}× ${i.item?.name || i.name || '?'}`
            }).join(', ').substring(0, 45),
            pm.charAt(0).toUpperCase() + pm.slice(1),
            formatPEN(o.total),
            horaStr,
          ]
        })
      : [['—', '—', 'Sin ventas registradas', '—', '—', '—']],
    styles: {
      font: 'helvetica', fontSize: 8,
      cellPadding: { top: 4, right: 5, bottom: 4, left: 5 },
      textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2,
      overflow: 'linebreak',
    },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    bodyStyles: { fillColor: [255, 255, 255] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 22 },
      1: { cellWidth: 26 },
      4: { halign: 'right', fontStyle: 'bold', textColor: REPORT_BLACK, cellWidth: 22 },
      5: { halign: 'center', cellWidth: 18 },
    },
  })

  // ── Pie de página por hoja ─────────────────────────────
  const pageCount = doc.internal.getNumberOfPages()
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i)
    const pageH = doc.internal.pageSize.height
    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.3)
    doc.line(margin, pageH - 14, pageW - margin, pageH - 14)
    doc.setFontSize(7.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(148, 163, 184)
    doc.text(bizName() + (bizAddr() ? '  ·  ' + bizAddr() : ''), margin, pageH - 9)
    doc.text(
      `Página ${i} de ${pageCount}  ·  ${new Date().toLocaleDateString('es-PE')}`,
      pageW - margin, pageH - 9, { align: 'right' }
    )
  }

  doc.save(`reporte-ventas-${limaDateKey(date) || 'hoy'}.pdf`)
}

export function generateOrderTicket(order) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [80, 200] })

  doc.setFillColor(6, 8, 9)
  doc.rect(0, 0, 80, 200, 'F')
  doc.setTextColor(245, 166, 35)
  doc.setFontSize(14)
  doc.setFont('helvetica', 'bold')
  doc.text(bizName().toUpperCase(), 40, 12, { align: 'center' })
  doc.setTextColor(136, 153, 187)
  doc.setFontSize(8)
  doc.text('━━━━━━━━━━━━━━━━━━━━━━━━━━━', 40, 17, { align: 'center' })
  doc.setTextColor(240, 244, 255)
  doc.text(`Mesa: ${order.tableNumber}  Mesero: ${order.waiterName}`, 8, 24)
  doc.text(`Pedido: #${order.id?.substring(0, 8).toUpperCase()}`, 8, 30)
  doc.text(`Hora: ${new Date(tsToDate(order.createdAt)).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })}`, 8, 36)
  doc.setTextColor(136, 153, 187)
  doc.text('━━━━━━━━━━━━━━━━━━━━━━━━━━━', 40, 40, { align: 'center' })

  let y = 46
  ;(order.items || []).forEach(item => {
    doc.setTextColor(240, 244, 255)
    doc.setFontSize(9)
    doc.setFont('helvetica', 'bold')
    doc.text(`${item.quantity}× ${item.name}`, 8, y)
    doc.text(formatPEN(item.price * item.quantity), 72, y, { align: 'right' })
    if (item.notes) {
      doc.setFont('helvetica', 'italic')
      doc.setFontSize(7)
      doc.setTextColor(136, 153, 187)
      doc.text(`  → ${item.notes}`, 8, y + 4)
      y += 10
    } else {
      y += 7
    }
  })

  doc.setTextColor(136, 153, 187)
  doc.text('━━━━━━━━━━━━━━━━━━━━━━━━━━━', 40, y + 2, { align: 'center' })
  doc.setTextColor(245, 166, 35)
  doc.setFontSize(12)
  doc.setFont('helvetica', 'bold')
  doc.text('TOTAL', 8, y + 10)
  doc.text(formatPEN(order.total), 72, y + 10, { align: 'right' })
  if (order.paymentMethod) {
    doc.setFontSize(8)
    doc.setTextColor(46, 204, 113)
    doc.text(`Pago: ${order.paymentMethod}`, 8, y + 17)
  }

  doc.setFontSize(7)
  doc.setTextColor(74, 88, 112)
  doc.text('¡Gracias por su visita!', 40, y + 26, { align: 'center' })

  doc.save(`ticket-${order.id?.substring(0, 8)}.pdf`)
}

// ══════════════════════════════════════════════════════════════════
// REPORTE DEL DÍA (consolidado de todos los turnos) — solo admin
// ══════════════════════════════════════════════════════════════════
// `report` = buildDayReport() de utils/cashReport.js (montos en céntimos).
// Mismo estilo que el reporte de turno: tarjetas con franja y montos en
// NEGRO, tablas con montos en negro. Todo texto variable pasa por pdfSafe.
export async function generateDayReportPDF(report, dateKey) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageW = 210
  const margin = 16
  const contentW = pageW - margin * 2
  const pageH = doc.internal.pageSize.height
  const S = c => formatPEN(fromCents(c))
  const C = report?.consolidado || {}
  const turnos = Array.isArray(report?.turnos) ? report.turnos : []

  // ── Encabezado ──
  const logoDataUrl = await loadLogoDataUrl()
  if (logoDataUrl) doc.addImage(logoDataUrl, 'PNG', margin, 14, 22, 22)
  const textStartX = logoDataUrl ? margin + 26 : margin
  doc.setTextColor(0, 0, 0)
  doc.setFontSize(20)
  doc.setFont('helvetica', 'bold')
  doc.text(bizName().toUpperCase(), textStartX, 24)
  doc.setTextColor(100, 116, 139)
  doc.setFontSize(8)
  doc.setFont('helvetica', 'normal')
  doc.text('REPORTE DEL DÍA · TODOS LOS TURNOS' + (bizAddr() ? '  ·  ' + bizAddr() : ''), textStartX, 31)
  doc.setTextColor(71, 85, 105)
  doc.setFontSize(7.5)
  doc.setFont('helvetica', 'bold')
  doc.text('FECHA', pageW - margin, 24, { align: 'right' })
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(100, 116, 139)
  doc.text(pdfSafe(formatLimaDateKey(dateKey)), pageW - margin, 30, { align: 'right' })
  doc.text(pdfSafe(`Generado: ${new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' })}`), pageW - margin, 36, { align: 'right' })
  doc.setDrawColor(...REPORT_BLACK)
  doc.setLineWidth(0.4)
  doc.line(margin, 47, pageW - margin, 47)

  // ── Tarjetas ──
  const gap = 5
  function cards(y, items) {
    const w = (contentW - gap * (items.length - 1)) / items.length
    const h = 24
    items.forEach((m, i) => {
      const x = margin + i * (w + gap)
      doc.setFillColor(248, 250, 252)
      doc.setDrawColor(226, 232, 240)
      doc.setLineWidth(0.3)
      doc.roundedRect(x, y, w, h, 2, 2, 'FD')
      doc.setFillColor(...REPORT_BLACK)
      doc.rect(x, y, w, 2.5, 'F')
      doc.setTextColor(100, 116, 139)
      doc.setFontSize(6.5)
      doc.setFont('helvetica', 'bold')
      doc.text(m.label, x + w / 2, y + 9, { align: 'center' })
      doc.setTextColor(...REPORT_BLACK)
      doc.setFontSize(12)
      doc.text(m.value, x + w / 2, y + 18.5, { align: 'center' })
      if (m.sub) {
        doc.setTextColor(100, 116, 139)
        doc.setFontSize(5.5)
        doc.setFont('helvetica', 'normal')
        doc.text(pdfSafe(m.sub), x + w / 2, y + 22.3, { align: 'center' })
      }
    })
    return y + h
  }
  let y = cards(52, [
    { label: 'TOTAL VENDIDO', value: S(C.totalCents), sub: C.envasesCount > 0 ? `Incluye envases: ${S(C.envasesCents)} (${C.envasesCount} und.)` : '' },
    { label: 'N° PEDIDOS', value: String(C.count || 0) },
    { label: 'TICKET PROMEDIO', value: S(C.ticketCents) },
  ])
  const dif = C.sumaDiferenciasCents || 0
  y = cards(y + 5, [
    { label: 'EGRESOS DEL DÍA', value: S(C.egresosTotalCents), sub: `En efectivo: ${S(C.egresosEfectivoCents)}` },
    { label: 'NETO (VENTAS - EGRESOS)', value: S(C.netoCents) },
    { label: 'DIFERENCIAS DE ARQUEO', value: `${dif > 0 ? '+' : ''}${S(dif)}`, sub: `${C.turnosConArqueo || 0} turno(s) con arqueo` },
  ])

  const tableStyle = {
    styles: {
      font: 'helvetica', fontSize: 9,
      cellPadding: { top: 4, right: 8, bottom: 4, left: 8 },
      textColor: [30, 41, 59], lineColor: [226, 232, 240], lineWidth: 0.2,
    },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    bodyStyles: { fillColor: [255, 255, 255] },
    columnStyles: { 0: { fontStyle: 'bold' }, 1: { halign: 'right', fontStyle: 'bold', textColor: REPORT_BLACK } },
  }
  function section(title, startY) {
    let sy = startY
    if (sy > pageH - 45) { doc.addPage(); sy = 20 }
    doc.setTextColor(30, 41, 59)
    doc.setFontSize(10)
    doc.setFont('helvetica', 'bold')
    doc.text(pdfSafe(title), margin, sy)
    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.3)
    doc.line(margin, sy + 2, pageW - margin, sy + 2)
    return sy + 5
  }
  const metodoRows = porMetodo => metodosOrdenados(porMetodo)
    .filter(([k, v]) => v !== 0 || ['efectivo', 'yape', 'plin', 'tarjeta'].includes(k))
    .map(([k, v]) => [pdfSafe(metodoLabel(k)), S(v)])

  // ── Consolidado ──
  autoTable(doc, {
    ...tableStyle,
    startY: section('Consolidado del día', y + 10),
    margin: { left: margin, right: margin },
    head: [['Concepto', 'Monto']],
    body: [
      ...metodoRows(C.porMetodo),
      ['Envases' + (C.envasesCount ? ` (${C.envasesCount} und.)` : ''), S(C.envasesCents)],
      ['Egresos (todos los métodos)' + (C.egresosCount ? ` · ${C.egresosCount}` : ''), '- ' + S(C.egresosTotalCents)],
      ['Neto del día', S(C.netoCents)],
      ['Suma de diferencias de arqueo', `${dif > 0 ? '+' : ''}${S(dif)}`],
      ...(C.anuladosCount ? [[`Pedidos anulados (${C.anuladosCount}) · informativo`, S(C.anuladosCents)]] : []),
    ],
  })

  // ── Un bloque por turno ──
  const turnoRows = (v, extra) => [
    ['Pedidos cobrados', String(v.count)],
    ['Total vendido', S(v.totalCents)],
    ...metodoRows(v.porMetodo),
    ['Envases' + (v.envasesCount ? ` (${v.envasesCount} und.)` : ''), S(v.envasesCents)],
    ...extra,
  ]
  turnos.forEach(t => {
    const d = t.diferenciaCents
    const title = `Turno ${t.n} · ${t.openedAt ? formatLimaTime(t.openedAt) : '--:--'} a ${formatLimaTime(t.closedAt)}` +
      ` · Abrió: ${t.openedBy || '-'} · Cerró: ${t.closedBy || '-'}`
    autoTable(doc, {
      ...tableStyle,
      startY: section(title, doc.lastAutoTable.finalY + 10),
      margin: { left: margin, right: margin },
      head: [['Concepto', 'Monto']],
      body: turnoRows(t.ventas, [
        ['Fondo inicial', S(t.fondoCents)],
        ['Egresos pagados en efectivo', '- ' + S(t.egresosCents)],
        ['Efectivo esperado', S(t.esperadoCents)],
        ['Efectivo contado', t.contadoCents == null ? '-' : S(t.contadoCents)],
        ['Diferencia', d == null ? '-' : `${d > 0 ? '+' : ''}${S(d)} ${d === 0 ? '(cuadra)' : d > 0 ? '(sobrante)' : '(faltante)'}`],
      ]),
    })
  })

  if (report?.sinCierre) {
    const v = report.sinCierre.ventas
    autoTable(doc, {
      ...tableStyle,
      startY: section('Turno en curso / sin cierre registrado', doc.lastAutoTable.finalY + 10),
      margin: { left: margin, right: margin },
      head: [['Concepto', 'Monto']],
      body: turnoRows(v, [['Egresos en efectivo aún no cerrados', '- ' + S(report.sinCierre.egresosEfectivoCents)]]),
    })
  }

  if (!turnos.length && !report?.sinCierre) {
    const sy = section('Turnos', doc.lastAutoTable.finalY + 10)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(100, 116, 139)
    doc.text('Sin ventas ni cierres registrados en este día.', margin, sy + 5)
  }

  // ── Pie de página ──
  const pageCount = doc.internal.getNumberOfPages()
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i)
    doc.setDrawColor(226, 232, 240)
    doc.setLineWidth(0.3)
    doc.line(margin, pageH - 14, pageW - margin, pageH - 14)
    doc.setFontSize(7.5)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(148, 163, 184)
    doc.text(bizName() + (bizAddr() ? '  ·  ' + bizAddr() : ''), margin, pageH - 9)
    doc.text(`Página ${i} de ${pageCount}`, pageW - margin, pageH - 9, { align: 'right' })
  }

  doc.save(`reporte-del-dia-${dateKey}.pdf`)
}

// ── Reporte de ventas por rango (admin → Reportes) ───────────────────────────
// rep = normalizeSalesReport(reporte_ventas()) — montos en céntimos del servidor.
export async function generateSalesReportPDF(rep, sheets) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  const pageW = 210
  const margin = 16
  const pageH = doc.internal.pageSize.height

  doc.setTextColor(0, 0, 0)
  doc.setFontSize(18)
  doc.setFont('helvetica', 'bold')
  doc.text(bizName().toUpperCase(), margin, 22)
  doc.setFontSize(9)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(100, 116, 139)
  doc.text(pdfSafe(`REPORTE DE VENTAS · ${rep.desde} al ${rep.hasta}`), margin, 29)
  doc.text(pdfSafe(`Generado: ${new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' })}`), pageW - margin, 22, { align: 'right' })
  doc.setDrawColor(...REPORT_BLACK)
  doc.setLineWidth(0.4)
  doc.line(margin, 33, pageW - margin, 33)

  let y = 39
  for (const sh of sheets) {
    const rows = (sh.rows || []).map(r => r.map(c => pdfSafe(c == null ? '' : typeof c === 'number' ? String(c) : c)))
    if (!rows.length) continue
    if (y > pageH - 40) { doc.addPage(); y = 20 }
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(0, 0, 0)
    doc.text(pdfSafe(sh.name), margin, y)
    const isResumen = sh.name === 'Resumen'
    autoTable(doc, {
      startY: y + 3,
      margin: { left: margin, right: margin },
      head: isResumen ? undefined : [rows[0]],
      body: isResumen ? rows : rows.slice(1),
      styles: { fontSize: 8, cellPadding: 1.6 },
      headStyles: { fillColor: [30, 30, 30] },
      theme: 'grid',
    })
    y = doc.lastAutoTable.finalY + 10
  }

  const pageCount = doc.internal.getNumberOfPages()
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i)
    doc.setFontSize(7.5)
    doc.setTextColor(148, 163, 184)
    doc.text(`Página ${i} de ${pageCount}`, pageW - margin, pageH - 9, { align: 'right' })
  }
  doc.save(`reporte-ventas-${rep.desde}_${rep.hasta}.pdf`)
}
