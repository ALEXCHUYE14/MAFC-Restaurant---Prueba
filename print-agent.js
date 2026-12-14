/**
 * print-agent.js — Agente de impresión por red (Wi-Fi / LAN)
 * ===========================================================================
 * Corre en UNA PC del local (puede ser la PC de caja) mientras dure el
 * servicio. Toma de la nube (Supabase) las comandas y pre-cuentas que los
 * meseros mandan a imprimir y las envía a las tiketeras por su IP (puerto
 * 9100, ESC/POS). Así los meseros imprimen desde cualquier parte del local
 * (incluso con datos móviles), sin depender del alcance del Bluetooth.
 *
 * Seguridad:
 *   · Usa la clave PÚBLICA (anon) + un TOKEN de agente que genera el admin en
 *     Ajustes → Impresión por red. El token solo sirve para tomar trabajos e
 *     informar si se imprimieron: no da acceso a nada más.
 *   · Nunca imprime texto enviado por un teléfono: arma el ticket con los
 *     datos REALES del pedido guardado en la base de datos.
 *   · Todo texto que viene de la base pasa por cleanText(): se eliminan los
 *     caracteres de control, así que un nombre de plato o una nota NO pueden
 *     colar comandos de impresora (cortes, cajón, etc.).
 *
 * Requisitos: Node.js 18 o superior (https://nodejs.org). Sin dependencias.
 *
 * Configuración (una vez): crea "print-agent.config.json" junto a este
 * archivo con:
 *   {
 *     "supabaseUrl": "https://TU-PROYECTO.supabase.co",
 *     "anonKey":     "TU-CLAVE-PUBLICA (anon / publishable)",
 *     "token":       "EL-TOKEN-QUE-TE-DIO-EL-PANEL-ADMIN",
 *
 *     // OPCIONAL — cómo se codifica el ticket (valores por defecto):
 *     "impresion": {
 *       "escpos": true,           // false = el equipo NO entiende comandos ESC/POS
 *                                 //   (síntoma: salen "E", "!", cuadraditos sueltos)
 *       "codificacion": "cp850",  // "cp850" = tildes y ñ | "latin1" | "ascii" = sin tildes
 *       "columnas": 0             // 0 = el ancho del panel admin (32 = 58mm, 48 = 80mm)
 *     },
 *     // OPCIONAL — lo mismo, pero solo para una tiketera (por su IP):
 *     "impresoras": {
 *       "192.168.1.60": { "escpos": false, "columnas": 32 }
 *     }
 *   }
 * (o usa las variables de entorno SUPABASE_URL, SUPABASE_ANON_KEY, AGENT_TOKEN)
 *
 * Uso:  node print-agent.js
 * Para que arranque solo con Windows: ver README (tarea programada al iniciar).
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const net  = require('net');

const VERSION     = '1.2.0';
const POLL_MS     = 2000;    // cada cuánto pregunta si hay trabajos
const TCP_TIMEOUT = 7000;    // tiempo máximo para conectar/enviar a la tiketera

/* ── Configuración ─────────────────────────────────────────────────────── */
const ENCODINGS = ['cp850', 'latin1', 'ascii'];
const MIN_COLS = 24, MAX_COLS = 64;

// Ajustes de impresión (globales o por IP). Valores inválidos se ignoran
// con un aviso: nunca impiden que el agente arranque.
function parsePrintOpts(raw, where) {
  const out = {};
  if (raw == null) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warn(`${where}: se ignora (debe ser un objeto).`); return out; }
  if (raw.escpos !== undefined) {
    if (typeof raw.escpos === 'boolean') out.escpos = raw.escpos;
    else warn(`${where}.escpos: debe ser true o false.`);
  }
  if (raw.codificacion !== undefined) {
    const c = String(raw.codificacion).toLowerCase();
    if (ENCODINGS.includes(c)) out.codificacion = c;
    else warn(`${where}.codificacion: usa "cp850", "latin1" o "ascii".`);
  }
  if (raw.columnas !== undefined && Number(raw.columnas) !== 0) {
    const n = Math.floor(Number(raw.columnas));
    if (n >= MIN_COLS && n <= MAX_COLS) out.columnas = n;
    else warn(`${where}.columnas: debe estar entre ${MIN_COLS} y ${MAX_COLS} (o 0).`);
  }
  return out;
}

function loadConfig() {
  let file = {};
  const p = path.join(__dirname, 'print-agent.config.json');
  if (fs.existsSync(p)) {
    try { file = JSON.parse(fs.readFileSync(p, 'utf8')); }
    catch (e) { fail(`No se pudo leer print-agent.config.json: ${e.message}`); }
  }
  const cfg = {
    url:   String(process.env.SUPABASE_URL      || file.supabaseUrl || '').replace(/\/+$/, ''),
    key:   String(process.env.SUPABASE_ANON_KEY || file.anonKey     || ''),
    token: String(process.env.AGENT_TOKEN       || file.token       || ''),
    print: parsePrintOpts(file.impresion, 'impresion'),
    perPrinter: {},
  };
  if (file.impresoras && typeof file.impresoras === 'object' && !Array.isArray(file.impresoras)) {
    for (const [ip, opts] of Object.entries(file.impresoras)) {
      cfg.perPrinter[ip.trim()] = parsePrintOpts(opts, `impresoras["${ip}"]`);
    }
  }
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(cfg.url)) fail('supabaseUrl inválida (debe ser https://xxxx.supabase.co).');
  if (cfg.key.length < 20)   fail('Falta la clave pública (anonKey).');
  if (cfg.token.length < 24) fail('Falta el token del agente (generarlo en el panel admin → Ajustes → Impresión por red).');
  return cfg;
}
function fail(msg) { console.error('✗ ' + msg); process.exit(1); }
function warn(msg) { console.warn('⚠ print-agent.config.json → ' + msg); }

const CFG = loadConfig();

/* ── Llamadas a Supabase (RPC) ─────────────────────────────────────────── */
async function rpc(fn, body) {
  // Claves nuevas (sb_publishable_…) van solo en "apikey"; las antiguas
  // (JWT "eyJ…") también como Bearer, igual que hace la librería oficial.
  const headers = { apikey: CFG.key, 'Content-Type': 'application/json' };
  if (CFG.key.startsWith('eyJ')) headers.Authorization = `Bearer ${CFG.key}`;
  const res = await fetch(`${CFG.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message || text; } catch (_) {}
    throw new Error(msg);
  }
  return text ? JSON.parse(text) : null;
}

/* ══════════════════════════════════════════════════════════════════════════
   CODIFICACIÓN DE TEXTO
   ──────────────────────────────────────────────────────────────────────────
   Las tiketeras no entienden UTF-8: cada carácter debe ser UN byte de su
   página de códigos. Antes el ticket se mandaba con Buffer(…, 'latin1') y
   se borraban las tildes. Ahora:
     · cp850  → se selecciona la página PC850 (ESC t 2) y "á é í ó ú ñ ¿ ¡ °"
                se mandan con su byte correcto en esa página.
     · latin1 → bytes ISO-8859-1 (para servidores de impresión que lo esperan).
     · ascii  → se quitan las tildes ("Ñandú" → "Nandu"); máxima compatibilidad.
   Cada carácter del texto limpio ocupa exactamente 1 columna en el papel, así
   que los cálculos de ancho (padding/alineación) son exactos.
══════════════════════════════════════════════════════════════════════════ */
const CP850 = new Map(Object.entries({
  'Ç': 0x80, 'ü': 0x81, 'é': 0x82, 'â': 0x83, 'ä': 0x84, 'à': 0x85, 'å': 0x86, 'ç': 0x87,
  'ê': 0x88, 'ë': 0x89, 'è': 0x8A, 'ï': 0x8B, 'î': 0x8C, 'ì': 0x8D, 'Ä': 0x8E, 'Å': 0x8F,
  'É': 0x90, 'ô': 0x93, 'ö': 0x94, 'ò': 0x95, 'û': 0x96, 'ù': 0x97, 'Ö': 0x99, 'Ü': 0x9A,
  'á': 0xA0, 'í': 0xA1, 'ó': 0xA2, 'ú': 0xA3, 'ñ': 0xA4, 'Ñ': 0xA5, 'ª': 0xA6, 'º': 0xA7,
  '¿': 0xA8, '½': 0xAB, '¼': 0xAC, '¡': 0xAD, '«': 0xAE, '»': 0xAF,
  'Á': 0xB5, 'Â': 0xB6, 'À': 0xB7, 'ã': 0xC6, 'Ã': 0xC7,
  'Ê': 0xD2, 'Ë': 0xD3, 'È': 0xD4, 'Í': 0xD6, 'Î': 0xD7, 'Ï': 0xD8, 'Ì': 0xDE,
  'Ó': 0xE0, 'Ô': 0xE2, 'Ò': 0xE3, 'õ': 0xE4, 'Õ': 0xE5, 'Ú': 0xE9, 'Û': 0xEA, 'Ù': 0xEB,
  '¾': 0xF3, '°': 0xF8,
}));

// Sustitutos ASCII para lo que no existe en la página elegida
const ASCII_FALLBACK = {
  '½': '1/2', '¼': '1/4', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8',
  '“': '"', '”': '"', '«': '"', '»': '"', '‘': "'", '’': "'", '´': "'",
  '–': '-', '—': '-', '…': '...', '°': 'o', 'º': 'o', 'ª': 'a', '€': 'EUR', '×': 'x',
};

function charAllowed(ch, enc) {
  const c = ch.codePointAt(0);
  if (c >= 0x20 && c <= 0x7E) return true;
  if (enc === 'cp850')  return CP850.has(ch);
  if (enc === 'latin1') return c >= 0xA1 && c <= 0xFF;
  return false;
}

/* Texto de la base → texto imprimible en UNA línea lógica.
   Elimina TODO carácter de control (incl. ESC/GS/saltos de línea), así que
   el dato nunca puede inyectar comandos en la impresora. */
function cleanText(s, enc) {
  const str = String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ');
  let out = '';
  for (const ch of str) {
    if (charAllowed(ch, enc)) { out += ch; continue; }
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (base !== ch && /^[\x20-\x7E]+$/.test(base)) { out += base; continue; } // "ã" → "a"
    const fb = ASCII_FALLBACK[ch];
    if (fb) out += fb;
    // cualquier otra cosa (emojis, controles, otros alfabetos) se descarta
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

// Ticket armado (texto limpio + comandos) → bytes para la impresora
function encodeTicket(str, enc) {
  const bytes = new Uint8Array(str.length);
  let n = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0);
    if (c < 0x80) bytes[n++] = c;
    else if (enc === 'cp850' && CP850.has(ch)) bytes[n++] = CP850.get(ch);
    else if (enc === 'latin1' && c <= 0xFF) bytes[n++] = c;
    else bytes[n++] = 0x3F; // '?' — no debería pasar: cleanText ya filtró
  }
  return Buffer.from(bytes.buffer, 0, n);
}

/* ══════════════════════════════════════════════════════════════════════════
   PERFIL DE IMPRESIÓN
   ──────────────────────────────────────────────────────────────────────────
   Si el equipo en esa IP no interpreta ESC/POS (servidor de impresión,
   driver de Windows "solo texto", etc.) los comandos de negrita/tamaño se
   imprimían como letras ("E", "!", cuadraditos). Con "escpos": false el
   ticket sale como texto plano, sin ningún comando.
══════════════════════════════════════════════════════════════════════════ */
const ESC_INIT    = '\x1b\x40';
const BOLD_ON     = '\x1b\x45\x01', BOLD_OFF = '\x1b\x45\x00';
const SIZE_BIG    = '\x1d\x21\x11', SIZE_NORMAL = '\x1d\x21\x00'; // doble ancho+alto / normal
const CANCEL_KANJI = '\x1c\x2e';      // FS . — saca a las tiketeras chinas del modo GB18030
const CODEPAGE_850 = '\x1b\x74\x02';  // ESC t 2 — página de códigos PC850 (multilingüe)
const FEED_CUT    = '\n\n\n\x1d\x56\x41\x03';

function printProfile(job) {
  const imp = (job && job.impresora) || {};
  const own = CFG.perPrinter[String(imp.ip || '').trim()] || {};
  const pick = k => (own[k] !== undefined ? own[k] : CFG.print[k]);
  const escpos = pick('escpos') !== false;
  // Sin ESC/POS no se puede elegir página de códigos → por defecto sin tildes
  const enc = pick('codificacion') || (escpos ? 'cp850' : 'ascii');
  const panelCols = Math.floor(Number(imp.ancho)) || 48;
  const W = pick('columnas') || Math.min(MAX_COLS, Math.max(MIN_COLS, panelCols));
  return {
    W, escpos, enc,
    init:  escpos ? ESC_INIT + (enc === 'cp850' ? CANCEL_KANJI + CODEPAGE_850 : '') : '',
    end:   escpos ? FEED_CUT : '\n\n\n\n\n',
    bold:  s => (escpos ? BOLD_ON + s + BOLD_OFF : s),
    big:   s => (escpos ? SIZE_BIG + BOLD_ON + s + BOLD_OFF + SIZE_NORMAL : s),
    text:  s => cleanText(s, enc),
    // Texto plano: CRLF para que los equipos de "solo texto" no hagan escalera
    finish: s => (escpos ? s : s.replace(/\n/g, '\r\n')),
  };
}

/* ── Maquetación (todas las funciones reciben texto YA limpio) ─────────── */
// Parte el texto por palabras en líneas de `width` columnas como máximo.
// Una palabra más larga que el ancho se corta en pedazos (nunca desborda).
function wrapWords(str, width) {
  const w = Math.max(1, width);
  const out = []; let cur = '';
  for (let word of String(str).split(' ').filter(Boolean)) {
    while (word.length > w) {
      if (cur) { out.push(cur); cur = ''; }
      out.push(word.slice(0, w)); word = word.slice(w);
    }
    if (!word) continue;
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= w) cur += ' ' + word;
    else { out.push(cur); cur = word; }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}
const centerLine = (l, width) => ' '.repeat(Math.max(0, Math.floor((width - l.length) / 2))) + l;
const center = (str, width) => wrapWords(str, width).map(l => centerLine(l, width) + '\n').join('');
// izquierda …… derecha en `w` columnas; si no entra, se acorta la izquierda
function lr(a, b, w) {
  const right = b.slice(0, Math.max(0, w - 2));
  const left  = a.slice(0, Math.max(0, w - right.length - 1));
  return left + ' '.repeat(Math.max(1, w - left.length - right.length)) + right;
}
// "Etiqueta:          valor" — si el valor es largo baja a la(s) línea(s)
// siguiente(s), alineado a la derecha, en vez de desbordar el papel.
function kv(label, value, w) {
  const lines = wrapWords(value, Math.max(1, w - label.length - 1));
  return lines.map((l, i) => (i === 0 ? lr(label, l, w) : l.padStart(w))).join('\n') + '\n';
}

const hora = d => {
  const x = d ? new Date(d) : new Date();
  const h = x.getHours(), m = String(x.getMinutes()).padStart(2, '0');
  return `${(h % 12) || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
};
const fecha = d => (d ? new Date(d) : new Date()).toLocaleDateString('es-PE');

// Etiqueta de la mesa SIN limpiar (quien la imprime la pasa por P.text)
function mesaLabel(job) {
  const p = job.pedido || {};
  const n = Number(p.table_number) || 0;
  if (n <= 0) {
    let cliente = '';
    try { cliente = JSON.parse(p.notes || '{}').customerName || ''; } catch (_) {}
    return `${p.zone || 'Para llevar'}${cliente ? ' - ' + cliente : ''}`;
  }
  const unidas = Array.isArray(job.mesas_unidas) ? job.mesas_unidas : [];
  return unidas.length ? `${n} (+${unidas.join(',+')})` : String(n);
}

// Nombre para el cliente: sin porciones entre paréntesis, CON el tamaño.
function itemName(it) {
  const raw = String((it && it.name) || '?');
  if (it && typeof it.id === 'string' && it.id.includes('~')) {
    const m = /^(.*)\(([^()]*)\)\s*$/.exec(raw);
    if (m) return `${m[1].replace(/\s*\(.*?\)/g, '').trim()} ${m[2].trim()}`.trim();
  }
  return raw.replace(/\s*\(.*?\)/g, '').trim() || '?';
}

// Envases descartables del pedido (entero 0–200; nunca texto libre)
function packagingCount(p) {
  const c = Math.floor(Number(p && p.packaging_count) || 0);
  return c > 0 && c <= 200 ? c : 0;
}

/* ── Tickets ───────────────────────────────────────────────────────────── */
function buildComanda(job, P) {
  const W = P.W;
  const T = P.text;
  const p = job.pedido || {};
  const items = Array.isArray(job.items) ? job.items.filter(i => i && typeof i === 'object') : [];
  const n = job.round_n || 1;
  let s = P.init + '='.repeat(W) + '\n';
  s += P.bold(center(n > 1 ? `** AMPLIACION - RONDA ${n} **` : '** NUEVA COMANDA - RONDA 1 **', W));
  if ((job.impresoras_activas || 1) > 1) s += P.bold(center(`>>> ${T(job.impresora.nombre).toUpperCase()} <<<`, W));
  s += '='.repeat(W) + '\n';
  // Letra doble solo con ESC/POS: ocupa 2 columnas por carácter
  s += P.big(`MESA ${T(mesaLabel(job))}`.slice(0, P.escpos ? Math.floor(W / 2) : W)) + '\n';
  s += `ZONA: ${T(p.zone || 'Salon').toUpperCase()}`.slice(0, W) + '\n';
  // Delivery: teléfono y dirección para quien empaca/despacha (texto limpio
  // por T(): sin caracteres de control; la dirección, máx. 4 líneas).
  if (String(p.zone || '') === 'Delivery') {
    let info = {};
    try { info = JSON.parse(p.notes || '{}') || {}; } catch (_) { info = {}; }
    if (info && typeof info.phone === 'string' && info.phone.trim()) s += kv('TEL:', T(info.phone), W);
    if (info && typeof info.address === 'string' && info.address.trim()) {
      s += P.bold(wrapWords(`DIR: ${T(info.address).toUpperCase()}`, W).slice(0, 4).join('\n')) + '\n';
    }
  }
  s += lr(`MESERO: ${T(p.waiter_name || '-').toUpperCase()}`, hora(), W) + '\n';
  if (n > 1) s += P.bold('SOLO ITEMS NUEVOS DE ESTA RONDA') + '\n';
  s += '-'.repeat(W) + '\n';
  if (!items.length) s += '  (SIN PRODUCTOS)\n';
  items.forEach((it, i) => {
    const qty = `${Math.max(1, Math.floor(Number(it.qty) || 1))} UNI. `;
    const nameLines = wrapWords(T(it.name || '?').toUpperCase(), W - qty.length);
    s += P.bold(nameLines.map((l, k) => (k ? ' '.repeat(qty.length) : qty) + l).join('\n')) + '\n';
    if (it.portionTag) s += wrapWords(`>> ${T(it.portionTag)}`, W - 2).map(l => '  ' + l + '\n').join('');
    if (it.note) s += P.bold(wrapWords(`* NOTA: ${T(it.note).toUpperCase()}`, W - 2).slice(0, 6).map(l => '  ' + l).join('\n')) + '\n';
    if (i < items.length - 1) s += '\n';
  });
  s += '-'.repeat(W) + '\n';
  const pkc = packagingCount(p);
  if (pkc > 0) s += P.bold(center(`*** PARA LLEVAR: ${pkc} ENVASE${pkc !== 1 ? 'S' : ''} ***`, W));
  s += `TOTAL ITEMS: ${items.reduce((a, it) => a + (Math.floor(Number(it.qty) || 1)), 0)}\n`;
  s += '='.repeat(W) + '\n';
  return P.finish(s + P.end);
}

/* PRE-CUENTA — los cálculos (platos, envases, total, subtotal, IGV) son
   EXACTAMENTE los mismos de antes; solo cambió la maquetación:
     · columnas fijas: [cant.] [nombre del plato] [importe alineado a la derecha]
     · el nombre largo baja a la línea siguiente (sangrado), nunca empuja el
       precio fuera del papel ni se corta a media palabra
     · todos los importes quedan en la misma columna */
function buildPrecuenta(job, P) {
  const W = P.W;
  const T = P.text;
  const HALF = Math.floor(W / 2);
  const p = job.pedido || {};
  const neg = job.negocio || {};
  const items = (Array.isArray(p.items) ? p.items : []).filter(i => i && typeof i === 'object' && Number(i.qty) > 0);
  const platos = items.reduce((a, it) => a + (Number(it.price) || 0) * (Number(it.qty) || 0), 0);
  const pkc = packagingCount(p);
  const pku = Number(p.packaging_unit) >= 0 && Number(p.packaging_unit) <= 100 ? Number(p.packaging_unit) : 0;
  const pkt = Math.round(pkc * pku * 100) / 100;
  const total = Math.round((platos + pkt) * 100) / 100;
  const subtotal = total / 1.18, igv = total - subtotal;

  const line = '='.repeat(W) + '\n';
  const dash = '-'.repeat(W) + '\n';

  /* Encabezado del negocio */
  let s = P.init + line;
  const bizName = T(neg.nombre || 'Restaurante').toUpperCase();
  s += P.escpos ? P.big(center(bizName, HALF)) : center(bizName, W);
  if (neg.direccion) s += center(T(neg.direccion), W);
  if (neg.documento) s += center(`${neg.tipo_documento === 'DNI' ? 'DNI' : 'RUC'}: ${T(neg.documento)}`, W);
  s += line;

  /* Datos de la mesa */
  s += P.bold(centerLine('PRE-CUENTA', W)) + '\n';
  s += kv('Mesa:', T(mesaLabel(job)), W);
  s += kv('Zona:', T(p.zone || 'Salon'), W);
  if (p.waiter_name) s += kv('Mesero:', T(p.waiter_name), W);
  s += kv('Fecha:', `${fecha()} ${hora()}`, W);
  s += dash;

  /* Detalle de platos */
  const rows = items.map(it => {
    const qty = Math.floor(Number(it.qty) || 1);
    return {
      pre:   `${qty} UNI. `,
      name:  T(itemName(it)) || '?',
      price: `S/${((Number(it.price) || 0) * qty).toFixed(2)}`,
      note:  it.note ? T(it.note) : '',
    };
  });
  const preW   = Math.max(0, ...rows.map(r => r.pre.length));
  const priceW = Math.max(0, ...rows.map(r => r.price.length));
  const nameW  = W - preW - 1 - priceW;   // 1 = espacio mínimo antes del importe
  for (const r of rows) {
    let block;
    if (nameW >= 8) {
      // [cant.][nombre…………………] [importe] — importe en la 1.ª línea
      const lines = wrapWords(r.name, nameW);
      block = lines.map((l, i) =>
        (i === 0 ? r.pre.padEnd(preW) : ' '.repeat(preW)) +
        (i === 0 ? l.padEnd(nameW) + ' ' + r.price.padStart(priceW) : l)
      ).join('\n');
    } else {
      // Papel muy angosto: nombre a todo el ancho y el importe debajo, a la derecha
      const lines = wrapWords(r.pre + r.name, W);
      block = lines.join('\n') + '\n' + r.price.padStart(W);
    }
    s += P.bold(block) + '\n';
    if (r.note) {
      const ind = Math.min(preW, 4) || 2;
      s += wrapWords(`* ${r.note}`, W - ind).slice(0, 6).map(l => ' '.repeat(ind) + l + '\n').join('');
    }
  }

  /* Envases y totales */
  if (pkc > 0) {
    s += P.bold(lr(`${pkc} ENVASE${pkc !== 1 ? 'S' : ''} x S/${pku.toFixed(2)}`, `S/${pkt.toFixed(2)}`, W)) + '\n';
    s += dash;
    s += lr('Platos:', `S/${platos.toFixed(2)}`, W) + '\n';
    s += lr(`Envases (${pkc}):`, `S/${pkt.toFixed(2)}`, W) + '\n';
  }
  s += dash;
  s += lr('Subtotal:', `S/${subtotal.toFixed(2)}`, W) + '\n';
  s += lr('IGV 18%:', `S/${igv.toFixed(2)}`, W) + '\n';
  s += line;
  const totStr = `S/${total.toFixed(2)}`;
  s += (P.escpos && 'TOTAL:'.length + 1 + totStr.length <= HALF)
    ? P.big(lr('TOTAL:', totStr, HALF)) + '\n'   // letra doble: media línea
    : P.bold(lr('TOTAL:', totStr, W)) + '\n';
  s += line;
  s += center('Gracias! Vuelva pronto!', W);
  return P.finish(s + P.end);
}

/* ── Envío a la tiketera por TCP (puerto 9100) ─────────────────────────── */
function sendToPrinter(ip, port, data) {
  return new Promise((resolve, reject) => {
    const sock = new net.Socket();
    let done = false;
    const finish = err => { if (done) return; done = true; sock.destroy(); err ? reject(err) : resolve(); };
    sock.setTimeout(TCP_TIMEOUT);
    sock.connect(port, ip, () => {
      sock.write(data, err => {
        if (err) return finish(err);
        setTimeout(() => finish(null), 300); // da tiempo a la tiketera antes de cerrar
      });
    });
    sock.on('timeout', () => finish(new Error(`Sin respuesta de ${ip}:${port}`)));
    sock.on('error', finish);
  });
}

/* ── Bucle principal ───────────────────────────────────────────────────── */
let busy = false, lastError = '';
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const jobs = await rpc('agente_tomar_trabajos', { p_token: CFG.token, p_max: 5, p_version: VERSION });
    if (lastError) { console.log('✓ Conexión con el sistema recuperada'); lastError = ''; }
    for (const job of Array.isArray(jobs) ? jobs : []) {
      let ok = false, errMsg = null;
      try {
        if (!job.impresora || !job.impresora.ip) throw new Error('El trabajo no tiene impresora');
        const st = String((job.pedido && job.pedido.status) || '').toLowerCase();
        if (!job.pedido || st === 'anulado') { ok = true; } // pedido anulado/eliminado: no se imprime
        else if (job.tipo === 'comanda' && !(Array.isArray(job.items) && job.items.length)) { ok = true; }
        else {
          const P = printProfile(job);
          const text = job.tipo === 'precuenta' ? buildPrecuenta(job, P) : buildComanda(job, P);
          await sendToPrinter(job.impresora.ip, job.impresora.puerto || 9100, encodeTicket(text, P.enc));
          ok = true;
          console.log(`[${hora()}] ✓ ${job.tipo} Mesa ${mesaLabel(job)} → ${job.impresora.nombre} (${job.impresora.ip})`);
        }
      } catch (e) {
        errMsg = e.message || String(e);
        console.error(`[${hora()}] ✗ ${job.tipo} → ${job.impresora && job.impresora.nombre}: ${errMsg}`);
      }
      try { await rpc('agente_resultado', { p_token: CFG.token, p_trabajo: job.id, p_ok: ok, p_error: errMsg }); }
      catch (e) { console.error('No se pudo informar el resultado:', e.message); }
    }
  } catch (e) {
    const msg = e.message || String(e);
    if (msg !== lastError) {
      console.error(`[${hora()}] ✗ ${/TOKEN_INVALIDO/.test(msg) ? 'Token inválido: genera uno nuevo en el panel admin.' : 'Sin conexión con el sistema: ' + msg}`);
      lastError = msg;
    }
  } finally {
    busy = false;
  }
}

// Exportado solo para pruebas (node -e "require('./print-agent.js')" con
// PRINT_AGENT_TEST=1 no arranca el bucle ni se conecta a nada).
if (process.env.PRINT_AGENT_TEST === '1') {
  module.exports = { buildPrecuenta, buildComanda, printProfile, cleanText, encodeTicket, wrapWords };
} else {
  console.log('═══════════════════════════════════════════');
  console.log(` Agente de impresión por red v${VERSION}`);
  console.log(' Deja esta ventana abierta durante el servicio.');
  console.log('═══════════════════════════════════════════');
  tick();
  setInterval(tick, POLL_MS);
}
