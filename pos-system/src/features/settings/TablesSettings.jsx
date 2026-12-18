import { useRef, useState } from 'react'
import { useTables } from '@/features/tables/TablesContext'
import { useAuth } from '@/features/auth/AuthContext'
import { DB } from '@/services/supabase'
import { groupTablesByZone, cleanZoneName, zoneNameError, MAX_ZONE_NAME } from '@/data/zones'
import { DiscardChangesDialog } from '@/components/GuardedClose'
import { AlertTriangle, Wrench, Loader2, PlusCircle, Trash2, Pencil, Check, X, Settings2 } from 'lucide-react'

/* ══════════════════════════════════════════════════════════════════
   AJUSTES → MESAS DEL LOCAL
   ══════════════════════════════════════════════════════════════════
   Renombra zonas, agrega mesas y las quita (también las 30 originales).

   Las reglas las impone la base (migracion-zonas-mesas.sql): cada acción es
   una transacción que valida rol admin, nombres, pedidos abiertos y reservas.
   Lo que se valida aquí es solo para avisar antes. Quitar una mesa la
   desactiva (no borra la fila): el historial queda intacto y al volver a
   agregar ese número se reactiva.

   mesero.html recibe los cambios por Realtime de la tabla `mesas`.
   Sin esa migración solo se puede, como antes, agregar mesas y quitar las
   agregadas (31 en adelante).
══════════════════════════════════════════════════════════════════ */

const BASE_TABLES  = 30   // las originales
const MAX_TABLES   = 200  // tope de seguridad del mapa (número de mesa más alto)
const MAX_BATCH    = 20   // mesas por alta
const NEW_ZONE     = '__nueva__'

// [16,17,18,20] → "16–18, 20"
function rangesText(nums) {
  const out = []
  let i = 0
  while (i < nums.length) {
    let j = i
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++
    out.push(j > i ? `${nums[i]}–${nums[j]}` : `${nums[i]}`)
    i = j + 1
  }
  return out.join(', ')
}

const plural    = n => `${n} mesa${n === 1 ? '' : 's'}`
const mesasText = nums => `${nums.length === 1 ? 'la mesa' : 'las mesas'} ${rangesText(nums)}`
const fechaText = iso => new Date(iso).toLocaleString('es-PE', {
  timeZone: 'America/Lima', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
})

const labelStyle = {
  display: 'block', fontSize: 9, fontWeight: 700, letterSpacing: 1.5,
  textTransform: 'uppercase', color: 'var(--fog)', marginBottom: 4,
}
const inputStyle = {
  width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
  borderRadius: 8, padding: '8px 10px', color: 'var(--snow)',
  fontSize: 13, outline: 'none', boxSizing: 'border-box',
}
const warnBox = {
  marginBottom: 14, padding: '10px 12px', borderRadius: 8, fontSize: 12, lineHeight: 1.5,
  background: 'rgba(183,121,31,.10)', border: '1px solid rgba(183,121,31,.3)', color: 'var(--amber)',
}
const btn = (bg, color, off) => ({
  minHeight: 36, padding: '0 14px', borderRadius: 8, border: '1px solid var(--line2)',
  background: off ? 'var(--ink3)' : bg, color: off ? 'var(--fog)' : color,
  fontWeight: 700, fontSize: 12, cursor: off ? 'not-allowed' : 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, flexShrink: 0,
})

export default function TablesSettings() {
  const { tables, reload, missingBase, zonesReady } = useTables()
  const { user } = useAuth()

  const zones    = groupTablesByZone(tables)
  const byNumber = new Map(tables.map(t => [t.number, t]))

  const [cantidad, setCantidad]   = useState('1')
  const [zona, setZona]           = useState('')     // '' = primera zona disponible
  const [zonaNueva, setZonaNueva] = useState('')
  const [busy, setBusy]           = useState(false)
  const [msg, setMsg]             = useState(null)   // { ok, text }
  const [editing, setEditing]     = useState(null)   // id de la zona abierta
  const [confirm, setConfirm]     = useState(null)   // { numbers, zona, all, reservas }

  // Candado síncrono: un doble clic no envía dos veces (busy se ve recién en el siguiente render)
  const busyRef = useRef(false)
  async function run(fn) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setMsg(null)
    try {
      await fn()
    } catch (err) {
      setMsg({ ok: false, text: err?.message || 'No se pudo guardar el cambio' })
      await reload() // pudo fallar porque otro dispositivo cambió la lista
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const fail  = text => { setMsg({ ok: false, text }) }
  const audit = (action, entityId, detail) =>
    DB.logAudit({ actorId: user?.uid, actorName: user?.name, action, entity: 'mesas', entityId, detail })

  const zonaSel     = zones.some(z => z.name === zona) ? zona : (zones[0]?.name || 'Salón Principal')
  const zonaElegida = zona === NEW_ZONE ? cleanZoneName(zonaNueva) : zonaSel
  const count       = Number(cantidad)
  const validCount  = Number.isInteger(count) && count >= 1 && count <= MAX_BATCH
  // Con la migración se usan primero los números libres (mesas quitadas)
  const nuevas = []
  if (validCount) {
    const desde = zonesReady ? 1 : tables.reduce((m, t) => Math.max(m, t.number), BASE_TABLES) + 1
    for (let n = desde; n <= MAX_TABLES && nuevas.length < count; n++) if (!byNumber.has(n)) nuevas.push(n)
  }

  function handleAdd() {
    if (!validCount) { fail(`Indica cuántas mesas agregar (un número entero de 1 a ${MAX_BATCH})`); return }
    if (nuevas.length < count) { fail(`El local no puede pasar de ${MAX_TABLES} mesas`); return }
    if (zona === NEW_ZONE) {
      const err = zoneNameError(zonaNueva, zones.map(z => z.name))
      if (err) { fail(err); return }
    }
    const numbers = nuevas
    run(async () => {
      if (zonesReady) {
        await DB.addTablesToZone({
          zoneId: zona === NEW_ZONE ? null : zones.find(z => z.name === zonaElegida)?.id,
          newZone: zonaElegida, numbers,
        })
      } else {
        await DB.addMesas(numbers.map(numero => ({ numero, zona: zonaElegida })))
      }
      await reload()
      audit('table_add', numbers[0], { desde: numbers[0], hasta: numbers[numbers.length - 1], mesas: numbers, zona: zonaElegida })
      setCantidad('1')
      setZonaNueva('')
      setZona(zonaElegida)
      setMsg({ ok: true, text: `✓ Se ${numbers.length === 1 ? 'agregó' : 'agregaron'} ${mesasText(numbers)} en ${zonaElegida}` })
    })
  }

  function handleRename(z, raw) {
    const name = cleanZoneName(raw)
    if (name === z.name) return
    const err = zoneNameError(name, zones.filter(o => o !== z).map(o => o.name))
    if (err) { fail(err); return }
    run(async () => {
      await DB.renameZone({ id: z.id, current: z.name, name })
      await reload()
      audit('zone_rename', z.id, { antes: z.name, despues: name })
      if (zona === z.name) setZona(name)
      setMsg({ ok: true, text: `✓ “${z.name}” ahora se llama “${name}”` })
    })
  }

  // Si hay reservas la base no quita nada y las devuelve; solo procede al
  // recibir sus IDs, es decir, cuando el admin ya las vio y confirmó.
  function handleRemove({ numbers, zona: zonaName, all, reservas }) {
    setConfirm(null)
    run(async () => {
      if (zonesReady) {
        const res = await DB.removeTables(numbers, reservas.map(r => r.id))
        if (res.motivo === 'RESERVAS') { setConfirm({ numbers, zona: zonaName, all, reservas: res.reservas }); return }
        if (res.motivo === 'OCUPADAS') {
          throw new Error(`No se quitó ninguna mesa: ${mesasText(res.mesas)} ${res.mesas.length === 1
            ? 'está ocupada o tiene' : 'están ocupadas o tienen'} un pedido sin cerrar. Cóbralo o anúlalo primero.`)
        }
        if (!res.ok) throw new Error('No se pudieron quitar las mesas')
      } else {
        for (const n of numbers) await DB.deleteMesa(n)
      }
      await reload()
      audit('table_remove', numbers[0], { mesas: numbers, zona: zonaName, reservasSinMesa: reservas.length })
      const avisoReservas = reservas.length === 0 ? ''
        : `. ${reservas.length === 1 ? '1 reserva quedó' : `${reservas.length} reservas quedaron`} sin mesa asignada`
      setMsg({ ok: true, text: `✓ Se ${numbers.length === 1 ? 'quitó' : 'quitaron'} ${mesasText(numbers)} de ${zonaName}${avisoReservas}` })
    })
  }

  // Crea en la base las mesas base (1-30) que solo existían en el código.
  function handleCreateBase() {
    if (missingBase.length === 0) return
    const numbers = missingBase
    run(async () => {
      await DB.addMesas(numbers.map(n => ({ numero: n, zona: null }))) // zona null = la de siempre por rango
      await reload()
      audit('table_add', numbers[0], { desde: numbers[0], hasta: numbers[numbers.length - 1], zona: 'zonas base', cantidad: numbers.length })
      setMsg({ ok: true, text: `✓ Se crearon las mesas ${rangesText(numbers)} — ahora su ocupación se comparte entre todos los meseros` })
    })
  }

  return (
    <div>
      <div style={{ marginBottom: 14 }}>
        <span style={{
          fontSize: 10, fontWeight: 700, color: 'var(--amber)', background: 'rgba(168,161,150,.12)',
          padding: '3px 10px', borderRadius: 10, whiteSpace: 'nowrap',
        }}>{plural(tables.length)} en {zones.length} zona{zones.length === 1 ? '' : 's'}</span>
      </div>

      {!zonesReady && (
        <div style={{ ...warnBox, display: 'flex', gap: 6 }}>
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }}/>
          <span>Para renombrar zonas y quitar mesas originales falta correr <strong>sql/ACTUALIZACION.sql</strong> en Supabase.</span>
        </div>
      )}

      {/* Mesas base que faltan en la base de datos */}
      {missingBase.length > 0 && (
        <div style={warnBox}>
          <div style={{ display: 'flex', gap: 6 }}>
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }}/>
            <span>{missingBase.length === 1 ? 'La mesa' : 'Las mesas'} <strong>{rangesText(missingBase)}</strong>{' '}
            {missingBase.length === 1 ? 'no existe' : 'no existen'} todavía en la base de datos (el esquema original solo
            creó las mesas 1 a 15). Se ven y se pueden usar, pero cuando un mesero abre una de ellas los demás
            meseros no ven que está ocupada.</span>
          </div>
          <button type="button" onClick={handleCreateBase} disabled={busy} style={{ ...btn('#B7791F', '#fff', busy), marginTop: 8 }}>
            {busy
              ? <><Loader2 size={13} style={{ animation: 'spin .8s linear infinite' }}/> Procesando…</>
              : <><Wrench size={13}/> Crear {missingBase.length === 1 ? 'la mesa que falta' : `las ${missingBase.length} mesas que faltan`}</>}
          </button>
        </div>
      )}

      {/* Zonas */}
      <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
        {zones.map(z => {
          const key = z.id || z.name
          return (
            <ZoneCard
              key={key} zone={z} byNumber={byNumber} busy={busy}
              canRename={zonesReady && !!z.id} canRemoveBase={zonesReady}
              open={editing === key}
              onToggle={() => { setEditing(e => (e === key ? null : key)); setMsg(null) }}
              onRename={name => handleRename(z, name)}
              onRemove={numbers => setConfirm({ numbers, zona: z.name, all: numbers.length === z.tables.length, reservas: [] })}
            />
          )
        })}
      </div>

      {msg && (
        <div role={msg.ok ? 'status' : 'alert'} style={{
          marginBottom: 14, padding: '8px 12px', borderRadius: 8, fontSize: 12, lineHeight: 1.5, overflowWrap: 'anywhere',
          background: msg.ok ? 'rgba(46,133,86,.10)' : 'rgba(192,57,43,.10)',
          border: `1px solid ${msg.ok ? 'rgba(46,133,86,.3)' : 'rgba(192,57,43,.3)'}`,
          color: msg.ok ? 'var(--emerald)' : 'var(--crimson)',
          display: 'flex', alignItems: 'center', gap: 6,
        }}>{!msg.ok && <AlertTriangle size={13} style={{ flexShrink: 0 }}/>}<span>{msg.text}</span></div>
      )}

      {/* Alta */}
      <div style={{ paddingTop: 14, borderTop: '1px solid var(--line)' }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--snow)', marginBottom: 10 }}>Agregar mesas</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 10 }}>
          <div>
            <label style={labelStyle} htmlFor="cfg-mesas-cantidad">Cuántas mesas agregar</label>
            <input
              id="cfg-mesas-cantidad" type="number" inputMode="numeric" min="1" max={MAX_BATCH} step="1" value={cantidad}
              onChange={e => { setCantidad(e.target.value); setMsg(null) }} style={inputStyle}
            />
          </div>
          <div>
            <label style={labelStyle} htmlFor="cfg-mesas-zona">Zona</label>
            <select
              id="cfg-mesas-zona" value={zona === NEW_ZONE ? NEW_ZONE : zonaSel}
              onChange={e => { setZona(e.target.value); setMsg(null) }} style={inputStyle}
            >
              {zones.map(z => <option key={z.name} value={z.name}>{z.name}</option>)}
              <option value={NEW_ZONE}>➕ Nueva zona…</option>
            </select>
          </div>
          {zona === NEW_ZONE && (
            <div>
              <label style={labelStyle} htmlFor="cfg-mesas-zona-nueva">Nombre de la zona nueva</label>
              <input
                id="cfg-mesas-zona-nueva" value={zonaNueva} maxLength={MAX_ZONE_NAME} placeholder="Ej: Patio, Segundo piso"
                onChange={e => { setZonaNueva(e.target.value); setMsg(null) }} style={inputStyle}
              />
            </div>
          )}
        </div>

        <div style={{ fontSize: 11, color: 'var(--fog)', marginBottom: 10 }}>
          {nuevas.length
            ? `Se ${nuevas.length === 1 ? 'creará' : 'crearán'} ${mesasText(nuevas)} en “${zonaElegida || '…'}”.`
            : 'Indica una cantidad válida.'}
        </div>

        <button type="button" onClick={handleAdd} disabled={busy} style={btn('#8A6418', '#fff', busy)}>
          {busy
            ? <><Loader2 size={13} style={{ animation: 'spin .8s linear infinite' }}/> Procesando…</>
            : <><PlusCircle size={13}/> Agregar mesas</>}
        </button>
      </div>

      <DiscardChangesDialog
        open={!!confirm}
        onKeep={() => setConfirm(null)}
        onDiscard={() => handleRemove(confirm)}
        title={confirm?.reservas.length ? 'Hay reservas en estas mesas' : `¿Quitar ${plural(confirm?.numbers.length || 0)}?`}
        message={confirm && (confirm.reservas.length ? (
          <>
            <ul style={{ margin: '0 0 8px', paddingLeft: 18, maxHeight: 160, overflowY: 'auto', overflowWrap: 'anywhere' }}>
              {confirm.reservas.map(r => <li key={r.id}>Mesa {r.mesa} · <span>{r.cliente}</span> · {fechaText(r.fecha)}</li>)}
            </ul>
            Si continúas, las reservas se conservan pero quedan sin mesa asignada.
          </>
        ) : (
          <>
            Se quitará{confirm.numbers.length === 1 ? '' : 'n'} {mesasText(confirm.numbers)} de “{confirm.zona}” aquí y en la app del mesero.
            {confirm.all && ' La zona quedará vacía y dejará de mostrarse.'} El historial de ventas se conserva.
          </>
        ))}
        keepLabel="Cancelar"
        discardLabel={confirm?.reservas.length ? 'Quitar de todos modos' : 'Sí, quitar'}
      />
    </div>
  )
}

/* Una zona: nombre editable y mesas que se tocan para marcarlas y quitarlas */
function ZoneCard({ zone, byNumber, open, busy, canRename, canRemoveBase, onToggle, onRename, onRemove }) {
  const [name, setName]     = useState(null)   // null = sin editar (sigue al nombre guardado)
  const [marked, setMarked] = useState([])

  const isFree  = n => byNumber.get(n)?.status === 'available' && (canRemoveBase || n > BASE_TABLES)
  const free    = zone.tables.filter(isFree)
  const sel     = marked.filter(n => free.includes(n)) // si la ocupan mientras tanto, se desmarca sola
  const value   = name ?? zone.name
  const changed = cleanZoneName(value) !== zone.name
  const left    = zone.tables.length - sel.length

  // Dejar en N: marca las libres de número más alto
  const reduceTo = n => setMarked(free.slice(Math.max(0, free.length - (zone.tables.length - n))))
  const toggle   = n => setMarked(sel.includes(n) ? sel.filter(x => x !== n) : [...sel, n])
  const noMenos  = busy || sel.length >= free.length
  const noMas    = busy || sel.length === 0

  return (
    <section aria-label={`Zona ${zone.name}`} style={{ border: '1px solid var(--line2)', borderRadius: 10, background: 'var(--ink2)', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--snow)', overflowWrap: 'anywhere' }}>{zone.name}</div>
          <div style={{ fontSize: 11, color: 'var(--fog)' }}>{plural(zone.tables.length)} · {rangesText(zone.tables)}</div>
        </div>
        <button type="button" aria-expanded={open} onClick={() => { setName(null); setMarked([]); onToggle() }} style={btn('var(--ink3)', 'var(--snow)', false)}>
          {open ? <><X size={13}/> Cerrar</> : <><Settings2 size={13}/> Editar</>}
        </button>
      </div>

      {open && (
        <div style={{ padding: 12, borderTop: '1px solid var(--line)', display: 'grid', gap: 14 }}>
          {canRename && (
            <form onSubmit={e => { e.preventDefault(); if (changed && !busy) onRename(value) }}>
              <label style={labelStyle} htmlFor={`zona-nombre-${zone.id}`}>Nombre de la zona</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id={`zona-nombre-${zone.id}`} value={value} maxLength={MAX_ZONE_NAME} disabled={busy}
                  onChange={e => setName(e.target.value)} style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                />
                <button type="submit" disabled={busy || !changed} style={btn('#8A6418', '#fff', busy || !changed)}>
                  <Pencil size={13}/> Renombrar
                </button>
              </div>
            </form>
          )}

          <div style={{ minWidth: 0 }}>
            <div style={labelStyle}>Quitar mesas</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10, fontSize: 12, color: 'var(--mist)' }}>
              Dejar en
              <button type="button" aria-label="Una mesa menos" disabled={noMenos} onClick={() => reduceTo(left - 1)}
                style={{ ...btn('var(--ink3)', 'var(--snow)', noMenos), width: 36, padding: 0 }}>−</button>
              <strong aria-live="polite" style={{ minWidth: 22, textAlign: 'center', fontSize: 15, color: 'var(--snow)' }}>{left}</strong>
              <button type="button" aria-label="Una mesa más" disabled={noMas} onClick={() => reduceTo(left + 1)}
                style={{ ...btn('var(--ink3)', 'var(--snow)', noMas), width: 36, padding: 0 }}>+</button>
              <span style={{ color: 'var(--fog)' }}>o toca las mesas que quieras quitar:</span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(56px, 1fr))', gap: 6 }}>
              {zone.tables.map(n => {
                const on = sel.includes(n)
                const ok = isFree(n)
                const ocupada = byNumber.get(n)?.status !== 'available'
                return (
                  <button
                    key={n} type="button" aria-pressed={on} disabled={busy || !ok} onClick={() => toggle(n)}
                    aria-label={`Mesa ${n}${ocupada ? ', ocupada' : ''}`}
                    title={ocupada ? 'Ocupada: no se puede quitar'
                      : !ok ? 'Falta la actualización de la base de datos'
                      : on ? 'Marcada para quitar' : 'Tocar para marcarla'}
                    style={{
                      minHeight: 44, padding: 2, borderRadius: 8, cursor: ok && !busy ? 'pointer' : 'not-allowed', opacity: ok ? 1 : .6,
                      border: `1px solid ${on ? '#C0392B' : 'var(--line2)'}`, background: on ? 'rgba(192,57,43,.14)' : 'var(--ink3)',
                      color: on ? 'var(--crimson)' : 'var(--snow)', fontWeight: 700, fontSize: 14, textDecoration: on ? 'line-through' : 'none',
                    }}
                  >
                    {n}
                    {ocupada && <div style={{ fontSize: 9, fontWeight: 600, color: 'var(--crimson)' }}>Ocupada</div>}
                  </button>
                )
              })}
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              <button type="button" disabled={busy || sel.length === 0} onClick={() => onRemove([...sel].sort((a, b) => a - b))}
                style={btn('#C0392B', '#fff', busy || sel.length === 0)}>
                <Trash2 size={13}/> {sel.length ? `Quitar ${plural(sel.length)}` : 'Quitar mesas'}
              </button>
              {sel.length < free.length && (
                <button type="button" disabled={busy} onClick={() => setMarked(free)} style={btn('transparent', 'var(--mist)', busy)}>
                  <Check size={13}/> Marcar todas
                </button>
              )}
              {sel.length > 0 && (
                <button type="button" disabled={busy} onClick={() => setMarked([])} style={btn('transparent', 'var(--mist)', busy)}>
                  <X size={13}/> Desmarcar
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
