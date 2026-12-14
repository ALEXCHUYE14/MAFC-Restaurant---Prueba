import { test, expect } from '@playwright/test'
import { pendingForClose, closeBlockedMessage } from '../src/utils/offlineQueue.js'
import { clean, wrapWords, normItems, buildComandaText, comandaDataFromOrder } from '../src/utils/comandaText.js'

/* ══════════════════════════════════════════════════════════════════
   Pruebas unitarias (Node, sin navegador):
   - bloqueo del cierre de caja con cola offline pendiente
   - comanda: limpieza anti-inyección ESC/POS, datos de Delivery
   ══════════════════════════════════════════════════════════════════ */

test.describe('Cola offline y cierre de caja', () => {
  test('cola vacía o inválida no bloquea', () => {
    expect(pendingForClose([])).toBe(0)
    expect(pendingForClose(null)).toBe(0)
    expect(pendingForClose(undefined)).toBe(0)
    expect(closeBlockedMessage([])).toBeNull()
  })

  test('operaciones pendientes bloquean el cierre', () => {
    const q = [
      { id: 1, entity: 'orders', op: 'UPDATE' },
      { id: 2, entity: 'orders', op: 'INSERT', status: 'pending', retries: 2 },
    ]
    expect(pendingForClose(q)).toBe(2)
    const msg = closeBlockedMessage(q)
    expect(msg).toContain('Hay 2 operación(es)')
  })

  test('las fallidas (rechazadas por el servidor) no bloquean para siempre', () => {
    const q = [
      { id: 1, status: 'failed', retries: 5 },
      { id: 2, status: 'failed', retries: 5 },
    ]
    expect(pendingForClose(q)).toBe(0)
    expect(closeBlockedMessage(q)).toBeNull()
  })

  test('mezcla: solo cuentan las no fallidas; ignora basura', () => {
    const q = [{ id: 1, status: 'failed' }, { id: 2 }, null, { id: 3, status: 'syncing' }]
    expect(pendingForClose(q)).toBe(2)
  })
})

test.describe('Comanda: limpieza de texto', () => {
  test('quita caracteres de control (ESC/GS no llegan a la impresora)', () => {
    const malicioso = 'Lomo\x1b\x70\x00\x19\xfa saltado\x1dV\x00\nX'
    const out = clean(malicioso)
    expect(out).not.toMatch(/[\x00-\x1f\x7f]/)
    expect(out).toContain('Lomo')
  })

  test('wrapWords respeta el ancho y corta palabras largas', () => {
    const lines = wrapWords('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA corto', 32)
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(32)
    expect(lines.join(' ')).toContain('corto')
  })

  test('normItems acota cantidades a 1–999 y descarta basura', () => {
    const it = normItems([{ name: 'A', qty: 5000 }, { name: 'B', qty: -3 }, null, 'x', { name: 'C', qty: '2.7' }])
    expect(it.map(i => i.qty)).toEqual([999, 1, 2])
  })
})

test.describe('Comanda: ticket ESC/POS', () => {
  const ESC_CTRL = /[\x00-\x09\x0b-\x1a\x1c-\x1f\x7f]/ // controles salvo \n y ESC (negrita propia)

  test('Delivery imprime TEL y DIR; ancho máximo respetado', () => {
    const txt = buildComandaText({
      zone: 'Delivery', customerName: 'Ana', phone: '999 888 777',
      address: 'Av. Siempre Viva 742 Dpto 3 referencia frente al parque',
      items: [{ name: 'Ceviche', qty: 2, note: 'sin ají' }], packagingCount: 2,
    }, 32)
    expect(txt).toContain('TEL: 999 888 777')
    expect(txt).toContain('DIR: AV. SIEMPRE VIVA')
    expect(txt).toContain('2 UNI. CEVICHE')
    expect(txt).toContain('2 ENVASES')
    expect(txt).toContain('TOTAL ITEMS: 2')
    const visibles = txt.replace(/\x1b\x45[\x00\x01]/g, '').split('\n')
    for (const l of visibles) expect(l.length).toBeLessThanOrEqual(32)
  })

  test('fuera de Delivery NO imprime teléfono ni dirección', () => {
    const txt = buildComandaText({ zone: 'Para Llevar', phone: '999', address: 'Calle 1', items: [{ name: 'X', qty: 1 }] })
    expect(txt).not.toContain('TEL:')
    expect(txt).not.toContain('DIR:')
  })

  test('datos con comandos ESC/POS no inyectan nada', () => {
    const txt = buildComandaText({
      zone: 'Delivery\x1dV\x00', customerName: 'Ana\x1bp\x00\x19', phone: '9\x1d9',
      address: 'Calle\x1b@', waiterName: 'Luis\x10', items: [{ name: 'Pollo\x1bi', qty: 1, note: 'n\x1d!' }],
    })
    // Lo único ESC permitido es la negrita propia del ticket
    const sinNegrita = txt.replace(/\x1b\x45[\x00\x01]/g, '')
    expect(sinNegrita).not.toMatch(ESC_CTRL)
    expect(sinNegrita).not.toContain('\x1b')
    expect(sinNegrita).not.toContain('\x1d')
  })

  test('reimpresión se marca como tal', () => {
    expect(buildComandaText({ items: [], reprint: true })).toContain('REIMPRESION COMANDA')
    expect(buildComandaText({ items: [] })).toContain('NUEVA COMANDA')
    expect(buildComandaText({ items: [] })).toContain('(SIN PRODUCTOS)')
  })
})

test.describe('comandaDataFromOrder', () => {
  test('pedido de salón con mesa y mesero', () => {
    const d = comandaDataFromOrder({
      id: 'o1', table_number: 7, waiter_name: 'Luis', notes: null,
      items: [{ name: 'A', qty: 2 }, { name: 'B', quantity: 0 }, null],
    })
    expect(d.mesa).toBe(7)
    expect(d.zone).toBe('Salon')
    expect(d.reprint).toBe(true)
    expect(d.items).toEqual([{ name: 'A', qty: 2, note: '' }])
  })

  test('delivery: lee teléfono y dirección de notes (JSON)', () => {
    const d = comandaDataFromOrder({
      zone: 'Delivery', table_number: 0,
      notes: JSON.stringify({ customerName: 'Ana', phone: '999', address: 'Calle 1', pickupTime: 123 }),
      items: [],
    })
    expect(d.phone).toBe('999')
    expect(d.address).toBe('Calle 1')
    expect(d.pickupTime).toBeNull() // tipo inválido se descarta
    expect(d.mesa).toBeNull()
  })

  test('notes corrupto o no-objeto no rompe', () => {
    expect(() => comandaDataFromOrder({ notes: '{malo' })).not.toThrow()
    expect(comandaDataFromOrder({ notes: '"texto"' }).phone).toBeNull()
    expect(comandaDataFromOrder({ notes: 'null' }).customerName).toBeNull()
    expect(comandaDataFromOrder(null).items).toEqual([])
  })
})
