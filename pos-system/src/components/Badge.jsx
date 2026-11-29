const PRESET = {
  pending:     { label: 'Pendiente',    bg: 'rgba(181,131,42,.10)',   color: '#7A561A', dot: '#B5832A'  },
  in_progress: { label: 'Preparando',   bg: 'rgba(200,97,42,.10)',   color: '#9A3412', dot: '#C8612A'  },
  ready:       { label: 'Listo',        bg: 'rgba(46,139,87,.10)',   color: '#1E5C3A', dot: '#2E8B57'  },
  served:      { label: 'Servido',      bg: 'rgba(116,46,255,.10)',  color: '#4C1D95', dot: '#742EFF'  },
  paid:        { label: 'Pagado',       bg: 'rgba(46,139,87,.10)',   color: '#1E5C3A', dot: '#2E8B57'  },
  available:   { label: 'Disponible',   bg: 'rgba(46,139,87,.10)',   color: '#1E5C3A', dot: '#2E8B57'  },
  occupied:    { label: 'Ocupada',      bg: 'rgba(192,57,43,.10)',   color: '#7F1D1D', dot: '#C0392B'  },
  reserved:    { label: 'Reservada',    bg: 'rgba(140,109,44,.10)',   color: '#5E4A1C', dot: '#8C6D2C'  },
  cleaning:    { label: 'Por Limpiar',  bg: 'rgba(181,131,42,.10)',   color: '#7A561A', dot: '#B5832A'  },
}

export default function Badge({ status, label, color, bg, pulse, small }) {
  const p = PRESET[status] || {}
  const text  = label  || p.label  || status
  const bg_   = bg     || p.bg     || 'rgba(120,113,108,.10)'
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
