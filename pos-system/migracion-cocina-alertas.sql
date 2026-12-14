-- ══════════════════════════════════════════════════════════════════
-- migracion-cocina-alertas.sql
-- Umbral (minutos) de la alerta visual + sonora de pedidos demorados en
-- cocina, editable por el admin en Ajustes.
--
-- • Idempotente: se puede correr varias veces.
-- • Requiere migracion-config-negocio.sql (tabla negocio_config).
-- • Sin esta migración la app usa 20 min (el valor fijo de antes).
-- • Seguridad: la columna vive en negocio_config, cuya lectura ya es pública
--   (no contiene datos sensibles) y cuya escritura ya está limitada al admin
--   por la política "negocio_config_update_admin". No se crean grants nuevos.
-- ══════════════════════════════════════════════════════════════════

alter table public.negocio_config
  add column if not exists cocina_alerta_min integer not null default 20;

alter table public.negocio_config drop constraint if exists negocio_config_cocina_alerta_min_check;
alter table public.negocio_config add constraint negocio_config_cocina_alerta_min_check
  check (cocina_alerta_min between 5 and 120);

comment on column public.negocio_config.cocina_alerta_min is
  'Minutos de espera de una ronda en cocina a partir de los cuales suena la alerta (aviso visual a la mitad). 5–120.';
