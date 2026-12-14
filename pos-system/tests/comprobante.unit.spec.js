import { test, expect } from '@playwright/test'
import {
  validarCliente, normalizarCliente, pedidoFacturable, mensajeErrorComprobante,
  enlaceSeguro, validarConfigFacturacion,
} from '../src/utils/comprobante.js'

/* Pruebas unitarias — comprobantes electrónicos (reglas de la app; el
   servidor aplica las mismas y es la fuente de verdad). */

test.describe('Cliente del comprobante', () => {
  test('boleta sin documento: permitida bajo S/ 700, no desde 700', () => {
    expect(validarCliente('boleta', { tipo_doc: '-' }, 699.99)).toBeNull()
    expect(validarCliente('boleta', { tipo_doc: '-' }, 700)).toMatch(/700/)
  })

  test('boleta con DNI', () => {
    expect(validarCliente('boleta', { tipo_doc: '1', num_doc: '12345678', nombre: 'Ana' }, 50)).toBeNull()
    expect(validarCliente('boleta', { tipo_doc: '1', num_doc: '1234567', nombre: 'Ana' }, 50)).toMatch(/DNI/)
    expect(validarCliente('boleta', { tipo_doc: '1', num_doc: '12345678', nombre: '' }, 50)).toMatch(/nombre/)
    expect(validarCliente('boleta', { tipo_doc: '6', num_doc: '20123456789', nombre: 'X' }, 50)).toMatch(/factura/)
  })

  test('factura exige RUC válido y razón social', () => {
    expect(validarCliente('factura', { tipo_doc: '6', num_doc: '20123456789', nombre: 'ACME SAC' }, 10)).toBeNull()
    expect(validarCliente('factura', { tipo_doc: '6', num_doc: '30123456789', nombre: 'ACME' }, 10)).toMatch(/RUC/)
    expect(validarCliente('factura', { tipo_doc: '1', num_doc: '12345678', nombre: 'ACME' }, 10)).toMatch(/RUC/)
    expect(validarCliente('factura', { tipo_doc: '6', num_doc: '10123456789', nombre: '' }, 10)).toMatch(/razón/)
    expect(validarCliente('otro', {}, 10)).toMatch(/inválido/)
  })

  test('normaliza: quita controles, recorta y pone mayúsculas al documento', () => {
    const c = normalizarCliente({ tipo_doc: '7', num_doc: ' ab12\x00cd ', nombre: 'Ana\nMaría', direccion: 'x'.repeat(400) })
    expect(c.num_doc).toBe('AB12 CD')
    expect(c.nombre).toBe('Ana María')
    expect(c.direccion).toHaveLength(250)
    expect(normalizarCliente(null).tipo_doc).toBe('-')
  })
})

test.describe('Reglas generales', () => {
  test('solo pedidos cobrados son facturables', () => {
    expect(pedidoFacturable({ status: 'Pagado - Yape' })).toBe(true)
    expect(pedidoFacturable({ status: 'paid' })).toBe(true)
    expect(pedidoFacturable({ status: 'archivado', paid_at: '2026-12-01' })).toBe(true)
    expect(pedidoFacturable({ status: 'archivado' })).toBe(false)
    expect(pedidoFacturable({ status: 'pending' })).toBe(false)
    expect(pedidoFacturable(null)).toBe(false)
  })

  test('mensajes de error del servidor en español', () => {
    expect(mensajeErrorComprobante('ERROR: YA_TIENE_COMPROBANTE')).toMatch(/ya tiene/)
    expect(mensajeErrorComprobante('TOTAL_NO_CUADRA')).toMatch(/no cuadra/)
    expect(mensajeErrorComprobante('')).toMatch(/No se pudo/)
  })

  test('solo enlaces https', () => {
    expect(enlaceSeguro('https://www.nubefact.com/x.pdf')).toBe('https://www.nubefact.com/x.pdf')
    expect(enlaceSeguro('javascript:alert(1)')).toBeNull()
    expect(enlaceSeguro('http://x.com')).toBeNull()
    expect(enlaceSeguro(null)).toBeNull()
  })

  test('configuración de facturación', () => {
    const ok = { serie_boleta: 'b001', serie_factura: 'F001', boleta_inicial: '1', factura_inicial: '25', porcentaje_igv: '10,5', formato_pdf: 'TICKET' }
    expect(validarConfigFacturacion(ok)).toBeNull()
    expect(validarConfigFacturacion({ ...ok, serie_boleta: 'F001' })).toMatch(/boleta/)
    expect(validarConfigFacturacion({ ...ok, factura_inicial: '0' })).toMatch(/inicial/)
    expect(validarConfigFacturacion({ ...ok, porcentaje_igv: '19' })).toMatch(/IGV/)
    expect(validarConfigFacturacion({ ...ok, formato_pdf: 'X' })).toMatch(/PDF/)
  })
})
