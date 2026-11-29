import { useState } from 'react'
import { Banknote, CreditCard, Smartphone, Wallet } from 'lucide-react'

/* Logos reales de los métodos de pago (public/pagos/) — los mismos de la
   App del Mesero. Tarjeta no tiene logo propio → usa el ícono SVG. Si una
   imagen no carga (sin conexión y sin caché), cae al SVG para no dejar un
   hueco roto. Solo presentación: no lee ni cambia ningún dato del cobro. */
const IMG = {
  efectivo: '/pagos/efectivo.png',
  yape:     '/pagos/yape.png',
  plin:     '/pagos/plin.png',
}
const SVG = { efectivo: Banknote, tarjeta: CreditCard, yape: Smartphone, plin: Smartphone }
const LABEL = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', yape: 'Yape', plin: 'Plin' }

export default function PayIcon({ method, size = 28, style }) {
  const [broken, setBroken] = useState(false)
  const src = IMG[method]
  if (!src || broken) {
    const Icon = SVG[method] || Wallet
    return (
      <span style={{ width: size, height: size, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--mist)', ...style }}>
        <Icon size={Math.round(size * 0.78)} strokeWidth={1.6} />
      </span>
    )
  }
  return (
    <img
      src={src}
      alt={LABEL[method] || method}
      width={size}
      height={size}
      draggable={false}
      className={`pay-ico ${method === 'efectivo' ? 'cash' : 'brand'}`}
      style={{ width: size, height: size, ...style }}
      onError={() => setBroken(true)}
    />
  )
}
