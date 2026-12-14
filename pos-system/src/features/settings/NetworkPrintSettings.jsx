import { useState, useEffect, useCallback } from 'react'
import { DB, SUPABASE_PUBLIC_URL, SUPABASE_PUBLIC_KEY } from '@/services/supabase'
import { useInventory } from '@/features/inventory/InventoryContext'
import { useAuth } from '@/features/auth/AuthContext'
import {
  AlertTriangle, Loader2, Save, Plus, Trash2, Pencil, RotateCw, Copy, KeyRound, Wifi, WifiOff, Check,
} from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   AJUSTES → IMPRESIÓN POR RED (Wi-Fi / LAN)
   ══════════════════════════════════════════════════════════════════
   1. Registrar las tiketeras de red (IP fija, puerto 9100).
   2. Generar el TOKEN del agente y configurarlo en la PC del local
      (print-agent.js). El token se guarda con hash: se muestra UNA vez.
   3. Ver si el agente está en línea y los trabajos que fallaron.
   Mientras no haya impresoras activas o el agente esté apagado, los
   meseros siguen imprimiendo por Bluetooth / navegador como siempre.
   (migracion-mejoras-local.sql)
══════════════════════════════════════════════════════════════════ */

const IP_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
const EMPTY = { id: null, nombre: '', ip: '', puerto: 9100, ancho: 48, categorias: [], principal: false, activa: true }

const labelStyle = {
  display: 'block', fontSize: 9, fontWeight: 700, letterSpacing: 1.5,
  textTransform: 'uppercase', color: 'var(--fog)', marginBottom: 4,
}
const inputStyle = {
  width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
  borderRadius: 8, padding: '8px 10px', color: 'var(--snow)',
  fontSize: 12, outline: 'none', boxSizing: 'border-box',
}
const btn = (bg, color = '#fff') => ({
  display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 12px',
  borderRadius: 'var(--r2)', border: bg === 'transparent' ? '1px solid var(--line2)' : 'none',
  background: bg, color, fontSize: 11, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap',
})

function errMsg(err) {
  const msg = String(err?.message || '')
  if (/impresoras_red|trabajos_impresion|get_agente_estado|could not find|does not exist/i.test(msg) || err?.code === 'PGRST202' || err?.code === '42P01') {
    return 'Falta activar esta función: ejecuta migracion-mejoras-local.sql en Supabase.'
  }
  if (/impresoras_red_una_principal|duplicate key/i.test(msg)) return 'Ya hay otra impresora principal. Vuelve a intentarlo.'
  if (/NOT_ALLOWED/.test(msg)) return 'Solo el administrador puede hacer esto.'
  return msg || 'Error desconocido'
}

function nuevoToken() {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export default function NetworkPrintSettings() {
  const { effectiveCategories = [] } = useInventory() || {}
  const { user } = useAuth()
  const cats = effectiveCategories.filter(c => c !== 'Todos')

  const [printers, setPrinters] = useState([])
  const [estado, setEstado]     = useState(null)
  const [jobs, setJobs]         = useState([])
  const [loadErr, setLoadErr]   = useState('')
  const [form, setForm]         = useState(null)   // impresora en edición
  const [busy, setBusy]         = useState(false)
  const [msg, setMsg]           = useState(null)
  const [token, setToken]       = useState('')     // se muestra una sola vez
  const [copied, setCopied]     = useState(false)

  const load = useCallback(async () => {
    try {
      const [p, e, j] = await Promise.all([DB.getImpresorasRed(), DB.getAgenteEstado(), DB.getTrabajosImpresion(25)])
      setPrinters(p); setEstado(e); setJobs(j); setLoadErr('')
    } catch (err) {
      setLoadErr(errMsg(err))
    }
  }, [])

  useEffect(() => {
    load()
    const id = setInterval(load, 10000)
    return () => clearInterval(id)
  }, [load])

  async function guardar() {
    if (busy || !form) return
    const nombre = form.nombre.trim()
    const ip = form.ip.trim()
    const puerto = Math.floor(Number(form.puerto))
    if (!nombre || nombre.length > 40) { setMsg({ ok: false, text: 'Escribe un nombre (ej. Cocina, Barra).' }); return }
    if (!IP_RE.test(ip)) { setMsg({ ok: false, text: 'La IP no es válida (ej. 192.168.1.50).' }); return }
    if (!(puerto >= 1 && puerto <= 65535)) { setMsg({ ok: false, text: 'El puerto no es válido (normalmente 9100).' }); return }
    setBusy(true); setMsg(null)
    try {
      await DB.saveImpresoraRed({ ...form, nombre, ip, puerto, ancho: Number(form.ancho) || 48 })
      DB.logAudit({ actorId: user?.uid, actorName: user?.name, action: 'printer_net_save', entity: 'impresoras_red', entityId: form.id || 'nueva', detail: { nombre, ip } })
      setForm(null)
      setMsg({ ok: true, text: `Impresora "${nombre}" guardada.` })
      load()
    } catch (err) {
      setMsg({ ok: false, text: errMsg(err) })
    } finally {
      setBusy(false)
    }
  }

  async function eliminar(p) {
    if (!window.confirm(`¿Quitar la impresora "${p.nombre}"? Sus trabajos pendientes se cancelan.`)) return
    try { await DB.deleteImpresoraRed(p.id); load() }
    catch (err) { setMsg({ ok: false, text: errMsg(err) }) }
  }

  async function generarToken() {
    if (estado?.configurado && !window.confirm('Ya hay un agente configurado. Si generas un token nuevo, el agente actual deja de funcionar hasta que le pongas el nuevo. ¿Continuar?')) return
    const t = nuevoToken()
    setBusy(true); setMsg(null)
    try {
      await DB.setAgenteToken(t)
      DB.logAudit({ actorId: user?.uid, actorName: user?.name, action: 'print_agent_token', entity: 'agente_impresion', entityId: '1', detail: {} })
      setToken(t)
      load()
    } catch (err) {
      setMsg({ ok: false, text: errMsg(err) })
    } finally {
      setBusy(false)
    }
  }

  const configJson = token ? JSON.stringify({ supabaseUrl: SUPABASE_PUBLIC_URL, anonKey: SUPABASE_PUBLIC_KEY, token }, null, 2) : ''

  async function copiar() {
    try { await navigator.clipboard.writeText(configJson); setCopied(true); setTimeout(() => setCopied(false), 2500) }
    catch (_) { setMsg({ ok: false, text: 'No se pudo copiar: selecciona el texto y cópialo a mano.' }) }
  }

  async function reintentar(id) {
    try { await DB.reintentarTrabajoImpresion(id); load() }
    catch (err) { setMsg({ ok: false, text: errMsg(err) }) }
  }

  if (loadErr) {
    return (
      <div style={{ fontSize: 12, color: '#B7791F', display: 'flex', gap: 6, lineHeight: 1.5 }}>
        <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }}/> {loadErr}
      </div>
    )
  }

  const enLinea = !!estado?.en_linea
  const activas = printers.filter(p => p.activa).length
  const fallidos = jobs.filter(j => j.estado === 'error')
  const nombreImpresora = id => printers.find(p => p.id === id)?.nombre || '—'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: 11, color: 'var(--fog)', lineHeight: 1.5 }}>
        Imprime comandas y pre-cuentas en tiketeras conectadas al router (cable o Wi-Fi), desde cualquier
        parte del local. Necesita el <strong>agente de impresión</strong> encendido en una PC del local.
        Si no está activo, los meseros imprimen por Bluetooth como siempre.
      </div>

      {/* Estado */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8,
        background: enLinea && activas ? 'rgba(46,133,86,.08)' : 'rgba(183,121,31,.08)',
        border: `1px solid ${enLinea && activas ? 'rgba(46,133,86,.3)' : 'rgba(183,121,31,.3)'}`,
        fontSize: 12, fontWeight: 700, color: enLinea && activas ? '#2E8556' : '#B7791F',
      }}>
        {enLinea ? <Wifi size={14}/> : <WifiOff size={14}/>}
        {enLinea && activas ? `Activo · ${activas} impresora${activas > 1 ? 's' : ''} · agente en línea`
          : !estado?.configurado ? 'Agente sin configurar'
          : !enLinea ? 'Agente apagado o sin conexión — se usa Bluetooth'
          : 'No hay impresoras de red activas'}
      </div>

      {/* Impresoras */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <span style={labelStyle}>Tiketeras de red</span>
          {!form && <button onClick={() => { setForm({ ...EMPTY, principal: printers.length === 0 }); setMsg(null) }} style={btn('var(--amber)')}><Plus size={12}/> Agregar</button>}
        </div>
        {printers.length === 0 && !form && (
          <div style={{ fontSize: 11, color: 'var(--fog)' }}>Aún no hay tiketeras de red.</div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {printers.map(p => (
            <div key={p.id} style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8,
              background: 'var(--ink3)', border: '1px solid var(--line)', opacity: p.activa ? 1 : .55,
            }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--snow)' }}>
                  {p.nombre} {p.principal && <span style={{ fontSize: 9, color: 'var(--amber)', marginLeft: 4 }}>PRINCIPAL</span>}
                  {!p.activa && <span style={{ fontSize: 9, color: 'var(--fog)', marginLeft: 4 }}>(desactivada)</span>}
                </div>
                <div style={{ fontSize: 10, color: 'var(--fog)' }}>
                  {p.ip}:{p.puerto} · {p.ancho} col. · {p.principal ? 'pre-cuentas y todo lo demás' : (p.categorias?.length ? p.categorias.join(', ') : 'sin categorías')}
                </div>
              </div>
              <button title="Editar" onClick={() => { setForm({ ...p, categorias: p.categorias || [] }); setMsg(null) }} style={btn('transparent', 'var(--amber)')}><Pencil size={12}/></button>
              <button title="Quitar" onClick={() => eliminar(p)} style={btn('transparent', '#C0392B')}><Trash2 size={12}/></button>
            </div>
          ))}
        </div>

        {form && (
          <div style={{ border: '1px dashed var(--line2)', borderRadius: 10, padding: 10, marginTop: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
              <div><label style={labelStyle}>Nombre</label>
                <input value={form.nombre} maxLength={40} placeholder="Cocina" onChange={e => setForm(f => ({ ...f, nombre: e.target.value }))} style={inputStyle}/></div>
              <div><label style={labelStyle}>IP fija</label>
                <input value={form.ip} maxLength={15} placeholder="192.168.1.50" onChange={e => setForm(f => ({ ...f, ip: e.target.value }))} style={inputStyle}/></div>
              <div><label style={labelStyle}>Puerto</label>
                <input type="number" value={form.puerto} onChange={e => setForm(f => ({ ...f, puerto: e.target.value }))} style={inputStyle}/></div>
              <div><label style={labelStyle}>Papel</label>
                <select value={form.ancho} onChange={e => setForm(f => ({ ...f, ancho: Number(e.target.value) }))} style={inputStyle}>
                  <option value={32}>58 mm (32 col.)</option>
                  <option value={42}>80 mm (42 col.)</option>
                  <option value={48}>80 mm (48 col.)</option>
                </select></div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--snow)', marginTop: 8, cursor: 'pointer' }}>
              <input type="checkbox" checked={form.principal} onChange={e => setForm(f => ({ ...f, principal: e.target.checked }))}/>
              Principal (recibe las pre-cuentas y los platos sin categoría asignada)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--snow)', marginTop: 4, cursor: 'pointer' }}>
              <input type="checkbox" checked={form.activa} onChange={e => setForm(f => ({ ...f, activa: e.target.checked }))}/>
              Activa
            </label>
            {!form.principal && (
              <div style={{ marginTop: 8 }}>
                <label style={labelStyle}>Categorías que imprime (ej. Bebidas → Barra)</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {cats.map(c => {
                    const on = form.categorias.includes(c)
                    return (
                      <button key={c} type="button"
                        onClick={() => setForm(f => ({ ...f, categorias: on ? f.categorias.filter(x => x !== c) : [...f.categorias, c] }))}
                        style={{ ...btn(on ? 'var(--amber)' : 'transparent', on ? '#fff' : 'var(--mist)'), padding: '4px 10px' }}>
                        {on && <Check size={11}/>} {c}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button onClick={guardar} disabled={busy} style={btn('#8A6418')}>
                {busy ? <Loader2 size={12} className="anim-spin"/> : <Save size={12}/>} Guardar
              </button>
              <button onClick={() => setForm(null)} style={btn('transparent', 'var(--fog)')}>Cancelar</button>
            </div>
          </div>
        )}
      </div>

      {/* Agente */}
      <div>
        <span style={labelStyle}>Agente de impresión (PC del local)</span>
        <div style={{ fontSize: 11, color: 'var(--fog)', lineHeight: 1.6, marginBottom: 6 }}>
          1. Instala Node.js en la PC del local. 2. Copia <code>print-agent.js</code> a una carpeta.
          3. Genera el token, guarda la configuración como <code>print-agent.config.json</code> en esa carpeta.
          4. Ejecuta <code>node print-agent.js</code> y deja la ventana abierta.
          {estado?.ultimo_ping && <> · Última señal: {new Date(estado.ultimo_ping).toLocaleTimeString('es-PE')}</>}
        </div>
        <button onClick={generarToken} disabled={busy} style={btn('var(--ink4, #3D3934)')}>
          <KeyRound size={12}/> {estado?.configurado ? 'Generar token nuevo' : 'Generar token del agente'}
        </button>
        {token && (
          <div style={{ marginTop: 8, border: '1px solid rgba(192,57,43,.35)', borderRadius: 8, padding: 10, background: 'rgba(192,57,43,.05)' }}>
            <div style={{ fontSize: 11, color: '#C0392B', fontWeight: 700, marginBottom: 6 }}>
              Copia esto AHORA en print-agent.config.json — por seguridad no se volverá a mostrar.
              No lo compartas: con él se pueden tomar trabajos de impresión.
            </div>
            <pre style={{ fontSize: 10, background: 'var(--ink3)', padding: 8, borderRadius: 6, overflowX: 'auto', margin: 0, userSelect: 'all' }}>{configJson}</pre>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button onClick={copiar} style={btn('var(--amber)')}>{copied ? <Check size={12}/> : <Copy size={12}/>} {copied ? 'Copiado' : 'Copiar'}</button>
              <button onClick={() => setToken('')} style={btn('transparent', 'var(--fog)')}>Ya lo guardé</button>
            </div>
          </div>
        )}
      </div>

      {/* Trabajos con error */}
      {fallidos.length > 0 && (
        <div>
          <span style={labelStyle}>Impresiones fallidas (recientes)</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {fallidos.slice(0, 10).map(j => (
              <div key={j.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, padding: '5px 8px', background: 'var(--ink3)', borderRadius: 6 }}>
                <span style={{ flex: 1, minWidth: 0, color: 'var(--mist)' }}>
                  {j.tipo === 'precuenta' ? 'Pre-cuenta' : `Comanda ronda ${j.round_n}`} → {nombreImpresora(j.impresora_id)} ·{' '}
                  {new Date(j.created_at).toLocaleTimeString('es-PE')} · <span style={{ color: '#C0392B' }}>{j.error || 'error'}</span>
                </span>
                <button onClick={() => reintentar(j.id)} style={btn('transparent', 'var(--amber)')}><RotateCw size={11}/> Reintentar</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {msg && (
        <div style={{ fontSize: 12, fontWeight: 700, color: msg.ok ? '#2E8556' : '#C0392B' }}>{msg.text}</div>
      )}
    </div>
  )
}
