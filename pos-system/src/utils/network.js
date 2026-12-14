// ══════════════════════════════════════════════════════════════════
// ¿Un error es de CONEXIÓN (sin internet, tiempo agotado, servidor caído)?
// ══════════════════════════════════════════════════════════════════
// Solo esos errores se guardan en la cola offline para reintentar. Un
// rechazo real de la base (dato inválido, pedido ya cobrado, permiso
// denegado…) trae un `code` de Postgres/PostgREST: reintentarlo daría el
// mismo error para siempre, así que se informa al usuario en el momento.
export function isNetworkError(err) {
  if (!err) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  if (err.code) return false
  const msg = `${err.name || ''} ${err.message || ''}`
  return /AbortError|TimeoutError|FetchError|Failed to fetch|NetworkError|Load failed|network|timed? ?out/i.test(msg)
}
