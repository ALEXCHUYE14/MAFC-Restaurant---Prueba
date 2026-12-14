import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from './AuthContext'
import { useBusiness, startBusinessSync, businessLocality } from '@/services/businessConfig'

export default function LoginPage() {
  // Localidad (p. ej. "Catacaos, Piura") tomada de la dirección de Ajustes.
  // negocio_config es de lectura pública: se puede leer sin sesión.
  const { business } = useBusiness()
  const locality = businessLocality(business)
  useEffect(() => { startBusinessSync() }, [])

  const { login }   = useAuth()
  const navigate    = useNavigate()
  const [user,     setUser]     = useState('')
  const [password, setPassword] = useState('')
  const [error,    setError]    = useState('')
  const [loading,  setLoading]  = useState(false)
  const [showPass, setShowPass] = useState(false)
  const [focused,  setFocused]  = useState(null)

  async function handleSubmit(e) {
    e.preventDefault()
    if (!user.trim() || !password) { setError('Ingresa usuario y contraseña'); return }
    setError('')
    setLoading(true)
    try {
      await login(user.trim(), password)
      navigate('/admin')
    } catch (err) {
      setError(err.message || 'Credenciales incorrectas')
    } finally {
      setLoading(false)
    }
  }

  // ── Solo presentación (no afecta el inicio de sesión) ──
  const [capsOn, setCapsOn] = useState(false)
  const checkCaps = e => { try { setCapsOn(!!e.getModifierState?.('CapsLock')) } catch { /* sin soporte */ } }
  const today = (() => {
    const d = new Date().toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' })
    return d.charAt(0).toUpperCase() + d.slice(1)
  })()

  return (
    <div className="ml-root">
      <style>{CSS}</style>

      {/* ── Marca: foto de platos con velo uva para que el texto se lea ── */}
      <aside className="ml-brand" aria-hidden="true">
        <div className="ml-brand-top">
          <span className="ml-logo"><img src="/img/logo/logo.png" alt="" /></span>
        </div>
        <div className="ml-brand-body">
          <h2 className="ml-brand-title">Panel de administración</h2>
          <p className="ml-brand-text">Pedidos, caja, stock y personal del restaurante en un solo lugar.</p>
        </div>
        <div className="ml-brand-foot">
          <span>{today}</span>
          {locality && <span>{locality}</span>}
        </div>
      </aside>

      {/* ── Formulario ── */}
      <main className="ml-main">
        <div className="ml-form-wrap">
          <h1 className="ml-title">Inicia sesión</h1>
          <p className="ml-sub">Usa el correo y la contraseña de tu cuenta de administrador.</p>

          <form onSubmit={handleSubmit} noValidate>
            <label className="ml-label" htmlFor="ml-user">Correo</label>
            <input
              id="ml-user"
              className="ml-input"
              type="text"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="nombre@correo.com"
              value={user}
              onChange={e => { setUser(e.target.value); setError('') }}
              onFocus={() => setFocused('user')}
              onBlur={() => setFocused(null)}
              autoComplete="username"
              autoFocus
              aria-invalid={!!error}
            />

            <div className="ml-label-row">
              <label className="ml-label" htmlFor="ml-pass">Contraseña</label>
            </div>
            <div className="ml-pass-wrap">
              <input
                id="ml-pass"
                className="ml-input"
                type={showPass ? 'text' : 'password'}
                placeholder="Tu contraseña"
                value={password}
                onChange={e => { setPassword(e.target.value); setError('') }}
                onFocus={() => setFocused('pass')}
                onBlur={() => { setFocused(null); setCapsOn(false) }}
                onKeyUp={checkCaps}
                autoComplete="current-password"
                onKeyDown={e => { checkCaps(e); if (e.key === 'Enter') handleSubmit(e) }}
                aria-invalid={!!error}
                aria-describedby={capsOn ? 'ml-caps' : undefined}
              />
              <button
                type="button"
                className="ml-eye"
                onClick={() => setShowPass(v => !v)}
                aria-label={showPass ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                title={showPass ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                aria-pressed={showPass}
              >
                <EyeIcon open={!showPass} />
              </button>
            </div>
            {capsOn && <p id="ml-caps" className="ml-caps">Bloq Mayús está activado</p>}

            <div className="ml-error-slot" aria-live="polite">
              {error && <p className="ml-error" role="alert">{error}</p>}
            </div>

            <button className="ml-btn" type="submit" disabled={loading}>
              {loading ? <><span className="ml-spinner" aria-hidden="true" />Verificando…</> : 'Ingresar'}
            </button>
          </form>

          <a
            className="ml-support"
            href="https://wa.me/51924996961?text=Hola%2C+necesito+soporte+para+acceder+al+sistema+RESTAURANTE+POS"
            target="_blank"
            rel="noopener noreferrer"
          >
            ¿Problemas para acceder? Contactar soporte
          </a>
        </div>

        <p className="ml-legal">© {new Date().getFullYear()} Restaurante POS</p>
      </main>
    </div>
  )
}

/* Ícono de ojo (abierto = mostrar, tachado = ocultar) */
function EyeIcon({ open }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {open ? (
        <>
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
          <circle cx="12" cy="12" r="3" />
        </>
      ) : (
        <>
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
          <line x1="1" y1="1" x2="23" y2="23" />
        </>
      )}
    </svg>
  )
}

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Schibsted+Grotesk:wght@400;500;600;700;800&display=swap');

.ml-root {
  --uva: #2B1621; --uva-2: #3A2030; --tinta: #1E1A1C; --gris: #6E666A;
  --linea: #D9D4D6; --fondo: #F6F5F4; --oro: #B8873A; --error: #B3261E;
  font-family: 'Schibsted Grotesk', system-ui, sans-serif;
  display: grid; grid-template-columns: minmax(360px, 44%) 1fr;
  min-height: 100vh; background: var(--fondo); color: var(--tinta);
}

/* Marca */
.ml-brand {
  position: relative; overflow: hidden; color: #F4ECE6;
  display: flex; flex-direction: column; justify-content: space-between;
  padding: 44px 52px;
  background: var(--uva) url('/img/login-admin.jpg') center / cover no-repeat;
}
/* Velo uva: deja ver la comida arriba y oscurece donde va el texto */
.ml-brand::before {
  content: ''; position: absolute; inset: 0;
  background:
    linear-gradient(180deg, rgba(43,22,33,.35) 0%, rgba(43,22,33,.55) 30%, rgba(43,22,33,.82) 60%, rgba(43,22,33,.94) 100%),
    linear-gradient(90deg, rgba(43,22,33,.45) 0%, rgba(43,22,33,0) 75%);
}
.ml-brand > * { position: relative; }
.ml-brand-title, .ml-brand-text { text-shadow: 0 1px 16px rgba(20,8,14,.55); }
.ml-logo {
  display: inline-flex; width: 64px; height: 64px; border-radius: 14px; overflow: hidden;
  background: #FBF7F1; box-shadow: 0 0 0 1px rgba(255,255,255,.12);
}
.ml-logo img { width: 100%; height: 100%; object-fit: contain; }
.ml-brand-body { max-width: 26ch; }
.ml-brand-title { margin: 0 0 14px; font-size: 40px; line-height: 1.08; font-weight: 700; letter-spacing: -0.02em; }
.ml-brand-text { margin: 0; font-size: 17px; line-height: 1.55; color: rgba(244,236,230,.72); }
.ml-brand-foot { display: flex; flex-direction: column; gap: 4px; font-size: 14px; color: rgba(244,236,230,.6); }

/* Formulario */
.ml-main { display: flex; flex-direction: column; justify-content: center; padding: 48px 32px 28px; }
.ml-form-wrap { width: 100%; max-width: 380px; margin: auto; animation: ml-in .35s ease-out both; }
.ml-title { margin: 0; font-size: 32px; line-height: 1.15; font-weight: 700; letter-spacing: -0.02em; }
.ml-sub { margin: 10px 0 32px; font-size: 15px; line-height: 1.5; color: var(--gris); max-width: 34ch; }

.ml-label { display: block; font-size: 14px; font-weight: 600; margin-bottom: 8px; }
.ml-label-row { display: flex; align-items: baseline; justify-content: space-between; margin-top: 20px; }
/* Ojo de mostrar/ocultar dentro del campo de contraseña */
.ml-pass-wrap { position: relative; }
.ml-pass-wrap .ml-input { padding-right: 52px; }
.ml-eye {
  position: absolute; top: 50%; right: 4px; transform: translateY(-50%);
  width: 42px; height: 42px; display: flex; align-items: center; justify-content: center;
  background: none; border: 0; border-radius: 6px; cursor: pointer; color: #6E666A;
  transition: color .15s, background-color .15s;
}
.ml-eye:hover { color: var(--uva); background-color: rgba(43,22,33,.06); }
.ml-input {
  width: 100%; box-sizing: border-box; height: 48px; padding: 0 14px;
  font-family: inherit; font-size: 16px; line-height: 1.2; color: var(--tinta);
  background: #fff; border: 1px solid var(--linea); border-radius: 8px;
  transition: border-color .15s, box-shadow .15s;
}
.ml-input::placeholder { color: #A39BA0; }
.ml-input:hover { border-color: #BDB5B9; }
.ml-input:focus { outline: none; border-color: var(--uva); box-shadow: 0 0 0 3px rgba(184,135,58,.35); }
.ml-input[aria-invalid="true"] { border-color: var(--error); }

.ml-caps { margin: 8px 0 0; font-size: 13px; font-weight: 600; color: #8A5A12; }
.ml-error-slot { min-height: 8px; }
.ml-error {
  margin: 16px 0 0; padding: 12px 14px; font-size: 14px; line-height: 1.45; color: var(--error);
  background: #FCEFED; border-left: 3px solid var(--error); border-radius: 4px;
}

.ml-btn {
  display: flex; align-items: center; justify-content: center; gap: 10px;
  width: 100%; height: 50px; margin-top: 24px;
  font-family: inherit; font-size: 16px; font-weight: 600; line-height: 1; color: #fff;
  background: var(--uva); border: 0; border-radius: 8px; cursor: pointer;
  transition: background .15s;
}
.ml-btn:hover:not(:disabled) { background: var(--uva-2); }
.ml-btn:disabled { opacity: .7; cursor: progress; }
.ml-btn:focus-visible, .ml-eye:focus-visible, .ml-support:focus-visible {
  outline: 3px solid var(--oro); outline-offset: 3px;
}
.ml-spinner {
  width: 16px; height: 16px; border-radius: 50%;
  border: 2px solid rgba(255,255,255,.35); border-top-color: #fff;
  animation: ml-spin .7s linear infinite;
}

.ml-support {
  display: inline-block; margin-top: 28px; font-size: 14px; font-weight: 600;
  color: #000; text-decoration: underline; text-underline-offset: 3px;
}
.ml-legal { margin: 32px 0 0; text-align: center; font-size: 12px; color: #9A9297; }

@keyframes ml-in   { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
@keyframes ml-spin { to { transform: rotate(360deg) } }
@media (prefers-reduced-motion: reduce) {
  .ml-form-wrap { animation: none; }
  .ml-spinner { animation-duration: 1.6s; }
}

/* Celular: la marca pasa a ser una cabecera */
@media (max-width: 820px) {
  .ml-root { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }
  /* Cabecera alta con la foto: logo arriba, título abajo sobre la imagen */
  .ml-brand {
    height: clamp(230px, 36vh, 340px); min-height: 0; padding: 20px 20px 22px;
    flex-direction: column; align-items: flex-start; justify-content: space-between; gap: 12px;
    background-position: center 30%;
  }
  .ml-brand-top { flex-shrink: 0; }
  .ml-logo { width: 52px; height: 52px; border-radius: 12px; }
  .ml-brand-body { max-width: none; }
  .ml-brand-title { font-size: 26px; margin: 0; }
  .ml-brand-text, .ml-brand-foot { display: none; }
  .ml-main { padding: 30px 20px 20px; justify-content: flex-start; }
  .ml-form-wrap { margin: 0 auto; }
  .ml-title { font-size: 28px; }
}
`
