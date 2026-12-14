import { lazy } from 'react'

/* React.lazy con UN reintento: tras un despliegue nuevo, o con la red
   inestable, la primera descarga del trozo de JS puede fallar. Si el
   reintento también falla, el error llega al ErrorBoundary de la pestaña
   (muestra "Recargar página"). NO se recarga solo: el admin podría tener
   un pedido a medio armar en otra sección. */
export function lazyPanel(loader) {
  return lazy(() => loader().catch(() =>
    new Promise(res => setTimeout(res, 1500)).then(loader)))
}
