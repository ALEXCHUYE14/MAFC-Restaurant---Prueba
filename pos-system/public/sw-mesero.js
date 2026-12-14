// sw-mesero.js — Service Worker v25 · Antojitos al Paso
// Notificaciones nativas + polling REST en segundo plano / pantalla bloqueada

const CACHE        = 'antojitos-mesero-v26';
const POLL_MS      = 28000; // 28 s — cadencia de polling (dentro de ventana keep-alive)

// ── Estado en memoria del SW ─────────────────────────────────────────────────
let _waiterCfg     = null;   // { waiterId, waiterName, supabaseUrl, supabaseKey }
let _accessToken   = null;   // token de la sesión del equipo (modo estricto: la clave pública sola no lee pedidos)
let _pollTimer     = null;   // ID del setInterval de polling
let _notifiedIds   = new Set(); // orderId ya notificados en esta sesión del SW

// ════════════════════════════════════════════════════════════════════════════
// LIFECYCLE
// ════════════════════════════════════════════════════════════════════════════
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => clients.claim())
  );
});

// CDN hostnames → CacheFirst (versioned bundles, inmutables)
// Same-origin   → NetworkFirst con fallback a caché (offline básico)
const CDN_HOSTS = ['unpkg.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith(
      caches.match(e.request).then(cached => {
        if (cached) return cached;
        return fetch(e.request)
          .then(res => {
            if (res && res.status === 200) {
              const clone = res.clone();
              caches.open(CACHE).then(c => c.put(e.request, clone)).catch(() => {});
            }
            return res;
          })
          .catch(() => caches.match(e.request)); // fallback a caché si la red falla
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

// ════════════════════════════════════════════════════════════════════════════
// MENSAJES DESDE LA PÁGINA PRINCIPAL
// ════════════════════════════════════════════════════════════════════════════
self.addEventListener('message', e => {
  const msg = e.data;
  if (!msg?.type) return;

  switch (msg.type) {

    /* ── SET_WAITER: el mesero acaba de iniciar sesión ── */
    case 'SET_WAITER':
      _waiterCfg = {
        waiterId:    msg.waiterId,
        waiterName:  msg.waiterName,
        supabaseUrl: msg.supabaseUrl,
        supabaseKey: msg.supabaseKey,
      };
      _notifiedIds.clear(); // nueva sesión → borrar historial de notificaciones
      // …excepto los pedidos que el mesero YA aceptó en este celular: esos no
      // se vuelven a notificar al salir y entrar al perfil.
      if (Array.isArray(msg.ackedOrderIds)) {
        msg.ackedOrderIds.forEach(id => { if (typeof id === 'string' && id) _notifiedIds.add(id); });
      }
      startPolling();
      break;

    /* ── SET_TOKEN: token de la sesión del equipo (se renueva cada hora) ── */
    case 'SET_TOKEN':
      _accessToken = (typeof msg.accessToken === 'string' && msg.accessToken.length < 8192) ? msg.accessToken : null;
      break;

    /* ── CLEAR_WAITER: el mesero cerró sesión / turno ── */
    case 'CLEAR_WAITER':
      _waiterCfg = null;
      _accessToken = null;
      stopPolling();
      _notifiedIds.clear();
      break;

    /* ── ORDER_ACK: el mesero ya vio la alerta en pantalla ── */
    case 'ORDER_ACK':
      if (msg.orderId) _notifiedIds.add(msg.orderId);
      break;

    /* ── KITCHEN_READY: la página principal recibió el evento de cocina y
         delegó al SW para mostrarlo en pantalla bloqueada. También lo marca
         como notificado para que el polling no lo duplique. ── */
    case 'KITCHEN_READY':
      if (msg.orderId) _notifiedIds.add(msg.orderId);
      e.waitUntil(showKitchenNotification(msg));
      break;

    default:
      break;
  }
});

// ════════════════════════════════════════════════════════════════════════════
// POLLING REST — funciona aunque el WebSocket de la página esté muerto
// ════════════════════════════════════════════════════════════════════════════

function startPolling() {
  if (_pollTimer) return; // ya estaba corriendo
  // Primera verificación inmediata, luego cada POLL_MS
  pollKitchenOrders();
  _pollTimer = setInterval(pollKitchenOrders, POLL_MS);
}

function stopPolling() {
  if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
}

async function pollKitchenOrders() {
  if (!_waiterCfg) { stopPolling(); return; }
  const { waiterId, waiterName, supabaseUrl, supabaseKey } = _waiterCfg;

  try {
    // Solo pedidos del último turno (< 12 h) para evitar falsos positivos de días anteriores
    const cutoff = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

    const url = `${supabaseUrl}/rest/v1/orders` +
      `?waiter_id=eq.${encodeURIComponent(waiterId)}` +
      `&status=eq.ready` +
      `&created_at=gte.${encodeURIComponent(cutoff)}` +
      `&select=id,table_number,zone,items,total,notes`;

    const res = await fetch(url, {
      headers: {
        'apikey':        supabaseKey,
        'Authorization': `Bearer ${_accessToken || supabaseKey}`,
      },
    });
    if (!res.ok) return;

    const orders = await res.json();
    if (!Array.isArray(orders)) return;

    for (const ord of orders) {
      if (_notifiedIds.has(ord.id)) continue; // ya notificado → saltar
      _notifiedIds.add(ord.id);

      let customerName = null;
      try {
        const info = JSON.parse(ord.notes || '{}');
        customerName = info.customerName || null;
      } catch(_) {}

      await showKitchenNotification({
        orderId:      ord.id,
        mesa:         ord.table_number,
        zone:         ord.zone || 'General',
        waiterName,
        customerName,
        items:        Array.isArray(ord.items) ? ord.items.slice(0, 3) : [],
      }).catch(() => {});
    }
  } catch(_) {
    // Error de red (sin conexión) → silenciar, el próximo ciclo reintentará
  }
}

// ════════════════════════════════════════════════════════════════════════════
// HELPER: construir y mostrar la notificación nativa
// ════════════════════════════════════════════════════════════════════════════
async function showKitchenNotification({ mesa, zone, waiterName, orderId, items, customerName }) {
  let title, body;

  const itemsPreview = Array.isArray(items) && items.length
    ? items.map(i => `${i.qty || 1}x ${i.name}`).join(', ')
    : null;

  if (zone === 'Para Llevar') {
    title = `🥡 ${customerName || 'Para Llevar'} — ¡Listo!`;
    body  = itemsPreview || 'El pedido para llevar está listo para entregar.';

  } else if (zone === 'Delivery' || zone === 'Recojo en Local') {
    const icon = zone === 'Delivery' ? '🛵' : '🏪';
    title = `${icon} ${customerName || zone} — ¡Listo!`;
    body  = itemsPreview || `Pedido de ${zone} listo para entregar.`;

  } else {
    const mesaStr = String(mesa || '?').padStart(2, '0');
    title = `🔔 Mesa ${mesaStr} — ¡Pedido Listo!`;
    body  = (waiterName ? `${waiterName}: ` : '') + (itemsPreview || 'El pedido está listo para servir.');
  }

  return self.registration.showNotification(title, {
    body,
    icon             : '/img/logo/la-previa.png',
    badge            : '/img/logo/la-previa.png',
    tag              : `kitchen-${orderId}`,
    renotify         : true,
    requireInteraction: true,
    vibrate          : [500, 200, 500, 200, 800],
    data             : { mesa, orderId, zone },
    actions          : [{ action: 'dismiss', title: 'Entendido ✓' }],
  });
}

// ════════════════════════════════════════════════════════════════════════════
// CLIC EN NOTIFICACIÓN → enfoca la pestaña del mesero o la abre
// ════════════════════════════════════════════════════════════════════════════
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) {
        if (c.url.includes('mesero') && 'focus' in c) return c.focus();
      }
      return clients.openWindow('./mesero.html');
    })
  );
});

// ════════════════════════════════════════════════════════════════════════════
// PERIODIC BACKGROUND SYNC (Chrome/Android — requiere PWA instalada)
// Despierta el SW cada 15 min aunque todas las pestañas estén cerradas.
// ════════════════════════════════════════════════════════════════════════════
self.addEventListener('periodicsync', e => {
  if (e.tag === 'antojitos-kitchen-poll') {
    e.waitUntil(pollKitchenOrders());
  }
});
