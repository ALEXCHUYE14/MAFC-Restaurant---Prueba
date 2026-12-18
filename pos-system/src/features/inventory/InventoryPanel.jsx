import { useState, useMemo, useRef } from 'react'
import { useInventory } from './InventoryContext'
import { Skeleton } from '@/components/Loader'
import { IMG_PLACEHOLDER, handleImgError } from '@/utils/image'
import { uploadDishImage } from '@/services/storage'
import StockBackupModal from './StockBackupModal'
import {
  hasVariants, normalizeVariants, variantPriceRange,
  SIZE_PRESETS, SIZE_SLOT_KEYS, detectSizePreset, isDrinkCategory,
} from '@/utils/variants'
import { useGuardedClose, UnsavedNudge, DiscardChangesDialog } from '@/components/GuardedClose'
import {
  PlusCircle, AlertTriangle, X, Check, Pencil, Trash2, Loader2, Camera,
  Save, Archive,
} from 'lucide-react'

const EMPTY_FORM = { name: '', cat: '', newCat: '', price: '', imgUrl: '', description: '', available: true }

export default function InventoryPanel() {
  const {
    inventory, loading, unavailable, lowStock, effectiveMenu, effectiveCategories,
    hiddenStaticItems, menuItemsTableMissing,
    toggleAvailable, updateStock, updatePrice, updateImage, adjustStock, updateAlertAt,
    addMenuItem, updateMenuItem, removeMenuItem, restoreMenuItem,
  } = useInventory()

  const [editStock, setEditStock]   = useState({})
  const [editPrice, setEditPrice]   = useState({})
  const [editAlert, setEditAlert]   = useState({}) // umbral "Avisar ≤" en edición, por producto
  const [adjusting, setAdjusting]   = useState({}) // productos con un +/- en curso (evita doble clic)
  const [editImgUrl, setEditImgUrl] = useState({})
  const [imgError, setImgError]     = useState({})
  const [uploadingId, setUploadingId] = useState(null)
  const [search, setSearch]         = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [formOpen, setFormOpen]     = useState(false)
  const [editingItem, setEditingItem] = useState(null) // item de effectiveMenu (source:'custom') en edición, o null = creando
  const [backupOpen, setBackupOpen] = useState(false)  // Respaldo: exportar / importar .zip
  const fileInputRef    = useRef(null)
  const uploadTargetRef = useRef(null)

  const totalStock = useMemo(() => effectiveMenu.reduce((sum, item) => {
    const edited = editStock[item.id]
    const val = edited !== undefined ? Number(edited) : (item.stock ?? null)
    return sum + (val !== null && !isNaN(val) ? val : 0)
  }, 0), [effectiveMenu, editStock])

  const filtered = search
    ? effectiveMenu.filter(i => i.name.toLowerCase().includes(search.toLowerCase()))
    : effectiveMenu

  const byCategory = filtered.reduce((acc, item) => {
    if (!acc[item.cat]) acc[item.cat] = []
    acc[item.cat].push(item)
    return acc
  }, {})

  function handleStockChange(id, val) { setEditStock(prev => ({ ...prev, [id]: val })) }
  function handleStockBlur(item) {
    if (editStock[item.id] !== undefined) {
      updateStock(item, editStock[item.id])
      setEditStock(prev => { const { [item.id]: _, ...rest } = prev; return rest })
    }
  }
  function handleStockKey(e) { if (e.key === 'Enter') e.target.blur() }

  function handlePriceChange(id, val) { setEditPrice(prev => ({ ...prev, [id]: val })) }
  function handlePriceBlur(item) {
    if (editPrice[item.id] !== undefined) {
      updatePrice(item, editPrice[item.id])
      setEditPrice(prev => { const { [item.id]: _, ...rest } = prev; return rest })
    }
  }
  function handlePriceKey(e) { if (e.key === 'Enter') e.target.blur() }

  function handleImgUrlChange(id, val) {
    setEditImgUrl(prev => ({ ...prev, [id]: val }))
    setImgError(prev => ({ ...prev, [id]: null }))
  }
  function commitImgUrl(item) {
    if (editImgUrl[item.id] === undefined) return
    updateImage(item, editImgUrl[item.id])
    setEditImgUrl(prev => { const { [item.id]: _, ...rest } = prev; return rest })
  }

  function openFilePicker(id) {
    uploadTargetRef.current = id
    fileInputRef.current?.click()
  }

  async function handleFileSelected(e) {
    const file = e.target.files?.[0]
    const targetItem = filtered.find(i => i.id === uploadTargetRef.current) || effectiveMenu.find(i => i.id === uploadTargetRef.current)
    e.target.value = ''
    if (!file || !targetItem) return
    setImgError(prev => ({ ...prev, [targetItem.id]: null }))
    setUploadingId(targetItem.id)
    try {
      const imgUrl = await uploadDishImage(file, targetItem.id)
      await updateImage(targetItem, imgUrl)
    } catch (err) {
      setImgError(prev => ({ ...prev, [targetItem.id]: err?.message || 'No se pudo subir la imagen' }))
    } finally {
      setUploadingId(null)
    }
  }

  // +/- se suma/resta en la base de datos (adjustStock) — nunca pisa una venta
  // que ocurra en el mismo instante.
  async function quickAdjust(item, delta) {
    if (adjusting[item.id]) return
    setAdjusting(p => ({ ...p, [item.id]: true }))
    try {
      await adjustStock(item, delta)
    } catch (err) {
      alert('⚠ No se pudo ajustar el stock: ' + (err?.message || 'error desconocido'))
    } finally {
      setAdjusting(p => { const { [item.id]: _, ...rest } = p; return rest })
    }
  }

  function handleAlertChange(id, val) { setEditAlert(prev => ({ ...prev, [id]: val })) }
  async function handleAlertBlur(item) {
    if (editAlert[item.id] === undefined) return
    const val = String(editAlert[item.id]).trim()
    setEditAlert(prev => { const { [item.id]: _, ...rest } = prev; return rest })
    try {
      await updateAlertAt(item, val)
    } catch (err) {
      alert('⚠ ' + (err?.message || 'No se pudo guardar el aviso de stock bajo'))
    }
  }

  async function handleRemove(item) {
    const msg = item.source === 'custom'
      ? `¿Eliminar "${item.name}" del catálogo? Esta acción no se puede deshacer.`
      : `¿Eliminar "${item.name}"? Desaparecerá de POS, Externos y el mesero. Podrás restaurarlo luego desde "Platos eliminados".`
    if (!window.confirm(msg)) return
    try {
      await removeMenuItem(item)
    } catch (err) {
      alert('⚠ No se pudo eliminar: ' + (err?.message || 'error desconocido'))
    }
  }

  function stockColor(item) {
    if (item.stock === null) return 'var(--fog)'
    if (item.stock === 0)    return '#C0392B'
    if (item.alertAt != null && item.stock <= item.alertAt) return '#B7791F'
    return '#2E8556'
  }
  function stockLabel(item) { return item.stock === null ? '∞' : String(item.stock) }

  function openAddForm() { setEditingItem(null); setFormOpen(true) }
  function openEditForm(item) { setEditingItem(item); setFormOpen(true) }
  function closeForm() { setFormOpen(false); setEditingItem(null) }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>

      <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFileSelected} />

      {menuItemsTableMissing && (
        <div style={{
          margin: '10px 14px 0', padding: '10px 12px', flexShrink: 0,
          background: 'rgba(183,121,31,.1)', border: '1px solid rgba(183,121,31,.3)',
          borderRadius: 8, fontSize: 11, color: '#B7791F', lineHeight: 1.5,
          display: 'flex', gap: 6,
        }}>
          <AlertTriangle size={13} style={{flexShrink:0, marginTop: 1}}/>
          <span>La tabla <strong>menu_items</strong> aún no existe en Supabase — puedes seguir editando
          precio/imagen/disponibilidad de los platos actuales, pero "Agregar plato nuevo" no funcionará
          hasta ejecutar la migración incluida al final de <code>src/services/supabase.js</code>.</span>
        </div>
      )}

      {/* Summary */}
      <div style={{ display: 'flex', gap: 8, padding: '10px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0, flexWrap: 'wrap' }}>
        {[
          { label: 'Total platos', val: effectiveMenu.length, color: 'var(--mist)' },
          { label: 'Disponibles',  val: effectiveMenu.length - unavailable.length, color: '#2E8556' },
          { label: 'Agotados',     val: unavailable.length, color: '#C0392B' },
          { label: 'Stock bajo',   val: lowStock.length, color: '#B7791F' },
        ].map(s => (
          <div key={s.label} style={{ flex: '1 1 80px', background: 'var(--ink3)', border: '1px solid var(--line)', borderRadius: 'var(--r2)', padding: '8px 10px', textAlign: 'center' }}>
            <div style={{ fontFamily: 'var(--display)', fontSize: 22, color: s.color, lineHeight: 1 }}>{s.val}</div>
            <div style={{ fontSize: 9, color: 'var(--fog)', marginTop: 2, letterSpacing: .5 }}>{s.label.toUpperCase()}</div>
          </div>
        ))}
      </div>

      {/* Búsqueda + agregar */}
      <div style={{ padding: '8px 14px', borderBottom: '1px solid var(--line)', flexShrink: 0, display: 'flex', gap: 8 }}>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="🔍 Buscar plato..."
          style={{ flex: 1, background: 'var(--ink3)', border: '1px solid var(--line2)', borderRadius: 8, padding: '7px 12px', color: 'var(--snow)', fontSize: 13, outline: 'none' }}
        />
        <button onClick={openAddForm} style={{
          padding: '7px 14px', borderRadius: 8, border: 'none', flexShrink: 0,
          background: '#8A6418',
          color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
          display: 'flex', alignItems: 'center', gap: 5,
        }}><PlusCircle size={14}/> Agregar plato</button>
        <button onClick={() => setBackupOpen(true)} title="Exportar o importar un respaldo (.zip) de productos e imágenes" style={{
          padding: '7px 12px', borderRadius: 8, flexShrink: 0,
          border: '1px solid var(--line2)', background: 'transparent',
          color: 'var(--snow)', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
          display: 'flex', alignItems: 'center', gap: 5,
        }}><Archive size={14}/> Respaldo</button>
      </div>

      {backupOpen && <StockBackupModal onClose={() => setBackupOpen(false)} />}

      {/* Legend */}
      <div style={{ padding: '6px 14px', borderBottom: '1px solid var(--line)', display: 'flex', gap: 14, flexShrink: 0, flexWrap: 'wrap' }}>
        {[
          { color: '#2E8556', label: 'Stock normal' },
          { color: '#B7791F', label: 'Stock bajo' },
          { color: '#C0392B', label: 'Agotado' },
          { color: 'var(--fog)', label: 'Sin límite (∞)' },
        ].map(l => (
          <div key={l.label} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <div style={{ width: 8, height: 8, borderRadius: '50%', background: l.color }} />
            <span style={{ fontSize: 9, color: 'var(--fog)' }}>{l.label}</span>
          </div>
        ))}
      </div>

      {/* Item list */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 14px' }}>
        {loading ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} height={54} />)}
          </div>
        ) : Object.keys(byCategory).length === 0 ? (
          <div style={{ textAlign: 'center', padding: 40, color: 'var(--fog)' }}>Sin resultados</div>
        ) : (
          Object.entries(byCategory).map(([cat, items]) => (
            <div key={cat} style={{ marginBottom: 20 }}>
              <h3 style={{ fontFamily: 'var(--display)', fontSize: 14, letterSpacing: 2, color: 'var(--amber)', marginBottom: 8, paddingBottom: 4, borderBottom: '1px solid var(--line)' }}>
                {cat.toUpperCase()}
              </h3>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {items.map(item => {
                  const sc = stockColor(item)
                  const hasStock = item.stock !== null
                  const isLow   = hasStock && item.alertAt != null && item.stock <= item.alertAt && item.stock > 0
                  const isEmpty = hasStock && item.stock === 0
                  const isUploading = uploadingId === item.id
                  const isCustom = item.source === 'custom'

                  return (
                    <div key={item.id} style={{
                      display: 'flex', flexDirection: 'column', gap: 8,
                      background: isEmpty ? 'rgba(192,57,43,.05)' : isLow ? 'rgba(183,121,31,.04)' : 'var(--ink2)',
                      border: `1px solid ${isEmpty ? 'rgba(192,57,43,.25)' : isLow ? 'rgba(183,121,31,.2)' : 'var(--line)'}`,
                      borderLeft: `3px solid ${sc}`, borderRadius: 'var(--r2)', padding: '8px 10px', transition: 'all .15s',
                    }}>
                      {/* ── Fila 1: imagen · nombre · custom badge · disponible · eliminar ── */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ width: 40, height: 40, borderRadius: 8, flexShrink: 0, background: 'var(--ink3)', border: '1px solid var(--line2)', overflow: 'hidden', position: 'relative' }}>
                          <img
                            src={item.img || IMG_PLACEHOLDER}
                            loading="lazy" decoding="async"
                            alt={item.name}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                            onError={handleImgError}
                          />
                          {isUploading && (
                            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(20,19,17,.55)', color: '#fff' }}><Loader2 size={14} style={{animation:'spin .8s linear infinite'}}/></div>
                          )}
                        </div>

                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{
                              fontSize: 12, fontWeight: 600,
                              color: item.available ? 'var(--snow)' : 'var(--fog)',
                              textDecoration: item.available ? 'none' : 'line-through',
                              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                            }}>{item.name}</span>
                            {isCustom && (
                              <span style={{ fontSize: 8, fontWeight: 800, padding: '1px 6px', borderRadius: 8, background: 'rgba(154,111,31,.15)', color: 'var(--amber)', flexShrink: 0 }}>NUEVO</span>
                            )}
                          </div>
                          {isLow && <div style={{ fontSize: 9, color: '#B7791F', marginTop: 1, display:'flex', alignItems:'center', gap:3 }}><AlertTriangle size={9}/> Stock bajo</div>}
                          {isEmpty && <div style={{ fontSize: 9, color: '#C0392B', marginTop: 1, display:'flex', alignItems:'center', gap:3 }}><X size={9}/> Sin stock</div>}
                          {imgError[item.id] && <div style={{ fontSize: 9, color: '#C0392B', marginTop: 1, display:'flex', alignItems:'center', gap:3 }}><AlertTriangle size={9}/> {imgError[item.id]}</div>}
                        </div>

                        <button onClick={() => toggleAvailable(item)} style={{
                          padding: '5px 10px', borderRadius: 20, border: 'none', fontWeight: 800, fontSize: 9, letterSpacing: .5,
                          cursor: 'pointer', transition: 'all .15s', flexShrink: 0,
                          background: item.available ? 'rgba(46,133,86,.15)' : 'rgba(192,57,43,.15)',
                          color: item.available ? '#2E8556' : '#C0392B',
                          display: 'flex', alignItems: 'center', gap: 3,
                        }}>{item.available ? <><Check size={10}/> DISP</> : <><X size={10}/> AGOT</>}</button>

                        {isCustom && (
                          <button onClick={() => openEditForm(item)} title="Editar plato" style={iconBtnStyle}><Pencil size={13}/></button>
                        )}
                        <button onClick={() => handleRemove(item)} title="Eliminar" style={{ ...iconBtnStyle, color: '#C0392B' }}><Trash2 size={13}/></button>
                      </div>

                      {/* ── Fila 2: stock · precio · imagen (url/subir) ── */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <div style={{ width: 26, height: 26, borderRadius: 6, flexShrink: 0, background: sc + '18', border: `1px solid ${sc}44`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <span style={{ fontFamily: 'var(--mono)', fontSize: 10, fontWeight: 700, color: sc }}>{stockLabel(item)}</span>
                          </div>
                          <button onClick={() => quickAdjust(item, -1)} disabled={!!adjusting[item.id]} style={smallBtnStyle('#C0392B')}>−</button>
                          <input
                            type="number" min="0" placeholder="∞"
                            value={editStock[item.id] !== undefined ? editStock[item.id] : (item.stock ?? '')}
                            onChange={e => handleStockChange(item.id, e.target.value)}
                            onBlur={() => handleStockBlur(item)}
                            onKeyDown={handleStockKey}
                            style={numInputStyle(sc, 44)}
                          />
                          <button onClick={() => quickAdjust(item, 1)} disabled={!!adjusting[item.id]} style={smallBtnStyle('#2E8556')}>+</button>
                        </div>

                        {isCustom && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Avisar «Stock bajo» cuando queden esta cantidad o menos (vacío = sin aviso)">
                            <AlertTriangle size={11} style={{ color: '#B7791F', flexShrink: 0 }}/>
                            <span style={{ fontSize: 10, color: 'var(--fog)', fontWeight: 700, whiteSpace: 'nowrap' }}>Avisar ≤</span>
                            <input
                              type="number" min="0" step="1" placeholder="—"
                              value={editAlert[item.id] !== undefined ? editAlert[item.id] : (item.alertAt ?? '')}
                              onChange={e => handleAlertChange(item.id, e.target.value)}
                              onBlur={() => handleAlertBlur(item)}
                              onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                              style={numInputStyle('#B7791F', 44)}
                            />
                          </div>
                        )}

                        {hasVariants(item) ? (
                          <div title="Plato con tamaños — sus precios se editan con el lápiz (Editar plato)" style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                            {item.variants.map(v => (
                              <span key={v.k} style={{ fontSize: 10, color: 'var(--mist)', whiteSpace: 'nowrap' }}>
                                {v.label}: <strong style={{ color: 'var(--amber)', fontFamily: 'var(--mono)' }}>S/{v.price.toFixed(2)}</strong>
                              </span>
                            ))}
                          </div>
                        ) : (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span style={{ fontSize: 10, color: 'var(--fog)', fontWeight: 700 }}>S/</span>
                          <input
                            type="number" min="0" step="0.10"
                            placeholder={item.price?.toFixed?.(2) ?? '0.00'}
                            value={editPrice[item.id] !== undefined ? editPrice[item.id] : (item.price ?? '')}
                            onChange={e => handlePriceChange(item.id, e.target.value)}
                            onBlur={() => handlePriceBlur(item)}
                            onKeyDown={handlePriceKey}
                            style={numInputStyle('var(--amber)', 60)}
                            title="Precio de venta"
                          />
                        </div>
                        )}

                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: '1 1 160px', minWidth: 140 }}>
                          <input
                            type="text"
                            placeholder="🔗 URL de imagen"
                            value={editImgUrl[item.id] !== undefined ? editImgUrl[item.id] : (item.img && !item.img.startsWith('data:') && item.img !== IMG_PLACEHOLDER ? item.img : '')}
                            onChange={e => handleImgUrlChange(item.id, e.target.value)}
                            onBlur={() => commitImgUrl(item)}
                            onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                            style={{ flex: 1, minWidth: 0, background: 'var(--ink3)', border: '1px solid var(--line2)', borderRadius: 6, padding: '4px 8px', color: 'var(--snow)', fontSize: 10.5, outline: 'none' }}
                          />
                          <button onClick={() => openFilePicker(item.id)} disabled={isUploading} title="Subir foto desde el dispositivo" style={{ ...iconBtnStyle, cursor: isUploading ? 'wait' : 'pointer' }}>
                            {isUploading ? <Loader2 size={13} style={{animation:'spin .8s linear infinite'}}/> : <Camera size={13}/>}
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ))
        )}

        {hiddenStaticItems.length > 0 && (
          <div style={{ marginTop: 10 }}>
            <button onClick={() => setShowHidden(p => !p)} style={{
              background: 'transparent', border: 'none', color: 'var(--fog)', fontSize: 11,
              cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, padding: '4px 0',
            }}>
              {showHidden ? '▾' : '▸'} Platos eliminados ({hiddenStaticItems.length})
            </button>
            {showHidden && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
                {hiddenStaticItems.map(h => (
                  <div key={h.invId} style={{
                    display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px',
                    background: 'var(--ink3)', border: '1px solid var(--line)', borderRadius: 8,
                  }}>
                    <span style={{ flex: 1, fontSize: 11, color: 'var(--fog)', textDecoration: 'line-through' }}>{h.name}</span>
                    <span style={{ fontSize: 9, color: 'var(--fog)' }}>{h.cat}</span>
                    <button onClick={() => restoreMenuItem(h.invId)} style={{
                      padding: '3px 10px', borderRadius: 14, border: '1px solid rgba(46,133,86,.4)',
                      background: 'rgba(46,133,86,.1)', color: '#2E8556', fontSize: 10, fontWeight: 700, cursor: 'pointer',
                    }}>↺ Restaurar</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div style={{ height: 20 }} />
      </div>

      {formOpen && (
        <MenuItemFormModal
          item={editingItem}
          categories={effectiveCategories.filter(c => c !== 'Todos')}
          onAdd={addMenuItem}
          onUpdate={updateMenuItem}
          onClose={closeForm}
        />
      )}
    </div>
  )
}

// ── Modal de alta / edición de plato ───────────────────────────────────────────
// Casillas de tamaños del formulario: 4 casillas (claves p, m, g, x).
// Precio vacío = ese tamaño no se ofrece. La etiqueta se puede cambiar.
// Tipo "Platos" sugiere Fuente P./M./G.; tipo "Bebidas" sugiere 500 ml /
// 1 L / 1.5 L / 2 L. Es la MISMA estructura guardada (ver SIZE_PRESETS).
function initialSizeSlots(item, preset) {
  const current = hasVariants(item) ? item.variants : []
  const labels  = (SIZE_PRESETS[preset] || SIZE_PRESETS.plato).labels
  return SIZE_SLOT_KEYS.map((k, i) => {
    const found = current.find(v => v.k === k)
    return { k, label: found?.label ?? labels[i], price: found ? String(found.price) : '' }
  })
}

// ¿Las casillas siguen tal cual las sugirió un tipo (sin precios ni nombres propios)?
function slotsUntouched(sizes, preset) {
  const labels = (SIZE_PRESETS[preset] || SIZE_PRESETS.plato).labels
  return sizes.every((s, i) => String(s.price).trim() === '' && s.label === labels[i])
}

function MenuItemFormModal({ item, categories, onAdd, onUpdate, onClose }) {
  const isEdit = !!item
  const [form, setForm] = useState(item ? {
    name: item.name, cat: item.cat, newCat: '',
    price: String(item.price ?? ''), imgUrl: item.img && item.img !== IMG_PLACEHOLDER ? item.img : '',
    description: item.description || '', available: item.available !== false,
  } : EMPTY_FORM)
  const [useSizes, setUseSizes] = useState(hasVariants(item))
  // Tipo de tamaño: el del plato guardado, o el sugerido por su categoría
  const [sizePreset, setSizePreset] = useState(() => hasVariants(item)
    ? detectSizePreset(item.variants)
    : (isDrinkCategory(item?.cat) ? 'litros' : 'plato'))
  const [sizes, setSizes]       = useState(() => initialSizeSlots(item, sizePreset))

  // Cambia el tipo: reemplaza los NOMBRES sugeridos y conserva los precios ya escritos
  function applyPreset(p) {
    if (!SIZE_PRESETS[p]) return
    setSizePreset(p)
    setSizes(prev => prev.map((s, i) => ({ ...s, label: SIZE_PRESETS[p].labels[i] })))
    setError('')
  }
  function toggleSizes(on) {
    setUseSizes(on)
    setError('')
    // Plato nuevo en una categoría de bebidas: sugiere litros si aún no se tocó nada
    if (on && !isEdit && sizePreset === 'plato' && slotsUntouched(sizes, 'plato')
        && isDrinkCategory(useNewCat ? form.newCat : form.cat)) {
      applyPreset('litros')
    }
  }

  function setSize(k, key, val) { setSizes(prev => prev.map(s => s.k === k ? { ...s, [key]: val } : s)); setError('') }
  const [useNewCat, setUseNewCat] = useState(false)
  const [error, setError]     = useState('')
  const [saving, setSaving]   = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef(null)
  // Candado síncrono: dos clics seguidos en Guardar no crean el plato dos veces
  // (el estado `saving` recién cambia en el siguiente render).
  const savingRef = useRef(false)

  function setField(key, val) { setForm(p => ({ ...p, [key]: val })); setError('') }

  // ── Cierre protegido: con cambios sin guardar, tocar fuera o Escape NO
  //    cierra; Cancelar pide confirmación. Guardando o subiendo foto no se cierra.
  const snapshot = JSON.stringify({ form, useSizes, sizes, useNewCat })
  const initialSnapshot = useRef(null)
  if (initialSnapshot.current === null) initialSnapshot.current = snapshot
  const isDirty = snapshot !== initialSnapshot.current
  const guard = useGuardedClose({ dirty: isDirty, busy: saving || uploading, onClose })

  async function handleFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setUploading(true)
    setError('')
    try {
      const imgUrl = await uploadDishImage(file, item?.id || 'nuevo')
      setField('imgUrl', imgUrl)
    } catch (err) {
      setError(err?.message || 'No se pudo procesar la imagen')
    } finally {
      setUploading(false)
    }
  }

  async function handleSave() {
    if (saving) return
    const name = form.name.trim()
    const cat  = (useNewCat ? form.newCat : form.cat).trim()
    let price = Number(form.price)

    if (!name)  { setError('El nombre es obligatorio'); return }
    if (!cat)   { setError('Selecciona o escribe una categoría'); return }

    // Tamaños: cada casilla con precio es un tamaño que se ofrece.
    let variants = null
    if (useSizes) {
      const filled = sizes.filter(s => String(s.price).trim() !== '')
      for (const s of filled) {
        const p = Number(s.price)
        if (!s.label.trim()) { setError('Cada tamaño con precio necesita un nombre (ej. Fuente M. o 1 L)'); return }
        if (!isFinite(p) || p <= 0) { setError(`El precio de "${s.label.trim()}" debe ser mayor a 0`); return }
      }
      const labels = filled.map(s => s.label.trim().toLowerCase())
      if (new Set(labels).size !== labels.length) { setError('Dos tamaños no pueden tener el mismo nombre'); return }
      variants = normalizeVariants(filled.map(s => ({ k: s.k, label: s.label, price: s.price })))
      if (!variants) { setError('Pon el precio de al menos un tamaño, o desactiva "Tiene tamaños"'); return }
      price = variantPriceRange({ variants }).min
    } else if (!isFinite(price) || price <= 0) {
      setError('El precio debe ser un número mayor a 0'); return
    }

    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const payload = { name, cat, price, imgUrl: form.imgUrl, description: form.description, available: form.available }
      // Los tamaños solo se envían si se usan (o si había y se quitaron): así
      // un plato normal se guarda igual aunque falte la migración de tamaños.
      if (variants || hasVariants(item)) payload.variants = variants

      if (isEdit) await onUpdate(item, payload)
      else        await onAdd(payload)
      onClose()
    } catch (err) {
      setError(err?.message || 'No se pudo guardar el plato')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const previewImg = form.imgUrl || IMG_PLACEHOLDER

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(20,19,17,.5)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }} onClick={guard.softClose}>
      <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={isEdit ? 'Editar plato' : 'Nuevo plato o bebida'} style={{
        background: 'var(--ink2)', border: '1px solid var(--line2)', borderRadius: 16,
        padding: '22px 20px', maxWidth: 420, width: '100%', maxHeight: '90vh', overflowY: 'auto',
        boxShadow: '0 20px 60px rgba(20,19,17,.3)',
      }}>
        <h2 style={{ fontFamily: 'var(--display)', fontSize: 18, color: 'var(--amber)', letterSpacing: 1, marginBottom: 14, display: 'flex', alignItems: 'center', gap: 7 }}>
          {isEdit ? <><Pencil size={15}/> Editar plato</> : <><PlusCircle size={15}/> Nuevo plato / bebida</>}
        </h2>

        <div style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
          <div style={{ width: 72, height: 72, borderRadius: 10, flexShrink: 0, background: 'var(--ink3)', border: '1px solid var(--line2)', overflow: 'hidden' }}>
            <img src={previewImg} alt="Vista previa" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={handleImgError} />
          </div>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <input
              value={form.imgUrl}
              onChange={e => setField('imgUrl', e.target.value)}
              placeholder="🔗 URL de imagen (opcional)"
              style={inputStyle}
            />
            <button onClick={() => fileRef.current?.click()} disabled={uploading} style={{
              padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line2)',
              background: 'var(--ink3)', color: 'var(--mist)', fontSize: 11, cursor: uploading ? 'wait' : 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
            }}>{uploading ? <><Loader2 size={12} style={{animation:'spin .8s linear infinite'}}/> Procesando…</> : <><Camera size={12}/> Subir foto</>}</button>
            <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFile} />
          </div>
        </div>

        <label style={labelStyle}>Nombre *</label>
        <input value={form.name} onChange={e => setField('name', e.target.value)} placeholder="Ej: Ceviche Mixto" style={{ ...inputStyle, marginBottom: 10 }} maxLength={80} />

        <label style={labelStyle}>Categoría *</label>
        {!useNewCat ? (
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <select value={form.cat} onChange={e => setField('cat', e.target.value)} style={{ ...inputStyle, flex: 1 }}>
              <option value="">Selecciona…</option>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <button onClick={() => setUseNewCat(true)} style={{
              padding: '0 12px', borderRadius: 8, border: '1px solid var(--line2)',
              background: 'var(--ink3)', color: 'var(--mist)', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap',
            }}>+ Nueva</button>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <input value={form.newCat} onChange={e => setField('newCat', e.target.value)} placeholder="Nombre de la nueva categoría" style={{ ...inputStyle, flex: 1 }} maxLength={40} autoFocus />
            <button onClick={() => { setUseNewCat(false); setField('newCat', '') }} style={{
              padding: '0 12px', borderRadius: 8, border: '1px solid var(--line2)',
              background: 'var(--ink3)', color: 'var(--mist)', fontSize: 11, cursor: 'pointer',
            }}>Cancelar</button>
          </div>
        )}

        <label style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={useSizes} onChange={e => toggleSizes(e.target.checked)} style={{ width: 15, height: 15 }} />
          <span style={{ textTransform: 'none', fontSize: 12, letterSpacing: 0 }}>
            Tiene tamaños con distinto precio <span style={{ color: 'var(--fog)' }}>(Fuente P./M./G. o litros)</span>
          </span>
        </label>

        {!useSizes ? (
          <>
            <label style={labelStyle}>Precio (S/) *</label>
            <input type="number" min="0" step="0.10" value={form.price} onChange={e => setField('price', e.target.value)} placeholder="0.00" style={{ ...inputStyle, marginBottom: 10 }} />
          </>
        ) : (
          <div style={{ border: '1px dashed var(--line2)', borderRadius: 10, padding: 10, marginBottom: 10 }}>
            <div role="radiogroup" aria-label="Tipo de tamaño" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 8 }}>
              {Object.entries(SIZE_PRESETS).map(([key, p]) => {
                const on = sizePreset === key
                return (
                  <button key={key} type="button" role="radio" aria-checked={on} onClick={() => applyPreset(key)} style={{
                    padding: '7px 8px', borderRadius: 8, fontSize: 11, fontWeight: on ? 800 : 600, cursor: 'pointer',
                    border: on ? '1.5px solid var(--amber)' : '1px solid var(--line2)',
                    background: on ? 'rgba(183,121,31,.12)' : 'var(--ink3)',
                    color: on ? 'var(--amber)' : 'var(--mist)',
                  }}>{p.name}</button>
                )
              })}
            </div>
            <div style={{ fontSize: 10, color: 'var(--fog)', marginBottom: 8, lineHeight: 1.5 }}>
              {sizePreset === 'litros'
                ? <>Pon el precio solo en los volúmenes que vendes (deja vacío el resto). Puedes cambiar el nombre,
                    p. ej. <strong>1/2 L</strong> o <strong>3 L</strong>. Al vender se elige el volumen.</>
                : <>Pon el precio solo en los tamaños que ofreces (deja vacío el resto). Puedes cambiar el nombre,
                    p. ej. <strong>Personal</strong> o <strong>Jarra</strong>. Al vender se elige el tamaño.</>}
            </div>
            {sizes.map((s, i) => (
              <div key={s.k} style={{ display: 'grid', gridTemplateColumns: '1fr 100px', gap: 6, marginBottom: 6 }}>
                <input value={s.label} maxLength={24}
                  onChange={e => setSize(s.k, 'label', e.target.value)}
                  placeholder={i === 3 ? (sizePreset === 'litros' ? 'Otro volumen (opcional)' : 'Otro tamaño (opcional)') : (sizePreset === 'litros' ? 'Volumen, ej. 1 L' : 'Nombre del tamaño')}
                  aria-label={`Nombre del tamaño ${i + 1}`}
                  style={inputStyle} />
                <input type="number" min="0" step="0.10" value={s.price}
                  onChange={e => setSize(s.k, 'price', e.target.value)}
                  aria-label={`Precio de ${s.label || `tamaño ${i + 1}`}`}
                  placeholder="S/ —" style={inputStyle} />
              </div>
            ))}
          </div>
        )}

        <label style={labelStyle}>Descripción (opcional)</label>
        <input value={form.description} onChange={e => setField('description', e.target.value)} placeholder="Breve descripción del plato…" style={{ ...inputStyle, marginBottom: 10 }} maxLength={160} />

        <label style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14, cursor: 'pointer' }}>
          <input type="checkbox" checked={form.available} onChange={e => setField('available', e.target.checked)} style={{ width: 15, height: 15 }} />
          <span style={{ textTransform: 'none', fontSize: 12 }}>Disponible desde ya</span>
        </label>

        {error && (
          <div style={{ background: 'rgba(192,57,43,.12)', border: '1px solid rgba(192,57,43,.3)', borderRadius: 8, padding: '8px 12px', fontSize: 12, color: '#C0392B', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
            <AlertTriangle size={13}/> {error}
          </div>
        )}

        <UnsavedNudge show={guard.nudge} text={saving || uploading
          ? 'Espera a que termine de guardar.'
          : 'Tienes cambios sin guardar. Usa Guardar o Cancelar.'} />

        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={guard.requestClose} disabled={saving} style={{ flex: 1, padding: 11, background: 'var(--ink3)', border: '1px solid var(--line2)', borderRadius: 'var(--r2)', color: 'var(--fog)', fontWeight: 700, fontSize: 12, cursor: saving ? 'not-allowed' : 'pointer' }}>
            Cancelar
          </button>
          <button onClick={handleSave} disabled={saving} style={{
            flex: 2, padding: 11, borderRadius: 'var(--r2)', border: 'none',
            background: saving ? 'var(--ink3)' : '#8A6418',
            color: saving ? 'var(--fog)' : '#fff', fontWeight: 800, fontSize: 12, cursor: saving ? 'not-allowed' : 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
          }}>{saving ? <><Loader2 size={13} style={{animation:'spin .8s linear infinite'}}/> Guardando…</> : isEdit ? <><Save size={13}/> Guardar cambios</> : <><PlusCircle size={13}/> Crear plato</>}</button>
        </div>
      </div>
      <DiscardChangesDialog
        open={guard.asking}
        onKeep={guard.keepEditing}
        onDiscard={guard.discard}
        message={isEdit
          ? 'Los cambios que hiciste en este plato no se guardarán.'
          : 'El plato que estabas registrando no se guardará.'}
      />
    </div>
  )
}

const labelStyle = {
  display: 'block', fontSize: 9, fontWeight: 700, letterSpacing: 1.5,
  textTransform: 'uppercase', color: 'var(--fog)', marginBottom: 4,
}
const inputStyle = {
  width: '100%', background: 'var(--ink3)', border: '1px solid var(--line2)',
  borderRadius: 8, padding: '8px 10px', color: 'var(--snow)',
  fontSize: 12, outline: 'none', boxSizing: 'border-box',
}
const iconBtnStyle = {
  width: 26, height: 26, borderRadius: 6, border: '1px solid var(--line2)',
  background: 'var(--ink3)', color: 'var(--mist)', fontSize: 11, cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
}
function smallBtnStyle(color) {
  return {
    width: 22, height: 22, borderRadius: 6, border: `1px solid ${color}66`,
    background: color + '1a', color, fontWeight: 800, fontSize: 13, cursor: 'pointer', lineHeight: 1,
  }
}
function numInputStyle(color, width) {
  return {
    width, background: 'var(--ink3)', border: '1px solid var(--line2)',
    borderRadius: 6, padding: '4px 6px', color, fontSize: 11, textAlign: 'center',
    fontFamily: 'var(--mono)', fontWeight: 700, outline: 'none',
  }
}
