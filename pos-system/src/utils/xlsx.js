/* Exportador .xlsx mínimo (Office Open XML) sobre jszip — sin dependencias
   nuevas. Textos como "inlineStr" (Excel NUNCA los evalúa como fórmula, así
   un nombre de plato "=HYPERLINK(...)" queda como texto) y XML escapado.
   sheetXml / workbookFiles son puras (probadas en Node); buildXlsxBlob
   carga jszip a pedido. */

export function xmlEsc(v) {
  return String(v ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '') // controles inválidos en XML 1.0
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

// 0 → A, 25 → Z, 26 → AA
export function colName(i) {
  let n = i + 1, s = ''
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26) }
  return s
}

// Nombre de hoja válido para Excel: sin []:*?/\ , máx. 31, no vacío, único
export function safeSheetName(name, used) {
  let base = String(name ?? '').replace(/[[\]:*?/\\]/g, ' ').replace(/[\x00-\x1f]/g, '').trim().slice(0, 31) || 'Hoja'
  let n = base, k = 2
  while (used.has(n.toLowerCase())) { const suf = ` (${k++})`; n = base.slice(0, 31 - suf.length) + suf }
  used.add(n.toLowerCase())
  return n
}

export function sheetXml(rows) {
  const body = (Array.isArray(rows) ? rows : []).map((row, r) => {
    const cells = (Array.isArray(row) ? row : []).map((v, c) => {
      const ref = `${colName(c)}${r + 1}`
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`
      if (v == null || v === '') return ''
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`
    }).join('')
    return `<row r="${r + 1}">${cells}</row>`
  }).join('')
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${body}</sheetData></worksheet>`
}

// sheets: [{ name, rows }] → { 'ruta/en/zip': contenido }
export function workbookFiles(sheets) {
  const list = (Array.isArray(sheets) && sheets.length ? sheets : [{ name: 'Hoja', rows: [] }])
  const used = new Set()
  const named = list.map(s => ({ name: safeSheetName(s?.name, used), rows: s?.rows }))
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      named.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      '</Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      named.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      named.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      '</Relationships>',
  }
  named.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(s.rows) })
  return files
}

export async function buildXlsxBlob(sheets) {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  for (const [path, content] of Object.entries(workbookFiles(sheets))) zip.file(path, content)
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
