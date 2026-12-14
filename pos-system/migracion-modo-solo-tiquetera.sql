-- ══════════════════════════════════════════════════════════════════
-- migracion-modo-solo-tiquetera.sql
-- "Modo solo tiquetera": la cocina trabaja SOLO con el ticket impreso y la
-- pantalla de cocina (cocina.html) no muestra pedidos. Se activa en
-- Panel → Ajustes → "Comandas: pantalla de cocina o solo tiquetera".
--
-- Qué cambia con el modo ACTIVO (todo lo hace la app, no esta migración):
--   · cocina.html muestra un aviso en lugar del tablero (sin pedidos,
--     sonidos ni alarmas de demora).
--   · Los pedidos Para Llevar / Delivery / Recojo creados desde el panel
--     nacen "Listos" (status y kitchen_status = 'ready'): pasan directo a
--     "Por Cobrar" en caja y se archivan normalmente al cerrar caja.
--   · Los pedidos se siguen GUARDANDO igual: ventas, caja, cierre,
--     reportes, stock y SUNAT no cambian.
--
-- • Idempotente: se puede correr varias veces.
-- • Requiere migracion-config-negocio.sql (tabla negocio_config).
-- • Sin esta migración la app funciona en el modo normal (pantalla de
--   cocina) y Ajustes muestra el interruptor deshabilitado.
-- • Seguridad: la columna vive en negocio_config, cuya lectura ya es pública
--   (no es un dato sensible) y cuya escritura ya está limitada al admin por
--   la política "negocio_config_update_admin". No se crean grants nuevos.
-- ══════════════════════════════════════════════════════════════════

alter table public.negocio_config
  add column if not exists solo_tiquetera boolean not null default false;

comment on column public.negocio_config.solo_tiquetera is
  'true = la cocina trabaja solo con la comanda impresa: cocina.html no muestra pedidos y los pedidos externos del panel nacen listos para cobrar.';

notify pgrst, 'reload schema';

-- Verificación (opcional): select solo_tiquetera from public.negocio_config where id = 1;
