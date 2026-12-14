/* Reglas puras sobre la cola offline (IndexedDB 'sync_queue').
   ─────────────────────────────────────────────────────────────
   Cada elemento: { id, entity, op, entityId, data, status?, retries?, lastError? }
   status 'failed' = el SERVIDOR lo rechazó MAX_RETRIES veces (no es falta de
   red): ya no se reintenta solo. Todo lo demás está PENDIENTE de enviar. */

// Operaciones que aún deben llegar al servidor (bloquean el cierre de caja:
// si se cerrara, el arqueo no las contaría).
export function pendingForClose(queue) {
  return (Array.isArray(queue) ? queue : []).filter(i => i && i.status !== 'failed').length
}

// Mensaje del bloqueo de cierre (null = se puede cerrar)
export function closeBlockedMessage(queue) {
  const n = pendingForClose(queue)
  if (n === 0) return null
  return `Hay ${n} operación(es) guardadas sin conexión que aún no llegan al servidor (cobros o pedidos). ` +
    'Conéctate a internet y espera a que se sincronicen antes de cerrar la caja; ' +
    'si alguna falló, reinténtala desde el indicador de conexión.'
}
