const PRESET = {
  pending:     { label: 'Pendiente',    bg: 'rgba(183,121,31,.10)',   color: 'var(--st-warn)', dot: '#B7791F'  },
  in_progress: { label: 'Preparando',   bg: 'rgba(181,101,29,.10)',   color: 'var(--st-warn)', dot: '#B5651D'  },
  ready:       { label: 'Listo',        bg: 'rgba(46,133,86,.10)',   color: 'var(--st-ok)', dot: '#2E8556'  },
  served:      { label: 'Servido',      bg: 'rgba(91,122,153,.10)',  color: 'var(--st-info)', dot: '#5B7A99'  },
  paid:        { label: 'Pagado',       bg: 'rgba(46,133,86,.10)',   color: 'var(--st-ok)', dot: '#2E8556'  },
  anulado:     { label: 'Anulado',      bg: 'rgba(107,101,92,.12)', color: 'var(--st-mute)', dot: '#A8A196'  },
  available:   { label: 'Disponible',   bg: 'rgba(46,133,86,.10)',   color: 'var(--st-ok)', dot: '#2E8556'  },
  occupied:    { label: 'Ocupada',      bg: 'rgba(192,57,43,.10)',   color: 'var(--st-err)', dot: '#C0392B'  },
  reserved:    { label: 'Reservada',    bg: 'rgba(154,111,31,.10)',   color: 'var(--st-accent)', dot: '#9A6F1F'  },
  cleaning:    { label: 'Por Limpiar',  bg: 'rgba(183,121,31,.10)',   color: 'var(--st-warn)', dot: '#B7791F'  },
}

export default function Badge({ status, label, color, bg, pulse, small }) {
  const p = PRESET[status] || {}
  const text  = label  || p.label  || status
  const bg_   = bg     || p.bg     || 'rgba(107,101,92,.10)'
  const color_= color  || p.color  || 'var(--mist)'
  const dot   = p.dot  || color_

  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: small ? 4 : 5,
      background: bg_, borderRadius: 20,
      padding: small ? '2px 7px' : '3px 9px',
      fontSize: small ? 9 : 10.5, fontWeight: 700,
      letterSpacing: .5, color: color_, whiteSpace: 'nowrap',
    }}>
      <span
        className={pulse ? 'anim-blink' : ''}
        style={{
          width: small ? 5 : 6, height: small ? 5 : 6,
          borderRadius: '50%', background: dot, flexShrink: 0,
        }}
      />
      {text}
    </span>
  )
}
