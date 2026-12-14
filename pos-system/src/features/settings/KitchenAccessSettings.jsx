import { useState, useEffect, useCallback } from 'react'
import { DB } from '@/services/supabase'
import { useAuth } from '@/features/auth/AuthContext'
import { AlertTriangle, KeyRound, Loader2, Save, Eye, EyeOff, CheckCircle2 } from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   AJUSTES → ACCESO DE COCINA
   ══════════════════════════════════════════════════════════════════
   Usuario y clave con los que entra cocina.html. Se guardan CIFRADOS en
   la base de datos (migracion-acceso-cocina.sql) — nunca en el código.
   Al cambiar la clave, todas las pantallas de cocina abiertas se cierran
   solas y deben entrar con la nueva.
══════════════════════════════════════════════════════════════════ */

const ERRORES = {
  NOT_ALLOWED:      'Solo el administrador puede cambiar el acceso de cocina.',
  USUARIO_INVALIDO: 'El usuario debe tener de 3 a 30 caracteres: letras, números, punto, guion o guion bajo.',
  CLAVE_INVALIDA:   'La clave debe tener entre 6 y 64 caracteres.',
}
function errMsg(err) {
  const msg = String(err?.message || '')
  if (err?.code === 'PGRST202' || /could not find the function/i.test(msg)) {
    return 'Falta activar esta función: ejecuta migracion-acceso-cocina.sql en Supabase.'
  }
  const k = Object.keys(ERRORES).find(x => msg.includes(x))
  return k ? ERRORES[k] : (msg || 'Error desconocido')
}

const labelStyle = {
  display: 'block', fontSize: 9, fontWeight: 700, letterSpacing: 1.5,
  textTransform: 'uppercase', color: 'var(--fog)', marginBottom: 4,
}
const inputStyle = {
  width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
  borderRadius: 8, padding: '8px 10px', color: 'var(--snow)',
  fontSize: 13, outline: 'none', boxSizing: 'border-box',
}

export default function KitchenAccessSettings() {
  const { user } = useAuth()
  const [info, setInfo]       = useState(null)   // { usuario, es_inicial, updated_at, bloqueado }
  const [loadErr, setLoadErr] = useState('')
  const [usuario, setUsuario] = useState('')
  const [clave, setClave]     = useState('')
  const [clave2, setClave2]   = useState('')
  const [show, setShow]       = useState(false)
  const [busy, setBusy]       = useState(false)
  const [msg, setMsg]         = useState(null)   // { ok, text }

  const load = useCallback(async () => {
    try {
      const data = await DB.getCocinaAcceso()
      setInfo(data || null)
      setUsuario(data?.usuario || '')
      setLoadErr('')
    } catch (err) {
      setLoadErr(errMsg(err))
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function guardar() {
    if (busy) return
    const u = usuario.trim().toLowerCase()
    if (!/^[a-z0-9._-]{3,30}$/.test(u)) { setMsg({ ok: false, text: ERRORES.USUARIO_INVALIDO }); return }
    if (clave.length < 6 || clave.length > 64) { setMsg({ ok: false, text: ERRORES.CLAVE_INVALIDA }); return }
    if (clave !== clave2) { setMsg({ ok: false, text: 'Las dos claves no coinciden.' }); return }
    if (!window.confirm('¿Cambiar el acceso de cocina?\n\nTodas las pantallas de cocina abiertas se cerrarán y deberán entrar con la nueva clave.')) return
    setBusy(true); setMsg(null)
    try {
      await DB.setCocinaAcceso(u, clave)
      DB.logAudit({
        actorId: user?.uid, actorName: user?.name, action: 'kitchen_access_change',
        entity: 'cocina_acceso', entityId: '1', detail: { usuario: u },
      })
      setClave(''); setClave2('')
      setMsg({ ok: true, text: `Listo. Cocina ahora entra con el usuario "${u}" y la clave nueva.` })
      load()
    } catch (err) {
      setMsg({ ok: false, text: errMsg(err) })
    } finally {
      setBusy(false)
    }
  }

  if (loadErr) {
    return (
      <div style={{ fontSize: 12, color: '#B7791F', display: 'flex', gap: 6, lineHeight: 1.5 }}>
        <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }}/> {loadErr}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--fog)', lineHeight: 1.5 }}>
        Usuario y clave para entrar a la pantalla de cocina. Se guardan cifrados en la base de datos:
        nadie puede verlos, ni siquiera desde el código de la página.
      </div>

      {info?.es_inicial && (
        <div style={{
          padding: '8px 10px', borderRadius: 8, fontSize: 11, lineHeight: 1.5,
          background: 'rgba(192,57,43,.08)', border: '1px solid rgba(192,57,43,.3)', color: '#C0392B',
          display: 'flex', gap: 6,
        }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }}/>
          <span>Cocina todavía usa la <strong>clave inicial</strong>, que estuvo escrita en el código
          y otras personas pueden conocer. Cámbiala ahora.</span>
        </div>
      )}
      {info?.bloqueado && (
        <div style={{ fontSize: 11, color: '#B7791F' }}>
          ⚠ El login de cocina está bloqueado unos minutos por intentos fallidos. Guardar una clave nueva lo desbloquea.
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
        <div>
          <label style={labelStyle}>Usuario</label>
          <input value={usuario} maxLength={30} autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={e => { setUsuario(e.target.value); setMsg(null) }} style={inputStyle}/>
        </div>
        <div>
          <label style={labelStyle}>Clave nueva</label>
          <input type={show ? 'text' : 'password'} value={clave} maxLength={64} autoComplete="new-password"
            onChange={e => { setClave(e.target.value); setMsg(null) }} placeholder="Mínimo 6 caracteres" style={inputStyle}/>
        </div>
        <div>
          <label style={labelStyle}>Repite la clave</label>
          <input type={show ? 'text' : 'password'} value={clave2} maxLength={64} autoComplete="new-password"
            onChange={e => { setClave2(e.target.value); setMsg(null) }}
            onKeyDown={e => { if (e.key === 'Enter') guardar() }} style={inputStyle}/>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={guardar} disabled={busy} style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px',
          borderRadius: 'var(--r2)', border: 'none', fontWeight: 800, fontSize: 12,
          background: '#8A6418', color: '#fff',
          cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? .7 : 1,
        }}>
          {busy ? <Loader2 size={13} className="anim-spin"/> : <Save size={13}/>} Guardar acceso
        </button>
        <button type="button" onClick={() => setShow(s => !s)} style={{
          display: 'inline-flex', alignItems: 'center', gap: 5, padding: '7px 12px',
          borderRadius: 'var(--r2)', border: '1px solid var(--line2)', background: 'transparent',
          color: 'var(--fog)', fontSize: 11, fontWeight: 700, cursor: 'pointer',
        }}>{show ? <EyeOff size={12}/> : <Eye size={12}/>} {show ? 'Ocultar' : 'Mostrar'}</button>
        {info?.updated_at && !info?.es_inicial && (
          <span style={{ fontSize: 10, color: 'var(--fog)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <KeyRound size={11}/> Último cambio: {new Date(info.updated_at).toLocaleString('es-PE')}
          </span>
        )}
      </div>

      {msg && (
        <div style={{ fontSize: 12, fontWeight: 700, color: msg.ok ? '#2E8556' : '#C0392B', display: 'flex', gap: 5, alignItems: 'center' }}>
          {msg.ok ? <CheckCircle2 size={13}/> : <AlertTriangle size={13}/>} {msg.text}
        </div>
      )}
    </div>
  )
}
