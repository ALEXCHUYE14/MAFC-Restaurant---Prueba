-- ══════════════════════════════════════════════════════════════════
-- INSTALACION-COMPLETA.sql — sistema completo en un proyecto Supabase NUEVO
-- Todas las tablas, funciones, permisos y seguridad. NO usar en una base con datos.
--
-- Cómo usarlo: Supabase → SQL Editor → New query → pegar TODO → Run.
-- Corre en UNA transacción: si algo falla no se aplica nada (se puede
-- corregir y volver a correr).
-- Archivo GENERADO por scripts/generar-sql.mjs — no lo edites a mano.
-- Incluye, en este orden:
--    1. supabase-schema.sql
--    2. migracion-egresos-stock.sql
--    3. migracion-catalogo-crud.sql
--    4. migracion-comanda-rondas.sql
--    5. migracion-caja-global-egresos.sql
--    6. migracion-storage-imagenes.sql
--    7. migracion-seguridad-pines-sesiones.sql
--    8. migracion-endurecer-rls.sql
--    9. migracion-auditoria.sql
--   10. migracion-evaluaciones-mesero.sql
--   11. migracion-reservas.sql
--   12. migracion-config-negocio.sql
--   13. migracion-mesas-meseros.sql
--   14. migracion-pago-mixto.sql
--   15. migracion-rondas-atomicas.sql
--   16. migracion-descuento-stock.sql
--   17. migracion-stock-alertas-ingresos.sql
--   18. migracion-insumos-recetas.sql
--   19. migracion-acceso-cocina.sql
--   20. migracion-seguridad-auditoria.sql
--   21. migracion-tamanos-platos.sql
--   22. migracion-mejoras-local.sql
--   23. migracion-cierres-turno.sql
--   24. migracion-produccion-traspaso-mesas.sql
--   25. migracion-cobro-offline.sql
--   26. supabase/ejecutar_cierre_caja_total.sql
--   27. migracion-seguridad-cierre-caja.sql
--   28. migracion-seguridad-fase-a-sesiones.sql
--   29. migracion-cocina-alertas.sql
--   30. migracion-reportes.sql
--   31. migracion-facturacion-nubefact.sql
--   32. migracion-modo-solo-tiquetera.sql
--   33. migracion-validar-tamanos.sql
--   34. migracion-zonas-mesas.sql
-- ══════════════════════════════════════════════════════════════════

begin;

-- Candado: este archivo es SOLO para un proyecto vacío.
do $guarda$
begin
  if to_regclass('public.orders') is not null then
    raise exception 'ESTA BASE YA TIENE EL SISTEMA. No uses INSTALACION-COMPLETA.sql aquí: usa ACTUALIZACION.sql';
  end if;
end
$guarda$;


-- ┌──────────────────────────────────────────────────────────────────
-- │ supabase-schema.sql
-- └──────────────────────────────────────────────────────────────────
 -- ══════════════════════════════════════════════════════════════════════════════
-- ANTOJITOS AL PASO — Schema Supabase (CORREGIDO)
-- Pega TODO este contenido en: Supabase → SQL Editor → New Query → Run
-- ══════════════════════════════════════════════════════════════════════════════


-- ── 1. TABLA ORDERS (pedidos) ─────────────────────────────────────────────────
create table if not exists public.orders (
  id              uuid          default gen_random_uuid() primary key,
  table_number    integer       not null,
  zone            text,
  waiter_id       text,
  waiter_name     text,
  waiter_avatar   text,
  waiter_color    text,
  items           jsonb         not null default '[]',
  status          text          not null default 'pending',
  total           numeric(10,2) default 0,
  subtotal        numeric(10,2) default 0,
  payment_method  text,
  paid_at         timestamptz,
  notes           text,
  created_at      timestamptz   default now(),
  updated_at      timestamptz   default now()
);

-- ── 2. TABLA MESAS (estado en tiempo real — usada por mesero.html y panel admin) ─
-- mesero.html escribe aquí con updateMesaEstado()
-- supabase.js lee con getMesas() y escucha con subscribeMesas()
create table if not exists public.mesas (
  id                   text        primary key,        -- ej: 'table-1', 'table-2'
  numero_mesa          integer     not null unique,
  estado               text        not null default 'libre',  -- 'libre' | 'ocupada'
  mesero_nombre        text,
  mesero_color         text,
  ultima_actualizacion timestamptz default now()
);

-- ── 3. TABLA TABLES (compatibilidad panel admin — TablesContext / subscribeTables) ─
create table if not exists public.tables (
  id               text        primary key,
  number           integer     not null,
  capacity         integer     default 4,
  status           text        default 'available',
  current_order_id uuid        references public.orders(id) on delete set null,
  waiter_id        text,
  waiter_name      text,
  opened_at        timestamptz,
  updated_at       timestamptz default now()
);

-- ── 4. TABLA INVENTORY ───────────────────────────────────────────────────────
create table if not exists public.inventory (
  id          text    primary key,
  menu_id     integer,
  name        text    not null,
  cat         text,
  available   boolean default true,
  stock       integer,
  alert_at    integer
);

-- ── 5. TABLA USERS (perfil extendido de auth.users) ──────────────────────────
create table if not exists public.users (
  id      uuid  references auth.users(id) on delete cascade primary key,
  email   text  not null,
  name    text,
  role    text  not null default 'waiter',
  avatar  text,
  color   text
);

-- ── 6. TABLA VENTAS_MESEROS ───────────────────────────────────────────────────
-- mesero.html escribe aquí con saveVentaMesero() al cerrar una mesa
create table if not exists public.ventas_meseros (
  id             uuid          default gen_random_uuid() primary key,
  mesero_id      text,
  mesero_nombre  text,
  mesa_nro       integer,
  total          numeric(10,2),
  metodo_pago    text,
  zona           text,
  items          jsonb         default '[]',
  created_at     timestamptz   default now()
);


-- ── 7. REALTIME — habilitar para todas las tablas críticas ───────────────────
-- Usa bloques DO para ignorar si la tabla ya está en la publicación (error 42710).
do $$ begin alter publication supabase_realtime add table public.orders;          exception when others then null; end $$;
do $$ begin alter publication supabase_realtime add table public.mesas;           exception when others then null; end $$;
do $$ begin alter publication supabase_realtime add table public.tables;          exception when others then null; end $$;
do $$ begin alter publication supabase_realtime add table public.ventas_meseros;  exception when others then null; end $$;


-- ── 8. ROW LEVEL SECURITY ────────────────────────────────────────────────────
alter table public.orders          enable row level security;
alter table public.mesas           enable row level security;
alter table public.tables          enable row level security;
alter table public.inventory       enable row level security;
alter table public.users           enable row level security;
alter table public.ventas_meseros  enable row level security;


-- ── 9. ELIMINAR POLÍTICAS ANTIGUAS (para evitar conflictos) ──────────────────
drop policy if exists "Acceso autenticado - orders"      on public.orders;
drop policy if exists "Acceso autenticado - tables"      on public.tables;
drop policy if exists "Acceso autenticado - inventory"   on public.inventory;
drop policy if exists "Acceso autenticado - users"       on public.users;
drop policy if exists "Acceso publico - orders"          on public.orders;
drop policy if exists "Acceso publico - mesas"           on public.mesas;
drop policy if exists "Acceso publico - tables"          on public.tables;
drop policy if exists "Acceso publico - inventory"       on public.inventory;
drop policy if exists "Acceso publico - users"           on public.users;
drop policy if exists "Acceso publico - ventas_meseros"  on public.ventas_meseros;


-- ── 10. POLÍTICAS ABIERTAS (anon + authenticated) ────────────────────────────
-- CAUSA DEL PROBLEMA: las políticas anteriores usaban auth.role() = 'authenticated'
-- lo que bloqueaba TODO insert/update desde mesero.html (cliente anónimo sin login).
-- Con using(true) / with check(true) funciona para ambos roles.

create policy "Acceso publico - orders"
  on public.orders for all
  using (true)
  with check (true);

create policy "Acceso publico - mesas"
  on public.mesas for all
  using (true)
  with check (true);

create policy "Acceso publico - tables"
  on public.tables for all
  using (true)
  with check (true);

create policy "Acceso publico - inventory"
  on public.inventory for all
  using (true)
  with check (true);

create policy "Acceso publico - users"
  on public.users for all
  using (true)
  with check (true);

create policy "Acceso publico - ventas_meseros"
  on public.ventas_meseros for all
  using (true)
  with check (true);


-- ── 11. ÍNDICES ───────────────────────────────────────────────────────────────
create index if not exists idx_orders_status     on public.orders(status);
create index if not exists idx_orders_created_at on public.orders(created_at desc);
create index if not exists idx_orders_table      on public.orders(table_number);
create index if not exists idx_mesas_numero      on public.mesas(numero_mesa);


-- ── 12. TRIGGER updated_at automático ────────────────────────────────────────
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists orders_updated_at on public.orders;
create trigger orders_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

drop trigger if exists tables_updated_at on public.tables;
create trigger tables_updated_at
  before update on public.tables
  for each row execute function public.set_updated_at();


-- ── 13. DATOS INICIALES — mesas (1 a 15, ajusta según tu local) ──────────────
insert into public.mesas (id, numero_mesa, estado)
select 'table-' || n, n, 'libre'
from generate_series(1, 15) as n
on conflict (id) do nothing;


-- ── 14. MIGRACIÓN: columnas kitchen_status / is_modified + índices ───────────
-- Usa IF NOT EXISTS para ser idempotente (seguro de ejecutar varias veces).
-- IMPORTANTE: corre esto aunque el schema base ya estuviera aplicado.

alter table public.orders add column if not exists kitchen_status text    default 'pending';
alter table public.orders add column if not exists is_modified    boolean default false;

create index if not exists idx_orders_zone           on public.orders(zone);
create index if not exists idx_orders_kitchen_status on public.orders(kitchen_status);


-- ── 15. FUNCIÓN RPC: cerrar_caja_reset ───────────────────────────────────────
-- Llamada desde el botón "Cerrar Caja" en el panel administrativo.
-- SECURITY DEFINER = corre con privilegios del owner de la función (postgres),
-- bypassando RLS para el rol anónimo (clave pública del sistema).
-- Regla de negocio: Para Llevar / Delivery en preparación NO se archivan
-- hasta que el cocinero los marque "Listo" (kitchen_status = 'ready').

create or replace function public.cerrar_caja_reset()
returns void
language plpgsql
security definer
set search_path = public
as $func$
begin
  update orders
  set    status     = 'archivado',
         updated_at = now()
  where  status <> 'archivado'
    and  (
           zone is null
           or zone not in ('Para Llevar', 'Delivery', 'Recojo en Local')
           or kitchen_status = 'ready'
         );

  update mesas
  set    estado               = 'libre',
         mesero_nombre        = null,
         mesero_color         = null,
         ultima_actualizacion = now()
  where  estado <> 'libre';
end;
$func$;

grant execute on function public.cerrar_caja_reset() to anon;
grant execute on function public.cerrar_caja_reset() to authenticated;


-- ── 16. FUNCIÓN RPC: cerrar_caja_y_reiniciar_dia ─────────────────────────────
-- Versión completa de cierre de día: archiva TODOS los pedidos (sin excepción),
-- libera todas las mesas y limpia ventas_meseros del día actual.
-- Llamada exclusivamente desde el botón "Cerrar Caja" del panel administrativo.
-- SECURITY DEFINER garantiza ejecución con privilegios de superusuario,
-- evitando violaciones de Foreign Key o restricciones RLS desde el cliente.

create or replace function public.cerrar_caja_y_reiniciar_dia()
returns void
language plpgsql
security definer
set search_path = public
as $func$
begin
  -- 1. Archivar TODOS los pedidos del día que no estén ya archivados.
  --    Incluye Para Llevar, Delivery y cualquier estado (pending, served, pagado, etc.)
  update orders
  set    status     = 'archivado',
         updated_at = now()
  where  status <> 'archivado';

  -- 2. Liberar todas las mesas: estado='libre', limpiar mesero asignado.
  update mesas
  set    estado               = 'libre',
         mesero_nombre        = null,
         mesero_color         = null,
         ultima_actualizacion = now()
  where  estado <> 'libre';

  -- 3. Eliminar ventas_meseros del día actual (reinicio de contadores diarios).
  --    Se conservan los registros de días anteriores para historial.
  delete from ventas_meseros
  where  created_at >= current_date;
end;
$func$;

grant execute on function public.cerrar_caja_y_reiniciar_dia() to anon;
grant execute on function public.cerrar_caja_y_reiniciar_dia() to authenticated;


-- ── 17. FUNCIÓN RPC: cerrar_caja_y_reiniciar_jornada ─────────────────────────
-- Alias semántico de cerrar_caja_y_reiniciar_dia con nombre canónico definitivo.
-- Opera con SECURITY DEFINER para bypasar RLS desde el cliente anónimo (admin
-- hardcoded). Archiva pedidos, libera mesas y borra ventas del día en una sola
-- transacción atómica — sin violar Foreign Keys ni restricciones de integridad.
-- Tablas maestras intactas: inventory, users, tables (estructura), menu.

create or replace function public.cerrar_caja_y_reiniciar_jornada()
returns void
language plpgsql
security definer
set search_path = public
as $func$
begin
  -- 1. Archivar TODOS los pedidos activos del día (cualquier status, cualquier zona).
  --    Tablas maestras (inventory, users) NO se tocan.
  update orders
  set    status     = 'archivado',
         updated_at = now()
  where  status <> 'archivado';

  -- 2. Liberar todas las mesas del salón.
  update mesas
  set    estado               = 'libre',
         mesero_nombre        = null,
         mesero_color         = null,
         ultima_actualizacion = now()
  where  estado <> 'libre';

  -- 3. Borrar ventas_meseros del día actual.
  --    Registros de días anteriores se conservan para historial e informes.
  delete from ventas_meseros
  where  created_at >= current_date;
end;
$func$;

grant execute on function public.cerrar_caja_y_reiniciar_jornada() to anon;
grant execute on function public.cerrar_caja_y_reiniciar_jornada() to authenticated;


-- ── 18. FUNCIÓN RPC: ejecutar_cierre_caja_total ───────────────────────────────
-- Nombre canónico final para el botón "Cerrar Caja" del panel administrativo.
-- SECURITY DEFINER: corre con privilegios del owner, bypasando RLS y FK checks
-- que bloquearían al cliente anónimo. Operación atómica en una sola transacción:
--   1. Archiva todos los pedidos del día (cualquier estado, cualquier zona).
--   2. Libera todas las mesas del salón (estado='libre', sin mesero asignado).
--   3. Elimina las ventas_meseros del día actual (historial previo intacto).
-- Tablas maestras NO tocadas: inventory, users, tables (estructura), menú.

create or replace function public.ejecutar_cierre_caja_total()
returns void
language plpgsql
security definer
set search_path = public
as $func$
begin
  -- 1. Archivar pedidos activos del día (orders)
  update orders
  set    status     = 'archivado',
         updated_at = now()
  where  status <> 'archivado';

  -- 2. Liberar mesas del salón (mesas)
  update mesas
  set    estado               = 'libre',
         mesero_nombre        = null,
         mesero_color         = null,
         ultima_actualizacion = now()
  where  estado <> 'libre';

  -- 3. Limpiar ventas_meseros del día actual
  delete from ventas_meseros
  where  created_at >= current_date;
end;
$func$;

grant execute on function public.ejecutar_cierre_caja_total() to anon;
grant execute on function public.ejecutar_cierre_caja_total() to authenticated;


-- ══════════════════════════════════════════════════════════════════════════════
-- DESPUÉS DE EJECUTAR ESTE SCRIPT EN SUPABASE:
--
-- 1. Verifica que las 6 tablas existen en Table Editor:
--    orders, mesas, tables, inventory, users, ventas_meseros
--
-- 2. Verifica Realtime en: Database → Replication → supabase_realtime
--    Deben aparecer: orders, mesas, tables
--
-- 3. Crea tu usuario admin desde: Supabase → Authentication → Users → Add user
--    Email: admin@antojitos.com   Password: Admin2024!
--
-- 4. Inserta el perfil admin (reemplaza <UUID> con el UUID del paso anterior):
--    insert into public.users (id, email, name, role, avatar, color)
--    values ('<UUID>', 'admin@antojitos.com', 'Miguel Admin', 'admin', '👑', '#f5a623');
--
-- 5. Abre mesero.html en el navegador, abre DevTools → Consola.
--    Al enviar una comanda debe aparecer:
--      [DB] INSERT orders → { mesa, zone, waiter, total }
--      [DB] orders INSERT OK — id: xxxxxxxx-...
--    Si aparece error 42501 → las políticas RLS no se aplicaron, repite el script.
-- ══════════════════════════════════════════════════════════════════════════════

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-egresos-stock.sql
-- └──────────────────────────────────────────────────────────────────
-- 0. Función helper que faltaba: obtiene el rol del usuario autenticado
--    (requiere que public.users con columna "role" ya exista — así es en tu proyecto)
create or replace function public.get_user_role()
returns text language sql stable security definer as $$
  select role from public.users where id = auth.uid();
$$;

-- 1. Ampliar inventory con precio e imagen editables desde el AdminDashboard
--    (inventory ya está en supabase_realtime, no hace falta agregarla de nuevo)
alter table public.inventory add column if not exists price   numeric(10,2);
alter table public.inventory add column if not exists img_url text;

-- 2. Nueva tabla de Egresos / Gastos
create table if not exists public.egresos (
  id          uuid primary key default gen_random_uuid(),
  concepto    text not null,
  monto       numeric(10,2) not null,
  categoria   text not null default 'Otros',
  metodo_pago text,
  notas       text,
  created_by  text,
  fecha       timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
alter table public.egresos enable row level security;

create policy "admin_egresos_all"
  on public.egresos for all
  using (public.get_user_role() = 'admin');

alter publication supabase_realtime add table public.egresos;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-catalogo-crud.sql
-- └──────────────────────────────────────────────────────────────────
-- 1. "Eliminar" un plato del catálogo estático (se oculta, no se borra del código)
alter table public.inventory add column if not exists hidden boolean not null default false;

-- 2. Nueva tabla de platos/bebidas creados desde el AdminDashboard
create table if not exists public.menu_items (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  cat         text not null,
  price       numeric(10,2) not null check (price >= 0),
  img_url     text,
  description text,
  available   boolean not null default true,
  stock       integer,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.menu_items enable row level security;

do $$ begin
  create policy "auth_menu_items_select"
    on public.menu_items for select
    using (auth.role() = 'authenticated');
exception when duplicate_object then null;
end $$;

do $$ begin
  create policy "admin_menu_items_modify"
    on public.menu_items for all
    using (public.get_user_role() = 'admin');
exception when duplicate_object then null;
end $$;

do $$ begin
  alter publication supabase_realtime add table public.menu_items;
exception when duplicate_object then null;
end $$;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-comanda-rondas.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Comandas por RONDA (envío incremental e ilimitado a cocina)
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   Antes, cuando un mesero agregaba productos a una mesa que YA tenía
--   un pedido enviado a cocina, mesero.html reenviaba el carrito
--   COMPLETO (viejo + nuevo) y cocina.html mostraba todo de nuevo,
--   confundiendo al cocinero sobre qué es realmente nuevo. Además, si
--   cocina ya había marcado el pedido como "Listo", el sistema
--   BLOQUEABA por completo cualquier producto adicional para esa mesa.
--
--   Ahora cada pedido de mesa guarda un historial de RONDAS en la
--   columna `rounds` (una por cada vez que el mesero envía algo nuevo
--   a cocina):
--
--     rounds: [
--       { n: 1, status: 'listo',     items: [...], sentAt, startedAt, readyAt },
--       { n: 2, status: 'pendiente', items: [...], sentAt, startedAt: null, readyAt: null },
--       ...
--     ]
--
--   status de cada ronda: 'pendiente' | 'en_cocina' | 'listo'.
--
--   - mesero.html puede seguir agregando y enviando rondas nuevas de
--     forma ILIMITADA mientras la cuenta no esté pagada — incluso si
--     rondas anteriores ya están "Listas".
--   - cocina.html muestra y procesa SOLO las rondas activas (no
--     'listo'), cada una con su propio botón "Empezar Preparación" /
--     "Marcar Lista" — nunca vuelve a listar ítems ya despachados.
--   - `items` y `total` (las columnas que ya existían) SIGUEN siendo el
--     pedido COMPLETO acumulado de la mesa — AdminDashboard, Caja, el
--     cierre de caja y la pre-cuenta no cambian en absoluto: siguen
--     leyendo el total real de todo lo consumido.
--   - `status` (la columna que ya existía) sigue reflejando un resumen
--     agregado ('pending'/'preparing'/'ready') calculado a partir de
--     las rondas, así que toda la lógica existente que ya filtraba o
--     coloreaba por `status` sigue funcionando sin cambios.
--
-- Seguro de ejecutar más de una vez (IF NOT EXISTS).
-- Si esta migración NO se ejecuta, el sistema sigue funcionando
-- exactamente como antes de esta función (mesero.html y cocina.html
-- degradan automáticamente sin la columna `rounds` — no rompe nada),
-- solo que no se obtiene el envío por rondas hasta aplicarla.
--
-- NOTA: si en algún momento se aplicó una migración anterior que
-- agregaba `last_batch_items`, esa columna queda en desuso (ya no la
-- lee ni la escribe el código) — puede eliminarse opcionalmente, pero
-- dejarla no causa ningún problema.
-- ══════════════════════════════════════════════════════════════════

alter table public.orders
  add column if not exists rounds jsonb;

comment on column public.orders.rounds is
  'Historial de rondas enviadas a cocina para pedidos de mesa: [{n, status: pendiente|en_cocina|listo, items, sentAt, startedAt, readyAt}]. NULL/vacío = pedido legado sin rondas (se degrada al comportamiento de un solo envío).';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-caja-global-egresos.sql
-- └──────────────────────────────────────────────────────────────────
-- 1. Egresos — columna de archivado por cierre de caja
alter table public.egresos add column if not exists archived boolean not null default false;

-- 2. Estado global de caja — fila única (id=1), visible desde POS, Externos
--    y app mesero.html (en cualquier dispositivo)
create table if not exists public.caja_estado (
  id            int primary key default 1,
  is_open       boolean not null default false,
  opened_at     timestamptz,
  opened_by     text,
  fondo_inicial numeric(10,2),
  closed_at     timestamptz,
  updated_at    timestamptz not null default now(),
  constraint caja_estado_singleton check (id = 1)
);
insert into public.caja_estado (id, is_open) values (1, false)
  on conflict (id) do nothing;
alter table public.caja_estado enable row level security;

do $$ begin
  create policy "auth_caja_estado_select"
    on public.caja_estado for select
    using (auth.role() = 'authenticated');
exception when duplicate_object then null;
end $$;

do $$ begin
  create policy "admin_caja_estado_modify"
    on public.caja_estado for update
    using (public.get_user_role() = 'admin');
exception when duplicate_object then null;
end $$;

do $$ begin
  alter publication supabase_realtime add table public.caja_estado;
exception when duplicate_object then null;
end $$;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-storage-imagenes.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Fotos de platos en Supabase Storage (no en la fila)
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   Cada foto de plato se guardaba como texto base64 (data-URI) DENTRO
--   de la columna img_url de `inventory`/`menu_items`. Eso infla cada
--   SELECT * y cada payload de Realtime de esas tablas, y fue la causa
--   raíz del bug de imágenes que se parchó una vez (Supabase Realtime
--   omite columnas TOAST grandes en los eventos UPDATE, así que un
--   toggle de disponibilidad podía borrar la foto en pantalla).
--
--   Esta migración crea el bucket público "menu-images". El código ya
--   fue actualizado (src/services/storage.js) para subir ahí la foto
--   comprimida y guardar solo su URL (un string corto) en la fila.
--
-- Compatibilidad con fotos YA subidas: total. img_url simplemente se
-- muestra en un <img src>, sin importar si es un data-URI viejo o una
-- URL nueva de Storage — las fotos existentes NO necesitan tocarse
-- para seguir funcionando. Solo las fotos que subas/reemplaces DE AQUÍ
-- EN ADELANTE usan el bucket.
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta, el sistema sigue funcionando EXACTO
-- como antes — src/services/storage.js detecta que el bucket no existe
-- y cae automáticamente al data-URI de siempre. Subir una foto nunca
-- se rompe por esto.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Bucket público — las fotos de platos son visibles para
--       cualquier cliente del local, igual que ya lo eran como
--       data-URI (no es información sensible). ────────────────────────
insert into storage.buckets (id, name, public)
values ('menu-images', 'menu-images', true)
on conflict (id) do nothing;


-- ── 2. Políticas sobre storage.objects, acotadas a este bucket ──────────
-- Lectura pública (además de que el bucket ya es public=true).
do $$ begin
  create policy "menu_images_select_public"
    on storage.objects for select
    using (bucket_id = 'menu-images');
exception when duplicate_object then null; end $$;

-- Solo un ADMIN autenticado puede subir/reemplazar/borrar fotos —
-- coincide con quién sube fotos hoy (solo el AdminDashboard → Stock).
do $$ begin
  create policy "menu_images_insert_admin"
    on storage.objects for insert
    with check (bucket_id = 'menu-images' and public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "menu_images_update_admin"
    on storage.objects for update
    using (bucket_id = 'menu-images' and public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "menu_images_delete_admin"
    on storage.objects for delete
    using (bucket_id = 'menu-images' and public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;


-- ══════════════════════════════════════════════════════════════════
-- OPCIONAL — backfill de fotos YA subidas como base64
-- ══════════════════════════════════════════════════════════════════
-- No hace falta correr nada más: las fotos existentes siguen
-- funcionando tal como están. Si en algún momento quieres "aligerar"
-- las filas viejas (mover sus data-URI al bucket también), la forma
-- más simple es: entra a Stock en el AdminDashboard y vuelve a subir
-- la misma foto de cada plato que quieras migrar — eso solo la sube al
-- bucket y reemplaza el data-URI por la URL nueva, sin tocar SQL.

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-seguridad-pines-sesiones.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: PIN individual por mesero + bitácora de sesiones
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   Antes, TODOS los meseros compartían el mismo PIN "1414" — hardcodeado
--   en el código fuente de mesero.html — tanto para iniciar turno como
--   para cerrarlo. Cualquiera con el código (visible con "Ver código
--   fuente" del navegador) podía iniciar sesión como cualquier mesero, o
--   cerrar el turno de OTRO mesero. Tampoco existía ningún registro de
--   quién entró/salió y cuándo.
--
--   Ahora cada mesero tiene su PROPIO PIN, guardado con hash (nunca en
--   texto plano) en `mesero_pins`, verificado en el SERVIDOR mediante la
--   función verify_mesero_pin() — el navegador nunca ve el hash, solo
--   recibe true/false. Además, cada inicio/cierre de turno queda
--   registrado en `mesero_sesiones` (bitácora de auditoría).
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta, el sistema sigue funcionando EXACTO
-- como antes (mesero.html detecta que la función RPC no existe y usa el
-- PIN compartido "1414" de respaldo) — no bloquea el acceso de nadie.
-- ══════════════════════════════════════════════════════════════════

-- pgcrypto — necesaria para crypt()/gen_salt() (hash de PINes)
create extension if not exists pgcrypto;


-- ── 1. TABLA mesero_pins — PIN hasheado por mesero ───────────────────────────
create table if not exists public.mesero_pins (
  waiter_id   text primary key,
  pin_hash    text not null,
  updated_at  timestamptz default now()
);

alter table public.mesero_pins enable row level security;
-- A PROPÓSITO no se crea NINGUNA política pública aquí — nadie puede
-- hacer SELECT/INSERT/UPDATE directo sobre esta tabla desde el cliente
-- (ni con la anon key). El ÚNICO acceso es a través de las funciones RPC
-- de abajo, que corren con privilegios de owner (security definer).


-- ── 2. TABLA mesero_sesiones — bitácora de inicio/cierre de turno ───────────
create table if not exists public.mesero_sesiones (
  id          uuid primary key default gen_random_uuid(),
  waiter_id   text not null,
  waiter_name text,
  login_at    timestamptz default now(),
  logout_at   timestamptz,
  device      text
);

alter table public.mesero_sesiones enable row level security;

do $$ begin
  create policy "mesero_sesiones_insert" on public.mesero_sesiones
    for insert with check (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "mesero_sesiones_select" on public.mesero_sesiones
    for select using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "mesero_sesiones_update" on public.mesero_sesiones
    for update using (true) with check (true);
exception when duplicate_object then null; end $$;
-- Nota: A PROPÓSITO no hay política de DELETE — la bitácora es de solo
-- lectura/anexado desde el cliente, nunca se borra desde ahí.

do $$ begin alter publication supabase_realtime add table public.mesero_sesiones; exception when others then null; end $$;

create index if not exists idx_mesero_sesiones_waiter on public.mesero_sesiones (waiter_id, login_at desc);


-- ── 3. RPC verify_mesero_pin — la ÚNICA forma de comprobar un PIN ───────────
-- Devuelve true/false. Nunca expone el hash almacenado.
create or replace function public.verify_mesero_pin(p_waiter_id text, p_pin text)
returns boolean
language sql
security definer
set search_path = public, extensions
as $$
  select exists (
    select 1 from public.mesero_pins
    where waiter_id = p_waiter_id
      and pin_hash = crypt(p_pin, pin_hash)
  );
$$;

revoke all on function public.verify_mesero_pin(text, text) from public;
grant execute on function public.verify_mesero_pin(text, text) to anon, authenticated;


-- ── 3b. RPC mesero_pin_configured — ¿este mesero YA tiene PIN individual? ───
-- Permite un rollout incremental sin riesgo de bloquear a nadie: mientras
-- un mesero no tenga PIN asignado (todavía no se corrió set_mesero_pin para
-- él), mesero.html sabe que debe seguir aceptando el PIN compartido de
-- respaldo SOLO para ese mesero — apenas se le asigna un PIN individual,
-- deja de aceptar el compartido automáticamente.
create or replace function public.mesero_pin_configured(p_waiter_id text)
returns boolean
language sql
security definer
set search_path = public, extensions
as $$
  select exists (select 1 from public.mesero_pins where waiter_id = p_waiter_id);
$$;

revoke all on function public.mesero_pin_configured(text) from public;
grant execute on function public.mesero_pin_configured(text) to anon, authenticated;


-- ── 4. RPC set_mesero_pin — fijar/cambiar el PIN de un mesero ───────────────
-- NO se otorga a `anon` (mesero.html no puede llamarla) — solo a
-- `authenticated` (para cuando el AdminDashboard tenga un panel de
-- gestión de PINes) y de momento se ejecuta a mano desde el SQL Editor.
create or replace function public.set_mesero_pin(p_waiter_id text, p_pin text)
returns void
language sql
security definer
set search_path = public, extensions
as $$
  insert into public.mesero_pins (waiter_id, pin_hash, updated_at)
  values (p_waiter_id, crypt(p_pin, gen_salt('bf')), now())
  on conflict (waiter_id) do update
    set pin_hash = excluded.pin_hash, updated_at = now();
$$;

revoke all on function public.set_mesero_pin(text, text) from public;
grant execute on function public.set_mesero_pin(text, text) to authenticated;


-- ══════════════════════════════════════════════════════════════════
-- PASO FINAL — EJECUTA ESTO UNA VEZ (cambia los PIN de ejemplo por unos
-- reales de 4 dígitos, uno distinto por cada mesero). Los `waiter_id`
-- deben coincidir con los `id` del arreglo WAITERS en mesero.html
-- (hoy: 'w1' Carlos, 'w2' María, 'w3' Pedro, 'w4' Carmen).
-- ══════════════════════════════════════════════════════════════════
-- select public.set_mesero_pin('w1', '1234');  -- Carlos
-- select public.set_mesero_pin('w2', '2345');  -- María
-- select public.set_mesero_pin('w3', '3456');  -- Pedro
-- select public.set_mesero_pin('w4', '4567');  -- Carmen
--
-- Mientras no ejecutes lo anterior, TODOS siguen accediendo con el PIN
-- compartido "1414" de respaldo (verify_mesero_pin devuelve false para
-- un waiter_id sin PIN asignado, y mesero.html cae automáticamente al
-- PIN de respaldo). En cuanto asignes un PIN a un mesero con
-- set_mesero_pin(), ESE mesero deja de aceptar "1414" y solo funciona
-- su PIN nuevo.

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-endurecer-rls.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Endurecer RLS (Row Level Security)
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve — DOS problemas distintos, encontrados al auditar cada
-- política de cada tabla contra el código real que las usa:
--
-- (A) BUG EN PRODUCCIÓN — dos tablas bloquean SELECT a `anon`:
--     `caja_estado` y `menu_items` exigían auth.role() = 'authenticated'
--     para leer. Eso funciona para el AdminDashboard (login real de
--     Supabase Auth), pero mesero.html y cocina.html son ANÓNIMOS por
--     diseño (login propio por PIN, no usan Supabase Auth) — sus
--     lecturas a esas dos tablas venían siendo filtradas en silencio
--     (RLS no da error, simplemente devuelve 0 filas), así que:
--       · el candado de "Caja Cerrada" en mesero.html nunca se activaba
--         de verdad (cajaAbierta se queda en su default `true` para
--         siempre en esa app).
--       · los platos nuevos creados desde Stock (tabla menu_items)
--         probablemente NO estaban llegando a mesero.html.
--     Este archivo corrige el SELECT de ambas tablas a público — son
--     datos no sensibles (un booleano de caja abierta/cerrada, y el
--     catálogo de platos que de todos modos se le muestra al cliente).
--     Los UPDATE/INSERT/DELETE de esas dos tablas SIGUEN restringidos
--     a admin — nada de esto afloja la escritura.
--
-- (B) SUPERFICIE DE ATAQUE — `orders`, `mesas`, `tables`, `inventory`,
--     `ventas_meseros` y `users` tenían políticas "for all using(true)":
--     cualquiera con la anon key (visible en el código fuente de
--     mesero.html/cocina.html) podía leer Y BORRAR cualquier fila de
--     pedidos, mesas, stock, ventas o el listado de usuarios — sin
--     pasar por la app en absoluto, directo contra la API de Supabase.
--     Este archivo reemplaza cada "for all" por políticas explícitas
--     SOLO para los verbos (select/insert/update) que el código
--     REALMENTE usa — verificado grep por grep contra mesero.html,
--     cocina.html y src/services/supabase.js antes de escribir esto.
--     Ninguna de esas tablas se borra jamás desde el cliente (los
--     "cierres" son soft-delete vía columna `status`/`archived`), así
--     que DELETE queda simplemente SIN política — nadie puede borrar
--     nada desde fuera de la base de datos.
--
-- Riesgo de esta migración: BAJO. No se le quita ningún permiso a
-- ninguna operación que el código realmente haga — se verificó cada
-- tabla contra su uso real antes de escribir la política. Aun así,
-- después de correrla, prueba el flujo completo una vez (login mesero,
-- enviar comanda, cobrar, abrir/cerrar caja, editar stock) antes de
-- confiar en que quedó perfecto.
--
-- Seguro de ejecutar más de una vez.
-- ══════════════════════════════════════════════════════════════════


-- ── A1. caja_estado — arreglar el SELECT bloqueado para anon ────────────────
drop policy if exists "auth_caja_estado_select" on public.caja_estado;
create policy "public_caja_estado_select"
  on public.caja_estado for select
  using (true);
-- admin_caja_estado_modify (UPDATE, solo admin) queda intacta.


-- ── A2. menu_items — arreglar el SELECT bloqueado para anon ─────────────────
drop policy if exists "auth_menu_items_select" on public.menu_items;
create policy "public_menu_items_select"
  on public.menu_items for select
  using (true);
-- admin_menu_items_modify (insert/update/delete, solo admin) queda intacta.


-- ── B1. orders — quitar DELETE de la superficie pública ──────────────────────
-- Uso real verificado: SELECT (las 3 apps) · INSERT (mesero.html, nuevo
-- pedido) · UPDATE (mesero.html: rondas/pago · cocina.html: estado ·
-- AdminDashboard/Caja: cierre). DELETE: sin uso en ningún flujo activo.
drop policy if exists "Acceso publico - orders" on public.orders;

do $$ begin
  create policy "orders_select" on public.orders for select using (true);
exception when duplicate_object then null; end $$;
do $$ begin
  create policy "orders_insert" on public.orders for insert with check (true);
exception when duplicate_object then null; end $$;
do $$ begin
  create policy "orders_update" on public.orders for update using (true) with check (true);
exception when duplicate_object then null; end $$;


-- ── B2. mesas — quitar INSERT y DELETE de la superficie pública ─────────────
-- Uso real verificado: SELECT + UPDATE (estado de la mesa). Las 30 filas
-- se siembran una sola vez por SQL — el cliente nunca inserta ni borra.
drop policy if exists "Acceso publico - mesas" on public.mesas;

do $$ begin
  create policy "mesas_select" on public.mesas for select using (true);
exception when duplicate_object then null; end $$;
do $$ begin
  create policy "mesas_update" on public.mesas for update using (true) with check (true);
exception when duplicate_object then null; end $$;


-- ── B3. tables — quitar INSERT y DELETE de la superficie pública ────────────
-- Uso real verificado: SELECT + UPDATE (TableMap del AdminDashboard).
drop policy if exists "Acceso publico - tables" on public.tables;

do $$ begin
  create policy "tables_select" on public.tables for select using (true);
exception when duplicate_object then null; end $$;
do $$ begin
  create policy "tables_update" on public.tables for update using (true) with check (true);
exception when duplicate_object then null; end $$;


-- ── B4. inventory — quitar INSERT y DELETE de la superficie pública ─────────
-- Uso real verificado: SELECT (las 3 apps) + UPDATE (InventoryPanel:
-- precio/stock/disponibilidad/imagen). Las filas del catálogo estático
-- se siembran una sola vez por SQL — el cliente nunca inserta ni borra.
drop policy if exists "Acceso publico - inventory" on public.inventory;

do $$ begin
  create policy "inventory_select" on public.inventory for select using (true);
exception when duplicate_object then null; end $$;
do $$ begin
  create policy "inventory_update" on public.inventory for update using (true) with check (true);
exception when duplicate_object then null; end $$;


-- ── B5. ventas_meseros — quitar UPDATE y DELETE de la superficie pública ────
-- Uso real verificado: SELECT (reportes/turno) + INSERT (al cobrar una
-- mesa). Un registro de venta nunca se edita ni se borra una vez creado
-- — es historial contable.
drop policy if exists "Acceso publico - ventas_meseros" on public.ventas_meseros;

do $$ begin
  create policy "ventas_meseros_select" on public.ventas_meseros for select using (true);
exception when duplicate_object then null; end $$;
do $$ begin
  create policy "ventas_meseros_insert" on public.ventas_meseros for insert with check (true);
exception when duplicate_object then null; end $$;


-- ── B6. users — de "cualquiera lee todo" a "cada quien lee su propio perfil" ─
-- Uso real verificado: el AdminDashboard solo lee el perfil del usuario
-- YA autenticado (auth.uid()), nunca el de otro. No hay INSERT/UPDATE/
-- DELETE desde el cliente (el perfil se crea por SQL al dar de alta un
-- admin nuevo). Antes cualquiera con la anon key podía listar nombres y
-- correos de TODO el staff — ahora cada sesión solo ve su propia fila.
drop policy if exists "Acceso publico - users" on public.users;

do $$ begin
  create policy "users_select_own" on public.users for select using (auth.uid() = id);
exception when duplicate_object then null; end $$;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-auditoria.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Auditoría — bitácora de acciones administrativas
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   Hasta ahora no había forma de saber quién cambió un precio, quién
--   abrió/cerró caja, o quién creó/editó/borró un egreso o un plato
--   del catálogo — ni cuándo. Esta migración agrega una tabla de solo
--   registro (`audit_log`).
--
--   El panel admin escribe aquí DESPUÉS de que la operación real ya
--   tuvo éxito — nunca antes, nunca la bloquea. Ver DB.logAudit() en
--   src/services/supabase.js: si el insert de auditoría falla (o esta
--   migración no se corrió y la tabla no existe), la operación
--   original YA SE GUARDÓ igual — auditar es best-effort, no una
--   transacción con la acción que audita.
--
--   Solo el panel admin escribe y lee aquí (requiere sesión real de
--   Supabase Auth vía public.get_user_role() = 'admin') — mesero.html
--   y cocina.html son anónimos por diseño y nunca tocan esta tabla.
--
-- Requiere haber corrido antes migracion-egresos-stock.sql (ahí se
-- define public.get_user_role(), reutilizada aquí).
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta, el sistema sigue funcionando EXACTO
-- como antes — DB.logAudit()/getAuditLog() detectan que la tabla no
-- existe y no hacen nada (la pestaña Auditoría queda vacía con un
-- aviso, en vez de romperse).
-- ══════════════════════════════════════════════════════════════════

create table if not exists public.audit_log (
  id          uuid primary key default gen_random_uuid(),
  actor_id    uuid,                        -- auth.uid() de quien hizo la acción
  actor_name  text,                        -- nombre legible al momento del hecho
  action      text not null,               -- 'price_change' · 'caja_open' · 'caja_close' ·
                                            -- 'expense_create'/'update'/'delete' ·
                                            -- 'menu_item_create'/'update'/'delete'
  entity      text,                        -- tabla afectada: 'inventory' · 'caja_estado' · 'egresos' · 'menu_items'
  entity_id   text,                        -- id de la fila afectada
  detail      jsonb default '{}'::jsonb,   -- contexto libre: { "antes": {...}, "despues": {...} }
  created_at  timestamptz default now()
);

alter table public.audit_log enable row level security;

do $$ begin
  create policy "audit_log_select" on public.audit_log
    for select using (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "audit_log_insert" on public.audit_log
    for insert with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;
-- A propósito NO hay política de UPDATE ni DELETE — una bitácora que se
-- puede editar o borrar desde el cliente no sirve como auditoría.

create index if not exists idx_audit_log_created_at on public.audit_log (created_at desc);
create index if not exists idx_audit_log_action     on public.audit_log (action);

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-evaluaciones-mesero.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Calificación de turno — evaluación de meseros
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   El panel "Personal" del AdminDashboard ya mide ventas, tiempo de
--   atención y horas de turno de forma automática (datos objetivos).
--   Esta migración agrega la pieza subjetiva: que el admin pueda
--   puntuar (1-5) y comentar el desempeño de un mesero — trato al
--   cliente, orden, actitud — algo que ningún dato de `orders` puede
--   medir por sí solo.
--
--   Tabla nueva `mesero_evaluaciones`, independiente de `orders` y de
--   `mesero_sesiones` — no se vincula a un turno específico por id
--   para mantenerla simple; basta con guardar cuándo se hizo. Solo el
--   panel admin escribe y lee aquí (RLS restringida a admin, mismo
--   patrón que audit_log). A propósito NO hay política de UPDATE ni
--   DELETE — una calificación ya dada no se edita ni se borra desde
--   el cliente; si hace falta corregir algo, se agrega una evaluación
--   nueva con el comentario de corrección.
--
-- Requiere haber corrido antes migracion-egresos-stock.sql (define
-- public.get_user_role(), reutilizada aquí).
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta, el sistema sigue funcionando EXACTO
-- como antes — DB.addEvaluacionMesero()/getEvaluacionesMesero() ya
-- degradan de forma segura (ver src/services/supabase.js): el botón
-- "Evaluar turno" muestra un error claro en vez de perder la
-- calificación en silencio, y el resto del panel Personal sigue
-- funcionando sin esta columna.
-- ══════════════════════════════════════════════════════════════════

create table if not exists public.mesero_evaluaciones (
  id           uuid primary key default gen_random_uuid(),
  waiter_id    text not null,
  waiter_name  text,
  rating       smallint not null check (rating between 1 and 5),
  comentario   text,
  evaluado_por text,                       -- nombre del admin que calificó
  created_at   timestamptz default now()
);

alter table public.mesero_evaluaciones enable row level security;

do $$ begin
  create policy "mesero_evaluaciones_select" on public.mesero_evaluaciones
    for select using (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "mesero_evaluaciones_insert" on public.mesero_evaluaciones
    for insert with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

create index if not exists idx_mesero_evaluaciones_waiter on public.mesero_evaluaciones (waiter_id, created_at desc);

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-reservas.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Reservas de mesa
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   No había forma de anotar una reserva de mesa — solo el mapa de
--   mesas en tiempo real (libre/ocupada AHORA). Esta migración agrega
--   una tabla independiente `reservas` que el panel admin gestiona
--   desde la pestaña "Reservas": crear, confirmar, cancelar o marcar
--   como completada.
--
--   A propósito NO se vincula por foreign key a `mesas` ni a `orders`
--   — una reserva es una intención a futuro, no un pedido ni bloquea
--   la mesa automáticamente (el mesero sigue abriendo la mesa como
--   siempre desde mesero.html cuando el cliente llega). Mezclar ambos
--   sistemas habría significado tocar la lógica de mesas que ya
--   funciona en producción — se prefirió mantenerlos separados.
--
--   Solo el panel admin escribe y lee aquí (RLS restringida a admin,
--   mismo patrón que audit_log / mesero_evaluaciones). mesero.html y
--   cocina.html no tocan esta tabla en esta primera versión.
--
-- Requiere haber corrido antes migracion-egresos-stock.sql (define
-- public.get_user_role(), reutilizada aquí).
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta, el sistema sigue funcionando EXACTO
-- como antes — la pestaña Reservas muestra un aviso claro en vez de
-- romperse (ver DB.getReservas() en src/services/supabase.js).
-- ══════════════════════════════════════════════════════════════════

create table if not exists public.reservas (
  id             uuid primary key default gen_random_uuid(),
  cliente_nombre text not null,
  telefono       text,
  personas       integer not null default 1,
  fecha_hora     timestamptz not null,
  mesa_numero    integer,                  -- opcional — puede reservarse sin asignar mesa todavía
  notas          text,
  estado         text not null default 'pendiente'
                   check (estado in ('pendiente', 'confirmada', 'cancelada', 'completada')),
  created_by     text,                     -- nombre del admin que la creó
  created_at     timestamptz default now(),
  updated_at     timestamptz default now()
);

alter table public.reservas enable row level security;

do $$ begin
  create policy "reservas_select" on public.reservas
    for select using (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "reservas_insert" on public.reservas
    for insert with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "reservas_update" on public.reservas
    for update using (public.get_user_role() = 'admin') with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "reservas_delete" on public.reservas
    for delete using (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

create index if not exists idx_reservas_fecha_hora on public.reservas (fecha_hora);
create index if not exists idx_reservas_estado     on public.reservas (estado);

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-config-negocio.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Configuración del negocio (nombre, RUC/DNI, Yape + QR)
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   El nombre del negocio, su RUC, la dirección y los datos de Yape
--   (número, titular) estaban escritos a mano en varios archivos del
--   código (tickets, reportes, modal de cobro del admin y del mesero).
--   Cambiarlos exigía editar código. Además el "QR de Yape" que se
--   mostraba al cobrar era un dibujo de relleno, no un QR real.
--
--   Esta migración crea UNA fila de configuración (id = 1, mismo
--   patrón que `caja_estado`) que el admin edita desde Ajustes y que
--   el admin y mesero.html leen. El QR real se sube como imagen al
--   bucket público "menu-images" (migracion-storage-imagenes.sql) y
--   aquí solo se guarda su URL.
--
--   Lectura pública (mesero.html es anónimo por diseño y necesita el
--   nombre/RUC para sus tickets y el QR para cobrar por Yape — son
--   datos que de todos modos se imprimen en el ticket del cliente).
--   Escritura SOLO admin (public.get_user_role() = 'admin').
--   No hay política de INSERT ni DELETE: la fila se siembra aquí una
--   sola vez y el cliente solo la actualiza.
--
-- Los valores sembrados son EXACTAMENTE los que estaban fijos en el
-- código — el sistema se ve igual hasta que el admin los cambie.
--
-- Requiere haber corrido antes migracion-egresos-stock.sql (define
-- public.get_user_role()).
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta, el sistema sigue funcionando igual:
-- el código usa los mismos valores por defecto, y Ajustes guarda los
-- cambios solo en el dispositivo del admin (con un aviso claro) hasta
-- que se corra esta migración.
-- ══════════════════════════════════════════════════════════════════

create table if not exists public.negocio_config (
  id                 integer primary key default 1 check (id = 1),
  nombre             text    not null default 'Antojitos al Paso',
  tipo_documento     text    not null default 'RUC' check (tipo_documento in ('RUC', 'DNI')),
  documento          text,                       -- RUC (11 dígitos) o DNI (8 dígitos)
  direccion          text,
  yape_numero        text,
  yape_titular       text,
  yape_qr_url        text,                       -- URL pública del QR subido (bucket menu-images)
  updated_at         timestamptz default now(),
  updated_by         text
);

insert into public.negocio_config
  (id, nombre, tipo_documento, documento, direccion, yape_numero, yape_titular)
values
  (1, 'Antojitos al Paso', 'RUC', '10456789012',
   'Jr. Zepita #349 - Catacaos, Piura', '982 936 262', 'Leonidas Juarez S.')
on conflict (id) do nothing;

alter table public.negocio_config enable row level security;

do $$ begin
  create policy "negocio_config_select_public" on public.negocio_config
    for select using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "negocio_config_update_admin" on public.negocio_config
    for update using (public.get_user_role() = 'admin')
    with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

-- Realtime — para que un cambio en Ajustes llegue a los meseros sin recargar.
do $$ begin
  alter publication supabase_realtime add table public.negocio_config;
exception when others then null; end $$;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-mesas-meseros.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Agregar mesas y perfiles de meseros desde Ajustes
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   Las 30 mesas (3 zonas) y los 4 meseros estaban escritos a mano en el
--   código de mesero.html y del panel admin — agregar una mesa o un mesero
--   exigía editar código. Esta migración permite que el admin los cree
--   desde Ajustes y que mesero.html los vea en tiempo real.
--
--   1) MESAS — la tabla `mesas` ya es la fuente de verdad de la ocupación.
--      Se agrega la columna `zona` (a qué zona pertenece una mesa NUEVA;
--      las 30 originales siguen usando sus rangos de siempre, zona = null)
--      y dos políticas SOLO admin:
--        · INSERT — crear mesas nuevas.
--        · DELETE — quitar una mesa NUEVA (número > 30) que esté libre.
--      Las 30 mesas originales nunca se pueden borrar (los pedidos
--      históricos y el cierre de caja las usan). El resto de políticas de
--      `mesas` (select/update públicos que usa mesero.html) queda intacto.
--      Además crea las filas de las 30 mesas base que falten (el esquema
--      original solo sembró 1-15).
--
--   2) MESEROS — tabla nueva `meseros` (perfil que aparece en el login de
--      mesero.html). Se siembran los 4 de siempre con los mismos ids
--      (w1..w4), nombres y colores. Lectura pública (el login de mesero.html
--      es anónimo y necesita la lista); crear/editar solo admin. NO hay
--      DELETE: un mesero con historial de ventas/pedidos no se borra, se
--      DESACTIVA (active = false) y deja de aparecer en el login.
--
--   El PIN de cada mesero NO vive aquí: sigue en `mesero_pins` y se asigna
--   con la función set_mesero_pin() de migracion-seguridad-pines-sesiones.sql
--   (Ajustes la llama al crear el perfil). Un mesero SIN PIN propio acepta el
--   PIN compartido de respaldo — por eso Ajustes exige un PIN al crearlo.
--
-- Requiere haber corrido antes migracion-egresos-stock.sql (define
-- public.get_user_role()). Para asignar PIN desde Ajustes, además
-- migracion-seguridad-pines-sesiones.sql.
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta, el sistema sigue EXACTO como antes
-- (30 mesas y 4 meseros) y Ajustes avisa qué falta.
-- ══════════════════════════════════════════════════════════════════


-- ── 1. MESAS ─────────────────────────────────────────────────────────────────
alter table public.mesas add column if not exists zona text;

do $$ begin
  create policy "mesas_insert_admin" on public.mesas
    for insert with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

-- Solo mesas AGREGADAS (número > 30) y solo si están libres.
do $$ begin
  create policy "mesas_delete_admin_extra" on public.mesas
    for delete using (
      public.get_user_role() = 'admin'
      and numero_mesa > 30
      and estado = 'libre'
    );
exception when duplicate_object then null; end $$;


-- ── 1b. Las 30 mesas base como FILAS de la tabla ────────────────────────────
-- El esquema original (supabase-schema.sql) solo sembró las mesas 1 a 15; las
-- 16-30 existían únicamente en el código. Sin fila, `updateMesaEstado` no
-- encuentra qué actualizar y la ocupación de esa mesa no se comparte entre
-- meseros. Se crean las que falten (no toca las existentes). `mesas.id` es
-- TEXT ('table-1') en el esquema base y autogenerado en otras versiones — se
-- detecta cuál es. (Ajustes también puede crearlas con un clic si prefieres
-- no correr esto.)
do $$
declare
  id_type text;
begin
  select data_type into id_type
  from information_schema.columns
  where table_schema = 'public' and table_name = 'mesas' and column_name = 'id';

  if id_type in ('text', 'character varying') then
    insert into public.mesas (id, numero_mesa, estado)
    select 'table-' || n, n, 'libre' from generate_series(1, 30) as n
    on conflict do nothing;
  else
    insert into public.mesas (numero_mesa, estado)
    select n, 'libre' from generate_series(1, 30) as n
    on conflict do nothing;
  end if;
end $$;


-- ── 2. MESEROS ───────────────────────────────────────────────────────────────
create table if not exists public.meseros (
  id          text primary key,                       -- 'w1'..'w4' originales; 'w5', 'w6'… nuevos
  name        text not null,
  color       text not null default '#f5a623',        -- #RRGGBB
  initial     text,                                   -- letra del avatar (si es null: 1ª letra del nombre)
  active      boolean not null default true,          -- false = ya no aparece en el login
  sort_order  integer not null default 0,
  created_at  timestamptz default now()
);

-- Un nombre no puede repetirse: mesas.mesero_nombre identifica al mesero por nombre.
create unique index if not exists meseros_name_unique on public.meseros (lower(name));

insert into public.meseros (id, name, color, initial, active, sort_order) values
  ('w1', 'Carlos', '#f5a623', 'C', true, 1),
  ('w2', 'María',  '#e63946', 'M', true, 2),
  ('w3', 'Pedro',  '#3b9eff', 'P', true, 3),
  ('w4', 'Carmen', '#2ecc71', 'K', true, 4)
on conflict (id) do nothing;

alter table public.meseros enable row level security;

do $$ begin
  create policy "meseros_select_public" on public.meseros
    for select using (true);
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "meseros_insert_admin" on public.meseros
    for insert with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create policy "meseros_update_admin" on public.meseros
    for update using (public.get_user_role() = 'admin')
    with check (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;
-- A propósito NO hay política de DELETE — se desactivan, no se borran.

-- Realtime — para que un perfil nuevo o una mesa nueva llegue a mesero.html sin recargar.
do $$ begin
  alter publication supabase_realtime add table public.meseros;
exception when others then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.mesas;
exception when others then null; end $$;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-pago-mixto.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Pago con Tarjeta + Pago Mixto (cobro dividido)
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   'tarjeta' y 'plin' YA eran valores válidos de payment_method en todo
--   el sistema (tickets, reporte PDF, caja, el selector de cobro de la
--   pestaña Caja) — solo faltaban como botón en los modales de cobro del
--   POS y de mesero.html. Eso se arregló en el código, sin tocar la base.
--
--   Lo que SÍ necesita esquema nuevo es el PAGO MIXTO (dividir una cuenta
--   entre dos o más métodos, ej. S/30 efectivo + S/20 Yape):
--
--   1) `orders.payment_breakdown` (jsonb, nullable) — el desglose:
--      [{ "metodo": "efectivo", "monto": 30.00 }, { "metodo": "yape", "monto": 20.00 }]
--      NULL en el 99% de los pedidos (pago simple, exactamente como
--      siempre). Cuando hay desglose, `payment_method` se guarda como
--      'mixto' — compatibilidad total con TODO el código existente que ya
--      lee payment_method como string (caja, reportes, tickets): un pedido
--      mixto simplemente aparece como método "mixto", y quien quiera el
--      detalle lee payment_breakdown.
--
--   2) Trigger `check_payment_breakdown` — validación de verdad en el
--      SERVIDOR (no solo en el cliente): si alguien intenta guardar un
--      desglose cuya suma no coincide con el total del pedido, Postgres
--      RECHAZA el UPDATE/INSERT con un error claro. Esto protege contra
--      los 3+ lugares del código que pueden escribir en `orders`
--      (mesero.html, POS del admin, Externos del admin) con una sola
--      regla, sin tener que confiar en que cada uno valide igual de bien.
--
--   `ventas_meseros` (registro personal de ventas del mesero) NO necesita
--   columna nueva: un pago mixto en mesero.html se guarda como UNA FILA
--   POR CADA MÉTODO usado (ej. una fila "efectivo S/30" y otra "yape
--   S/20" para la misma mesa) — así el reporte de turno y el panel
--   Personal, que ya suman por `metodo_pago`, siguen funcionando sin
--   ningún cambio.
--
-- Requiere haber corrido antes migracion-egresos-stock.sql (no usa
-- get_user_role(), pero sigue el mismo orden de las demás migraciones).
--
-- Seguro de ejecutar más de una vez.
-- Si esta migración NO se ejecuta: el pago con Tarjeta/Plin de un solo
-- método YA funciona igual (no depende de esta migración). Lo único que
-- no funciona sin ella es "Dividir pago" — el botón de pago mixto detecta
-- el error de Postgres (columna/función inexistente) y avisa con claridad
-- en vez de fallar en silencio; el cobro de un solo método no se ve afectado.
-- ══════════════════════════════════════════════════════════════════

alter table public.orders add column if not exists payment_breakdown jsonb;

create or replace function public.check_payment_breakdown()
returns trigger
language plpgsql
as $$
declare
  suma numeric(10,2);
begin
  if new.payment_breakdown is not null then
    if jsonb_typeof(new.payment_breakdown) <> 'array' or jsonb_array_length(new.payment_breakdown) < 2 then
      raise exception 'payment_breakdown debe ser un arreglo con al menos 2 métodos de pago';
    end if;

    select coalesce(sum(round((leg->>'monto')::numeric, 2)), 0)
      into suma
      from jsonb_array_elements(new.payment_breakdown) as leg;

    if round(suma, 2) <> round(coalesce(new.total, 0), 2) then
      raise exception 'El desglose de pago (S/ %) no coincide con el total del pedido (S/ %)', suma, new.total;
    end if;

    -- El agregado siempre se guarda como 'mixto' — ningún código deja de
    -- funcionar: todo lo que ya lee payment_method sigue viendo un string.
    new.payment_method := 'mixto';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_check_payment_breakdown on public.orders;
create trigger trg_check_payment_breakdown
  before insert or update on public.orders
  for each row execute function public.check_payment_breakdown();

create index if not exists idx_orders_payment_breakdown on public.orders using gin (payment_breakdown)
  where payment_breakdown is not null;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-rondas-atomicas.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Rondas de pedido ATÓMICAS (evita perder una ronda)
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   Mesero y cocina guardaban la lista COMPLETA de rondas (`orders.rounds`)
--   a partir de la copia que tenían en pantalla. Si en el mismo instante el
--   mesero agregaba la Ronda 2 y cocina marcaba "Lista" la Ronda 1 (con una
--   copia que aún no tenía la Ronda 2), cocina sobrescribía la lista y la
--   Ronda 2 DESAPARECÍA: no se preparaba ni se servía. Con muchos meseros y
--   pedidos, esa coincidencia de segundos se vuelve frecuente.
--
--   Estas dos funciones hacen el cambio DENTRO de la base de datos, en un
--   solo paso y con el pedido bloqueado (SELECT … FOR UPDATE): si dos
--   personas actúan a la vez, la segunda espera milisegundos y trabaja
--   sobre lo que guardó la primera. Ya no se puede pisar una ronda.
--
--   · append_order_round      → el mesero agrega una ronda nueva
--   · set_order_round_status  → cocina cambia el estado de UNA ronda
--
--   Misma lógica que tenía el código (número de ronda, estado agregado
--   pending/preparing/ready, bloqueo si el pedido ya fue pagado).
--
-- Seguridad: SECURITY INVOKER → se ejecutan con los MISMOS permisos de
-- quien llama (las mismas políticas RLS de `orders` de hoy). No abren
-- ningún acceso nuevo.
--
-- Seguro de ejecutar más de una vez. Si NO se ejecuta, la app sigue
-- funcionando como antes (detecta que las funciones no existen y usa el
-- método anterior).
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- Estado agregado de un pedido a partir de sus rondas (igual que
-- aggregateRoundsStatus en mesero/cocina).
create or replace function public.orders_rounds_status(p_rounds jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_rounds is null or jsonb_typeof(p_rounds) <> 'array' or jsonb_array_length(p_rounds) = 0 then 'pending'
    when exists (select 1 from jsonb_array_elements(p_rounds) r where r->>'status' = 'pendiente') then 'pending'
    when exists (select 1 from jsonb_array_elements(p_rounds) r where r->>'status' = 'en_cocina') then 'preparing'
    else 'ready'
  end
$$;

-- ── 1. Mesero: agregar una ronda a un pedido existente ─────────────────────
-- p_items = carrito COMPLETO acumulado (histórico + nuevo), como hasta hoy.
-- p_round = la ronda nueva (su número lo asigna la base de datos).
-- Devuelve { prev_status, round } (round incluye el número `n` definitivo).
create or replace function public.append_order_round(p_order_id uuid, p_items jsonb, p_round jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
  v_rounds jsonb;
  v_round  jsonb;
  v_all    jsonb;
  v_total  numeric;
begin
  if p_order_id is null then raise exception 'ORDER_REQUIRED'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ITEMS_INVALID';
  end if;
  if p_round is null or jsonb_typeof(p_round) <> 'object' then raise exception 'ROUND_INVALID'; end if;

  -- Bloquea el pedido hasta terminar: nadie más puede cambiarlo a la vez
  select status, rounds into v_status, v_rounds
    from public.orders where id = p_order_id
    for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;

  if v_status like 'Pagado%' or v_status in ('paid', 'served', 'archivado') then
    raise exception 'ORDER_PAID';
  end if;

  if v_rounds is null or jsonb_typeof(v_rounds) <> 'array' then v_rounds := '[]'::jsonb; end if;

  v_round := p_round || jsonb_build_object('n', jsonb_array_length(v_rounds) + 1);
  v_all   := v_rounds || jsonb_build_array(v_round);

  select coalesce(sum(coalesce((e->>'price')::numeric, 0) * coalesce((e->>'qty')::numeric, 0)), 0)
    into v_total
    from jsonb_array_elements(p_items) e;

  update public.orders set
    items       = p_items,
    total       = round(v_total, 2),
    is_modified = true,
    rounds      = v_all,
    status      = public.orders_rounds_status(v_all),
    updated_at  = now()
  where id = p_order_id;

  return jsonb_build_object('prev_status', v_status, 'round', v_round);
end
$$;

-- ── 2. Cocina: cambiar el estado de UNA ronda ──────────────────────────────
-- p_status: 'pendiente' | 'en_cocina' | 'listo'
-- Devuelve { rounds, status } ya guardados.
create or replace function public.set_order_round_status(p_order_id uuid, p_round_n integer, p_status text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_rounds jsonb;
  v_new    jsonb;
  v_now    jsonb := to_jsonb(to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  v_agg    text;
begin
  if p_order_id is null or p_round_n is null then raise exception 'ROUND_INVALID'; end if;
  if p_status not in ('pendiente', 'en_cocina', 'listo') then raise exception 'STATUS_INVALID'; end if;

  select rounds into v_rounds
    from public.orders where id = p_order_id
    for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_rounds is null or jsonb_typeof(v_rounds) <> 'array' then raise exception 'ROUND_NOT_FOUND'; end if;

  if not exists (
    select 1 from jsonb_array_elements(v_rounds) r
    where (r->>'n') ~ '^[0-9]+$' and (r->>'n')::int = p_round_n
  ) then
    raise exception 'ROUND_NOT_FOUND';
  end if;

  select jsonb_agg(
           case when (r->>'n') ~ '^[0-9]+$' and (r->>'n')::int = p_round_n then
             r
             || jsonb_build_object('status', p_status)
             || case when p_status = 'en_cocina'
                     then jsonb_build_object('startedAt', coalesce(nullif(r->'startedAt', 'null'::jsonb), v_now))
                     else '{}'::jsonb end
             || case when p_status = 'listo'
                     then jsonb_build_object('readyAt', v_now)
                     else '{}'::jsonb end
           else r end
           order by t.ord)
    into v_new
    from jsonb_array_elements(v_rounds) with ordinality as t(r, ord);

  v_agg := public.orders_rounds_status(v_new);

  update public.orders set
    rounds      = v_new,
    status      = v_agg,
    is_modified = false,
    updated_at  = now()
  where id = p_order_id;

  return jsonb_build_object('rounds', v_new, 'status', v_agg);
end
$$;

-- Mismos usuarios que hoy usan la tabla `orders` (mesero/cocina = anon,
-- panel admin = authenticated). Las políticas RLS siguen aplicando.
grant execute on function public.orders_rounds_status(jsonb)                     to anon, authenticated;
grant execute on function public.append_order_round(uuid, jsonb, jsonb)          to anon, authenticated;
grant execute on function public.set_order_round_status(uuid, integer, text)     to anon, authenticated;

-- Que la API (PostgREST) vea las funciones nuevas de inmediato
notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-descuento-stock.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Descuento de stock ATÓMICO (admin) + ventas del MESERO
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   1. Las ventas del mesero NO descontaban stock (solo el POS del admin),
--      así que con muchos pedidos las cantidades de Stock se desfasaban.
--   2. El descuento del admin calculaba el stock nuevo con el número que
--      tenía en pantalla ("había 10, vendí 2 → guardo 8"). Si dos ventas
--      coincidían, una se perdía.
--
--   Ahora el descuento se hace DENTRO de la base de datos en una sola
--   operación (stock = stock − cantidad): si dos ventas coinciden, se
--   restan ambas. Nunca baja de 0, y al llegar a 0 el producto queda
--   "Agotado" para todos al instante (Realtime ya lo propaga).
--   Solo se descuentan productos con stock controlado (stock no nulo);
--   los "sin límite (∞)" no se tocan.
--
--   · deduct_menu_stock(items)                → POS del admin (solo admin)
--   · deduct_order_round_stock(pedido, ronda) → mesero, al enviar cada
--     ronda a cocina. Descuenta EXACTAMENTE lo que quedó guardado en esa
--     ronda del pedido (no lo que diga el celular) y UNA sola vez por
--     ronda aunque se reintente (tabla stock_deducciones).
--
-- Seguridad:
--   · deduct_menu_stock exige rol admin (public.get_user_role()).
--   · deduct_order_round_stock la usa el mesero (anónimo por diseño), por
--     eso corre con permisos elevados PERO solo puede restar las
--     cantidades de una ronda real ya guardada, una única vez. No permite
--     fijar stock, precios ni nada más.
--   · La tabla stock_deducciones no es accesible desde la app (RLS sin
--     políticas): solo la escriben estas funciones.
--
-- Requiere: migracion-egresos-stock.sql (public.get_user_role) y la
-- columna orders.rounds (migracion-comanda-rondas.sql).
-- Seguro de ejecutar más de una vez. Si NO se ejecuta, todo funciona
-- como antes (el mesero simplemente no descuenta).
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- Registro de rondas ya descontadas (evita descontar dos veces)
create table if not exists public.stock_deducciones (
  order_id   uuid        not null,
  round_n    integer     not null,
  created_at timestamptz not null default now(),
  primary key (order_id, round_n)
);
alter table public.stock_deducciones enable row level security;
-- (sin políticas a propósito: la app no la lee ni la escribe directamente)

-- ── Núcleo interno: resta cantidades de forma atómica ──────────────────────
-- p_items: [{ id, qty }, …] — ids que no sean uuid (menú estático) se ignoran.
-- Devuelve los productos actualizados: [{ id, name, stock }].
create or replace function public._deduct_menu_items(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_out jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then return '[]'::jsonb; end if;

  -- Bloquea los platos involucrados SIEMPRE ordenados por id: dos ventas
  -- simultáneas con varios platos en común bloquean en la misma secuencia
  -- y nunca quedan esperándose una a la otra (deadlock).
  perform 1
    from public.menu_items m
   where m.stock is not null
     and m.id in (
       select split_part(e->>'id', '~', 1)::uuid
         from jsonb_array_elements(p_items) e
        where jsonb_typeof(e) = 'object'
          and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     )
   order by m.id
   for update;

  with req as (
    -- '<uuid>~m' (plato con tamaño, migracion-tamanos-platos.sql) descuenta
    -- del plato base: se toma lo que va antes de '~'.
    select lower(split_part(e->>'id', '~', 1)) as id,
           sum(least(greatest(floor(coalesce((e->>'qty')::numeric, 0)), 0), 1000))::int as qty
      from jsonb_array_elements(p_items) e
     where jsonb_typeof(e) = 'object'
       and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and (e->>'qty') ~ '^[0-9]+(\.[0-9]+)?$'
     group by 1
  ), upd as (
    update public.menu_items m
       set stock      = greatest(0, m.stock - r.qty),
           available  = case when m.stock - r.qty <= 0 then false else m.available end,
           updated_at = now()
      from req r
     where m.id = r.id::uuid
       and m.stock is not null
       and r.qty > 0
    returning m.id, m.name, m.stock
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'stock', stock)), '[]'::jsonb)
    into v_out
    from upd;

  return v_out;
end
$$;
revoke all on function public._deduct_menu_items(jsonb) from public, anon, authenticated;

-- ── 1. Admin (POS / pedidos externos) ──────────────────────────────────────
create or replace function public.deduct_menu_stock(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  return public._deduct_menu_items(p_items);
end
$$;
revoke all on function public.deduct_menu_stock(jsonb) from public, anon;
grant execute on function public.deduct_menu_stock(jsonb) to authenticated;

-- ── 2. Mesero: descontar UNA ronda ya guardada de un pedido ───────────────
-- Devuelve { already: true } si esa ronda ya se había descontado, o
-- { already: false, items: [{id,name,stock}] } con lo que se descontó.
create or replace function public.deduct_order_round_stock(p_order_id uuid, p_round_n integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rounds jsonb;
  v_round  jsonb;
begin
  if p_order_id is null or p_round_n is null or p_round_n < 1 then raise exception 'ROUND_INVALID'; end if;

  -- Una sola vez por ronda: si ya existe el registro, no se descuenta de nuevo
  insert into public.stock_deducciones (order_id, round_n)
  values (p_order_id, p_round_n)
  on conflict do nothing;
  if not found then
    return jsonb_build_object('already', true);
  end if;

  select rounds into v_rounds from public.orders where id = p_order_id;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if v_rounds is null or jsonb_typeof(v_rounds) <> 'array' then raise exception 'ROUND_NOT_FOUND'; end if;

  select r into v_round
    from jsonb_array_elements(v_rounds) r
   where (r->>'n') ~ '^[0-9]+$' and (r->>'n')::int = p_round_n
   limit 1;
  if v_round is null then raise exception 'ROUND_NOT_FOUND'; end if;

  return jsonb_build_object('already', false, 'items', public._deduct_menu_items(v_round->'items'));
end
$$;
revoke all on function public.deduct_order_round_stock(uuid, integer) from public;
grant execute on function public.deduct_order_round_stock(uuid, integer) to anon, authenticated;

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-stock-alertas-ingresos.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Alerta de stock bajo + ajustes/ingresos de stock ATÓMICOS
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   1. ALERTA DE STOCK BAJO — los productos de `menu_items` no tenían dónde
--      guardar el mínimo ("avísame cuando queden 6"), así que el contador
--      "Stock bajo" de la pestaña Stock nunca se activaba. Se agrega la
--      columna `alert_at` (nula = sin alerta).
--
--   2 y 3. INGRESOS Y AJUSTES SEGUROS — los botones +/- de Stock y el
--      "Sumar al stock" de Compras guardaban el número que se veía en
--      pantalla. Si en ese mismo segundo un mesero vendía, esa venta se
--      perdía del conteo. La función adjust_menu_stock() suma/resta DENTRO
--      de la base de datos en una sola operación (stock = stock + delta),
--      igual que ya lo hace el descuento por ventas.
--      · Nunca baja de 0; al llegar a 0 el producto queda "Agotado".
--      · Si el producto estaba AGOTADO POR STOCK (stock = 0) y entra
--        mercadería, vuelve a quedar disponible automáticamente.
--      · Solo el ADMIN puede llamarla (public.get_user_role()).
--
-- Requiere: migracion-catalogo-crud.sql (tabla menu_items) y
--           migracion-egresos-stock.sql (public.get_user_role).
-- Seguro de ejecutar más de una vez.
-- Si NO se ejecuta, todo sigue funcionando como antes: los +/- y Compras
-- usan el método anterior y el campo "Avisar ≤" muestra un aviso.
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Umbral de alerta por producto ───────────────────────────────────────
alter table public.menu_items add column if not exists alert_at integer;

do $$ begin
  alter table public.menu_items
    add constraint menu_items_alert_at_check check (alert_at is null or alert_at >= 0);
exception when duplicate_object then null; end $$;


-- ── 2. Ajuste atómico de stock (ingresos de compras y botones +/-) ─────────
-- p_delta > 0 suma (ingreso), p_delta < 0 resta (ajuste/merma).
-- Devuelve { id, stock, available } ya guardados.
create or replace function public.adjust_menu_stock(p_item_id uuid, p_delta integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id        uuid;
  v_stock     integer;
  v_available boolean;
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_item_id is null or p_delta is null or p_delta = 0 or abs(p_delta) > 100000 then
    raise exception 'DELTA_INVALID';
  end if;

  update public.menu_items m
     set stock      = greatest(0, coalesce(m.stock, 0) + p_delta),
         available  = case
                        when greatest(0, coalesce(m.stock, 0) + p_delta) = 0 then false
                        when p_delta > 0 and m.stock = 0                    then true
                        else m.available
                      end,
         updated_at = now()
   where m.id = p_item_id
  returning m.id, m.stock, m.available
       into v_id, v_stock, v_available;

  if v_id is null then raise exception 'ITEM_NOT_FOUND'; end if;

  return jsonb_build_object('id', v_id, 'stock', v_stock, 'available', v_available);
end
$$;

revoke all on function public.adjust_menu_stock(uuid, integer) from public, anon;
grant execute on function public.adjust_menu_stock(uuid, integer) to authenticated;

-- Que la API (PostgREST) vea la columna y la función nuevas de inmediato
notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-insumos-recetas.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: INSUMOS (materia prima) + RECETAS + MOVIMIENTOS
-- ══════════════════════════════════════════════════════════════════
-- Qué agrega:
--   · insumos               → materia prima (limón, papa, pescado, aceite…)
--                             con stock en decimales (kg, L, unidades…).
--   · recetas               → cuánto de cada insumo lleva UN plato
--                             (ej. Ceviche = 0.25 kg pescado + 6 und limón).
--   · insumo_movimientos    → historial: compras, consumo por ventas,
--                             devoluciones, mermas, ajustes y conteos.
--   · insumo_consumo_pedido → cuánto se descontó de cada insumo POR PEDIDO
--                             (sirve para devolver exacto si se anula).
--
-- Cómo funciona solo (todo dentro de la base de datos):
--   · Se crea un pedido (POS, Externos o mesero) → se descuentan los
--     insumos según la receta de cada plato.
--   · El pedido cambia de platos (nueva ronda, se quitan platos y se
--     guarda) → se descuenta o se DEVUELVE solo la diferencia.
--   · El pedido se anula (estado cancelado/anulado) o se elimina sin
--     haberse cobrado → se devuelve TODO lo que se le había descontado.
--     Los pedidos cobrados o archivados (Cierre de Caja) no devuelven nada.
--   · Se elimina una compra (egreso) que había sumado a un insumo → se
--     resta esa cantidad automáticamente.
--   · anular_pedido() → botón "Anular" del panel admin (pedidos no
--     cobrados): devuelve insumos y Stock de platos y libera la mesa.
--
-- Seguridad / estabilidad:
--   · Las tablas son solo para el admin (RLS). Los cambios de stock son
--     atómicos (stock = stock ± cantidad), así dos ventas no se pisan.
--   · Los triggers sobre orders y egresos están protegidos: si algo de
--     insumos fallara, el pedido / egreso se guarda igual (solo queda un
--     aviso en el log). Nunca bloquean una venta.
--   · No se modifica ninguna función existente del sistema.
--
-- Requiere: migracion-egresos-stock.sql (public.get_user_role, egresos).
-- Si esta migración NO se ejecuta, el sistema funciona igual que antes.
-- Seguro de ejecutar más de una vez (también sobre la versión anterior).
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Tablas ──────────────────────────────────────────────────────────────
create table if not exists public.insumos (
  id          uuid primary key default gen_random_uuid(),
  nombre      text not null check (length(trim(nombre)) between 1 and 80),
  unidad      text not null default 'kg',
  stock       numeric(14,3) not null default 0 check (stock >= 0),
  minimo      numeric(14,3) check (minimo is null or minimo >= 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists insumos_nombre_unico on public.insumos (lower(trim(nombre)));

-- product_id es texto (uuid de menu_items o id del menú fijo), en minúsculas.
create table if not exists public.recetas (
  id          uuid primary key default gen_random_uuid(),
  product_id  text not null,
  insumo_id   uuid not null references public.insumos(id) on delete cascade,
  cantidad    numeric(14,4) not null check (cantidad > 0),
  created_at  timestamptz not null default now(),
  unique (product_id, insumo_id)
);
create index if not exists recetas_product_idx on public.recetas (product_id);

create table if not exists public.insumo_movimientos (
  id                uuid primary key default gen_random_uuid(),
  insumo_id         uuid not null references public.insumos(id) on delete cascade,
  tipo              text not null,
  cantidad          numeric(14,3) not null,          -- con signo: + entra, − sale
  stock_resultante  numeric(14,3),
  referencia        text,
  created_by        text,
  created_at        timestamptz not null default now()
);
alter table public.insumo_movimientos add column if not exists order_id  uuid;
alter table public.insumo_movimientos add column if not exists egreso_id uuid;
alter table public.insumo_movimientos drop constraint if exists insumo_movimientos_tipo_check;
alter table public.insumo_movimientos add constraint insumo_movimientos_tipo_check
  check (tipo in ('compra','venta','devolucion','merma','ajuste','conteo'));
create index if not exists insumo_mov_fecha_idx  on public.insumo_movimientos (created_at desc);
create index if not exists insumo_mov_insumo_idx on public.insumo_movimientos (insumo_id, created_at desc);
create index if not exists insumo_mov_egreso_idx on public.insumo_movimientos (egreso_id) where egreso_id is not null;

-- Lo descontado (neto) a cada pedido, por insumo.
create table if not exists public.insumo_consumo_pedido (
  order_id   uuid not null,
  insumo_id  uuid not null references public.insumos(id) on delete cascade,
  cantidad   numeric(14,3) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (order_id, insumo_id)
);

-- ── 2. Seguridad (solo admin) ──────────────────────────────────────────────
alter table public.insumos               enable row level security;
alter table public.recetas               enable row level security;
alter table public.insumo_movimientos    enable row level security;
alter table public.insumo_consumo_pedido enable row level security;
-- (insumo_consumo_pedido sin políticas a propósito: solo la usan los triggers)

drop policy if exists "admin_insumos_all"      on public.insumos;
drop policy if exists "admin_recetas_all"      on public.recetas;
drop policy if exists "admin_insumo_mov_read"  on public.insumo_movimientos;

create policy "admin_insumos_all" on public.insumos for all
  using (public.get_user_role() = 'admin') with check (public.get_user_role() = 'admin');
create policy "admin_recetas_all" on public.recetas for all
  using (public.get_user_role() = 'admin') with check (public.get_user_role() = 'admin');
-- Movimientos: el admin solo LEE; se escriben únicamente con funciones/triggers.
create policy "admin_insumo_mov_read" on public.insumo_movimientos for select
  using (public.get_user_role() = 'admin');

-- ── 3. Limpieza de la versión anterior de esta migración (si se ejecutó) ───
do $$
begin
  if to_regclass('public.stock_deducciones') is not null then
    drop trigger if exists trg_insumos_ronda on public.stock_deducciones;
  end if;
end $$;
drop function if exists public._trg_insumos_ronda();
drop function if exists public._deduct_insumos(jsonb, text, text);
drop function if exists public.insumo_movimiento(uuid, text, numeric, text, text);

-- ── 4. Helpers ─────────────────────────────────────────────────────────────
-- Agrupa los ítems de un pedido: [{id, qty}, …] → (pid, qty)
create or replace function public._insumos_items_agg(p_items jsonb)
returns table (pid text, qty numeric)
language sql
immutable
as $$
  select lower(e->>'id') as pid,
         sum(least(greatest((e->>'qty')::numeric, 0), 1000)) as qty
    from jsonb_array_elements(case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end) e
   where jsonb_typeof(e) = 'object'
     and coalesce(e->>'id', '') <> ''
     and (e->>'qty') ~ '^[0-9]+(\.[0-9]+)?$'
   group by 1
$$;

create or replace function public._orden_anulada(p_status text)
returns boolean language sql immutable as $$
  select lower(coalesce(p_status, '')) in ('cancelado','cancelada','cancelled','canceled','anulado','anulada')
$$;

create or replace function public._orden_cerrada(p_status text)
returns boolean language sql immutable as $$
  select coalesce(p_status, '') like 'Pagado%' or coalesce(p_status, '') in ('paid','served','archivado')
$$;

-- Texto de referencia para el historial: "Mesa 5" / "Para Llevar" / "Delivery"
create or replace function public._insumos_ref_pedido(p_order jsonb)
returns text language sql immutable as $$
  select case
    when (p_order->>'table_number') ~ '^[1-9][0-9]*$' then 'Mesa ' || (p_order->>'table_number')
    else coalesce(nullif(p_order->>'zone', ''), 'Pedido')
  end
$$;

-- ── 5. Núcleo: aplicar la DIFERENCIA de platos de un pedido ────────────────
-- p_old / p_new: ítems antes / después. Lo que aumentó se descuenta; lo que
-- disminuyó se devuelve (nunca más de lo que se le descontó a ese pedido).
create or replace function public._insumos_sync_pedido(p_order_id uuid, p_old jsonb, p_new jsonb, p_ref text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r       record;
  v_stock numeric;
  v_led   numeric;
  v_ret   numeric;
begin
  for r in
    with o as (select * from public._insumos_items_agg(p_old)),
         n as (select * from public._insumos_items_agg(p_new)),
         d as (
           select coalesce(n.pid, o.pid) as pid, coalesce(n.qty, 0) - coalesce(o.qty, 0) as dq
             from n full join o on n.pid = o.pid
         ),
         -- Plato con tamaño ('<id>~g'): usa la receta de ESE tamaño si existe;
         -- si no, la receta general del plato (lo que va antes de '~').
         dr as (
           select case when exists (select 1 from public.recetas x where x.product_id = d.pid)
                       then d.pid
                       else split_part(d.pid, '~', 1) end as rpid,
                  d.dq
             from d
            where d.dq <> 0
         )
    select rc.insumo_id, round(sum(rc.cantidad * dr.dq), 3) as total
      from dr
      join public.recetas rc on rc.product_id = dr.rpid
     group by rc.insumo_id
    having round(sum(rc.cantidad * dr.dq), 3) <> 0
     -- Siempre en el MISMO orden: dos pedidos simultáneos que comparten
     -- insumos (limón, pescado…) bloquean las filas en igual secuencia y
     -- nunca quedan esperándose uno al otro (deadlock).
     order by rc.insumo_id
  loop
    if r.total > 0 then
      update public.insumos
         set stock = greatest(0, stock - r.total), updated_at = now()
       where id = r.insumo_id
      returning stock into v_stock;
      if found then
        insert into public.insumo_consumo_pedido (order_id, insumo_id, cantidad)
        values (p_order_id, r.insumo_id, r.total)
        on conflict (order_id, insumo_id)
        do update set cantidad = public.insumo_consumo_pedido.cantidad + excluded.cantidad, updated_at = now();

        insert into public.insumo_movimientos (insumo_id, tipo, cantidad, stock_resultante, referencia, created_by, order_id)
        values (r.insumo_id, 'venta', -r.total, v_stock, left(p_ref, 200), 'Sistema', p_order_id);
      end if;
    else
      select cantidad into v_led
        from public.insumo_consumo_pedido
       where order_id = p_order_id and insumo_id = r.insumo_id
       for update;
      v_ret := least(-r.total, coalesce(v_led, 0));
      if v_ret > 0 then
        update public.insumos
           set stock = stock + v_ret, updated_at = now()
         where id = r.insumo_id
        returning stock into v_stock;
        if found then
          update public.insumo_consumo_pedido
             set cantidad = cantidad - v_ret, updated_at = now()
           where order_id = p_order_id and insumo_id = r.insumo_id;

          insert into public.insumo_movimientos (insumo_id, tipo, cantidad, stock_resultante, referencia, created_by, order_id)
          values (r.insumo_id, 'devolucion', v_ret, v_stock, left(p_ref, 200), 'Sistema', p_order_id);
        end if;
      end if;
    end if;
  end loop;
end
$$;
revoke all on function public._insumos_sync_pedido(uuid, jsonb, jsonb, text) from public, anon, authenticated;

-- Devuelve TODO lo que se le descontó a un pedido (anulado / eliminado).
create or replace function public._insumos_devolver_pedido(p_order_id uuid, p_ref text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r       record;
  v_stock numeric;
begin
  for r in
    select insumo_id, cantidad
      from public.insumo_consumo_pedido
     where order_id = p_order_id and cantidad > 0
     order by insumo_id          -- mismo orden de bloqueo que al descontar
     for update
  loop
    update public.insumos
       set stock = stock + r.cantidad, updated_at = now()
     where id = r.insumo_id
    returning stock into v_stock;
    if found then
      insert into public.insumo_movimientos (insumo_id, tipo, cantidad, stock_resultante, referencia, created_by, order_id)
      values (r.insumo_id, 'devolucion', r.cantidad, v_stock, left(p_ref, 200), 'Sistema', p_order_id);
    end if;
  end loop;

  update public.insumo_consumo_pedido set cantidad = 0, updated_at = now()
   where order_id = p_order_id and cantidad <> 0;
end
$$;
revoke all on function public._insumos_devolver_pedido(uuid, text) from public, anon, authenticated;

-- ── 6. Trigger sobre orders (POS, Externos y mesero) ───────────────────────
create or replace function public._trg_insumos_orders()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old jsonb;
  v_new jsonb;
begin
  begin
    if tg_op = 'INSERT' then
      v_new := to_jsonb(new);
      if not public._orden_anulada(v_new->>'status') then
        perform public._insumos_sync_pedido(new.id, null, v_new->'items',
          'Venta · ' || public._insumos_ref_pedido(v_new));
      end if;

    elsif tg_op = 'UPDATE' then
      v_old := to_jsonb(old);
      v_new := to_jsonb(new);
      if public._orden_anulada(v_new->>'status') and not public._orden_anulada(v_old->>'status') then
        perform public._insumos_devolver_pedido(new.id,
          'Pedido anulado · ' || public._insumos_ref_pedido(v_new));
      elsif public._orden_anulada(v_old->>'status') then
        -- Un pedido anulado solo vuelve a descontar si se REACTIVA; si pasa a
        -- 'archivado' (Cierre de Caja) sigue anulado y no se toca nada.
        if not public._orden_anulada(v_new->>'status') and coalesce(v_new->>'status', '') <> 'archivado' then
          perform public._insumos_sync_pedido(new.id, null, v_new->'items',
            'Pedido reactivado · ' || public._insumos_ref_pedido(v_new));
        end if;
      elsif (v_old->'items') is distinct from (v_new->'items') then
        perform public._insumos_sync_pedido(new.id, v_old->'items', v_new->'items',
          'Pedido modificado · ' || public._insumos_ref_pedido(v_new));
      end if;

    elsif tg_op = 'DELETE' then
      v_old := to_jsonb(old);
      -- Solo un pedido NO cobrado ni archivado se considera anulado al borrarse.
      if not public._orden_anulada(v_old->>'status') and not public._orden_cerrada(v_old->>'status') then
        perform public._insumos_devolver_pedido(old.id,
          'Pedido eliminado · ' || public._insumos_ref_pedido(v_old));
      end if;
    end if;
  exception when others then
    -- Nunca bloquear un pedido por los insumos.
    raise warning '[insumos] pedido %: %', coalesce(new.id, old.id), sqlerrm;
  end;
  return null;
end
$$;
revoke all on function public._trg_insumos_orders() from public, anon, authenticated;

drop trigger if exists trg_insumos_orders on public.orders;
create trigger trg_insumos_orders
  after insert or update or delete on public.orders
  for each row execute function public._trg_insumos_orders();

-- ── 7. Admin: compra / merma / ajuste / conteo físico (atómico) ────────────
--   compra : p_cantidad > 0  → stock + cantidad (p_egreso_id = la compra)
--   merma  : p_cantidad > 0  → stock − cantidad (nunca baja de 0)
--   ajuste : p_cantidad ≠ 0  → stock ± cantidad (nunca baja de 0)
--   conteo : p_cantidad ≥ 0  → stock = cantidad (lo que realmente hay)
create or replace function public.insumo_movimiento(
  p_insumo_id  uuid,
  p_tipo       text,
  p_cantidad   numeric,
  p_referencia text default null,
  p_by         text default null,
  p_egreso_id  uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old   numeric;
  v_new   numeric;
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_tipo not in ('compra','merma','ajuste','conteo') then raise exception 'TIPO_INVALIDO'; end if;
  if p_cantidad is null or abs(p_cantidad) > 1000000 then raise exception 'CANTIDAD_INVALIDA'; end if;
  if p_tipo in ('compra','merma') and p_cantidad <= 0 then raise exception 'CANTIDAD_INVALIDA'; end if;
  if p_tipo = 'ajuste' and p_cantidad = 0 then raise exception 'CANTIDAD_INVALIDA'; end if;
  if p_tipo = 'conteo' and p_cantidad < 0 then raise exception 'CANTIDAD_INVALIDA'; end if;

  select stock into v_old from public.insumos where id = p_insumo_id for update;
  if not found then raise exception 'INSUMO_NOT_FOUND'; end if;

  v_new := case p_tipo
    when 'compra' then v_old + p_cantidad
    when 'merma'  then greatest(0, v_old - p_cantidad)
    when 'ajuste' then greatest(0, v_old + p_cantidad)
    else p_cantidad
  end;

  update public.insumos set stock = v_new, updated_at = now() where id = p_insumo_id;

  insert into public.insumo_movimientos (insumo_id, tipo, cantidad, stock_resultante, referencia, created_by, egreso_id)
  values (p_insumo_id, p_tipo, v_new - v_old, v_new, left(p_referencia, 200), left(p_by, 80),
          case when p_tipo = 'compra' then p_egreso_id end);

  return jsonb_build_object('id', p_insumo_id, 'stock', v_new);
end
$$;
revoke all on function public.insumo_movimiento(uuid, text, numeric, text, text, uuid) from public, anon;
grant execute on function public.insumo_movimiento(uuid, text, numeric, text, text, uuid) to authenticated;

-- Compatibilidad: versiones anteriores de la app llamaban a esta función al
-- cobrar. Ahora el descuento lo hace el trigger de orders, así que no hace
-- nada (evita descontar dos veces si quedó una pestaña abierta sin recargar).
create or replace function public.deduct_insumos_venta(p_items jsonb, p_ref text default null)
returns integer
language sql
as $$ select 0 $$;
revoke all on function public.deduct_insumos_venta(jsonb, text) from public, anon;
grant execute on function public.deduct_insumos_venta(jsonb, text) to authenticated;

-- ── 8. Si se elimina una compra (egreso), se resta lo que sumó ─────────────
create or replace function public._trg_insumos_egreso_borrado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r       record;
  v_old   numeric;
  v_new   numeric;
begin
  begin
    for r in
      select insumo_id, sum(cantidad) as total
        from public.insumo_movimientos
       where egreso_id = old.id and tipo = 'compra'
       group by insumo_id
      having sum(cantidad) > 0
       order by insumo_id        -- mismo orden de bloqueo que al descontar
    loop
      select stock into v_old from public.insumos where id = r.insumo_id for update;
      if found then
        v_new := greatest(0, v_old - r.total);
        update public.insumos set stock = v_new, updated_at = now() where id = r.insumo_id;
        insert into public.insumo_movimientos (insumo_id, tipo, cantidad, stock_resultante, referencia, created_by, egreso_id)
        values (r.insumo_id, 'ajuste', v_new - v_old, v_new,
                left('Compra eliminada · ' || coalesce(old.concepto, ''), 200), 'Sistema', old.id);
      end if;
    end loop;
  exception when others then
    raise warning '[insumos] egreso %: %', old.id, sqlerrm;
  end;
  return old;
end
$$;
revoke all on function public._trg_insumos_egreso_borrado() from public, anon, authenticated;

do $$
begin
  if to_regclass('public.egresos') is not null then
    drop trigger if exists trg_insumos_egreso_borrado on public.egresos;
    create trigger trg_insumos_egreso_borrado
      after delete on public.egresos
      for each row execute function public._trg_insumos_egreso_borrado();
  end if;
end $$;

-- ── 9. Si se elimina un plato, se borra su receta ──────────────────────────
create or replace function public._trg_recetas_plato_borrado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Receta general y recetas por tamaño ('<id>~p', '<id>~m'…)
  delete from public.recetas
   where product_id = lower(old.id::text)
      or product_id like lower(old.id::text) || '~%';
  return old;
end
$$;
revoke all on function public._trg_recetas_plato_borrado() from public, anon, authenticated;

do $$
begin
  if to_regclass('public.menu_items') is not null then
    drop trigger if exists trg_recetas_plato_borrado on public.menu_items;
    create trigger trg_recetas_plato_borrado
      after delete on public.menu_items
      for each row execute function public._trg_recetas_plato_borrado();
  end if;
end $$;

-- ── 10. Admin: ANULAR un pedido no cobrado ─────────────────────────────────
-- En una sola transacción (con el pedido bloqueado):
--   1. Solo admin. Solo pedidos NO cobrados, NO servidos y NO archivados.
--   2. status → 'anulado'  (el trigger de orders devuelve los insumos).
--   3. Devuelve al Stock de platos lo que el mesero ya había descontado por
--      ronda (stock_deducciones). Los pedidos del POS/Externos descuentan
--      Stock recién al cobrar, así que ahí no hay nada que devolver.
--   4. Si era de una mesa y no le queda otro pedido activo, libera la mesa.
-- Devuelve { ok, platos_devueltos, mesa_liberada }.
create or replace function public.anular_pedido(p_order_id uuid, p_motivo text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_o        jsonb;
  v_status   text;
  v_mesa     integer;
  v_restock  integer := 0;
  v_liberada boolean := false;
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_order_id is null then raise exception 'ORDER_NOT_FOUND'; end if;

  select to_jsonb(o) into v_o from public.orders o where o.id = p_order_id for update;
  if v_o is null then raise exception 'ORDER_NOT_FOUND'; end if;

  v_status := v_o->>'status';
  if public._orden_anulada(v_status) then raise exception 'ALREADY_CANCELLED'; end if;
  if public._orden_cerrada(v_status) then raise exception 'ORDER_CLOSED'; end if;

  update public.orders set status = 'anulado', updated_at = now() where id = p_order_id;

  -- Stock de platos descontado por rondas del mesero
  if to_regclass('public.stock_deducciones') is not null
     and to_regclass('public.menu_items') is not null
     and jsonb_typeof(v_o->'rounds') = 'array' then
    -- Bloquea primero los platos involucrados, ordenados por id (mismo
    -- orden que el descuento de stock): evita deadlocks con ventas en curso.
    perform 1
      from public.menu_items m
     where m.stock is not null
       and m.id in (
         select split_part(e->>'id', '~', 1)::uuid
           from jsonb_array_elements(v_o->'rounds') rd
           cross join lateral jsonb_array_elements(
             case when jsonb_typeof(rd->'items') = 'array' then rd->'items' else '[]'::jsonb end) e
          where jsonb_typeof(e) = 'object'
            and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       )
     order by m.id
     for update;

    with req as (
      select lower(split_part(e->>'id', '~', 1)) as pid,   -- tamaño → plato base
             sum(least(greatest(floor((e->>'qty')::numeric), 0), 1000))::int as qty
        from jsonb_array_elements(v_o->'rounds') rd
        join public.stock_deducciones sd
          on sd.order_id = p_order_id
         and (rd->>'n') ~ '^[0-9]+$'
         and sd.round_n = (rd->>'n')::int
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(rd->'items') = 'array' then rd->'items' else '[]'::jsonb end) e
       where jsonb_typeof(e) = 'object'
         and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         and (e->>'qty') ~ '^[0-9]+(\.[0-9]+)?$'
       group by 1
    ), upd as (
      update public.menu_items m
         set stock      = m.stock + r.qty,
             -- si el descuento lo había dejado en 0 (Agotado), vuelve a venderse
             available  = case when m.stock <= 0 then true else m.available end,
             updated_at = now()
        from req r
       where m.id = r.pid::uuid
         and m.stock is not null
         and r.qty > 0
      returning m.id
    )
    select count(*) into v_restock from upd;
  end if;

  -- Liberar la mesa si ya no tiene otro pedido activo
  if (v_o->>'table_number') ~ '^[1-9][0-9]*$' and to_regclass('public.mesas') is not null then
    v_mesa := (v_o->>'table_number')::int;
    if not exists (
      select 1 from public.orders o2
       where o2.table_number = v_mesa
         and o2.id <> p_order_id
         and not public._orden_anulada(o2.status)
         and not public._orden_cerrada(o2.status)
    ) then
      update public.mesas
         set estado = 'libre', mesero_nombre = null, mesero_color = null, ultima_actualizacion = now()
       where numero_mesa = v_mesa and estado <> 'libre';
      v_liberada := found;
    end if;
  end if;

  return jsonb_build_object('ok', true, 'platos_devueltos', v_restock, 'mesa_liberada', v_liberada);
end
$$;
revoke all on function public.anular_pedido(uuid, text) from public, anon;
grant execute on function public.anular_pedido(uuid, text) to authenticated;

-- ── 11. Tiempo real ────────────────────────────────────────────────────────
do $$ begin
  alter publication supabase_realtime add table public.insumos;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.insumo_movimientos;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.recetas;
exception when duplicate_object then null;
end $$;

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-acceso-cocina.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Acceso de COCINA con clave cifrada en la base de datos
-- ══════════════════════════════════════════════════════════════════
-- Antes: el usuario "comanda" y la clave "2026" estaban escritos dentro
-- del código de cocina.html — cualquiera que abriera el código fuente de
-- la página podía leerlos.
--
-- Ahora:
--   · La clave se guarda CIFRADA (bcrypt) en la tabla cocina_acceso. Nadie
--     puede leerla: la tabla no tiene permisos públicos y la app solo
--     recibe "correcta / incorrecta".
--   · Se verifica en el SERVIDOR (verify_cocina_login).
--   · Límite de intentos: 8 claves incorrectas seguidas → 5 minutos de
--     bloqueo del login de cocina (las pantallas ya abiertas siguen igual).
--   · El admin la cambia desde Ajustes → Acceso de Cocina. Al cambiarla,
--     TODAS las pantallas de cocina abiertas se cierran solas y deben
--     entrar con la clave nueva (por si alguien la conocía).
--
-- Arranca con el MISMO usuario y clave de siempre (comanda / 2026), así
-- nada se interrumpe al ejecutarla. Después, cámbiala desde Ajustes.
--
-- Orden: ejecuta ESTE archivo en Supabase ANTES de publicar la nueva
-- versión de la app (si no, cocina avisa que falta activar el acceso).
-- Seguro de ejecutar más de una vez (no cambia una clave ya cambiada).
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ── 1. Tabla (una sola fila) ───────────────────────────────────────────────
create table if not exists public.cocina_acceso (
  id               integer primary key default 1 check (id = 1),
  usuario          text not null,
  clave_hash       text not null,
  version          integer not null default 1,     -- sube al cambiar la clave
  es_inicial       boolean not null default true,  -- true = sigue la clave de fábrica
  fallos           integer not null default 0,
  bloqueado_hasta  timestamptz,
  updated_at       timestamptz not null default now()
);
alter table public.cocina_acceso enable row level security;
-- A propósito SIN políticas: nadie la lee ni la escribe directo desde la
-- app. Solo las funciones de abajo.

-- Fila inicial con las credenciales de siempre (solo si no existe).
do $$
begin
  if not exists (select 1 from public.cocina_acceso where id = 1) then
    -- En Supabase pgcrypto vive en el esquema "extensions".
    perform set_config('search_path', 'public, extensions', true);
    execute $q$
      insert into public.cocina_acceso (id, usuario, clave_hash)
      values (1, 'comanda', crypt('2026', gen_salt('bf')))
    $q$;
  end if;
end $$;

-- ── 2. Login de cocina (lo usa cocina.html, sin cuenta) ────────────────────
-- Devuelve el número de versión si usuario y clave son correctos; null si
-- no. Lanza COCINA_BLOQUEADA durante el bloqueo por intentos fallidos.
create or replace function public.verify_cocina_login(p_usuario text, p_clave text)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  r     public.cocina_acceso%rowtype;
  v_ok  boolean;
begin
  if p_usuario is null or p_clave is null or length(p_usuario) > 60 or length(p_clave) > 100 then
    return null;
  end if;

  select * into r from public.cocina_acceso where id = 1 for update;
  if not found then raise exception 'COCINA_SIN_CONFIGURAR'; end if;

  if r.bloqueado_hasta is not null and r.bloqueado_hasta > now() then
    raise exception 'COCINA_BLOQUEADA';
  end if;

  v_ok := lower(trim(p_usuario)) = lower(r.usuario)
          and r.clave_hash = crypt(p_clave, r.clave_hash);

  if v_ok then
    update public.cocina_acceso
       set fallos = 0, bloqueado_hasta = null
     where id = 1;
    return r.version;
  end if;

  -- Fallo: si el bloqueo anterior ya venció, se empieza a contar de nuevo.
  update public.cocina_acceso
     set fallos = case when r.bloqueado_hasta is not null then 1 else r.fallos + 1 end,
         bloqueado_hasta = case
           when r.bloqueado_hasta is null and r.fallos + 1 >= 8 then now() + interval '5 minutes'
           else null
         end
   where id = 1;
  return null;
end
$$;
revoke all on function public.verify_cocina_login(text, text) from public;
grant execute on function public.verify_cocina_login(text, text) to anon, authenticated;

-- ── 3. ¿La sesión de esta pantalla de cocina sigue vigente? ────────────────
-- false = la clave se cambió después de que esta pantalla entró.
create or replace function public.cocina_sesion_vigente(p_version integer)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select version = p_version from public.cocina_acceso where id = 1), true)
$$;
revoke all on function public.cocina_sesion_vigente(integer) from public;
grant execute on function public.cocina_sesion_vigente(integer) to anon, authenticated;

-- ── 4. Admin: ver y cambiar el acceso de cocina ────────────────────────────
create or replace function public.get_cocina_acceso()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r public.cocina_acceso%rowtype;
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  select * into r from public.cocina_acceso where id = 1;
  if not found then return null; end if;
  return jsonb_build_object(
    'usuario',    r.usuario,
    'es_inicial', r.es_inicial,
    'updated_at', r.updated_at,
    'bloqueado',  r.bloqueado_hasta is not null and r.bloqueado_hasta > now()
  );
end
$$;
revoke all on function public.get_cocina_acceso() from public, anon;
grant execute on function public.get_cocina_acceso() to authenticated;

create or replace function public.set_cocina_acceso(p_usuario text, p_clave text)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_version integer;
  v_usuario text := lower(trim(coalesce(p_usuario, '')));
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  if v_usuario !~ '^[a-z0-9._-]{3,30}$' then
    raise exception 'USUARIO_INVALIDO';
  end if;
  if p_clave is null or length(p_clave) < 6 or length(p_clave) > 64 then
    raise exception 'CLAVE_INVALIDA';
  end if;

  insert into public.cocina_acceso (id, usuario, clave_hash, version, es_inicial, fallos, bloqueado_hasta, updated_at)
  values (1, v_usuario, crypt(p_clave, gen_salt('bf')), 1, false, 0, null, now())
  on conflict (id) do update
    set usuario         = excluded.usuario,
        clave_hash      = excluded.clave_hash,
        version         = public.cocina_acceso.version + 1,
        es_inicial      = false,
        fallos          = 0,
        bloqueado_hasta = null,
        updated_at      = now()
  returning version into v_version;

  return v_version;
end
$$;
revoke all on function public.set_cocina_acceso(text, text) from public, anon;
grant execute on function public.set_cocina_acceso(text, text) to authenticated;

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-seguridad-auditoria.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Correcciones de la auditoría de seguridad y lógica
-- ══════════════════════════════════════════════════════════════════
-- Contexto: mesero.html y cocina.html entran SIN cuenta de Supabase (con
-- PIN / clave propia), así que todo lo que ellas pueden hacer lo puede
-- hacer cualquiera que copie la clave pública (anon key) que va dentro
-- de la página. Esta migración quita los permisos públicos que NINGUNA de
-- esas apps necesita y protege los datos de dinero ya cerrados.
--
--   1. Cierre de Caja: las 4 funciones que archivan TODOS los pedidos,
--      liberan las mesas y BORRAN las ventas del día de los meseros
--      podían ejecutarse sin iniciar sesión. Ahora solo con sesión (admin).
--   2. inventory y tables: cualquiera podía editarlas (precios, estado de
--      mesas del panel). Ahora solo el admin (nadie más las escribe).
--   3. set_mesero_pin: cualquier usuario con sesión podía cambiar el PIN de
--      un mesero. Ahora solo el admin, y el PIN debe ser numérico.
--   4. PIN de meseros: límite de intentos (8 fallos seguidos → 5 minutos
--      de bloqueo para ESE mesero). Un PIN de 4 dígitos se podía adivinar
--      en minutos probando las 10 000 combinaciones.
--   5. Pedidos (orders):
--      a) BUG: si la cocina marcaba una ronda como lista DESPUÉS de que el
--         pedido se cobró (pantalla desactualizada), el estado "Pagado"
--         se sobrescribía con "Listo" y la venta desaparecía de Caja y
--         reportes. Ahora un pedido cobrado/cerrado/anulado conserva su
--         estado (la ronda sí se actualiza).
--      b) A un pedido ANULADO ya no se le pueden agregar rondas.
--      c) Sin sesión (anon) ya no se puede: modificar un pedido COBRADO
--         (total, platos, pago…) — solo archivarlo o actualizar datos de
--         cocina —, ni anular pedidos (eso es solo del admin).
--   6. mesero_sesiones: sin sesión solo se puede registrar la hora de
--      salida de un turno abierto (no reescribir la bitácora).
--
-- Qué NO cambia: ningún flujo real de mesero, cocina o admin. Cada regla
-- se verificó contra lo que cada app escribe de verdad.
-- Requiere: supabase-schema.sql y migracion-egresos-stock.sql
-- (public.get_user_role). Las demás partes se saltan solas si su tabla o
-- función no existe. Seguro de ejecutar más de una vez.
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 0. Helper: ¿la petición viene sin sesión (anon key)? ───────────────────
-- En el SQL Editor / service_role devuelve false (acceso de confianza).
create or replace function public._es_anon()
returns boolean
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
    ''
  ) = 'anon'
$$;

-- ── 1. Cierre de Caja: solo con sesión ─────────────────────────────────────
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.cerrar_caja_reset()',
    'public.cerrar_caja_y_reiniciar_dia()',
    'public.cerrar_caja_y_reiniciar_jornada()',
    'public.ejecutar_cierre_caja_total()'
  ] loop
    if to_regprocedure(f) is not null then
      execute format('revoke execute on function %s from public, anon', f);
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end $$;

-- ── 2. inventory y tables: escritura solo admin ────────────────────────────
do $$
begin
  if to_regclass('public.inventory') is not null then
    drop policy if exists "inventory_update" on public.inventory;
    create policy "inventory_update" on public.inventory for update
      using (public.get_user_role() = 'admin') with check (public.get_user_role() = 'admin');
  end if;
  if to_regclass('public.tables') is not null then
    drop policy if exists "tables_update" on public.tables;
    create policy "tables_update" on public.tables for update
      using (public.get_user_role() = 'admin') with check (public.get_user_role() = 'admin');
  end if;
end $$;

-- ── 3 y 4. PINes de meseros ────────────────────────────────────────────────
create table if not exists public.mesero_pin_intentos (
  waiter_id        text primary key,
  fallos           integer not null default 0,
  bloqueado_hasta  timestamptz,
  updated_at       timestamptz not null default now()
);
alter table public.mesero_pin_intentos enable row level security;
-- (sin políticas a propósito: solo la usan las funciones de abajo)

do $$
begin
  if to_regclass('public.mesero_pins') is null then
    raise notice 'mesero_pins no existe: ejecuta antes migracion-seguridad-pines-sesiones.sql (se omite la parte de PINes).';
    return;
  end if;

  -- set_mesero_pin: solo admin + PIN numérico de 4 a 8 dígitos
  execute $f$
    create or replace function public.set_mesero_pin(p_waiter_id text, p_pin text)
    returns void
    language plpgsql
    security definer
    set search_path = public, extensions
    as $body$
    begin
      if coalesce(public.get_user_role(), '') <> 'admin' then
        raise exception 'NOT_ALLOWED';
      end if;
      if p_waiter_id is null or length(trim(p_waiter_id)) = 0 then
        raise exception 'WAITER_REQUIRED';
      end if;
      if p_pin is null or p_pin !~ '^[0-9]{4,8}$' then
        raise exception 'PIN_INVALIDO';
      end if;
      insert into public.mesero_pins (waiter_id, pin_hash, updated_at)
      values (p_waiter_id, crypt(p_pin, gen_salt('bf')), now())
      on conflict (waiter_id) do update
        set pin_hash = excluded.pin_hash, updated_at = now();
      -- Un PIN nuevo desbloquea al mesero
      delete from public.mesero_pin_intentos where waiter_id = p_waiter_id;
    end
    $body$;
  $f$;
  revoke all on function public.set_mesero_pin(text, text) from public, anon;
  grant execute on function public.set_mesero_pin(text, text) to authenticated;

  -- verify_mesero_pin: igual que antes (true/false) + límite de intentos.
  -- Bloqueado → lanza PIN_BLOQUEADO (la app muestra el aviso).
  execute $f$
    create or replace function public.verify_mesero_pin(p_waiter_id text, p_pin text)
    returns boolean
    language plpgsql
    security definer
    set search_path = public, extensions
    as $body$
    declare
      v_ok    boolean;
      v_hasta timestamptz;
    begin
      if p_waiter_id is null or p_pin is null or length(p_pin) > 32 then
        return false;
      end if;

      select bloqueado_hasta into v_hasta
        from public.mesero_pin_intentos where waiter_id = p_waiter_id;
      if v_hasta is not null and v_hasta > now() then
        raise exception 'PIN_BLOQUEADO';
      end if;

      select exists (
        select 1 from public.mesero_pins
         where waiter_id = p_waiter_id and pin_hash = crypt(p_pin, pin_hash)
      ) into v_ok;

      if v_ok then
        delete from public.mesero_pin_intentos where waiter_id = p_waiter_id;
      elsif exists (select 1 from public.mesero_pins where waiter_id = p_waiter_id) then
        -- Solo se cuentan fallos de meseros que SÍ tienen PIN propio
        insert into public.mesero_pin_intentos (waiter_id, fallos, updated_at)
        values (p_waiter_id, 1, now())
        on conflict (waiter_id) do update
          set fallos = case
                         when public.mesero_pin_intentos.bloqueado_hasta is not null
                              and public.mesero_pin_intentos.bloqueado_hasta <= now()
                         then 1
                         else public.mesero_pin_intentos.fallos + 1
                       end,
              bloqueado_hasta = case
                         when public.mesero_pin_intentos.bloqueado_hasta is not null
                              and public.mesero_pin_intentos.bloqueado_hasta <= now()
                         then null
                         when public.mesero_pin_intentos.fallos + 1 >= 8
                         then now() + interval '5 minutes'
                         else public.mesero_pin_intentos.bloqueado_hasta
                       end,
              updated_at = now();
      end if;
      return v_ok;
    end
    $body$;
  $f$;
  revoke all on function public.verify_mesero_pin(text, text) from public;
  grant execute on function public.verify_mesero_pin(text, text) to anon, authenticated;
end $$;

-- ── 5. Candado de pedidos (orders) ─────────────────────────────────────────
create or replace function public._trg_orders_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_old_status text := coalesce(old.status, '');
  v_new_status text := coalesce(new.status, '');
  v_cerrado    boolean;
  v_anulado    boolean;
begin
  v_anulado := lower(v_old_status) in ('anulado','anulada','cancelado','cancelada','cancelled','canceled');
  v_cerrado := v_old_status like 'Pagado%' or v_old_status in ('paid','served','archivado');

  -- a) Un pedido cobrado/cerrado/anulado nunca vuelve a un estado de cocina
  --    (la ronda sí se guarda; solo se conserva el estado del pedido).
  if (v_cerrado or v_anulado) and v_new_status in ('pending','preparing','in_progress','ready') then
    new.status := old.status;
    v_new_status := v_old_status;
  end if;

  -- b) A un pedido anulado no se le agregan platos (salvo que se cobre).
  if v_anulado
     and to_jsonb(new.items) is distinct from to_jsonb(old.items)
     and v_new_status not like 'Pagado%' then
    raise exception 'ORDER_CANCELLED';
  end if;

  -- c) Reglas para peticiones SIN sesión (mesero / cocina / anon key)
  if public._es_anon() then
    if lower(v_new_status) in ('anulado','anulada','cancelado','cancelada','cancelled','canceled')
       and not v_anulado then
      raise exception 'NOT_ALLOWED';
    end if;

    if v_old_status like 'Pagado%' or v_old_status in ('paid','archivado') then
      -- Solo se permite archivar y actualizar datos de cocina.
      if v_new_status <> v_old_status and v_new_status <> 'archivado' then
        raise exception 'ORDER_CLOSED';
      end if;
      if (to_jsonb(new) - array['status','kitchen_status','is_modified','updated_at','rounds'])
         is distinct from
         (to_jsonb(old) - array['status','kitchen_status','is_modified','updated_at','rounds']) then
        raise exception 'ORDER_CLOSED';
      end if;
    end if;
  end if;

  return new;
end
$$;

drop trigger if exists trg_orders_guard on public.orders;
create trigger trg_orders_guard
  before update on public.orders
  for each row execute function public._trg_orders_guard();

-- ── 6. mesero_sesiones: sin sesión solo se registra la salida ──────────────
do $$
begin
  if to_regclass('public.mesero_sesiones') is null then return; end if;

  execute $f$
    create or replace function public._trg_mesero_sesiones_guard()
    returns trigger
    language plpgsql
    set search_path = public
    as $body$
    begin
      if public._es_anon() then
        new.id          := old.id;
        new.waiter_id   := old.waiter_id;
        new.waiter_name := old.waiter_name;
        new.login_at    := old.login_at;
        new.device      := old.device;
        -- La hora de salida solo se puede poner una vez.
        new.logout_at   := coalesce(old.logout_at, new.logout_at);
      end if;
      return new;
    end
    $body$;
  $f$;

  drop trigger if exists trg_mesero_sesiones_guard on public.mesero_sesiones;
  create trigger trg_mesero_sesiones_guard
    before update on public.mesero_sesiones
    for each row execute function public._trg_mesero_sesiones_guard();
end $$;

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-tamanos-platos.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: TAMAÑOS DE PLATO (Fuente P. / Fuente M. / Fuente G. …)
-- ══════════════════════════════════════════════════════════════════
-- Qué agrega:
--   · menu_items.variants → lista de tamaños con su precio, p. ej.
--       [{"k":"p","label":"Fuente P.","price":20},
--        {"k":"m","label":"Fuente M.","price":25},
--        {"k":"g","label":"Fuente G.","price":30}]
--     null = plato normal de un solo precio (como hasta ahora).
--   · Al vender, cada tamaño viaja en el pedido como '<id del plato>~m'.
--     El descuento de Stock se hace sobre el plato base (lo que va antes
--     de '~'), así un mismo plato comparte su stock entre tamaños.
--
-- Nada cambia para los platos sin tamaños. Si esta migración NO se
-- ejecuta, el sistema funciona igual que antes (solo que el panel avisa
-- al intentar guardar un plato con tamaños).
--
-- Orden recomendado (todas seguras de ejecutar más de una vez):
--   1. migracion-insumos-recetas.sql   (receta por tamaño / anulación)
--   2. ESTE archivo
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Columna de tamaños ──────────────────────────────────────────────────
alter table public.menu_items add column if not exists variants jsonb;

alter table public.menu_items drop constraint if exists menu_items_variants_check;
alter table public.menu_items add constraint menu_items_variants_check check (
  variants is null
  or (jsonb_typeof(variants) = 'array' and jsonb_array_length(variants) between 1 and 4)
);

-- ── 2. Descuento de Stock: un tamaño descuenta del plato base ──────────────
-- (misma función de migracion-descuento-stock.sql; solo cambia cómo se lee
--  el id). La usan el POS del admin y el mesero (por ronda).
create or replace function public._deduct_menu_items(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_out jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then return '[]'::jsonb; end if;

  -- Bloquea los platos involucrados SIEMPRE ordenados por id: dos ventas
  -- simultáneas con varios platos en común bloquean en la misma secuencia
  -- y nunca quedan esperándose una a la otra (deadlock).
  perform 1
    from public.menu_items m
   where m.stock is not null
     and m.id in (
       select split_part(e->>'id', '~', 1)::uuid
         from jsonb_array_elements(p_items) e
        where jsonb_typeof(e) = 'object'
          and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     )
   order by m.id
   for update;

  with req as (
    -- '<uuid>~m' (plato con tamaño, migracion-tamanos-platos.sql) descuenta
    -- del plato base: se toma lo que va antes de '~'.
    select lower(split_part(e->>'id', '~', 1)) as id,
           sum(least(greatest(floor(coalesce((e->>'qty')::numeric, 0)), 0), 1000))::int as qty
      from jsonb_array_elements(p_items) e
     where jsonb_typeof(e) = 'object'
       and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and (e->>'qty') ~ '^[0-9]+(\.[0-9]+)?$'
     group by 1
  ), upd as (
    update public.menu_items m
       set stock      = greatest(0, m.stock - r.qty),
           available  = case when m.stock - r.qty <= 0 then false else m.available end,
           updated_at = now()
      from req r
     where m.id = r.id::uuid
       and m.stock is not null
       and r.qty > 0
    returning m.id, m.name, m.stock
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'stock', stock)), '[]'::jsonb)
    into v_out
    from upd;

  return v_out;
end
$$;
revoke all on function public._deduct_menu_items(jsonb) from public, anon, authenticated;

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-mejoras-local.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: MEJORAS DEL LOCAL
--   A) Envases descartables (contador en el carrito, cobro fijo por envase)
--   B) Impresión por red (Wi-Fi / LAN) con agente local
--   C) Unir mesas (familias grandes)
-- ══════════════════════════════════════════════════════════════════
-- Si esta migración NO se ejecuta, el sistema funciona igual que antes:
-- cada app detecta lo que falta y sigue con el comportamiento anterior.
-- Seguro de ejecutar más de una vez.
--
-- Requiere: supabase-schema.sql, migracion-egresos-stock.sql
-- (public.get_user_role), migracion-catalogo-crud.sql (menu_items) y
-- migracion-mesas-meseros.sql (mesas). Recomendado antes:
-- migracion-insumos-recetas.sql y migracion-tamanos-platos.sql.
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ══════════════════════════════════════════════════════════════════
-- A) ENVASES DESCARTABLES (para llevar)
-- ══════════════════════════════════════════════════════════════════
-- Un contador en el carrito (POS, Externos y mesero): N envases × precio
-- fijo por envase (Ajustes → Datos del negocio). Se guarda en el pedido:
--   packaging_count (0–200) · packaging_unit (precio por envase) ·
--   packaging_total (count × unit)   y   total = platos + packaging_total.
-- NO es un producto: no toca el stock ni la ficha de los platos.

-- Limpieza de la versión anterior (envase configurado plato por plato):
-- se reemplazó por el contador del carrito. Esas columnas ya no se usan.
alter table public.menu_items drop constraint if exists menu_items_envase_check;
alter table public.menu_items drop constraint if exists menu_items_envase_fk;
alter table public.menu_items drop column if exists envase_id;
alter table public.menu_items drop column if exists envase_qty;

alter table public.negocio_config add column if not exists envase_precio numeric(10,2) not null default 1.00;
alter table public.negocio_config drop constraint if exists negocio_config_envase_precio_check;
alter table public.negocio_config add constraint negocio_config_envase_precio_check
  check (envase_precio between 0 and 100);

alter table public.orders add column if not exists packaging_count integer not null default 0;
alter table public.orders add column if not exists packaging_unit  numeric(10,2);
alter table public.orders add column if not exists packaging_total numeric(10,2) not null default 0;
alter table public.orders drop constraint if exists orders_packaging_check;
alter table public.orders add constraint orders_packaging_check check (
  packaging_count between 0 and 200
  and packaging_total >= 0
  and (packaging_unit is null or packaging_unit between 0 and 100)
);

-- El servidor manda: recalcula los envases y el total del pedido.
--   · packaging_unit: se acepta el que manda la app SOLO si es el precio
--     vigente de Ajustes o el que el pedido ya tenía (precio "congelado":
--     si el dueño lo cambia a media jornada, las cuentas abiertas no
--     cambian). Cualquier otro valor se reemplaza por el vigente.
--   · packaging_total = count × unit (nunca el que diga la app).
--   · total = suma de platos (precio × cantidad) + packaging_total.
-- Corre ANTES del control de pago mixto (los triggers BEFORE se ejecutan en
-- orden alfabético: "trg_a_…" va primero), así ese control compara contra
-- el total ya correcto. Solo actúa al crear el pedido o si cambian sus
-- platos / envases / total: los cambios de cocina (estado) no lo tocan.
create or replace function public._trg_orders_envases()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_cnt   integer;
  v_cfg   numeric;
  v_unit  numeric;
  v_items numeric;
begin
  if tg_op = 'UPDATE'
     and new.packaging_count is not distinct from old.packaging_count
     and new.packaging_unit  is not distinct from old.packaging_unit
     and new.packaging_total is not distinct from old.packaging_total
     and new.items           is not distinct from old.items
     and new.total           is not distinct from old.total then
    return new;
  end if;

  v_cnt := coalesce(new.packaging_count, 0);
  if v_cnt < 0 or v_cnt > 200 then raise exception 'ENVASES_INVALIDOS'; end if;

  select envase_precio into v_cfg from public.negocio_config where id = 1;
  v_cfg := coalesce(v_cfg, 1.00);

  v_unit := new.packaging_unit;
  if v_unit is null
     or not (v_unit = v_cfg or (tg_op = 'UPDATE' and v_unit = old.packaging_unit)) then
    v_unit := case when tg_op = 'UPDATE' and old.packaging_unit is not null then old.packaging_unit else v_cfg end;
  end if;

  new.packaging_count := v_cnt;
  new.packaging_unit  := v_unit;
  new.packaging_total := round(v_cnt * v_unit, 2);

  if jsonb_typeof(new.items) = 'array' then
    select coalesce(sum(
             case when (e->>'price') ~ '^-?[0-9]+(\.[0-9]+)?$' then (e->>'price')::numeric else 0 end *
             case when (e->>'qty')   ~ '^[0-9]+(\.[0-9]+)?$'   then (e->>'qty')::numeric   else 0 end), 0)
      into v_items
      from jsonb_array_elements(new.items) e
     where jsonb_typeof(e) = 'object';
    new.total := round(v_items + new.packaging_total, 2);
  end if;

  return new;
end
$$;

drop trigger if exists trg_a_orders_envases on public.orders;
create trigger trg_a_orders_envases
  before insert or update on public.orders
  for each row execute function public._trg_orders_envases();

-- ══════════════════════════════════════════════════════════════════
-- B) IMPRESIÓN POR RED
-- ══════════════════════════════════════════════════════════════════
-- Flujo: la app del mesero NO habla con la tiketera (el navegador no puede).
--   1. Al enviar a cocina / pedir pre-cuenta → encolar_impresion() crea un
--      "trabajo" (solo referencia al pedido real; nunca texto libre).
--   2. El AGENTE (print-agent.js, en una PC del local) toma los trabajos con
--      agente_tomar_trabajos(), arma el ticket con los datos reales del
--      pedido y lo envía a la tiketera por su IP (puerto 9100).
--   3. agente_resultado() marca impreso / error (con reintentos).
-- Si no hay impresoras de red activas o el agente no da señal hace más de
-- 90 s, la app usa Bluetooth / navegador como siempre.

create table if not exists public.impresoras_red (
  id          uuid primary key default gen_random_uuid(),
  nombre      text not null check (length(trim(nombre)) between 1 and 40),
  ip          text not null check (ip ~ '^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}$'),
  puerto      integer not null default 9100 check (puerto between 1 and 65535),
  ancho       integer not null default 48 check (ancho in (32, 42, 48)),
  categorias  text[] not null default '{}',
  principal   boolean not null default false,  -- recibe pre-cuentas y lo que no tenga categoría
  activa      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- Solo una impresora principal
create unique index if not exists impresoras_red_una_principal
  on public.impresoras_red (principal) where principal;

create table if not exists public.agente_impresion (
  id          integer primary key default 1 check (id = 1),
  token_hash  text,
  ultimo_ping timestamptz,
  version     text,
  updated_at  timestamptz not null default now()
);
insert into public.agente_impresion (id) values (1) on conflict (id) do nothing;

create table if not exists public.trabajos_impresion (
  id            uuid primary key default gen_random_uuid(),
  tipo          text not null check (tipo in ('comanda', 'precuenta')),
  order_id      uuid not null,
  round_n       integer,
  impresora_id  uuid references public.impresoras_red(id) on delete cascade,
  estado        text not null default 'pendiente'
                check (estado in ('pendiente', 'imprimiendo', 'impreso', 'error')),
  intentos      integer not null default 0,
  error         text,
  tomado_at     timestamptz,
  impreso_at    timestamptz,
  created_at    timestamptz not null default now()
);
-- Una comanda de una ronda se imprime UNA vez por impresora, aunque el
-- mesero reintente (evita tickets duplicados en cocina).
create unique index if not exists trabajos_impresion_comanda_unica
  on public.trabajos_impresion (order_id, round_n, impresora_id) where tipo = 'comanda';
create index if not exists trabajos_impresion_pendientes
  on public.trabajos_impresion (estado, created_at) where estado in ('pendiente', 'imprimiendo', 'error');

alter table public.impresoras_red     enable row level security;
alter table public.agente_impresion   enable row level security;
alter table public.trabajos_impresion enable row level security;
-- agente_impresion: SIN políticas (solo funciones). Nadie lee el token.

drop policy if exists "admin_impresoras_red_all" on public.impresoras_red;
create policy "admin_impresoras_red_all" on public.impresoras_red for all
  using (public.get_user_role() = 'admin') with check (public.get_user_role() = 'admin');

drop policy if exists "admin_trabajos_impresion_read" on public.trabajos_impresion;
create policy "admin_trabajos_impresion_read" on public.trabajos_impresion for select
  using (public.get_user_role() = 'admin');

-- ¿Hay impresión por red funcionando? (impresora activa + agente con señal)
create or replace function public.impresion_red_activa()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.impresoras_red where activa)
     and coalesce((select ultimo_ping > now() - interval '90 seconds'
                     from public.agente_impresion where id = 1), false)
$$;
revoke all on function public.impresion_red_activa() from public;
grant execute on function public.impresion_red_activa() to anon, authenticated;

-- Impresora principal (o la primera activa si ninguna está marcada)
create or replace function public._impresora_principal()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select id from public.impresoras_red where activa and principal limit 1),
    (select id from public.impresoras_red where activa order by created_at limit 1))
$$;
revoke all on function public._impresora_principal() from public, anon, authenticated;

-- ¿A qué impresora va un plato? La primera impresora activa NO principal
-- que tenga su categoría; si ninguna, la principal. Única regla usada al
-- encolar Y al imprimir: un plato nunca sale en la tiketera equivocada.
create or replace function public._impresora_de_item(p_item jsonb)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select imp.id
       from public.impresoras_red imp
       join public.menu_items mi
         on split_part(p_item->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and mi.id = split_part(p_item->>'id', '~', 1)::uuid
      where imp.activa and not imp.principal and mi.cat = any(imp.categorias)
      order by imp.created_at
      limit 1),
    public._impresora_principal())
$$;
revoke all on function public._impresora_de_item(jsonb) from public, anon, authenticated;

-- Encola una comanda (de una ronda) o una pre-cuenta. Devuelve cuántos
-- trabajos quedaron en cola (0 = ya estaba encolado). Errores:
--   RED_INACTIVA, ORDER_NOT_FOUND, ORDER_CLOSED, ROUND_NOT_FOUND, MUY_SEGUIDO
create or replace function public.encolar_impresion(p_order_id uuid, p_tipo text, p_round_n integer default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status   text;
  v_rounds   jsonb;
  v_round    jsonb;
  v_n        integer := 0;
  v_principal uuid;
  r          record;
begin
  if not public.impresion_red_activa() then raise exception 'RED_INACTIVA'; end if;
  if p_tipo not in ('comanda', 'precuenta') then raise exception 'TIPO_INVALIDO'; end if;

  select status, rounds into v_status, v_rounds from public.orders where id = p_order_id;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if lower(coalesce(v_status, '')) in ('anulado', 'archivado') then raise exception 'ORDER_CLOSED'; end if;

  v_principal := public._impresora_principal();

  if p_tipo = 'precuenta' then
    if v_status like 'Pagado%' or v_status in ('paid', 'served') then raise exception 'ORDER_CLOSED'; end if;
    -- Anti-abuso: una pre-cuenta por pedido cada 15 segundos
    if exists (select 1 from public.trabajos_impresion
                where order_id = p_order_id and tipo = 'precuenta'
                  and created_at > now() - interval '15 seconds') then
      raise exception 'MUY_SEGUIDO';
    end if;
    insert into public.trabajos_impresion (tipo, order_id, impresora_id)
    values ('precuenta', p_order_id, v_principal);
    return 1;
  end if;

  -- Comanda: la ronda debe existir en el pedido guardado
  if p_round_n is null or p_round_n < 1 then raise exception 'ROUND_NOT_FOUND'; end if;
  if jsonb_typeof(v_rounds) = 'array' then
    select x into v_round from jsonb_array_elements(v_rounds) x
     where (x->>'n') ~ '^[0-9]+$' and (x->>'n')::int = p_round_n limit 1;
  end if;
  if v_round is null and not (p_round_n = 1 and (v_rounds is null or jsonb_typeof(v_rounds) <> 'array'
                                                  or jsonb_array_length(v_rounds) = 0)) then
    raise exception 'ROUND_NOT_FOUND';
  end if;

  -- Un trabajo por impresora que tenga platos de esta ronda (por categoría);
  -- lo que no coincide con ninguna categoría va a la principal.
  for r in
    select distinct public._impresora_de_item(e) as impresora
      from jsonb_array_elements(coalesce(v_round->'items',
             (select items from public.orders where id = p_order_id))) e
     where jsonb_typeof(e) = 'object'
  loop
    if r.impresora is null then continue; end if;
    insert into public.trabajos_impresion (tipo, order_id, round_n, impresora_id)
    values ('comanda', p_order_id, p_round_n, r.impresora)
    on conflict do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end
$$;
revoke all on function public.encolar_impresion(uuid, text, integer) from public;
grant execute on function public.encolar_impresion(uuid, text, integer) to anon, authenticated;

-- Estado de los trabajos de un pedido (para avisar al mesero si no salió)
create or replace function public.estado_impresion(p_order_id uuid, p_tipo text, p_round_n integer default null)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when count(*) = 0 then 'sin_trabajos'
    when bool_and(estado = 'impreso') then 'impreso'
    when bool_or(estado = 'error' and intentos >= 5) then 'error'
    else 'pendiente'
  end
  from public.trabajos_impresion
  where order_id = p_order_id and tipo = p_tipo
    and (p_tipo = 'precuenta' and created_at > now() - interval '2 minutes'
         or p_tipo = 'comanda' and round_n = p_round_n)
$$;
revoke all on function public.estado_impresion(uuid, text, integer) from public;
grant execute on function public.estado_impresion(uuid, text, integer) to anon, authenticated;

-- ── Agente: autenticación por token (guardado con hash) ────────────────────
create or replace function public._agente_ok(p_token text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare v_hash text;
begin
  if p_token is null or length(p_token) < 24 or length(p_token) > 200 then return false; end if;
  select token_hash into v_hash from public.agente_impresion where id = 1;
  return v_hash is not null and v_hash = crypt(p_token, v_hash);
end
$$;
revoke all on function public._agente_ok(text) from public, anon, authenticated;

-- El agente pide trabajos. Devuelve hasta p_max trabajos con TODO lo
-- necesario para armar el ticket (pedido real, impresora, negocio).
create or replace function public.agente_tomar_trabajos(p_token text, p_max integer default 5, p_version text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_out jsonb;
begin
  if not public._agente_ok(p_token) then raise exception 'TOKEN_INVALIDO'; end if;

  update public.agente_impresion
     set ultimo_ping = now(), version = left(p_version, 40), updated_at = now()
   where id = 1;

  with tomados as (
    select t.id
      from public.trabajos_impresion t
     where t.created_at > now() - interval '30 minutes'   -- lo muy viejo ya no se imprime
       and (
             t.estado = 'pendiente'
          or (t.estado = 'imprimiendo' and t.tomado_at < now() - interval '60 seconds')
          or (t.estado = 'error' and t.intentos < 5 and t.tomado_at < now() - interval '10 seconds')
           )
     order by t.created_at
     limit greatest(1, least(coalesce(p_max, 5), 20))
     for update skip locked
  ), upd as (
    update public.trabajos_impresion t
       set estado = 'imprimiendo', intentos = t.intentos + 1, tomado_at = now()
      from tomados
     where t.id = tomados.id
    returning t.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id',        u.id,
           'tipo',      u.tipo,
           'round_n',   u.round_n,
           'impresora', (select to_jsonb(imp) - 'created_at' - 'updated_at'
                           from public.impresoras_red imp where imp.id = u.impresora_id),
           'pedido',    (select jsonb_build_object(
                            'id', o.id, 'status', o.status, 'table_number', o.table_number, 'zone', o.zone,
                            'waiter_name', o.waiter_name, 'items', o.items, 'rounds', o.rounds,
                            'total', o.total, 'notes', o.notes, 'created_at', o.created_at,
                            'packaging_count', o.packaging_count, 'packaging_unit', o.packaging_unit,
                            'packaging_total', o.packaging_total)
                           from public.orders o where o.id = u.order_id),
           -- Comanda: SOLO los platos de esa ronda que van a ESTA impresora
           'items',     case when u.tipo = 'comanda' then (
                          select coalesce(jsonb_agg(e), '[]'::jsonb)
                            from public.orders o,
                                 jsonb_array_elements(coalesce(
                                   (select x->'items' from jsonb_array_elements(
                                      case when jsonb_typeof(o.rounds) = 'array' then o.rounds else '[]'::jsonb end) x
                                     where (x->>'n') ~ '^[0-9]+$' and (x->>'n')::int = u.round_n limit 1),
                                   case when u.round_n = 1 then o.items else '[]'::jsonb end)) e
                           where o.id = u.order_id
                             and jsonb_typeof(e) = 'object'
                             and public._impresora_de_item(e) = u.impresora_id)
                        else null end,
           'impresoras_activas', (select count(*) from public.impresoras_red where activa),
           'mesas_unidas', (select coalesce(jsonb_agg(m.numero_mesa order by m.numero_mesa), '[]'::jsonb)
                              from public.mesas m, public.orders o2
                             where o2.id = u.order_id and m.unida_a = o2.table_number),
           'negocio',   (select jsonb_build_object('nombre', n.nombre, 'direccion', n.direccion,
                                                   'tipo_documento', n.tipo_documento, 'documento', n.documento)
                           from public.negocio_config n where n.id = 1)
         ) order by u.created_at), '[]'::jsonb)
    into v_out
    from upd u;

  return v_out;
end
$$;
revoke all on function public.agente_tomar_trabajos(text, integer, text) from public;
grant execute on function public.agente_tomar_trabajos(text, integer, text) to anon, authenticated;

create or replace function public.agente_resultado(p_token text, p_trabajo uuid, p_ok boolean, p_error text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public._agente_ok(p_token) then raise exception 'TOKEN_INVALIDO'; end if;
  update public.trabajos_impresion
     set estado     = case when p_ok then 'impreso' else 'error' end,
         error      = case when p_ok then null else left(p_error, 300) end,
         impreso_at = case when p_ok then now() else impreso_at end
   where id = p_trabajo and estado = 'imprimiendo';
end
$$;
revoke all on function public.agente_resultado(text, uuid, boolean, text) from public;
grant execute on function public.agente_resultado(text, uuid, boolean, text) to anon, authenticated;

-- ── Admin: token del agente, estado y reintentos ───────────────────────────
create or replace function public.set_agente_token(p_token text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then raise exception 'NOT_ALLOWED'; end if;
  if p_token is null or length(p_token) < 24 or length(p_token) > 200 then raise exception 'TOKEN_INVALIDO'; end if;
  update public.agente_impresion
     set token_hash = crypt(p_token, gen_salt('bf')), ultimo_ping = null, updated_at = now()
   where id = 1;
end
$$;
revoke all on function public.set_agente_token(text) from public, anon;
grant execute on function public.set_agente_token(text) to authenticated;

create or replace function public.get_agente_estado()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then raise exception 'NOT_ALLOWED'; end if;
  return (select jsonb_build_object(
            'configurado', token_hash is not null,
            'ultimo_ping', ultimo_ping,
            'en_linea',    ultimo_ping is not null and ultimo_ping > now() - interval '90 seconds',
            'version',     version)
          from public.agente_impresion where id = 1);
end
$$;
revoke all on function public.get_agente_estado() from public, anon;
grant execute on function public.get_agente_estado() to authenticated;

create or replace function public.reintentar_trabajo_impresion(p_trabajo uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then raise exception 'NOT_ALLOWED'; end if;
  update public.trabajos_impresion
     set estado = 'pendiente', intentos = 0, error = null, created_at = now()
   where id = p_trabajo and estado = 'error';
end
$$;
revoke all on function public.reintentar_trabajo_impresion(uuid) from public, anon;
grant execute on function public.reintentar_trabajo_impresion(uuid) to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.trabajos_impresion;
exception when duplicate_object then null; end $$;

-- ══════════════════════════════════════════════════════════════════
-- C) UNIR MESAS
-- ══════════════════════════════════════════════════════════════════
-- mesas.unida_a = número de la mesa PRINCIPAL. El pedido y la cuenta
-- viven solo en la principal; las unidas se ven ocupadas ("Unida a 5").
-- Al liberar la principal (cobro, anulación, cierre de caja, etc.) las
-- unidas se liberan solas (trigger), por cualquier camino.
alter table public.mesas add column if not exists unida_a integer;
create index if not exists mesas_unida_a_idx on public.mesas (unida_a) where unida_a is not null;

-- Una mesa que queda libre deja de estar unida.
create or replace function public._trg_mesas_libre_desune()
returns trigger
language plpgsql
as $$
begin
  if new.estado = 'libre' then new.unida_a := null; end if;
  return new;
end
$$;
drop trigger if exists trg_mesas_libre_desune on public.mesas;
create trigger trg_mesas_libre_desune
  before update on public.mesas
  for each row execute function public._trg_mesas_libre_desune();

-- Al liberarse la principal, se liberan sus mesas unidas.
create or replace function public._trg_mesas_libera_unidas()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.estado = 'libre' and coalesce(old.estado, '') <> 'libre' then
    update public.mesas
       set estado = 'libre', mesero_nombre = null, mesero_color = null,
           unida_a = null, ultima_actualizacion = now()
     where unida_a = new.numero_mesa;
  end if;
  return null;
end
$$;
revoke all on function public._trg_mesas_libera_unidas() from public, anon, authenticated;
drop trigger if exists trg_mesas_libera_unidas on public.mesas;
create trigger trg_mesas_libera_unidas
  after update on public.mesas
  for each row execute function public._trg_mesas_libera_unidas();

-- Une mesas libres a una principal. Todo o nada, con las filas bloqueadas
-- en orden (dos meseros no pueden tomar la misma mesa al mismo tiempo).
create or replace function public.unir_mesas(p_principal integer, p_otras integer[], p_mesero text, p_color text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p   record;
  v_cnt integer;
  v_otras integer[];
begin
  p_mesero := nullif(trim(coalesce(p_mesero, '')), '');
  if p_mesero is null or length(p_mesero) > 60 then raise exception 'MESERO_REQUERIDO'; end if;
  if p_color is not null and p_color !~ '^#[0-9A-Fa-f]{6}$' then p_color := null; end if;
  select array_agg(distinct x order by x) into v_otras from unnest(p_otras) x where x is not null;
  if v_otras is null or cardinality(v_otras) = 0 or cardinality(v_otras) > 6 then raise exception 'MESAS_INVALIDAS'; end if;
  if p_principal = any(v_otras) then raise exception 'MESAS_INVALIDAS'; end if;

  -- Bloqueo ordenado de todas las mesas involucradas
  perform 1 from public.mesas
   where numero_mesa = any(array_append(v_otras, p_principal))
   order by numero_mesa
   for update;

  select * into v_p from public.mesas where numero_mesa = p_principal;
  if not found then raise exception 'MESA_NO_EXISTE'; end if;
  if v_p.unida_a is not null then raise exception 'PRINCIPAL_ES_UNIDA'; end if;
  if v_p.estado <> 'libre' and coalesce(v_p.mesero_nombre, '') <> p_mesero then
    raise exception 'MESA_DE_OTRO';
  end if;

  select count(*) into v_cnt from public.mesas
   where numero_mesa = any(v_otras) and estado = 'libre' and unida_a is null;
  if v_cnt <> cardinality(v_otras) then raise exception 'MESAS_NO_LIBRES'; end if;
  if exists (select 1 from public.mesas where unida_a = any(v_otras)) then raise exception 'MESAS_NO_LIBRES'; end if;

  update public.mesas
     set estado = 'ocupada', mesero_nombre = p_mesero,
         mesero_color = coalesce(p_color, mesero_color), ultima_actualizacion = now()
   where numero_mesa = p_principal;

  update public.mesas
     set estado = 'ocupada', mesero_nombre = p_mesero, mesero_color = p_color,
         unida_a = p_principal, ultima_actualizacion = now()
   where numero_mesa = any(v_otras);

  return jsonb_build_object('ok', true, 'principal', p_principal, 'unidas', to_jsonb(v_otras));
end
$$;
revoke all on function public.unir_mesas(integer, integer[], text, text) from public;
grant execute on function public.unir_mesas(integer, integer[], text, text) to anon, authenticated;

-- Separa UNA mesa unida (la deja libre). Solo el mesero a cargo o el admin.
create or replace function public.separar_mesa(p_mesa integer, p_mesero text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v record;
begin
  select * into v from public.mesas where numero_mesa = p_mesa for update;
  if not found then raise exception 'MESA_NO_EXISTE'; end if;
  if v.unida_a is null then raise exception 'NO_ESTA_UNIDA'; end if;
  if coalesce(public.get_user_role(), '') <> 'admin'
     and coalesce(v.mesero_nombre, '') <> coalesce(trim(p_mesero), '') then
    raise exception 'MESA_DE_OTRO';
  end if;
  update public.mesas
     set estado = 'libre', mesero_nombre = null, mesero_color = null,
         unida_a = null, ultima_actualizacion = now()
   where numero_mesa = p_mesa;
end
$$;
revoke all on function public.separar_mesa(integer, text) from public;
grant execute on function public.separar_mesa(integer, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-cierres-turno.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: HISTORIAL DE CIERRES DE CAJA POR TURNO
--   1) Tabla public.cierres_caja — un registro por cada cierre de turno
--      (arqueo guardado: fondo, ventas por método, egresos, efectivo
--      esperado / contado y diferencia, y los pedidos que cubrió).
--   2) RPC public.cerrar_turno_caja(...) — cierre ATÓMICO calculado en el
--      servidor. NO cierra si hay pedidos sin cobrar.
--   3) RPC public.reporte_caja_dia(desde, hasta) — lectura para el
--      "Reporte del día" (solo admin).
-- ══════════════════════════════════════════════════════════════════
-- Si esta migración NO se ejecuta, el sistema funciona igual que antes:
-- el panel de Caja detecta que falta cerrar_turno_caja y usa el cierre de
-- siempre (ejecutar_cierre_caja_total), solo que sin guardar historial.
-- Seguro de ejecutar más de una vez. No modifica datos existentes.
--
-- Requiere: supabase-schema.sql y migracion-egresos-stock.sql
-- (public.get_user_role). Recomendado antes: migracion-caja-global-egresos.sql
-- (egresos.archived), migracion-pago-mixto.sql, migracion-mejoras-local.sql
-- y migracion-seguridad-auditoria.sql. Cada parte opcional se salta sola si
-- su tabla o columna no existe.
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
--
-- ── Reglas (iguales en el servidor y en el panel) ──────────────────────
--   · Pedido ABIERTO  = status que NO empieza con 'Pagado' y que no es
--     'paid', 'archivado' ni anulado/cancelado. Incluye 'pending',
--     'preparing', 'in_progress', 'ready' y 'served' (servido sin cobrar),
--     de mesa y externos, de cualquier fecha.
--   · Pedido COBRADO del turno = no archivado y status 'Pagado…' o 'paid'
--     (el mismo criterio que usa el panel de Caja; todas las rutas de cobro
--     escriben además paid_at). Incluye cobros de días anteriores que nunca
--     se cerraron, para que no se archiven sin quedar en ningún arqueo.
--   · Egresos del arqueo = egresos NO archivados con fecha desde las 00:00
--     de hoy (hora de Lima) y pagados en efectivo (sin método = efectivo;
--     yape/plin/tarjeta no sacan efectivo del cajón).
--
-- ── Concurrencia ──────────────────────────────────────────────────────
--   · pg_advisory_xact_lock(hashtext('pos_cierre_caja')): dos cierres
--     simultáneos se ejecutan uno detrás del otro; el segundo ve el primero
--     ya guardado y se rechaza con CIERRE_DUPLICADO (10 segundos).
--   · No existe en este proyecto un candado por mesa ('pos_mesa_abierta'):
--     la app del mesero inserta el pedido con un INSERT directo. No hace
--     falta, porque el cierre NUNCA archiva "todo": archiva solo los
--     pedidos cobrados que contó (order_ids) y los anulados, y libera solo
--     las mesas sin pedido abierto. Si un mesero envía un pedido justo
--     durante el cierre, ese pedido queda abierto y su mesa ocupada (pasa al
--     turno siguiente) en lugar de perderse. Las mesas tocadas en los
--     últimos 60 s tampoco se liberan (el mesero marca la mesa ocupada en
--     paralelo con el INSERT del pedido).
-- ══════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ══════════════════════════════════════════════════════════════════
-- 1) TABLA cierres_caja
-- ══════════════════════════════════════════════════════════════════
create table if not exists public.cierres_caja (
  id                 uuid primary key default gen_random_uuid(),
  opened_at          timestamptz,
  closed_at          timestamptz not null default now(),
  opened_by          text,
  closed_by          text,
  closed_by_uid      uuid,
  fondo_inicial      numeric(10,2) not null default 0,
  pedidos_count      integer       not null default 0,
  total_ventas       numeric(10,2) not null default 0,
  por_metodo         jsonb         not null default '{}'::jsonb,
  efectivo_ventas    numeric(10,2) not null default 0,
  digital_ventas     numeric(10,2) not null default 0,
  total_egresos      numeric(10,2) not null default 0,
  efectivo_esperado  numeric(10,2) not null default 0,
  efectivo_contado   numeric(10,2),
  diferencia         numeric(10,2),
  envases_count      integer       not null default 0,
  envases_total      numeric(10,2) not null default 0,
  anulados_count     integer       not null default 0,
  anulados_total     numeric(10,2) not null default 0,
  order_ids          uuid[]        not null default '{}'
);

-- Columnas agregadas después de la primera versión (idempotente)
alter table public.cierres_caja add column if not exists anulados_count integer       not null default 0;
alter table public.cierres_caja add column if not exists anulados_total numeric(10,2) not null default 0;

do $$ begin
  alter table public.cierres_caja add constraint cierres_caja_fondo_check check (fondo_inicial >= 0);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.cierres_caja add constraint cierres_caja_contado_check check (efectivo_contado is null or efectivo_contado >= 0);
exception when duplicate_object then null; end $$;

create index if not exists cierres_caja_closed_at_idx on public.cierres_caja (closed_at desc);
create index if not exists cierres_caja_order_ids_idx on public.cierres_caja using gin (order_ids);
-- Reporte del día: búsqueda de cobros por fecha de pago
create index if not exists orders_paid_at_idx on public.orders (paid_at) where paid_at is not null;

alter table public.cierres_caja enable row level security;

-- Lectura: solo admin. Escritura: NADIE directo (solo cerrar_turno_caja).
do $$ begin
  create policy "cierres_caja_select_admin" on public.cierres_caja
    for select using (public.get_user_role() = 'admin');
exception when duplicate_object then null; end $$;

revoke all on table public.cierres_caja from public;
do $$ begin
  revoke all on table public.cierres_caja from anon;
exception when undefined_object then null; end $$;
do $$ begin
  revoke all on table public.cierres_caja from authenticated;
  grant select on table public.cierres_caja to authenticated;
exception when undefined_object then null; end $$;

-- ══════════════════════════════════════════════════════════════════
-- Helpers (internos: solo los usan las funciones de abajo)
-- ══════════════════════════════════════════════════════════════════
create or replace function public._cierre_es_anulado(p_status text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select lower(coalesce(p_status, '')) in ('anulado','anulada','cancelado','cancelada','cancelled','canceled')
$$;

create or replace function public._cierre_pedido_abierto(p_status text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_status, '') not like 'Pagado%'
     and coalesce(p_status, '') not in ('paid', 'archivado')
     and not public._cierre_es_anulado(p_status)
$$;

-- Número seguro desde jsonb (texto no numérico → 0)
create or replace function public._cierre_num(p jsonb)
returns numeric
language sql
immutable
set search_path = public
as $$
  select case
    when p is null then 0
    when jsonb_typeof(p) = 'number' then (p #>> '{}')::numeric
    when jsonb_typeof(p) = 'string' and (p #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$' then (p #>> '{}')::numeric
    else 0
  end
$$;

revoke all on function public._cierre_es_anulado(text)     from public;
revoke all on function public._cierre_pedido_abierto(text) from public;
revoke all on function public._cierre_num(jsonb)           from public;
do $$ begin
  revoke all on function public._cierre_es_anulado(text)     from anon, authenticated;
  revoke all on function public._cierre_pedido_abierto(text) from anon, authenticated;
  revoke all on function public._cierre_num(jsonb)           from anon, authenticated;
exception when undefined_object then null; end $$;

-- ══════════════════════════════════════════════════════════════════
-- 2) RPC cerrar_turno_caja — cierre atómico del turno
-- ══════════════════════════════════════════════════════════════════
-- Errores (raise exception, el panel los traduce):
--   NOT_ALLOWED                 · sin sesión (anon) o sin usuario
--   FONDO_INVALIDO / EFECTIVO_INVALIDO · montos fuera de 0 – 1 000 000
--   CIERRE_DUPLICADO            · ya se cerró un turno hace < 10 s
--   TURNO_CON_PEDIDOS_ABIERTOS  · hay pedidos sin cobrar. DETAIL = jsonb
--                                 [{id, mesa, zona, mesero, total, status,
--                                 created_at}, …] (máx. 50) y HINT = cantidad.
--                                 En este caso NO se toca nada.
create or replace function public.cerrar_turno_caja(
  p_fondo            numeric,
  p_efectivo_contado numeric,
  p_opened_at        timestamptz default null,
  p_opened_by        text        default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid        uuid := auth.uid();
  v_hoy        timestamptz := date_trunc('day', now() at time zone 'America/Lima') at time zone 'America/Lima';
  v_abiertos   jsonb;
  v_n_abiertos integer;
  v_ids        uuid[];
  v_total      numeric := 0;
  v_por        jsonb   := '{}'::jsonb;
  v_efec       numeric := 0;
  v_dig        numeric := 0;
  v_env_c      integer := 0;
  v_env_t      numeric := 0;
  v_an_c       integer := 0;
  v_an_t       numeric := 0;
  v_egr        numeric := 0;
  v_egresos    jsonb   := '[]'::jsonb;
  v_pedidos    jsonb   := '[]'::jsonb;
  v_esperado   numeric;
  v_closed_by  text;
  v_opened_at  timestamptz;
  v_opened_by  text;
  v_row        public.cierres_caja;
begin
  -- a) Solo usuarios con sesión (nunca la clave pública anon)
  if coalesce(auth.role(), '') <> 'authenticated' or v_uid is null then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_fondo is null or p_fondo < 0 or p_fondo > 1000000 then
    raise exception 'FONDO_INVALIDO';
  end if;
  if p_efectivo_contado is null or p_efectivo_contado < 0 or p_efectivo_contado > 1000000 then
    raise exception 'EFECTIVO_INVALIDO';
  end if;
  p_fondo            := round(p_fondo, 2);
  p_efectivo_contado := round(p_efectivo_contado, 2);

  -- Datos informativos del turno (vienen del navegador): se acotan
  if p_opened_at is not null
     and p_opened_at between now() - interval '7 days' and now() + interval '5 minutes' then
    v_opened_at := p_opened_at;
  end if;
  v_opened_by := nullif(left(regexp_replace(trim(coalesce(p_opened_by, '')), '[[:cntrl:]]', '', 'g'), 80), '');

  -- b) Candado global: un cierre a la vez
  perform pg_advisory_xact_lock(hashtext('pos_cierre_caja'));

  if exists (select 1 from public.cierres_caja where closed_at > now() - interval '10 seconds') then
    raise exception 'CIERRE_DUPLICADO';
  end if;

  -- c) Pedidos sin cobrar → no se cierra (de cualquier fecha / zona)
  select count(*),
         coalesce(jsonb_agg(x.j order by x.created_at) filter (where x.rn <= 50), '[]'::jsonb)
    into v_n_abiertos, v_abiertos
    from (
      select o.created_at,
             row_number() over (order by o.created_at) as rn,
             jsonb_build_object(
               'id', o.id, 'mesa', o.table_number, 'zona', o.zone, 'mesero', o.waiter_name,
               'total', o.total, 'status', o.status, 'created_at', o.created_at) as j
        from public.orders o
       where public._cierre_pedido_abierto(o.status)
    ) x;

  if v_n_abiertos > 0 then
    raise exception 'TURNO_CON_PEDIDOS_ABIERTOS'
      using detail = v_abiertos::text, hint = v_n_abiertos::text;
  end if;

  -- d) Pedidos cobrados del turno (bloqueados hasta el final del cierre)
  perform 1 from public.orders o
   where o.status <> 'archivado' and (o.status like 'Pagado%' or o.status = 'paid')
   for update;

  select coalesce(array_agg(o.id order by o.paid_at nulls last, o.created_at), '{}'::uuid[])
    into v_ids
    from public.orders o
   where o.status <> 'archivado' and (o.status like 'Pagado%' or o.status = 'paid');

  -- Montos SIEMPRE calculados aquí (to_jsonb: funciona aunque falten las
  -- columnas opcionales de pago mixto o envases).
  -- (CASE y no AND: SQL no garantiza el orden de evaluación de un AND, y
  --  jsonb_array_length falla con un payment_breakdown nulo / no-arreglo.)
  with p as (
    select to_jsonb(o) as j,
           case when jsonb_typeof(to_jsonb(o)->'payment_breakdown') = 'array'
                then to_jsonb(o)->'payment_breakdown' else '[]'::jsonb end as bd
      from public.orders o where o.id = any(v_ids)
  ), legs as (
    select coalesce(nullif(l->>'metodo', ''), 'efectivo') as metodo,
           round(public._cierre_num(l->'monto'), 2)        as monto
      from p cross join lateral jsonb_array_elements(p.bd) l
    union all
    select coalesce(nullif(p.j->>'payment_method', ''), 'efectivo'),
           public._cierre_num(p.j->'total')
      from p
     where jsonb_array_length(p.bd) = 0
  )
  select coalesce(jsonb_object_agg(s.metodo, s.monto), '{}'::jsonb)
    into v_por
    from (select metodo, sum(monto) as monto from legs group by metodo) s;

  select coalesce(sum(public._cierre_num(p.j->'total')), 0),
         coalesce(sum(floor(greatest(public._cierre_num(p.j->'packaging_count'), 0))), 0)::integer,
         coalesce(sum(public._cierre_num(p.j->'packaging_total')), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', p.j->'id', 'table_number', p.j->'table_number', 'zone', p.j->'zone',
           'waiter_name', p.j->'waiter_name', 'items', p.j->'items', 'total', p.j->'total',
           'payment_method', p.j->'payment_method', 'payment_breakdown', p.j->'payment_breakdown',
           'packaging_count', p.j->'packaging_count', 'packaging_total', p.j->'packaging_total',
           'paid_at', p.j->'paid_at', 'created_at', p.j->'created_at', 'status', p.j->'status')
           order by p.j->>'paid_at' nulls last), '[]'::jsonb)
    into v_total, v_env_c, v_env_t, v_pedidos
    from (select to_jsonb(o) as j from public.orders o where o.id = any(v_ids)) p;

  v_efec := coalesce(public._cierre_num(v_por->'efectivo'), 0);
  v_dig  := greatest(0, v_total - v_efec);

  -- Anulados que se archivan en este cierre (informativo)
  select count(*), coalesce(sum(o.total), 0)
    into v_an_c, v_an_t
    from public.orders o
   where o.status <> 'archivado' and public._cierre_es_anulado(o.status);

  -- Egresos del turno: mismo criterio que el panel de Caja
  begin
    select coalesce(sum(e.monto) filter (where coalesce(e.metodo_pago, '') not in ('yape','plin','tarjeta')), 0),
           coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'concepto', e.concepto, 'categoria', e.categoria,
             'metodo_pago', e.metodo_pago, 'monto', e.monto, 'fecha', e.fecha) order by e.fecha), '[]'::jsonb)
      into v_egr, v_egresos
      from public.egresos e
     where e.archived = false
       and e.fecha >= v_hoy;
  exception
    when undefined_column then
      -- Sin egresos.archived (migracion-caja-global-egresos.sql no ejecutada)
      -- el panel considera activos TODOS los egresos: mismo criterio aquí.
      select coalesce(sum(e.monto) filter (where coalesce(e.metodo_pago, '') not in ('yape','plin','tarjeta')), 0),
             coalesce(jsonb_agg(jsonb_build_object(
               'id', e.id, 'concepto', e.concepto, 'categoria', e.categoria,
               'metodo_pago', e.metodo_pago, 'monto', e.monto, 'fecha', e.fecha) order by e.fecha), '[]'::jsonb)
        into v_egr, v_egresos
        from public.egresos e
       where e.fecha >= v_hoy;
    when undefined_table then
      v_egr := 0; v_egresos := '[]'::jsonb;
  end;

  v_esperado := p_fondo + v_efec - v_egr;

  -- e) Quién cierra (perfil de users, si no el email de la sesión)
  begin
    select coalesce(nullif(trim(u.name), ''), u.email) into v_closed_by
      from public.users u where u.id = v_uid;
  exception when undefined_table or undefined_column then v_closed_by := null;
  end;
  v_closed_by := left(coalesce(v_closed_by, auth.jwt()->>'email', 'Usuario'), 80);

  insert into public.cierres_caja (
    opened_at, closed_at, opened_by, closed_by, closed_by_uid, fondo_inicial,
    pedidos_count, total_ventas, por_metodo, efectivo_ventas, digital_ventas,
    total_egresos, efectivo_esperado, efectivo_contado, diferencia,
    envases_count, envases_total, anulados_count, anulados_total, order_ids)
  values (
    v_opened_at, now(), v_opened_by, v_closed_by, v_uid, p_fondo,
    cardinality(v_ids), round(v_total, 2), v_por, round(v_efec, 2), round(v_dig, 2),
    round(v_egr, 2), round(v_esperado, 2), p_efectivo_contado, round(p_efectivo_contado - v_esperado, 2),
    v_env_c, round(v_env_t, 2), v_an_c, round(v_an_t, 2), v_ids)
  returning * into v_row;

  -- f) Limpieza (la misma de ejecutar_cierre_caja_total, pero sin tocar
  --    nunca un pedido abierto ni su mesa)

  -- f.1) Mesas del panel admin (tabla legacy `tables`)
  begin
    update public.tables t
       set current_order_id = null, status = 'available', waiter_id = null,
           waiter_name = null, opened_at = null, updated_at = now()
     where (t.current_order_id is not null or t.status <> 'available')
       and not exists (select 1 from public.orders o
                        where o.id = t.current_order_id
                          and public._cierre_pedido_abierto(o.status));
  exception when undefined_table or undefined_column then null;
  end;

  -- f.2) Archivar SOLO lo contado en este cierre + los anulados
  update public.orders
     set status = 'archivado', updated_at = now()
   where status <> 'archivado'
     and (id = any(v_ids) or public._cierre_es_anulado(status));

  -- f.3) Liberar mesas (app mesero) que no tienen pedido abierto. Las unidas
  --      se liberan junto con su principal (trigger de migracion-mejoras-local).
  begin
    update public.mesas m
       set estado = 'libre', mesero_nombre = null, mesero_color = null, ultima_actualizacion = now()
     where m.estado <> 'libre'
       and (m.ultima_actualizacion is null or m.ultima_actualizacion < now() - interval '60 seconds')
       and not exists (select 1 from public.orders o
                        where public._cierre_pedido_abierto(o.status)
                          and o.table_number in (m.numero_mesa, m.unida_a));
  exception when undefined_column then
    -- Sin la columna unida_a (migracion-mejoras-local.sql no ejecutada)
    begin
      update public.mesas m
         set estado = 'libre', mesero_nombre = null, mesero_color = null, ultima_actualizacion = now()
       where m.estado <> 'libre'
         and (m.ultima_actualizacion is null or m.ultima_actualizacion < now() - interval '60 seconds')
         and not exists (select 1 from public.orders o
                          where public._cierre_pedido_abierto(o.status)
                            and o.table_number = m.numero_mesa);
    exception when undefined_table or undefined_column then null;
    end;
  when undefined_table then null;
  end;

  -- f.4) Ventas del turno de los meseros (idéntico a ejecutar_cierre_caja_total)
  begin
    delete from public.ventas_meseros
     where fecha_hora >= date_trunc('day', now() at time zone 'America/Lima');
  exception when undefined_table or undefined_column then null;
  end;

  -- f.5) Egresos del turno → archivados (igual que el panel; quedan en el historial)
  begin
    update public.egresos set archived = true where archived = false;
  exception when undefined_table or undefined_column then null;
  end;

  -- g) Resumen guardado (fuente de verdad para el modal y el PDF)
  return to_jsonb(v_row) || jsonb_build_object('pedidos', v_pedidos, 'egresos', v_egresos);
end
$$;

revoke all on function public.cerrar_turno_caja(numeric, numeric, timestamptz, text) from public;
do $$ begin
  revoke all on function public.cerrar_turno_caja(numeric, numeric, timestamptz, text) from anon;
  grant execute on function public.cerrar_turno_caja(numeric, numeric, timestamptz, text) to authenticated;
exception when undefined_object then null; end $$;

-- ══════════════════════════════════════════════════════════════════
-- 3) RPC reporte_caja_dia — "Reporte del día" (solo admin, solo lectura)
-- ══════════════════════════════════════════════════════════════════
-- p_desde / p_hasta: rango [desde, hasta) en UTC. El panel envía el día
-- calendario de Lima (00:00 – 24:00 hora Perú). Máximo 48 h.
-- Devuelve { cierres, pedidos, egresos, anulados }:
--   · cierres  = cierres_caja con closed_at dentro del rango.
--   · pedidos  = los pedidos de esos cierres (por order_ids, con cierre_id)
--                + los cobrados en el rango (paid_at) que no pertenecen a
--                NINGÚN cierre (turno en curso o cierres anteriores a esta
--                migración), con cierre_id = null. Excluye anulados.
--   · egresos  = egresos con fecha dentro del rango (incluye archivados).
--   · anulados = { count, total } informativo.
create or replace function public.reporte_caja_dia(p_desde timestamptz, p_hasta timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cierres jsonb;
  v_ids     uuid[];
  v_pedidos jsonb;
  v_egresos jsonb := '[]'::jsonb;
  v_an_c    integer := 0;
  v_an_t    numeric := 0;
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_desde is null or p_hasta is null or p_hasta <= p_desde or p_hasta - p_desde > interval '48 hours' then
    raise exception 'RANGO_INVALIDO';
  end if;

  select coalesce(jsonb_agg(to_jsonb(c) order by c.closed_at), '[]'::jsonb)
    into v_cierres
    from public.cierres_caja c
   where c.closed_at >= p_desde and c.closed_at < p_hasta;

  select coalesce(array_agg(distinct u.id), '{}'::uuid[])
    into v_ids
    from public.cierres_caja c, unnest(c.order_ids) as u(id)
   where c.closed_at >= p_desde and c.closed_at < p_hasta;

  with ped as (
    select to_jsonb(o) as j,
           (select c.id from public.cierres_caja c
             where c.closed_at >= p_desde and c.closed_at < p_hasta
               and c.order_ids @> array[o.id]
             order by c.closed_at limit 1) as cierre_id
      from public.orders o
     where o.id = any(v_ids)
    union all
    select to_jsonb(o), null::uuid
      from public.orders o
     where o.paid_at >= p_desde and o.paid_at < p_hasta
       and not public._cierre_es_anulado(o.status)
       and not public._cierre_pedido_abierto(o.status)
       and not (o.id = any(v_ids))
       and not exists (select 1 from public.cierres_caja c2 where c2.order_ids @> array[o.id])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', j->'id', 'cierre_id', cierre_id, 'table_number', j->'table_number', 'zone', j->'zone',
           'waiter_name', j->'waiter_name', 'total', j->'total', 'status', j->'status',
           'payment_method', j->'payment_method', 'payment_breakdown', j->'payment_breakdown',
           'packaging_count', j->'packaging_count', 'packaging_total', j->'packaging_total',
           'paid_at', j->'paid_at', 'created_at', j->'created_at')
           order by j->>'paid_at' nulls last), '[]'::jsonb)
    into v_pedidos
    from ped;

  begin
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'concepto', e.concepto, 'categoria', e.categoria,
             'metodo_pago', e.metodo_pago, 'monto', e.monto, 'fecha', e.fecha,
             'archived', to_jsonb(e)->'archived') order by e.fecha), '[]'::jsonb)
      into v_egresos
      from public.egresos e
     where e.fecha >= p_desde and e.fecha < p_hasta;
  exception when undefined_table or undefined_column then v_egresos := '[]'::jsonb;
  end;

  -- Anulados aún no archivados (creados en el rango) + los ya archivados por
  -- los cierres del día.
  select count(*), coalesce(sum(o.total), 0) into v_an_c, v_an_t
    from public.orders o
   where public._cierre_es_anulado(o.status)
     and o.created_at >= p_desde and o.created_at < p_hasta;
  select v_an_c + coalesce(sum(c.anulados_count), 0)::integer,
         v_an_t + coalesce(sum(c.anulados_total), 0)
    into v_an_c, v_an_t
    from public.cierres_caja c
   where c.closed_at >= p_desde and c.closed_at < p_hasta;

  return jsonb_build_object(
    'cierres',  v_cierres,
    'pedidos',  v_pedidos,
    'egresos',  v_egresos,
    'anulados', jsonb_build_object('count', v_an_c, 'total', round(v_an_t, 2)));
end
$$;

revoke all on function public.reporte_caja_dia(timestamptz, timestamptz) from public;
do $$ begin
  revoke all on function public.reporte_caja_dia(timestamptz, timestamptz) from anon;
  grant execute on function public.reporte_caja_dia(timestamptz, timestamptz) to authenticated;
exception when undefined_object then null; end $$;

-- ejecutar_cierre_caja_total() se conserva sin cambios (compatibilidad).
-- Sus permisos quedan como los dejó migracion-seguridad-auditoria.sql.

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-produccion-traspaso-mesas.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: "Listo" por plato desde PRODUCCIÓN + traspaso de mesa a otro mozo
-- ══════════════════════════════════════════════════════════════════
-- Requiere (ya ejecutadas): migracion-rondas-atomicas.sql,
-- migracion-insumos-recetas.sql (_orden_cerrada / _orden_anulada),
-- migracion-egresos-stock.sql (get_user_role) y migracion-mesas-meseros.sql.
--
-- 1) marcar_items_listos(p_items)
--    Cocina, desde la vista PRODUCCIÓN, marca como listos platos concretos
--    de varias mesas a la vez (ej. 4 ceviches de las mesas 4 y 5). Solo se
--    agrega { ready: true, readyAt } al plato DENTRO de su ronda: no se
--    tocan `items`, el total, el stock ni los insumos. Cuando todos los
--    platos de una ronda quedan listos, la ronda pasa a 'listo' y el pedido
--    recalcula su estado (mismo resultado que el botón "Listo" de la ronda):
--    el mesero recibe el aviso de siempre por Realtime.
--
-- 2) transferir_mesa(p_order_id, p_waiter_id, p_motivo)
--    Cambio de turno: pasa una mesa abierta a otro mozo SIN anular ni
--    reenviar nada. Solo cambia el responsable del pedido (waiter_id /
--    waiter_name / waiter_color), el dueño de la mesa en el mapa y deja
--    registro en orders.waiter_transfers + audit_log. Las comandas, rondas,
--    stock e insumos quedan intactos; el cobro posterior se atribuye al
--    mozo nuevo (es quien figura en el pedido al momento de cobrar).
--    Solo admin o cajero (sesión real de Supabase Auth).
--
-- Concurrencia: ambas funciones bloquean los pedidos (SELECT … FOR UPDATE,
-- siempre en orden de id → sin deadlocks). Si el mesero agrega una ronda o
-- caja cobra en el mismo instante, la otra operación espera milisegundos y
-- trabaja sobre lo ya guardado; un pedido cobrado ya no se transfiere.
--
-- Seguro de ejecutar más de una vez. Si NO se ejecuta, todo sigue como hoy
-- (la app detecta que las funciones no existen y oculta los botones nuevos
-- o avisa que falta la migración).
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════


-- ── 1. Cocina: marcar platos listos (vista PRODUCCIÓN) ─────────────────────
-- p_items = [{ "o": "<order uuid>", "r": <n de ronda>, "i": <índice del plato
--              en la ronda, desde 0>, "k": "<id>|<name>" del plato }]
-- "k" verifica que en esa posición siga estando el MISMO plato; si no
-- coincide, ese elemento se ignora (nunca se marca otro plato por error).
-- Devuelve { marcados, pedidos: [{ id, rounds, status, marcados }] }.
--
-- SECURITY INVOKER: mismos permisos (RLS) que hoy usa cocina para
-- set_order_round_status. No abre ningún acceso nuevo.
create or replace function public.marcar_items_listos(p_items jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_ids     uuid[];
  v_id      uuid;
  v_status  text;
  v_rounds  jsonb;
  v_new     jsonb;
  v_agg     text;
  v_before  int;
  v_after   int;
  v_total   int := 0;
  v_out     jsonb := '[]'::jsonb;
  v_now     jsonb := to_jsonb(to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 300 then
    raise exception 'ITEMS_INVALID';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) t
     where jsonb_typeof(t) <> 'object'
        or coalesce(t->>'o', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or coalesce(t->>'r', '') !~ '^[0-9]{1,4}$'
        or coalesce(t->>'i', '') !~ '^[0-9]{1,4}$'
        or jsonb_typeof(t->'k') is distinct from 'string'
        or length(t->>'k') > 400
  ) then
    raise exception 'ITEMS_INVALID';
  end if;

  select array_agg(distinct (t->>'o')::uuid order by (t->>'o')::uuid)
    into v_ids
    from jsonb_array_elements(p_items) t;

  -- Bloquea TODOS los pedidos involucrados, en orden de id (sin deadlocks)
  perform 1 from public.orders where id = any(v_ids) order by id for update;

  foreach v_id in array v_ids loop
    select status, rounds into v_status, v_rounds from public.orders where id = v_id;
    if not found then continue; end if;
    if public._orden_cerrada(v_status) or public._orden_anulada(v_status) then continue; end if;
    if v_rounds is null or jsonb_typeof(v_rounds) <> 'array' then continue; end if;

    -- a) Marca los platos pedidos (solo si siguen siendo el mismo plato)
    with tg as (
      select (t->>'r')::int as r, (t->>'i')::int as i, t->>'k' as k
        from jsonb_array_elements(p_items) t
       where (t->>'o')::uuid = v_id
    )
    -- (CASE anidados: garantizan que el cast a int solo se evalúe si es número)
    select jsonb_agg(
             case
               when coalesce(rd->>'n', '') !~ '^[0-9]{1,6}$' or jsonb_typeof(rd->'items') is distinct from 'array'
                 then rd
               else case
               when exists (select 1 from tg where tg.r = (rd->>'n')::int)
               then rd || jsonb_build_object('items', (
                 select coalesce(jsonb_agg(
                          case
                            when jsonb_typeof(e) = 'object'
                             and (e->'ready') is distinct from 'true'::jsonb
                             and exists (
                               select 1 from tg
                                where tg.r = (rd->>'n')::int
                                  and tg.i = (ix - 1)::int
                                  and tg.k = coalesce(e->>'id', '') || '|' || coalesce(e->>'name', ''))
                            then e || jsonb_build_object('ready', true, 'readyAt', v_now)
                            else e
                          end order by ix), '[]'::jsonb)
                   from jsonb_array_elements(rd->'items') with ordinality as it(e, ix)))
               else rd
               end
             end order by ord)
      into v_new
      from jsonb_array_elements(v_rounds) with ordinality as x(rd, ord);

    select count(*) into v_before
      from jsonb_array_elements(v_rounds) rd
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(rd->'items') = 'array' then rd->'items' else '[]'::jsonb end) e
     where e->'ready' = 'true'::jsonb;
    select count(*) into v_after
      from jsonb_array_elements(v_new) rd
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(rd->'items') = 'array' then rd->'items' else '[]'::jsonb end) e
     where e->'ready' = 'true'::jsonb;

    if v_after = v_before then continue; end if;   -- nada nuevo: no se escribe

    -- b) Estado de cada ronda según sus platos:
    --    todos listos → 'listo' · alguno listo y estaba 'pendiente' → 'en_cocina'
    select jsonb_agg(
             case
               when rd->>'status' = 'listo' or jsonb_typeof(rd->'items') is distinct from 'array'
                 then rd
               when jsonb_array_length(rd->'items') = 0
                 then rd
               when not exists (
                 select 1 from jsonb_array_elements(rd->'items') e
                  where (e->'ready') is distinct from 'true'::jsonb)
                 then rd || jsonb_build_object(
                   'status', 'listo',
                   'startedAt', coalesce(nullif(rd->'startedAt', 'null'::jsonb), v_now),
                   'readyAt', v_now)
               when rd->>'status' = 'pendiente'
                and exists (select 1 from jsonb_array_elements(rd->'items') e where e->'ready' = 'true'::jsonb)
                 then rd || jsonb_build_object(
                   'status', 'en_cocina',
                   'startedAt', coalesce(nullif(rd->'startedAt', 'null'::jsonb), v_now))
               else rd
             end order by ord)
      into v_new
      from jsonb_array_elements(v_new) with ordinality as x(rd, ord);

    v_agg := public.orders_rounds_status(v_new);

    update public.orders set
      rounds     = v_new,
      status     = v_agg,
      updated_at = now()
    where id = v_id;

    v_total := v_total + (v_after - v_before);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'id', v_id, 'rounds', v_new, 'status', v_agg, 'marcados', v_after - v_before));
  end loop;

  return jsonb_build_object('marcados', v_total, 'pedidos', v_out);
end
$$;

revoke all on function public.marcar_items_listos(jsonb) from public;
grant execute on function public.marcar_items_listos(jsonb) to anon, authenticated;


-- ── 2. Traspaso de mesa a otro mozo (cambio de turno) ─────────────────────
-- Historial de traspasos de cada pedido (quién → quién, cuándo, por quién)
alter table public.orders add column if not exists waiter_transfers jsonb not null default '[]'::jsonb;

create or replace function public.transferir_mesa(p_order_id uuid, p_waiter_id text, p_motivo text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role    text := coalesce(public.get_user_role(), '');
  v_o       public.orders%rowtype;
  v_m       public.meseros%rowtype;
  v_actor   text;
  v_motivo  text := nullif(btrim(left(coalesce(p_motivo, ''), 150)), '');
  v_entry   jsonb;
  v_mesas   int := 0;
begin
  -- Solo personal con sesión real: admin o cajero. Mesero/cocina (anon) no.
  if v_role not in ('admin', 'cashier') then raise exception 'NOT_ALLOWED'; end if;
  if p_order_id is null or coalesce(btrim(p_waiter_id), '') = '' then raise exception 'INVALID'; end if;

  select * into v_m from public.meseros where id = p_waiter_id;
  if not found or not v_m.active then raise exception 'WAITER_NOT_FOUND'; end if;

  -- Bloquea el pedido: un cobro o una ronda simultánea espera a que termine
  select * into v_o from public.orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if public._orden_anulada(v_o.status) then raise exception 'ORDER_CANCELLED'; end if;
  if public._orden_cerrada(v_o.status) then raise exception 'ORDER_CLOSED'; end if;
  if coalesce(v_o.waiter_id, '') = v_m.id then raise exception 'SAME_WAITER'; end if;

  select coalesce(nullif(btrim(u.name), ''), u.email) into v_actor
    from public.users u where u.id = auth.uid();

  v_entry := jsonb_build_object(
    'de_id',  v_o.waiter_id,  'de', v_o.waiter_name,
    'a_id',   v_m.id,         'a',  v_m.name,
    'por_id', auth.uid(),     'por', v_actor,
    'motivo', v_motivo,
    'at',     to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

  -- Solo cambia el RESPONSABLE: items, rondas, total y estado no se tocan
  update public.orders set
    waiter_id        = v_m.id,
    waiter_name      = v_m.name,
    waiter_color     = v_m.color,
    waiter_transfers = coalesce(waiter_transfers, '[]'::jsonb) || jsonb_build_array(v_entry),
    updated_at       = now()
  where id = p_order_id;

  -- Dueño de la mesa en el mapa (y de sus mesas unidas): así el teléfono del
  -- mozo nuevo la toma y el del anterior la suelta, por Realtime.
  if coalesce(v_o.table_number, 0) > 0 and to_regclass('public.mesas') is not null then
    if exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'mesas' and column_name = 'unida_a') then
      execute 'update public.mesas
                  set mesero_nombre = $1, mesero_color = $2, ultima_actualizacion = now()
                where estado = ''ocupada'' and (numero_mesa = $3 or unida_a = $3)'
        using v_m.name, v_m.color, v_o.table_number;
    else
      update public.mesas
         set mesero_nombre = v_m.name, mesero_color = v_m.color, ultima_actualizacion = now()
       where estado = 'ocupada' and numero_mesa = v_o.table_number;
    end if;
    get diagnostics v_mesas = row_count;
  end if;

  -- Tabla de compatibilidad del panel admin
  if to_regclass('public.tables') is not null then
    update public.tables set waiter_id = v_m.id, waiter_name = v_m.name, updated_at = now()
     where current_order_id = p_order_id;
  end if;

  -- Auditoría en la MISMA transacción: si el traspaso se guarda, queda registrado
  if to_regclass('public.audit_log') is not null then
    insert into public.audit_log (actor_id, actor_name, action, entity, entity_id, detail)
    values (auth.uid(), v_actor, 'table_transfer', 'orders', p_order_id::text,
            v_entry || jsonb_build_object('mesa', v_o.table_number, 'zona', v_o.zone, 'total', v_o.total));
  end if;

  return jsonb_build_object('ok', true, 'mesero', v_m.name, 'mesas_actualizadas', v_mesas, 'traspaso', v_entry);
end
$$;

revoke all on function public.transferir_mesa(uuid, text, text) from public, anon;
grant execute on function public.transferir_mesa(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-cobro-offline.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Cobro del mesero ATÓMICO e IDEMPOTENTE (señal inestable)
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   El cobro de mesero.html hacía 3 pasos separados por la red:
--     1) marcar el pedido como pagado en `orders`
--     2) liberar la mesa en `mesas`
--     3) registrar la venta del mesero en `ventas_meseros` (sin esperar
--        respuesta ni reintentar)
--   Si la señal se caía entre un paso y otro, quedaban a medias:
--     · el pedido pagado pero SIN la venta del mesero (su reporte de turno
--       no cuadraba con Caja), o
--     · el pago SÍ llegaba a la base pero la respuesta se perdía: el mesero
--       reintentaba, el sistema creía que "ya lo cobró Caja" y la venta del
--       mesero nunca se registraba.
--
--   La función registrar_cobro_mesero() hace los 3 pasos en UNA sola
--   transacción (todo o nada) y es IDEMPOTENTE: cada cobro lleva un ID
--   (p_cobro_id) generado en el teléfono. Si el teléfono reenvía el mismo
--   cobro (porque no recibió la respuesta, o porque lo tenía guardado sin
--   señal), la base devuelve el resultado anterior y NO lo registra dos veces.
--
--   Con esto mesero.html puede guardar en el teléfono los cobros hechos sin
--   señal (efectivo, Yape, Plin, tarjeta o pago dividido) y enviarlos solos
--   cuando vuelve la conexión, sin riesgo de duplicar ventas.
--
-- Seguridad: SECURITY DEFINER (para escribir la tabla de control
-- `cobros_procesados`, que nadie más puede leer ni tocar). La función solo
-- hace lo que el mesero ya podía hacer con la clave pública (marcar pagado,
-- liberar mesa, registrar su venta) y además VALIDA todo: método de pago,
-- montos, desglose del pago dividido (suma exacta al centavo), pedido
-- existente y no anulado, y nunca cobra dos veces un pedido ya pagado.
--
-- Requiere: haber corrido antes migracion-pago-mixto.sql (desglose) y
-- migracion-mejoras-local.sql (envases) — si alguna falta, igual funciona
-- (las columnas opcionales se detectan).
--
-- Seguro de ejecutar más de una vez. Si NO se ejecuta, la app sigue
-- cobrando como antes (detecta que la función no existe).
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Columnas usadas por el cobro (no-op si ya existen) ─────────────────
alter table public.orders         add column if not exists payment_breakdown jsonb;
alter table public.orders         add column if not exists paid_at           timestamptz;
alter table public.ventas_meseros add column if not exists fecha_hora        timestamptz not null default now();
alter table public.ventas_meseros add column if not exists cobro_id          uuid;

-- Una venta por método y por cobro: aunque algo reintentara, nunca dos filas.
create unique index if not exists ventas_meseros_cobro_metodo_uq
  on public.ventas_meseros (cobro_id, metodo_pago)
  where cobro_id is not null;

-- ── 2. Tabla de control de cobros ya procesados (idempotencia) ───────────
create table if not exists public.cobros_procesados (
  cobro_id   uuid        primary key,
  order_id   uuid,
  resultado  text        not null,
  respuesta  jsonb       not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.cobros_procesados enable row level security;
-- Sin políticas: nadie la lee ni escribe por la API; solo la función.
revoke all on table public.cobros_procesados from anon, authenticated;

create index if not exists cobros_procesados_created_idx on public.cobros_procesados (created_at);

-- ── 3. Función de cobro ───────────────────────────────────────────────────
-- Devuelve:
--   { resultado:'ok',         order_id, status, total }  → cobro registrado
--   { resultado:'ya_cobrado', order_id, status }         → otro (Caja) ya lo cobró
--   (+ repetido:true si ese mismo cobro ya se había procesado antes)
-- Errores (raise): PARAMS_INVALIDOS, METODO_INVALIDO, TOTAL_INVALIDO,
--   DESGLOSE_INVALIDO, ORDER_NOT_FOUND, ORDER_CANCELLED
create or replace function public.registrar_cobro_mesero(
  p_cobro_id        uuid,
  p_order_id        uuid,
  p_waiter_id       text,
  p_waiter_name     text,
  p_mesa            integer,
  p_zona            text,
  p_metodo          text,
  p_breakdown       jsonb,
  p_items           jsonb,
  p_total           numeric,
  p_packaging_count integer     default null,
  p_packaging_unit  numeric     default null,
  p_paid_at         timestamptz default null,
  p_liberar_mesa    boolean     default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c_metodos  constant text[] := array['efectivo','tarjeta','yape','plin'];
  v_prev     public.cobros_procesados;
  v_status   text;
  v_paid_at  timestamptz;
  v_label    text;
  v_items    jsonb;
  v_snap     jsonb;
  v_total    numeric;
  v_res      jsonb;
  v_has_pk   boolean;
  v_new_st   text;
  v_new_tot  numeric;
  v_leg      jsonb;
  v_sum      bigint := 0;
  v_n        integer;
  v_nd       integer;
  v_waiter   text := nullif(left(trim(coalesce(p_waiter_id,   '')), 80), '');
  v_wname    text := nullif(left(regexp_replace(trim(coalesce(p_waiter_name, '')), '[[:cntrl:]]', '', 'g'), 80), '');
  v_zona     text := coalesce(nullif(left(regexp_replace(trim(coalesce(p_zona, '')), '[[:cntrl:]]', '', 'g'), 60), ''), 'General');
begin
  if p_cobro_id is null or p_order_id is null or v_waiter is null then
    raise exception 'PARAMS_INVALIDOS';
  end if;

  -- Un mismo cobro nunca se procesa dos veces en paralelo (dos pestañas o
  -- un reintento que se cruza con la respuesta perdida).
  perform pg_advisory_xact_lock(hashtext('cobro_mesero:' || p_cobro_id::text));

  select * into v_prev from public.cobros_procesados where cobro_id = p_cobro_id;
  if found then
    return v_prev.respuesta || jsonb_build_object('repetido', true);
  end if;

  -- ── Validaciones ───────────────────────────────────────────────────
  if p_total is null or p_total <= 0 or p_total > 1000000 then
    raise exception 'TOTAL_INVALIDO';
  end if;
  v_total := round(p_total, 2);

  if p_metodo = 'mixto' then
    if p_breakdown is null or jsonb_typeof(p_breakdown) <> 'array' then
      raise exception 'DESGLOSE_INVALIDO';
    end if;
    v_n := jsonb_array_length(p_breakdown);
    if v_n < 2 or v_n > 4 then raise exception 'DESGLOSE_INVALIDO'; end if;
    for v_leg in select * from jsonb_array_elements(p_breakdown) loop
      -- (IFs separados y no un OR: SQL no garantiza el orden de evaluación)
      if jsonb_typeof(v_leg) <> 'object' then raise exception 'DESGLOSE_INVALIDO'; end if;
      if not coalesce((v_leg->>'metodo') = any(c_metodos), false) then raise exception 'DESGLOSE_INVALIDO'; end if;
      if coalesce(v_leg->>'monto', '') !~ '^[0-9]+(\.[0-9]+)?$' then raise exception 'DESGLOSE_INVALIDO'; end if;
      if (v_leg->>'monto')::numeric <= 0 then raise exception 'DESGLOSE_INVALIDO'; end if;
      v_sum := v_sum + round((v_leg->>'monto')::numeric * 100);
    end loop;
    select count(distinct l->>'metodo') into v_nd from jsonb_array_elements(p_breakdown) l;
    if v_nd <> v_n then raise exception 'DESGLOSE_INVALIDO'; end if;
    if v_sum <> round(v_total * 100) then raise exception 'DESGLOSE_INVALIDO'; end if;
    -- Normaliza montos a 2 decimales
    select jsonb_agg(jsonb_build_object('metodo', l->>'metodo', 'monto', round((l->>'monto')::numeric, 2)))
      into p_breakdown from jsonb_array_elements(p_breakdown) l;
  elsif p_metodo = any(c_metodos) then
    p_breakdown := null;
  else
    raise exception 'METODO_INVALIDO';
  end if;

  v_label := case p_metodo
    when 'mixto'    then 'Pagado - Mixto'
    when 'efectivo' then 'Pagado - Efectivo'
    when 'tarjeta'  then 'Pagado - Tarjeta'
    when 'yape'     then 'Pagado - Yape'
    when 'plin'     then 'Pagado - Plin'
  end;

  -- Hora real del cobro (la del teléfono si es razonable; si no, la del servidor)
  v_paid_at := case
    when p_paid_at between now() - interval '3 days' and now() + interval '5 minutes' then p_paid_at
    else now()
  end;

  -- Carrito tal como se cobró (si viene uno válido)
  if p_items is not null and jsonb_typeof(p_items) = 'array'
     and jsonb_array_length(p_items) between 1 and 500 then
    v_items := p_items;
  end if;

  -- ── Pedido bloqueado: Caja y mesero no pueden cobrarlo a la vez ─────
  select status into v_status from public.orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;

  if lower(coalesce(v_status, '')) in ('anulado','anulada','cancelado','cancelada','cancelled','canceled') then
    raise exception 'ORDER_CANCELLED';
  end if;

  if coalesce(v_status, '') like 'Pagado%' or coalesce(v_status, '') in ('paid', 'archivado') then
    v_res := jsonb_build_object('resultado', 'ya_cobrado', 'order_id', p_order_id, 'status', v_status);
    insert into public.cobros_procesados (cobro_id, order_id, resultado, respuesta)
      values (p_cobro_id, p_order_id, 'ya_cobrado', v_res);
    return v_res;
  end if;

  -- ── 1) Pedido → PAGADO (los triggers de envases y desglose siguen aplicando)
  v_has_pk := exists (select 1 from information_schema.columns
                       where table_schema = 'public' and table_name = 'orders'
                         and column_name = 'packaging_count');

  if v_has_pk and p_packaging_count is not null then
    update public.orders set
      status            = v_label,
      payment_method    = p_metodo,
      payment_breakdown = p_breakdown,
      paid_at           = v_paid_at,
      updated_at        = now(),
      items             = coalesce(v_items, items),
      total             = case when v_items is not null then v_total else total end,
      packaging_count   = greatest(0, least(200, p_packaging_count)),
      packaging_unit    = p_packaging_unit
    where id = p_order_id
    returning status, total into v_new_st, v_new_tot;
  else
    update public.orders set
      status            = v_label,
      payment_method    = p_metodo,
      payment_breakdown = p_breakdown,
      paid_at           = v_paid_at,
      updated_at        = now(),
      items             = coalesce(v_items, items),
      total             = case when v_items is not null then v_total else total end
    where id = p_order_id
    returning status, total into v_new_st, v_new_tot;
  end if;

  -- ── 2) Venta(s) del mesero — una fila por método si fue pago dividido
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e->'id', 'name', e->'name', 'price', e->'price', 'qty', e->'qty')), '[]'::jsonb)
    into v_snap
    from jsonb_array_elements(coalesce(v_items, '[]'::jsonb)) e
   where jsonb_typeof(e) = 'object';

  if p_metodo = 'mixto' then
    insert into public.ventas_meseros
      (mesero_id, mesero_nombre, mesa_nro, total, metodo_pago, zona, fecha_hora, items, cobro_id)
    select v_waiter, v_wname, p_mesa, (l->>'monto')::numeric, l->>'metodo', v_zona, v_paid_at, v_snap, p_cobro_id
      from jsonb_array_elements(p_breakdown) l
    on conflict do nothing;
  else
    insert into public.ventas_meseros
      (mesero_id, mesero_nombre, mesa_nro, total, metodo_pago, zona, fecha_hora, items, cobro_id)
    values (v_waiter, v_wname, p_mesa, coalesce(v_new_tot, v_total), p_metodo, v_zona, v_paid_at, v_snap, p_cobro_id)
    on conflict do nothing;
  end if;

  -- ── 3) Liberar la mesa — solo si no hay OTRO pedido abierto en ella
  --      (p. ej. un cliente nuevo que se sentó mientras el cobro esperaba señal)
  if coalesce(p_liberar_mesa, true) and p_mesa is not null and p_mesa > 0
     and not exists (
       select 1 from public.orders o
        where o.table_number = p_mesa
          and o.id <> p_order_id
          and o.created_at > now() - interval '18 hours'
          and coalesce(o.status, '') not like 'Pagado%'
          and coalesce(o.status, '') not in ('paid', 'archivado')
          and lower(coalesce(o.status, '')) not in ('anulado','anulada','cancelado','cancelada','cancelled','canceled')
     ) then
    begin
      update public.mesas
         set estado = 'libre', mesero_nombre = null, mesero_color = null, ultima_actualizacion = now()
       where numero_mesa = p_mesa;
    exception when undefined_column then
      update public.mesas set estado = 'libre' where numero_mesa = p_mesa;
    end;
  end if;

  v_res := jsonb_build_object('resultado', 'ok', 'order_id', p_order_id,
                              'status', v_new_st, 'total', v_new_tot);
  insert into public.cobros_procesados (cobro_id, order_id, resultado, respuesta)
    values (p_cobro_id, p_order_id, 'ok', v_res);
  return v_res;
end
$$;

revoke all on function public.registrar_cobro_mesero(uuid, uuid, text, text, integer, text, text, jsonb, jsonb, numeric, integer, numeric, timestamptz, boolean) from public;
grant execute on function public.registrar_cobro_mesero(uuid, uuid, text, text, integer, text, text, jsonb, jsonb, numeric, integer, numeric, timestamptz, boolean) to anon, authenticated;

-- Que la API (PostgREST) vea la función nueva de inmediato
notify pgrst, 'reload schema';

-- ┌──────────────────────────────────────────────────────────────────
-- │ supabase/ejecutar_cierre_caja_total.sql
-- └──────────────────────────────────────────────────────────────────
-- ═══════════════════════════════════════════════════════════════════════════
-- ANTOJITOS AL PASO — RPC: ejecutar_cierre_caja_total()
--
-- INSTRUCCIONES: Ejecutar en Supabase Dashboard → SQL Editor → New query → Run
--
-- QUÉ HACE (en orden estricto para respetar Foreign Keys):
--   1. Nullifica tables.current_order_id  ← evita FK violation contra orders
--   2. Resetea tabla 'tables' (admin)     ← libera mesas del panel admin
--   3. Archiva todos los pedidos          ← UPDATE (no DELETE) preserva historial
--   4. Libera tabla 'mesas' (mesero)      ← libera mesas del app mesero.html
--   5. Elimina ventas del turno del día   ← ventas_meseros para nueva jornada
--
-- TABLAS INTACTAS (maestras): users, inventory, menu, categorías, auth.*
--
-- SECURITY DEFINER: corre con privilegios del owner (postgres),
-- bypasa RLS y ejecuta todo en una sola transacción atómica.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.ejecutar_cierre_caja_total()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN

  -- ── 1. Liberar FK ANTES de archivar orders ─────────────────────────────────
  -- tables.current_order_id → orders(id) es una FK que viola integridad
  -- si se intenta DELETE en orders sin nullificarla primero.
  -- Wrapped en bloque para no romper si la tabla 'tables' no existe aún.
  BEGIN
    UPDATE public.tables
    SET
      current_order_id = NULL,
      status           = 'available',
      waiter_id        = NULL,
      waiter_name      = NULL,
      opened_at        = NULL,
      updated_at       = NOW()
    WHERE
      current_order_id IS NOT NULL
      OR status <> 'available';
  EXCEPTION
    WHEN undefined_table THEN NULL; -- tabla no existe: ignorar
  END;

  -- ── 2. Archivar TODOS los pedidos operativos ───────────────────────────────
  -- UPDATE en lugar de DELETE para:
  --   · No violar FK desde otras tablas que referencien orders(id).
  --   · Preservar historial para reportes futuros si se necesita.
  --   · El frontend filtra .neq('status','archivado') automáticamente → quedan
  --     invisibles en tiempo real sin necesidad de borrar filas.
  UPDATE public.orders
  SET
    status     = 'archivado',
    updated_at = NOW()
  WHERE
    status <> 'archivado';

  -- ── 3. Liberar TODAS las mesas del app Mesero (mesero.html) ───────────────
  -- Tabla 'mesas' usa campo 'estado' TEXT ('libre'/'ocupada'/'pendiente').
  -- Wrapped por si la tabla no existe en algún entorno.
  BEGIN
    UPDATE public.mesas
    SET
      estado               = 'libre',
      mesero_nombre        = NULL,
      mesero_color         = NULL,
      ultima_actualizacion = NOW()
    WHERE
      estado <> 'libre';
  EXCEPTION
    WHEN undefined_table THEN NULL;
  END;

  -- ── 4. Limpiar ventas del turno (nueva jornada limpia) ────────────────────
  -- Elimina los registros de ventas_meseros del día actual para que cada
  -- mesero comience el siguiente turno con historial en cero.
  -- Si prefieres archivar en lugar de eliminar, comenta este bloque y
  -- usa UPDATE ventas_meseros SET archivado = true WHERE ...
  BEGIN
    DELETE FROM public.ventas_meseros
    WHERE fecha_hora >= date_trunc('day', NOW() AT TIME ZONE 'America/Lima');
  EXCEPTION
    WHEN undefined_table THEN NULL;
  END;

END;
$$;

-- ── Permisos de ejecución ─────────────────────────────────────────────────────
-- SECURITY DEFINER ya garantiza que corra con privilegios elevados,
-- pero se otorgan explícitamente los roles que pueden invocar la función
-- a través de supabase.rpc('ejecutar_cierre_caja_total').
REVOKE ALL   ON FUNCTION public.ejecutar_cierre_caja_total() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ejecutar_cierre_caja_total() TO anon;
GRANT EXECUTE ON FUNCTION public.ejecutar_cierre_caja_total() TO authenticated;
GRANT EXECUTE ON FUNCTION public.ejecutar_cierre_caja_total() TO service_role;

-- ── Verificación (opcional — ejecutar por separado para confirmar) ────────────
-- SELECT proname, prosecdef, proacl
-- FROM   pg_proc
-- WHERE  proname = 'ejecutar_cierre_caja_total';

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-seguridad-cierre-caja.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Cerrar el acceso público a las funciones de CIERRE DE CAJA
-- ══════════════════════════════════════════════════════════════════
-- Problema (CRÍTICO):
--   supabase-schema.sql y supabase/ejecutar_cierre_caja_total.sql dieron
--   permiso de ejecución a `anon` (la clave PÚBLICA, que va dentro del
--   código de la web y cualquiera puede ver) sobre:
--     · ejecutar_cierre_caja_total()      → archiva TODOS los pedidos (aun sin
--                                           cobrar), libera todas las mesas y
--                                           BORRA las ventas del día de los meseros
--     · cerrar_caja_reset()
--     · cerrar_caja_y_reiniciar_dia()
--     · cerrar_caja_y_reiniciar_jornada()
--   Es decir: cualquier persona en internet, sin usuario ni contraseña,
--   podía "cerrar la caja" del local en pleno servicio con una sola llamada.
--
-- Qué hace esta migración:
--   1. Quita el permiso a PUBLIC y `anon` en las 4 funciones.
--   2. Las 3 funciones antiguas (la app ya NO las usa: el cierre actual es
--      cerrar_turno_caja de migracion-cierres-turno.sql) quedan sin permiso
--      para nadie de la API.
--   3. ejecutar_cierre_caja_total() (respaldo del panel si falta la
--      migración de cierres) se redefine IGUAL que antes pero exige que
--      quien la llama sea ADMIN (get_user_role() = 'admin').
--
-- La app del admin sigue funcionando igual (el admin inicia sesión, es
-- `authenticated` con rol admin). Mesero y cocina nunca llaman estas funciones.
--
-- Seguro de ejecutar más de una vez.
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 1 y 2. Funciones antiguas: sin acceso desde la API ───────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.cerrar_caja_reset()',
    'public.cerrar_caja_y_reiniciar_dia()',
    'public.cerrar_caja_y_reiniciar_jornada()'
  ] loop
    begin
      execute format('revoke all on function %s from public, anon, authenticated', f);
    exception when undefined_function then null;  -- no existe en este proyecto: nada que cerrar
    end;
  end loop;
end $$;

-- ── 3. ejecutar_cierre_caja_total(): solo ADMIN ──────────────────────────────
create or replace function public.ejecutar_cierre_caja_total()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;

  -- 1. Liberar la FK tables.current_order_id antes de archivar
  begin
    update public.tables
       set current_order_id = null, status = 'available', waiter_id = null,
           waiter_name = null, opened_at = null, updated_at = now()
     where current_order_id is not null or status <> 'available';
  exception when undefined_table or undefined_column then null;
  end;

  -- 2. Archivar pedidos (UPDATE, nunca DELETE: se conserva el historial)
  update public.orders
     set status = 'archivado', updated_at = now()
   where status <> 'archivado';

  -- 3. Liberar mesas del app Mesero
  begin
    update public.mesas
       set estado = 'libre', mesero_nombre = null, mesero_color = null,
           ultima_actualizacion = now()
     where estado <> 'libre';
  exception when undefined_table or undefined_column then null;
  end;

  -- 4. Ventas del turno de los meseros (día de Lima)
  begin
    delete from public.ventas_meseros
     where fecha_hora >= date_trunc('day', now() at time zone 'America/Lima') at time zone 'America/Lima';
  exception when undefined_table or undefined_column then null;
  end;
end
$$;

revoke all     on function public.ejecutar_cierre_caja_total() from public, anon;
grant  execute on function public.ejecutar_cierre_caja_total() to authenticated;

notify pgrst, 'reload schema';

-- ── Verificación (opcional, ejecutar aparte) ─────────────────────────────────
-- Ninguna fila debe mostrar "anon" en proacl:
-- select proname, proacl from pg_proc
--  where proname in ('ejecutar_cierre_caja_total','cerrar_caja_reset',
--                    'cerrar_caja_y_reiniciar_dia','cerrar_caja_y_reiniciar_jornada');

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-seguridad-fase-a-sesiones.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN — SEGURIDAD FASE A: sesiones de dispositivo (mesero / cocina)
-- ══════════════════════════════════════════════════════════════════
-- PROBLEMA
--   La app del mesero y la de cocina trabajan con la clave PÚBLICA (anon),
--   que está dentro del código de la web. Con las políticas actuales
--   ("using (true)") cualquier persona en internet, sin pasar por la app,
--   podía LEER todos los pedidos (con nombre, teléfono y dirección de los
--   clientes de delivery) y CREAR / MODIFICAR pedidos, mesas y ventas.
--   Además, varias funciones solo exigían "tener sesión" (authenticated),
--   y cerrar_turno_caja() no comprobaba el rol: cualquier cuenta creada por
--   un extraño (si el registro de Supabase Auth está abierto) podía cerrar
--   la caja.
--
-- SOLUCIÓN (en dos fases, para no cortar el servicio)
--   · Cada teléfono/tablet obtiene una identidad propia con
--     "Anonymous sign-in" de Supabase Auth (un usuario técnico por equipo,
--     sin correo ni contraseña). Al ingresar su PIN, el servidor valida el
--     PIN y ATA ese equipo al mesero (o a cocina) en `sesiones_dispositivo`
--     por 18 h (cocina: 24 h y se invalida si cambia la clave de cocina).
--   · Todas las políticas y funciones que usan mesero/cocina exigen
--     public._puede_operar(): personal con cuenta (admin, cajero…) o un
--     equipo con sesión de dispositivo vigente.
--   · Mientras seguridad_config.modo_estricto = false (FASE A), la clave
--     anon SIGUE funcionando igual que hoy: nada se rompe aunque la app
--     nueva aún no esté publicada. La FASE B
--     (migracion-seguridad-fase-b-estricto.sql) enciende el modo estricto.
--
-- QUÉ MÁS INCLUYE
--   · cerrar_turno_caja(): solo admin o cajero.
--   · _es_anon(): ahora también trata como "sin cuenta de personal" a un
--     equipo con sesión anónima, para que las guardas existentes
--     (no anular pedidos, no tocar pedidos cobrados) sigan aplicándole.
--   · Precios validados en el servidor (trigger trg_0_orders_precios): para
--     quien no es personal con cuenta, cada plato de un pedido debe tener el
--     precio vigente de la carta (o el mismo precio que ya tenía guardado en
--     ese pedido). El total ya lo recalcula trg_a_orders_envases
--     (migracion-mejoras-local.sql) = platos + envases. Así un teléfono no
--     puede cobrar S/0.10 por un plato de S/35.
--
-- REQUISITOS: migracion-seguridad-pines-sesiones.sql,
--   migracion-seguridad-auditoria.sql, migracion-mejoras-local.sql y las
--   migraciones de las funciones que se protegen (si alguna falta, se avisa
--   con NOTICE y se omite: no falla).
--
-- PASO MANUAL (Supabase → Authentication → Sign In / Providers):
--   · Activa "Allow anonymous sign-ins".
--   Hasta activarlo, la app nueva sigue funcionando en el modo anterior.
--
-- Seguro de ejecutar más de una vez.
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ── 1. Configuración de seguridad (una fila) ─────────────────────────────────
create table if not exists public.seguridad_config (
  id                        integer primary key default 1 check (id = 1),
  modo_estricto             boolean not null default false,  -- FASE B lo pone en true
  pin_compartido_permitido  boolean not null default true,   -- PIN "1414" para meseros sin PIN propio
  updated_at                timestamptz not null default now()
);
insert into public.seguridad_config (id) values (1) on conflict (id) do nothing;
alter table public.seguridad_config enable row level security;
revoke all on table public.seguridad_config from anon, authenticated;
-- (sin políticas: solo la leen las funciones de abajo)

-- ── 2. Sesiones de dispositivo ───────────────────────────────────────────────
create table if not exists public.sesiones_dispositivo (
  uid             uuid primary key,              -- auth.uid() del equipo (anonymous sign-in)
  rol             text not null check (rol in ('mesero', 'cocina')),
  waiter_id       text,
  waiter_name     text,
  cocina_version  integer,
  created_at      timestamptz not null default now(),
  expira_at       timestamptz not null
);
create index if not exists sesiones_dispositivo_expira_idx on public.sesiones_dispositivo (expira_at);
alter table public.sesiones_dispositivo enable row level security;
revoke all on table public.sesiones_dispositivo from anon, authenticated;
-- (sin políticas: nadie la lee ni escribe por la API; solo las funciones)

-- ── 3. Funciones auxiliares ──────────────────────────────────────────────────
-- Rol del JWT de la petición: 'anon' | 'authenticated' | '' (SQL Editor / servicio)
create or replace function public._jwt_role()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
    ''
  )
$$;

-- ¿Personal con cuenta del panel (fila en public.users)?
create or replace function public._es_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and public.get_user_role() is not null
$$;
revoke all on function public._es_staff() from public;
grant execute on function public._es_staff() to anon, authenticated;

-- Sesión de dispositivo VIGENTE del equipo que hace la petición (o null)
create or replace function public._sesion_dispositivo()
returns public.sesiones_dispositivo
language sql
stable
security definer
set search_path = public
as $$
  select s.*
    from public.sesiones_dispositivo s
   where s.uid = auth.uid()
     and s.expira_at > now()
     and (
           s.rol = 'mesero'
        or (s.rol = 'cocina'
            and s.cocina_version is not distinct from
                (select a.version from public.cocina_acceso a where a.id = 1))
         )
   limit 1
$$;
revoke all on function public._sesion_dispositivo() from public, anon, authenticated;

-- ¿Puede operar (pedidos, mesas, ventas, cocina)? Única regla usada por
-- políticas y funciones. En modo NO estricto la clave anon sigue pudiendo
-- (comportamiento anterior) para no cortar el servicio durante la transición.
create or replace function public._puede_operar()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    if public.get_user_role() is not null then return true; end if;           -- personal con cuenta
    if (public._sesion_dispositivo()).uid is not null then return true; end if; -- equipo con PIN validado
    return false;                                                             -- cuenta sin permisos
  end if;
  -- Sin usuario: clave anon. Solo mientras no esté el modo estricto.
  return public._jwt_role() = 'anon'
     and not coalesce((select modo_estricto from public.seguridad_config where id = 1), false);
end
$$;
revoke all on function public._puede_operar() from public;
grant execute on function public._puede_operar() to anon, authenticated;

-- _es_anon(): usada por las guardas existentes (trg_orders_guard…) para
-- aplicar reglas a quien NO es personal con cuenta. Ahora un equipo con
-- sesión anónima también cuenta como "sin cuenta de personal".
create or replace function public._es_anon()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public._jwt_role() = 'anon'
      or (auth.uid() is not null and public.get_user_role() is null)
$$;
revoke all on function public._es_anon() from public;
grant execute on function public._es_anon() to anon, authenticated;

-- ── 4. Abrir / consultar / cerrar sesión de dispositivo ─────────────────────
-- Mesero: valida el PIN (con el límite de intentos de verify_mesero_pin) y
-- ata este equipo al mesero. Devuelve true/false. Errores: SIN_AUTENTICACION,
-- PIN_BLOQUEADO.
create or replace function public.abrir_sesion_mesero(p_waiter_id text, p_pin text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid    uuid := auth.uid();
  v_name   text;
  v_tiene  boolean := false;
  v_ok     boolean := false;
begin
  if v_uid is null then raise exception 'SIN_AUTENTICACION'; end if;
  if public.get_user_role() is not null then raise exception 'NO_PERMITIDO'; end if; -- cuentas del panel no se atan
  if p_waiter_id is null or length(p_waiter_id) > 80 or p_pin is null or length(p_pin) > 32 then
    return false;
  end if;

  if to_regclass('public.meseros') is not null then
    select name into v_name from public.meseros where id = p_waiter_id and active;
    if not found then return false; end if;
  end if;

  if to_regclass('public.mesero_pins') is not null then
    select exists (select 1 from public.mesero_pins where waiter_id = p_waiter_id) into v_tiene;
  end if;

  if v_tiene then
    v_ok := coalesce(public.verify_mesero_pin(p_waiter_id, p_pin), false);
  else
    v_ok := p_pin = '1414'
        and coalesce((select pin_compartido_permitido from public.seguridad_config where id = 1), false);
  end if;
  if not v_ok then return false; end if;

  insert into public.sesiones_dispositivo (uid, rol, waiter_id, waiter_name, cocina_version, created_at, expira_at)
  values (v_uid, 'mesero', p_waiter_id, v_name, null, now(), now() + interval '18 hours')
  on conflict (uid) do update
     set rol = 'mesero', waiter_id = excluded.waiter_id, waiter_name = excluded.waiter_name,
         cocina_version = null, created_at = now(), expira_at = excluded.expira_at;

  -- Bitácora de turnos (la misma que ya usa el panel)
  if to_regclass('public.mesero_sesiones') is not null then
    insert into public.mesero_sesiones (waiter_id, waiter_name, device)
    values (p_waiter_id, v_name, 'sesion:' || left(v_uid::text, 8));
  end if;

  delete from public.sesiones_dispositivo where expira_at < now() - interval '7 days';
  return true;
end
$$;
revoke all on function public.abrir_sesion_mesero(text, text) from public, anon;
grant execute on function public.abrir_sesion_mesero(text, text) to authenticated;

-- Cocina: valida usuario/clave (con su límite de intentos) y ata el equipo.
-- Devuelve la versión de la clave (como verify_cocina_login) o null.
create or replace function public.abrir_sesion_cocina(p_usuario text, p_clave text)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_ver integer;
begin
  if v_uid is null then raise exception 'SIN_AUTENTICACION'; end if;
  if public.get_user_role() is not null then raise exception 'NO_PERMITIDO'; end if;
  v_ver := public.verify_cocina_login(p_usuario, p_clave);
  if v_ver is null then return null; end if;

  insert into public.sesiones_dispositivo (uid, rol, waiter_id, waiter_name, cocina_version, created_at, expira_at)
  values (v_uid, 'cocina', null, null, v_ver, now(), now() + interval '24 hours')
  on conflict (uid) do update
     set rol = 'cocina', waiter_id = null, waiter_name = null,
         cocina_version = excluded.cocina_version, created_at = now(), expira_at = excluded.expira_at;
  return v_ver;
end
$$;
revoke all on function public.abrir_sesion_cocina(text, text) from public, anon;
grant execute on function public.abrir_sesion_cocina(text, text) to authenticated;

-- ¿Este equipo tiene sesión vigente? → { rol, waiter_id, expira_at } o null
create or replace function public.mi_sesion_dispositivo()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when s.uid is null then null
              else jsonb_build_object('rol', s.rol, 'waiter_id', s.waiter_id, 'expira_at', s.expira_at) end
    from (select (public._sesion_dispositivo()).*) s
$$;
revoke all on function public.mi_sesion_dispositivo() from public;
grant execute on function public.mi_sesion_dispositivo() to anon, authenticated;

-- Cierra la sesión del equipo (cerrar turno / cambiar de mesero / salir)
create or replace function public.cerrar_sesion_dispositivo()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_s public.sesiones_dispositivo;
begin
  if auth.uid() is null then return; end if;
  delete from public.sesiones_dispositivo where uid = auth.uid() returning * into v_s;
  if v_s.rol = 'mesero' and to_regclass('public.mesero_sesiones') is not null then
    update public.mesero_sesiones set logout_at = now()
     where waiter_id = v_s.waiter_id and logout_at is null;
  end if;
end
$$;
revoke all on function public.cerrar_sesion_dispositivo() from public, anon;
grant execute on function public.cerrar_sesion_dispositivo() to authenticated;

-- ── 5. Envoltorio de seguridad para funciones existentes ────────────────────
-- Renombra la función original a _impl_<nombre> (sin permisos para la API)
-- y crea en su lugar una función con la MISMA firma que primero comprueba
-- la condición y luego llama a la original. La app no cambia nada.
-- Si más adelante se vuelve a ejecutar la migración original (que recrea la
-- función sin envoltorio), basta con volver a correr ESTE archivo.
create or replace function public._seg_envolver(p_firma text, p_condicion text, p_roles text)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_oid    oid := to_regprocedure(p_firma);
  v_name   text;
  v_args   text;
  v_ident  text;
  v_res    text;
  v_retset boolean;
  v_nargs  integer;
  v_impl   text;
  v_call   text;
  v_body   text;
begin
  if v_oid is null then
    raise notice 'Seguridad: se omite % (no existe en este proyecto)', p_firma;
    return;
  end if;
  select p.proname, pg_get_function_arguments(p.oid), pg_get_function_identity_arguments(p.oid),
         pg_get_function_result(p.oid), p.proretset, p.pronargs
    into v_name, v_args, v_ident, v_res, v_retset, v_nargs
    from pg_proc p where p.oid = v_oid;
  if v_retset then
    raise notice 'Seguridad: se omite % (devuelve conjunto)', p_firma;
    return;
  end if;
  v_impl := '_impl_' || v_name;

  -- ¿Ya es el envoltorio? Se decide por el CUERPO (llama a _impl_ y valida),
  -- no por el comentario: un "create or replace" de un script viejo conserva
  -- el comentario pero trae el código original sin control.
  if not exists (
       select 1 from pg_proc p
        where p.oid = v_oid
          and position(format('public.%I(', v_impl) in p.prosrc) > 0
          and position('NO_AUTORIZADO' in p.prosrc) > 0) then
    -- La función actual es la ORIGINAL: pasa a ser la implementación.
    execute format('drop function if exists public.%I(%s)', v_impl, v_ident);
    execute format('alter function public.%I(%s) rename to %I', v_name, v_ident, v_impl);
  end if;
  execute format('revoke all on function public.%I(%s) from public, anon, authenticated', v_impl, v_ident);

  select coalesce(string_agg('$' || i, ', ' order by i), '')
    into v_call from generate_series(1, v_nargs) i;

  v_body := format(
    'begin if not (%s) then raise exception %L; end if; %s end',
    p_condicion, 'NO_AUTORIZADO',
    case when v_res = 'void'
         then format('perform public.%I(%s); return;', v_impl, v_call)
         else format('return public.%I(%s);', v_impl, v_call) end);

  execute format(
    'create or replace function public.%I(%s) returns %s language plpgsql security definer set search_path = public as %L',
    v_name, v_args, v_res, v_body);
  execute format('comment on function public.%I(%s) is %L', v_name, v_ident, 'envoltorio-seguridad');
  execute format('revoke all on function public.%I(%s) from public, anon, authenticated', v_name, v_ident);
  execute format('grant execute on function public.%I(%s) to %s', v_name, v_ident, p_roles);
end
$$;
revoke all on function public._seg_envolver(text, text, text) from public, anon, authenticated;

do $$
begin
  -- Usadas por mesero / cocina / admin → personal o equipo con sesión
  perform public._seg_envolver('public.append_order_round(uuid, jsonb, jsonb)',        'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.set_order_round_status(uuid, integer, text)',   'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.orders_rounds_status(jsonb)',                   'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.marcar_items_listos(jsonb)',                    'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.deduct_order_round_stock(uuid, integer)',       'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.encolar_impresion(uuid, text, integer)',        'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.estado_impresion(uuid, text, integer)',         'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.unir_mesas(integer, integer[], text, text)',    'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver('public.separar_mesa(integer, text)',                   'public._puede_operar()', 'anon, authenticated');
  perform public._seg_envolver(
    'public.registrar_cobro_mesero(uuid, uuid, text, text, integer, text, text, jsonb, jsonb, numeric, integer, numeric, timestamptz, boolean)',
    'public._puede_operar()', 'anon, authenticated');
  -- Cierre de turno de caja: SOLO admin o cajero (antes bastaba con tener sesión)
  perform public._seg_envolver('public.cerrar_turno_caja(numeric, numeric, timestamptz, text)',
    $c$coalesce(public.get_user_role(), '') in ('admin', 'cashier')$c$, 'authenticated');
end $$;

-- ── 6. Políticas: "using (true)" → public._puede_operar() ───────────────────
-- Se borran TODAS las políticas abiertas (qual/with check = true) de estas
-- tablas y se crean las nuevas. Las del admin (get_user_role) se conservan.
do $$
declare
  t text;
  p record;
begin
  foreach t in array array['orders', 'mesas', 'tables', 'inventory', 'ventas_meseros', 'mesero_sesiones'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    for p in
      select policyname from pg_policies
       where schemaname = 'public' and tablename = t
         and (coalesce(qual, '') = 'true' or coalesce(with_check, '') = 'true'
              or policyname like 'seg\_%')
    loop
      execute format('drop policy if exists %I on public.%I', p.policyname, t);
    end loop;
  end loop;

  -- orders: leer / crear / modificar (nunca borrar desde la API)
  if to_regclass('public.orders') is not null then
    create policy seg_orders_select on public.orders for select using (public._puede_operar());
    create policy seg_orders_insert on public.orders for insert with check (public._puede_operar());
    create policy seg_orders_update on public.orders for update using (public._puede_operar()) with check (public._puede_operar());
  end if;

  -- mesas: el plano (número, estado, mesero) se puede ver antes de ingresar
  -- el PIN; cambiarlo exige poder operar.
  if to_regclass('public.mesas') is not null then
    create policy seg_mesas_select on public.mesas for select using (true);
    create policy seg_mesas_update on public.mesas for update using (public._puede_operar()) with check (public._puede_operar());
  end if;

  if to_regclass('public.tables') is not null then
    create policy seg_tables_select on public.tables for select using (public._puede_operar());
  end if;

  -- inventory: leer stock exige poder operar; editarlo sigue siendo solo admin
  if to_regclass('public.inventory') is not null then
    create policy seg_inventory_select on public.inventory for select using (public._puede_operar());
  end if;

  if to_regclass('public.ventas_meseros') is not null then
    create policy seg_ventas_meseros_select on public.ventas_meseros for select using (public._puede_operar());
    create policy seg_ventas_meseros_insert on public.ventas_meseros for insert with check (public._puede_operar());
  end if;

  if to_regclass('public.mesero_sesiones') is not null then
    create policy seg_mesero_sesiones_select on public.mesero_sesiones for select using (public._puede_operar());
    create policy seg_mesero_sesiones_insert on public.mesero_sesiones for insert with check (public._puede_operar());
    create policy seg_mesero_sesiones_update on public.mesero_sesiones for update using (public._puede_operar()) with check (public._puede_operar());
  end if;
end $$;

-- ── 7. Precios validados en el servidor ─────────────────────────────────────
-- Para quien NO es personal con cuenta: cada plato debe costar lo que dice
-- la carta (precio base o el del tamaño "id~k"), o lo mismo que ya tenía
-- guardado ese plato en este pedido (si el admin cambió el precio a media
-- jornada, las cuentas abiertas se respetan). Cantidades enteras 0–999.
create or replace function public._trg_orders_precios()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  e       jsonb;
  v_id    text;
  v_base  text;
  v_k     text;
  v_price numeric;
  v_menu  numeric;
begin
  if public._es_staff() or public._jwt_role() not in ('anon', 'authenticated') then
    return new;   -- panel admin / SQL Editor / tareas internas
  end if;
  if tg_op = 'UPDATE' and new.items is not distinct from old.items then return new; end if;
  if new.items is null then return new; end if;
  if jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) > 500 then
    raise exception 'ITEMS_INVALIDOS';
  end if;

  for e in select x from jsonb_array_elements(new.items) x loop
    if jsonb_typeof(e) <> 'object' then raise exception 'ITEMS_INVALIDOS'; end if;
    if coalesce(e->>'qty', '') !~ '^[0-9]{1,3}$' then raise exception 'ITEMS_INVALIDOS'; end if;
    if coalesce(e->>'price', '') !~ '^[0-9]{1,6}(\.[0-9]{1,4})?$' then
      raise exception 'PRECIO_INVALIDO: %', left(coalesce(e->>'name', '?'), 60);
    end if;
    v_price := round((e->>'price')::numeric, 2);
    v_id    := coalesce(e->>'id', '');

    -- a) mismo precio que ya tenía este plato en el pedido guardado
    if tg_op = 'UPDATE' and jsonb_typeof(old.items) = 'array' and exists (
         select 1 from jsonb_array_elements(old.items) o
          where jsonb_typeof(o) = 'object' and o->>'id' = v_id
            and coalesce(o->>'price', '') ~ '^[0-9]{1,6}(\.[0-9]{1,4})?$'
            and round((o->>'price')::numeric, 2) = v_price) then
      continue;
    end if;

    -- b) precio vigente de la carta
    v_base := split_part(v_id, '~', 1);
    v_k    := nullif(split_part(v_id, '~', 2), '');
    v_menu := null;
    if v_base ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      select case
               when v_k is null then mi.price
               else (select (vv->>'price')::numeric
                       from jsonb_array_elements(case when jsonb_typeof(mi.variants) = 'array'
                                                      then mi.variants else '[]'::jsonb end) vv
                      where vv->>'k' = v_k limit 1)
             end
        into v_menu
        from public.menu_items mi
       where mi.id = v_base::uuid;
    end if;
    if v_menu is null or round(v_menu, 2) <> v_price then
      raise exception 'PRECIO_INVALIDO: %', left(coalesce(e->>'name', '?'), 60);
    end if;
  end loop;
  return new;
end
$$;
revoke all on function public._trg_orders_precios() from public, anon, authenticated;

-- "trg_0_…" corre ANTES que "trg_a_orders_envases" (orden alfabético), que
-- luego recalcula el total = platos + envases.
drop trigger if exists trg_0_orders_precios on public.orders;
create trigger trg_0_orders_precios
  before insert or update on public.orders
  for each row execute function public._trg_orders_precios();

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_a_orders_envases' and not tgisinternal) then
    raise notice 'ATENCIÓN: falta trg_a_orders_envases (migracion-mejoras-local.sql): el total del pedido NO se recalcula en el servidor. Ejecuta esa migración.';
  end if;
end $$;

notify pgrst, 'reload schema';

-- ── Verificación (opcional, ejecutar aparte) ─────────────────────────────────
-- select * from public.seguridad_config;
-- select proname, obj_description(oid, 'pg_proc') from pg_proc where proname like '\_impl\_%';
-- select tablename, policyname, cmd, qual from pg_policies
--  where tablename in ('orders','mesas','inventory','ventas_meseros','mesero_sesiones') order by 1, 2;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-cocina-alertas.sql
-- └──────────────────────────────────────────────────────────────────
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

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-reportes.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- migracion-reportes.sql
-- Reportes de ventas para el ADMIN: platos más vendidos, horas pico,
-- ventas por mesero y margen por plato (recetas × costo de insumos).
--
-- • Idempotente: se puede correr varias veces.
-- • Requiere migracion-insumos-recetas.sql (insumos, recetas) y
--   get_user_role() (migracion-egresos-stock.sql).
-- • Agrega insumos.costo_unitario (S/ por unidad del insumo; NULL = sin
--   costo cargado). Lo edita el admin en Insumos. La política de escritura
--   de `insumos` no cambia.
-- • reporte_ventas(): SECURITY DEFINER, search_path fijo, SOLO admin
--   (get_user_role() = 'admin'; cualquier otro → NO_AUTORIZADO). Sin grant a
--   anon. Calcula en el servidor y en CÉNTIMOS enteros (bigint): la app solo
--   muestra lo que devuelve.
-- • Venta = pedido cobrado: status 'Pagado…' o 'paid', o 'archivado' con
--   paid_at (mismo criterio que Personal/StaffPanel). Fecha = paid_at (o
--   created_at si falta), día calendario de Lima (UTC−5).
-- • Rango máximo: 92 días por consulta.
-- ══════════════════════════════════════════════════════════════════

alter table public.insumos add column if not exists costo_unitario numeric(12,4);
alter table public.insumos drop constraint if exists insumos_costo_unitario_check;
alter table public.insumos add constraint insumos_costo_unitario_check
  check (costo_unitario is null or (costo_unitario >= 0 and costo_unitario <= 100000));
comment on column public.insumos.costo_unitario is
  'Costo en soles por unidad del insumo (kg, l, und…). NULL = sin costo: el margen del plato queda "sin datos".';

create or replace function public.reporte_ventas(p_desde date, p_hasta date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ini timestamptz;
  v_fin timestamptz;
  v_out jsonb;
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_hasta < p_desde then
    raise exception 'RANGO_INVALIDO' using errcode = '22023';
  end if;
  if p_hasta - p_desde > 92 then
    raise exception 'RANGO_MUY_LARGO' using errcode = '22023';
  end if;

  -- [00:00 de p_desde, 00:00 del día siguiente a p_hasta) hora de Lima
  v_ini := (p_desde::timestamp) at time zone 'America/Lima';
  v_fin := ((p_hasta + 1)::timestamp) at time zone 'America/Lima';

  with ventas as (
    select o.id,
           o.items,
           coalesce(nullif(trim(o.waiter_name), ''), 'Caja') as mesero,
           round(coalesce(o.total, 0) * 100)::bigint         as total_c,
           coalesce(o.paid_at, o.created_at)                 as ts
      from public.orders o
     where (o.status like 'Pagado%' or o.status = 'paid' or (o.status = 'archivado' and o.paid_at is not null))
       and coalesce(o.paid_at, o.created_at) >= v_ini
       and coalesce(o.paid_at, o.created_at) <  v_fin
  ),
  lineas as (
    select lower(e->>'id')                                         as pid,
           left(coalesce(nullif(trim(e->>'name'), ''), '?'), 80)   as nombre,
           least((e->>'qty')::numeric, 1000)                       as qty,
           round(least((e->>'price')::numeric, 100000) * 100)      as precio_c
      from ventas v
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(v.items) = 'array' then v.items else '[]'::jsonb end) e
     where jsonb_typeof(e) = 'object'
       and coalesce(e->>'id', '') <> ''
       and (e->>'qty')   ~ '^[0-9]{1,4}(\.[0-9]+)?$'
       and (e->>'price') ~ '^[0-9]{1,6}(\.[0-9]+)?$'
       -- CASE: Postgres no garantiza el orden de evaluación del AND; así el
       -- cast nunca se aplica a un texto que no pasó la validación.
       and (case when (e->>'qty') ~ '^[0-9]{1,4}(\.[0-9]+)?$' then (e->>'qty')::numeric else 0 end) > 0
  ),
  por_plato as (
    select pid,
           max(nombre)                              as nombre,
           sum(qty)                                 as cantidad,
           sum(round(precio_c * qty))::bigint       as ventas_c
      from lineas
     group by pid
  ),
  -- Receta del tamaño si existe; si no, la del plato base (antes de '~')
  receta_pid as (
    select p.pid,
           case when exists (select 1 from public.recetas x where x.product_id = p.pid)
                then p.pid else split_part(p.pid, '~', 1) end as rpid
      from por_plato p
  ),
  costo as (
    select r.pid,
           count(rc.id)                                         as n_insumos,
           count(rc.id) filter (where i.costo_unitario is null) as sin_costo,
           sum(rc.cantidad * coalesce(i.costo_unitario, 0)) * 100 as costo_unit_c
      from receta_pid r
      join public.recetas rc on rc.product_id = r.rpid
      join public.insumos i  on i.id = rc.insumo_id
     group by r.pid
  )
  select jsonb_build_object(
    'desde', p_desde,
    'hasta', p_hasta,
    'resumen', (select jsonb_build_object('pedidos', count(*), 'ventas_c', coalesce(sum(total_c), 0)) from ventas),
    'top_platos', coalesce((
      select jsonb_agg(t order by t.cantidad desc, t.ventas_c desc)
        from (select nombre, cantidad, ventas_c from por_plato order by cantidad desc, ventas_c desc limit 50) t
    ), '[]'::jsonb),
    'horas', coalesce((
      select jsonb_agg(h order by h.hora)
        from (select extract(hour from ts at time zone 'America/Lima')::int as hora,
                     count(*) as pedidos, sum(total_c)::bigint as ventas_c
                from ventas group by 1) h
    ), '[]'::jsonb),
    'meseros', coalesce((
      select jsonb_agg(m order by m.ventas_c desc)
        from (select mesero, count(*) as pedidos, sum(total_c)::bigint as ventas_c
                from ventas group by mesero) m
    ), '[]'::jsonb),
    'margen', coalesce((
      select jsonb_agg(g order by g.ventas_c desc)
        from (select p.nombre, p.cantidad, p.ventas_c,
                     (c.pid is not null and c.sin_costo = 0)                       as con_costo,
                     case when c.pid is not null and c.sin_costo = 0
                          then round(c.costo_unit_c)::bigint end                   as costo_unit_c,
                     case when c.pid is not null and c.sin_costo = 0
                          then round(c.costo_unit_c * p.cantidad)::bigint end      as costo_total_c,
                     case when c.pid is not null and c.sin_costo = 0
                          then p.ventas_c - round(c.costo_unit_c * p.cantidad)::bigint end as margen_c
                from por_plato p
                left join costo c on c.pid = p.pid) g
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

revoke all on function public.reporte_ventas(date, date) from public, anon;
grant execute on function public.reporte_ventas(date, date) to authenticated;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-facturacion-nubefact.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- migracion-facturacion-nubefact.sql
-- Facturación electrónica SUNAT (boletas y facturas) vía Nubefact.
--
-- Cómo funciona:
--   Caja/Admin pulsa "Emitir comprobante" → la Edge Function
--   `emitir-comprobante` (supabase/functions/) comprueba el rol, llama a
--   fe_preparar_comprobante() (aquí), envía el JSON a Nubefact con el token
--   guardado como SECRETO de la función y guarda la respuesta con
--   fe_registrar_respuesta().
--
-- Seguridad:
--   • El token de Nubefact NUNCA está en la base ni en la app: solo en los
--     secretos de la Edge Function (NUBEFACT_RUTA, NUBEFACT_TOKEN).
--   • Montos: el servidor arma el comprobante desde el pedido guardado
--     (platos + envases) y exige que cuadre al céntimo con orders.total.
--     La app no manda precios ni totales.
--   • fe_* son SECURITY DEFINER, search_path fijo y SOLO para service_role
--     (la Edge Function). Ni anon ni authenticated pueden ejecutarlas.
--   • comprobantes: lectura solo admin/cajero; nadie escribe por la API.
--   • facturacion_config: lectura admin/cajero, escritura solo admin.
--   • Un pedido no puede tener dos comprobantes vigentes (índice único).
--   • Numeración por serie con bloqueo (dos cajas a la vez no repiten
--     número). Un número que Nubefact rechazó por datos inválidos (nunca se
--     creó) se reutiliza: no quedan huecos.
--
-- Idempotente: se puede correr varias veces.
-- Requiere: supabase-schema.sql (orders), get_user_role()
--           (migracion-egresos-stock.sql). Opcional: envases (migracion-mejoras-local.sql).
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Configuración (fila única) ──────────────────────────────────────────
create table if not exists public.facturacion_config (
  id                   integer primary key default 1 check (id = 1),
  activo               boolean       not null default false,
  serie_boleta         text          not null default 'B001',
  serie_factura        text          not null default 'F001',
  boleta_inicial       integer       not null default 1,
  factura_inicial      integer       not null default 1,
  porcentaje_igv       numeric(5,2)  not null default 18.00,
  formato_pdf          text          not null default 'TICKET',
  updated_at           timestamptz   not null default now(),
  updated_by           text
);
insert into public.facturacion_config (id) values (1) on conflict (id) do nothing;

alter table public.facturacion_config drop constraint if exists facturacion_config_valores_check;
alter table public.facturacion_config add constraint facturacion_config_valores_check check (
  serie_boleta  ~ '^B[A-Z0-9]{3}$' and
  serie_factura ~ '^F[A-Z0-9]{3}$' and
  boleta_inicial  between 1 and 99999999 and
  factura_inicial between 1 and 99999999 and
  porcentaje_igv  between 0 and 18 and
  formato_pdf in ('TICKET', 'A4', 'A5')
);

alter table public.facturacion_config enable row level security;
drop policy if exists fe_config_select on public.facturacion_config;
create policy fe_config_select on public.facturacion_config for select
  using (coalesce(public.get_user_role(), '') in ('admin', 'cashier'));
drop policy if exists fe_config_update on public.facturacion_config;
create policy fe_config_update on public.facturacion_config for update
  using (coalesce(public.get_user_role(), '') = 'admin')
  with check (coalesce(public.get_user_role(), '') = 'admin');
revoke all on public.facturacion_config from anon;
grant select, update on public.facturacion_config to authenticated;

-- ── 2. Comprobantes ────────────────────────────────────────────────────────
create table if not exists public.comprobantes (
  id                 uuid primary key default gen_random_uuid(),
  order_id           uuid not null references public.orders(id) on delete restrict,
  tipo               text not null check (tipo in ('boleta', 'factura')),
  serie              text not null,
  numero             integer not null check (numero > 0),
  -- pendiente: se envió y no se sabe el resultado (corte de red) → "Reintentar" consulta
  -- enviado:   Nubefact lo recibió; SUNAT aún no confirma → "Actualizar"
  -- aceptado / rechazado: respuesta de SUNAT
  -- error:     Nubefact lo rechazó por datos inválidos (no se creó; el número se reutiliza)
  -- anulado:   se pidió la baja a SUNAT
  estado             text not null default 'pendiente'
                     check (estado in ('pendiente', 'enviado', 'aceptado', 'rechazado', 'error', 'anulado')),
  cliente_tipo_doc   text not null,
  cliente_num_doc    text not null,
  cliente_nombre     text not null,
  cliente_direccion  text,
  gravada_c          bigint not null,
  igv_c              bigint not null,
  total_c            bigint not null,
  payload            jsonb  not null,
  respuesta          jsonb,
  enlace_pdf         text,
  enlace_xml         text,
  enlace_cdr         text,
  sunat_descripcion  text,
  error              text,
  intentos           integer not null default 0,
  anulacion_motivo   text,
  created_by         uuid,
  created_by_name    text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists comprobantes_order_idx   on public.comprobantes (order_id);
create index if not exists comprobantes_created_idx on public.comprobantes (created_at desc);
-- Número único por serie, salvo los que nunca se crearon en Nubefact
create unique index if not exists comprobantes_serie_numero_uq
  on public.comprobantes (serie, numero) where estado <> 'error';
-- Un solo comprobante vigente por pedido
create unique index if not exists comprobantes_order_vigente_uq
  on public.comprobantes (order_id) where estado in ('pendiente', 'enviado', 'aceptado');

alter table public.comprobantes enable row level security;
drop policy if exists fe_comprobantes_select on public.comprobantes;
create policy fe_comprobantes_select on public.comprobantes for select
  using (coalesce(public.get_user_role(), '') in ('admin', 'cashier'));
revoke all on public.comprobantes from anon;
revoke insert, update, delete on public.comprobantes from authenticated;
grant select on public.comprobantes to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.comprobantes;
exception when others then null; -- ya estaba o no hay publicación: no es crítico
end $$;

-- ── 3. Utilidades ──────────────────────────────────────────────────────────
-- Texto limpio para SUNAT: sin caracteres de control, espacios normalizados.
create or replace function public._fe_txt(p text, p_max integer)
returns text language sql immutable set search_path = public as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '[\x00-\x1f\x7f]', ' ', 'g'), '\s+', ' ', 'g')), p_max)
$$;
revoke all on function public._fe_txt(text, integer) from public, anon, authenticated;

-- ── 4. Preparar comprobante (reserva número y arma el JSON de Nubefact) ─────
-- p_cliente: { tipo_doc: '1'|'4'|'6'|'7'|'-', num_doc, nombre, direccion }
create or replace function public.fe_preparar_comprobante(
  p_order_id uuid, p_tipo text, p_cliente jsonb, p_user uuid, p_user_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg      public.facturacion_config%rowtype;
  v_o        public.orders%rowtype;
  v_r        numeric;
  v_serie    text;
  v_num      integer;
  v_tdoc     text := public._fe_txt(p_cliente->>'tipo_doc', 2);
  v_ndoc     text := upper(public._fe_txt(p_cliente->>'num_doc', 15));
  v_nom      text := public._fe_txt(p_cliente->>'nombre', 200);
  v_dir      text := public._fe_txt(p_cliente->>'direccion', 250);
  v_items    jsonb := '[]'::jsonb;
  v_grav     numeric := 0;
  v_igv      numeric := 0;
  v_tot      numeric := 0;
  v_line     numeric;
  v_sub      numeric;
  v_pk_cnt   integer := 0;
  v_pk_unit  numeric := 0;
  e          jsonb;
  v_price    numeric;
  v_qty      numeric;
  v_id       uuid := gen_random_uuid();
  v_payload  jsonb;
  v_reciente integer;
begin
  if p_tipo not in ('boleta', 'factura') then raise exception 'TIPO_INVALIDO'; end if;

  select * into v_cfg from public.facturacion_config where id = 1;
  if not found or not v_cfg.activo then raise exception 'FACTURACION_INACTIVA'; end if;

  -- Límite de ritmo por usuario (protege la cuenta de Nubefact)
  select count(*) into v_reciente from public.comprobantes
   where created_by = p_user and created_at > now() - interval '1 minute';
  if v_reciente >= 20 then raise exception 'DEMASIADOS_INTENTOS'; end if;

  select * into v_o from public.orders where id = p_order_id for update;
  if not found then raise exception 'PEDIDO_NO_EXISTE'; end if;
  if not (coalesce(v_o.status, '') like 'Pagado%' or v_o.status = 'paid'
          or (v_o.status = 'archivado' and v_o.paid_at is not null)) then
    raise exception 'PEDIDO_NO_COBRADO';
  end if;

  if exists (select 1 from public.comprobantes
              where order_id = p_order_id and estado in ('pendiente', 'enviado', 'aceptado')) then
    raise exception 'YA_TIENE_COMPROBANTE';
  end if;

  -- ── Líneas: platos del pedido + envases (precios CON IGV, como se cobró) ──
  v_r := v_cfg.porcentaje_igv / 100.0;
  for e in select x from jsonb_array_elements(
             case when jsonb_typeof(v_o.items) = 'array' then v_o.items else '[]'::jsonb end) x
  loop
    continue when jsonb_typeof(e) <> 'object';
    continue when coalesce(e->>'price', '') !~ '^[0-9]{1,6}(\.[0-9]{1,2})?$';
    continue when coalesce(e->>'qty', '')   !~ '^[0-9]{1,4}$';
    v_price := (e->>'price')::numeric;
    v_qty   := (e->>'qty')::numeric;
    continue when v_price <= 0 or v_qty <= 0;
    v_line := round(v_price * v_qty, 2);
    v_sub  := round(v_line / (1 + v_r), 2);
    v_items := v_items || jsonb_build_object(
      'unidad_de_medida', 'NIU',
      'codigo', left(coalesce(e->>'id', ''), 30),
      'descripcion', coalesce(nullif(public._fe_txt(e->>'name', 250), ''), 'PRODUCTO'),
      'cantidad', v_qty,
      'valor_unitario', round(v_price / (1 + v_r), 10),
      'precio_unitario', v_price,
      'descuento', '',
      'subtotal', v_sub,
      'tipo_de_igv', 1,
      'igv', v_line - v_sub,
      'total', v_line,
      'anticipo_regularizacion', false,
      'anticipo_documento_serie', '',
      'anticipo_documento_numero', '');
    v_grav := v_grav + v_sub; v_igv := v_igv + (v_line - v_sub); v_tot := v_tot + v_line;
  end loop;

  begin
    v_pk_cnt  := coalesce((to_jsonb(v_o)->>'packaging_count')::integer, 0);
    v_pk_unit := coalesce((to_jsonb(v_o)->>'packaging_unit')::numeric, 0);
  exception when others then v_pk_cnt := 0; v_pk_unit := 0;
  end;
  if v_pk_cnt > 0 and v_pk_unit > 0 then
    v_line := round(v_pk_unit * v_pk_cnt, 2);
    v_sub  := round(v_line / (1 + v_r), 2);
    v_items := v_items || jsonb_build_object(
      'unidad_de_medida', 'NIU', 'codigo', 'ENVASE', 'descripcion', 'ENVASE DESCARTABLE',
      'cantidad', v_pk_cnt, 'valor_unitario', round(v_pk_unit / (1 + v_r), 10),
      'precio_unitario', v_pk_unit, 'descuento', '', 'subtotal', v_sub, 'tipo_de_igv', 1,
      'igv', v_line - v_sub, 'total', v_line, 'anticipo_regularizacion', false,
      'anticipo_documento_serie', '', 'anticipo_documento_numero', '');
    v_grav := v_grav + v_sub; v_igv := v_igv + (v_line - v_sub); v_tot := v_tot + v_line;
  end if;

  if jsonb_array_length(v_items) = 0 or v_tot <= 0 then raise exception 'PEDIDO_SIN_IMPORTE'; end if;
  -- Debe cuadrar EXACTO con lo cobrado (si no, no se emite un comprobante distinto)
  if round(v_tot, 2) <> round(coalesce(v_o.total, 0), 2) then
    raise exception 'TOTAL_NO_CUADRA' using detail = format('líneas %s ≠ pedido %s', v_tot, v_o.total);
  end if;

  -- ── Cliente ──
  if p_tipo = 'factura' then
    if v_tdoc <> '6' or v_ndoc !~ '^(10|15|16|17|20)[0-9]{9}$' then raise exception 'RUC_INVALIDO'; end if;
    if length(v_nom) < 2 then raise exception 'RAZON_SOCIAL_REQUERIDA'; end if;
  else
    if v_tdoc = '-' or v_tdoc = '' then
      -- Boleta sin identificar: SUNAT exige identificar al cliente desde S/ 700
      if v_tot >= 700 then raise exception 'BOLETA_REQUIERE_DNI'; end if;
      v_tdoc := '-'; v_ndoc := '-';
      if length(v_nom) < 2 then v_nom := 'CLIENTES VARIOS'; end if;
    elsif v_tdoc = '1' then
      if v_ndoc !~ '^[0-9]{8}$' then raise exception 'DNI_INVALIDO'; end if;
    elsif v_tdoc in ('4', '7') then
      if v_ndoc !~ '^[A-Z0-9]{4,15}$' then raise exception 'DOCUMENTO_INVALIDO'; end if;
    else
      raise exception 'DOCUMENTO_INVALIDO';
    end if;
    if length(v_nom) < 2 then raise exception 'NOMBRE_REQUERIDO'; end if;
  end if;

  -- ── Número: bloqueo por serie; reutiliza el menor número que nunca se creó ──
  v_serie := case when p_tipo = 'factura' then v_cfg.serie_factura else v_cfg.serie_boleta end;
  perform pg_advisory_xact_lock(hashtext('fe_serie:' || v_serie));
  select min(c.numero) into v_num
    from public.comprobantes c
   where c.serie = v_serie and c.estado = 'error'
     and not exists (select 1 from public.comprobantes d
                      where d.serie = v_serie and d.numero = c.numero and d.estado <> 'error');
  if v_num is null then
    select greatest(coalesce(max(numero), 0) + 1,
                    case when p_tipo = 'factura' then v_cfg.factura_inicial else v_cfg.boleta_inicial end)
      into v_num
      from public.comprobantes where serie = v_serie and estado <> 'error';
  end if;

  v_payload := jsonb_build_object(
    'operacion', 'generar_comprobante',
    'tipo_de_comprobante', case when p_tipo = 'factura' then 1 else 2 end,
    'serie', v_serie,
    'numero', v_num,
    'sunat_transaction', 1,
    'cliente_tipo_de_documento', v_tdoc,
    'cliente_numero_de_documento', v_ndoc,
    'cliente_denominacion', upper(v_nom),
    'cliente_direccion', upper(v_dir),
    'cliente_email', '',
    'cliente_email_1', '',
    'cliente_email_2', '',
    'fecha_de_emision', to_char(now() at time zone 'America/Lima', 'DD-MM-YYYY'),
    'fecha_de_vencimiento', '',
    'moneda', 1,
    'tipo_de_cambio', '',
    'porcentaje_de_igv', v_cfg.porcentaje_igv,
    'descuento_global', '',
    'total_descuento', '',
    'total_anticipo', '',
    'total_gravada', round(v_grav, 2),
    'total_inafecta', '',
    'total_exonerada', '',
    'total_igv', round(v_igv, 2),
    'total_gratuita', '',
    'total_otros_cargos', '',
    'total', round(v_tot, 2),
    'percepcion_tipo', '',
    'percepcion_base_imponible', '',
    'total_percepcion', '',
    'total_incluido_percepcion', '',
    'detraccion', false,
    'observaciones', '',
    'documento_que_se_modifica_tipo', '',
    'documento_que_se_modifica_serie', '',
    'documento_que_se_modifica_numero', '',
    'tipo_de_nota_de_credito', '',
    'tipo_de_nota_de_debito', '',
    'enviar_automaticamente_a_la_sunat', true,
    'enviar_automaticamente_al_cliente', false,
    'codigo_unico', v_id::text,
    'condiciones_de_pago', '',
    'medio_de_pago', '',
    'placa_vehiculo', '',
    'orden_compra_servicio', '',
    'tabla_personalizada_codigo', '',
    'formato_de_pdf', v_cfg.formato_pdf,
    'items', v_items);

  insert into public.comprobantes (
    id, order_id, tipo, serie, numero, estado, cliente_tipo_doc, cliente_num_doc,
    cliente_nombre, cliente_direccion, gravada_c, igv_c, total_c, payload,
    created_by, created_by_name)
  values (
    v_id, p_order_id, p_tipo, v_serie, v_num, 'pendiente', v_tdoc, v_ndoc,
    upper(v_nom), nullif(upper(v_dir), ''), round(v_grav * 100)::bigint, round(v_igv * 100)::bigint,
    round(v_tot * 100)::bigint, v_payload, p_user, left(coalesce(p_user_name, ''), 80));

  return jsonb_build_object('id', v_id, 'payload', v_payload);
end;
$$;
revoke all on function public.fe_preparar_comprobante(uuid, text, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.fe_preparar_comprobante(uuid, text, jsonb, uuid, text) to service_role;

-- ── 5. Guardar la respuesta de Nubefact ────────────────────────────────────
create or replace function public.fe_registrar_respuesta(
  p_id uuid, p_estado text, p_respuesta jsonb, p_error text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actual text;
begin
  if p_estado not in ('pendiente', 'enviado', 'aceptado', 'rechazado', 'error', 'anulado') then
    raise exception 'ESTADO_INVALIDO';
  end if;
  select estado into v_actual from public.comprobantes where id = p_id for update;
  if not found then raise exception 'COMPROBANTE_NO_EXISTE'; end if;
  -- Un comprobante ya creado en SUNAT nunca vuelve a "error" (liberaría su número)
  if p_estado = 'error' and v_actual in ('enviado', 'aceptado', 'rechazado', 'anulado') then
    p_estado := v_actual;
  end if;
  if v_actual = 'anulado' and p_estado <> 'anulado' then p_estado := 'anulado'; end if;

  update public.comprobantes set
    estado            = p_estado,
    respuesta         = coalesce(p_respuesta, respuesta),
    enlace_pdf        = coalesce(nullif(p_respuesta->>'enlace_del_pdf', ''), enlace_pdf),
    enlace_xml        = coalesce(nullif(p_respuesta->>'enlace_del_xml', ''), enlace_xml),
    enlace_cdr        = coalesce(nullif(p_respuesta->>'enlace_del_cdr', ''), enlace_cdr),
    sunat_descripcion = coalesce(left(nullif(p_respuesta->>'sunat_description', ''), 500), sunat_descripcion),
    error             = left(p_error, 500),
    intentos          = intentos + 1,
    updated_at        = now()
  where id = p_id;
end;
$$;
revoke all on function public.fe_registrar_respuesta(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.fe_registrar_respuesta(uuid, text, jsonb, text) to service_role;

-- ── 6. Preparar anulación (comunicación de baja) ───────────────────────────
create or replace function public.fe_preparar_anulacion(p_id uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.comprobantes%rowtype;
  v_motivo text := public._fe_txt(p_motivo, 100);
begin
  if length(v_motivo) < 3 then raise exception 'MOTIVO_REQUERIDO'; end if;
  select * into c from public.comprobantes where id = p_id for update;
  if not found then raise exception 'COMPROBANTE_NO_EXISTE'; end if;
  if c.estado not in ('aceptado', 'enviado') then raise exception 'NO_SE_PUEDE_ANULAR'; end if;
  update public.comprobantes set anulacion_motivo = v_motivo, updated_at = now() where id = p_id;
  return jsonb_build_object(
    'operacion', 'generar_anulacion',
    'tipo_de_comprobante', case when c.tipo = 'factura' then 1 else 2 end,
    'serie', c.serie,
    'numero', c.numero,
    'motivo', upper(v_motivo),
    'codigo_unico', c.id::text);
end;
$$;
revoke all on function public.fe_preparar_anulacion(uuid, text) from public, anon, authenticated;
grant execute on function public.fe_preparar_anulacion(uuid, text) to service_role;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-modo-solo-tiquetera.sql
-- └──────────────────────────────────────────────────────────────────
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

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-validar-tamanos.sql
-- └──────────────────────────────────────────────────────────────────
-- ============================================================================
-- Validación de tamaños / variantes de precio en el servidor
-- ----------------------------------------------------------------------------
-- La app ya valida los tamaños (Fuente P./M./G. o 500 ml / 1 L / 1.5 L / 2 L)
-- antes de guardar. Esto repite la validación en la base de datos para que
-- ningún cliente (o una petición manipulada) pueda guardar datos que rompan
-- la comanda, el ticket o el descuento de stock.
--
-- Reglas por elemento de menu_items.variants:
--   · k      : una letra minúscula (p, m, g, x…), sin repetir
--   · label  : texto de 1 a 24 caracteres (ej. "Fuente M.", "1.5 L")
--   · price  : número entre 0 y 100000
-- Idempotente: se puede ejecutar varias veces. No modifica datos existentes.
-- ============================================================================

create or replace function public._menu_variants_ok(v jsonb)
returns boolean
language plpgsql
immutable
as $$
declare
  e jsonb;
  ks text[] := '{}';
  k text;
  lbl text;
begin
  if v is null then return true; end if;
  if jsonb_typeof(v) <> 'array' then return false; end if;
  if jsonb_array_length(v) < 1 or jsonb_array_length(v) > 4 then return false; end if;

  for e in select * from jsonb_array_elements(v) loop
    if jsonb_typeof(e) is distinct from 'object' then return false; end if;

    if jsonb_typeof(e->'k') is distinct from 'string' then return false; end if;
    k := e->>'k';
    if k !~ '^[a-z]$' or k = any(ks) then return false; end if;
    ks := ks || k;

    if jsonb_typeof(e->'label') is distinct from 'string' then return false; end if;
    lbl := btrim(e->>'label');
    if char_length(lbl) < 1 or char_length(lbl) > 24 then return false; end if;

    if jsonb_typeof(e->'price') is distinct from 'number' then return false; end if;
    if (e->>'price')::numeric < 0 or (e->>'price')::numeric > 100000 then return false; end if;
  end loop;
  return true;
end;
$$;

alter table public.menu_items drop constraint if exists menu_items_variants_valid;
-- NOT VALID: se aplica a todo INSERT/UPDATE desde ya, sin bloquear la
-- migración si existiera algún registro antiguo fuera de formato.
alter table public.menu_items
  add constraint menu_items_variants_valid
  check (public._menu_variants_ok(variants)) not valid;

do $$
begin
  alter table public.menu_items validate constraint menu_items_variants_valid;
exception when check_violation then
  raise notice 'Hay platos antiguos con tamaños fuera de formato: la regla aplica solo a cambios nuevos. Revísalos en STOCK.';
end $$;

-- ┌──────────────────────────────────────────────────────────────────
-- │ migracion-zonas-mesas.sql
-- └──────────────────────────────────────────────────────────────────
-- ══════════════════════════════════════════════════════════════════
-- migracion-zonas-mesas.sql
-- Ajustes → Mesas del Local: renombrar zonas y quitar mesas (también las
-- 30 originales y las zonas de siempre).
--
-- MODELO
--   · public.zonas(id, nombre): cada zona tiene un ID fijo. Renombrarla solo
--     cambia `nombre`; el ID y los números de mesa no cambian.
--   · mesas.zona_id → zonas.id. `mesas.zona` (texto) se conserva como copia
--     del nombre: es lo que leen el panel y la app del mesero.
--   · mesas.activa: quitar una mesa la DESACTIVA, no borra la fila. Pedidos,
--     ventas, reservas pasadas y cierres la siguen referenciando por número,
--     y al volver a agregar ese número se reactiva.
--   · orders.zone NO se modifica: cada pedido conserva el nombre que tenía la
--     zona cuando se tomó.
--
-- SEGURIDAD
--   · Los cambios pasan por 3 funciones (solo admin), cada una en una
--     transacción con las filas bloqueadas.
--   · Un trigger impide que mesero/cocina/anon cambien número, zona o `activa`
--     (sí pueden seguir cambiando la ocupación, como hasta hoy).
--   · Una mesa ocupada siempre está activa: si un mesero la abre justo cuando
--     se quita (o llega un pedido tomado sin señal), la mesa reaparece sola y
--     el pedido nunca queda huérfano.
--
-- Requiere: migracion-egresos-stock.sql (get_user_role) y
--           migracion-mesas-meseros.sql (mesas.zona).
-- Idempotente. Zonas escritas casi igual ("Patio" / "patio ") quedan como una.
-- Sin esta migración la app sigue como antes y Ajustes avisa qué falta.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Utilidades de nombre ──────────────────────────────────────────────────
create or replace function public._zona_limpia(p text)
returns text language sql immutable set search_path = pg_catalog, public as $$
  select btrim(regexp_replace(coalesce(p, ''), '[\s\u00a0]+', ' ', 'g'))
$$;

-- Clave de comparación: sin mayúsculas, tildes ni espacios de más
create or replace function public._zona_clave(p text)
returns text language sql immutable set search_path = pg_catalog, public as $$
  select lower(translate(public._zona_limpia(p), 'áéíóúüÁÉÍÓÚÜ', 'aeiouuaeiouu'))
$$;

-- La misma regla de src/data/zones.js (defaultZoneOf)
create or replace function public._zona_por_defecto(n integer)
returns text language sql immutable set search_path = pg_catalog, public as $$
  select case when n <= 12 then 'Salón Principal' when n <= 22 then 'Terraza'
              when n <= 30 then 'Privados' else 'Salón Principal' end
$$;

-- Valida un nombre escrito por el admin y lo devuelve normalizado
create or replace function public._zona_validar(p text)
returns text language plpgsql immutable set search_path = pg_catalog, public as $$
declare v text := public._zona_limpia(p);
begin
  if v = '' then raise exception 'ZONA_VACIA'; end if;
  if char_length(v) > 30 then raise exception 'ZONA_LARGA'; end if;
  if v ~ '[<>"`{}\\\x01-\x1f\x7f\u200b-\u200f\u2028-\u202e\u2066-\u2069]' then raise exception 'ZONA_CARACTERES'; end if;
  -- Nombres que el sistema usa para pedidos sin mesa: caja y cocina los tratan distinto
  if public._zona_clave(v) in ('para llevar', 'delivery', 'recojo en local') then raise exception 'ZONA_RESERVADA'; end if;
  return v;
end
$$;

-- ── 2. Tablas ────────────────────────────────────────────────────────────────
create table if not exists public.zonas (
  id          uuid primary key default gen_random_uuid(),
  nombre      text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists zonas_nombre_uq on public.zonas (public._zona_clave(nombre));
alter table public.zonas enable row level security;
revoke all on table public.zonas from anon, authenticated;
grant select on table public.zonas to authenticated;
drop policy if exists zonas_select_admin on public.zonas;
create policy zonas_select_admin on public.zonas for select
  using (coalesce(public.get_user_role(), '') = 'admin');
-- (sin políticas de escritura: solo las funciones de abajo)

alter table public.mesas add column if not exists zona    text;
alter table public.mesas add column if not exists zona_id uuid references public.zonas(id);
alter table public.mesas add column if not exists activa  boolean not null default true;
create index if not exists mesas_zona_id_idx on public.mesas (zona_id);

-- Busca la zona por nombre; si no existe la crea
create or replace function public._zona_resolver(p_nombre text)
returns public.zonas
language plpgsql security definer set search_path = public as $$
declare z public.zonas;
begin
  insert into public.zonas (nombre) values (public._zona_limpia(p_nombre)) on conflict do nothing;
  select * into z from public.zonas where public._zona_clave(nombre) = public._zona_clave(p_nombre);
  return z;
end
$$;

-- ── 3. Reglas que se cumplen siempre (por cualquier camino) ──────────────────
create or replace function public._trg_mesas_distribucion()
returns trigger
language plpgsql security definer set search_path = public as $$
declare z public.zonas;
begin
  if tg_op = 'INSERT' then
    if new.zona_id is null then
      z := public._zona_resolver(coalesce(nullif(public._zona_limpia(new.zona), ''), public._zona_por_defecto(new.numero_mesa)));
      new.zona_id := z.id;
      new.zona    := z.nombre;
    end if;
    return new;
  end if;

  if (new.numero_mesa, new.zona, new.zona_id, new.activa)
       is distinct from (old.numero_mesa, old.zona, old.zona_id, old.activa)
     and coalesce(auth.role(), '') in ('anon', 'authenticated')
     and coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;

  -- Una mesa ocupada siempre está activa
  if not new.activa and new.estado <> 'libre' then new.activa := true; end if;
  return new;
end
$$;
drop trigger if exists trg_mesas_distribucion on public.mesas;
create trigger trg_mesas_distribucion
  before insert or update on public.mesas
  for each row execute function public._trg_mesas_distribucion();

create or replace function public._mesa_pedido_abierto(p_status text)
returns boolean language sql immutable set search_path = pg_catalog, public as $$
  select not (lower(coalesce(p_status, '')) like 'pagado%'
              or lower(coalesce(p_status, '')) in
                 ('paid', 'archivado', 'anulado', 'anulada', 'cancelado', 'cancelada', 'cancelled', 'canceled'))
$$;

-- Pedido abierto para una mesa quitada (p. ej. tomado sin señal): la mesa vuelve
create or replace function public._trg_orders_reactiva_mesa()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.table_number, 0) > 0 and public._mesa_pedido_abierto(new.status) then
    update public.mesas
       set estado = 'ocupada', mesero_nombre = coalesce(new.waiter_name, mesero_nombre), ultima_actualizacion = now()
     where numero_mesa = new.table_number and not activa;
  end if;
  return null;
end
$$;
drop trigger if exists trg_orders_reactiva_mesa on public.orders;
create trigger trg_orders_reactiva_mesa
  after insert on public.orders
  for each row execute function public._trg_orders_reactiva_mesa();

-- Alta de una mesa libre. mesas.id es TEXT ('table-1') en el esquema base y
-- autogenerado en bases antiguas.
create or replace function public._mesa_crear(p_numero integer, p_zona public.zonas)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if (select data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'mesas' and column_name = 'id')
     in ('text', 'character varying') then
    insert into public.mesas (id, numero_mesa, estado, zona, zona_id, ultima_actualizacion)
    values ('table-' || p_numero, p_numero, 'libre', p_zona.nombre, p_zona.id, now());
  else
    insert into public.mesas (numero_mesa, estado, zona, zona_id, ultima_actualizacion)
    values (p_numero, 'libre', p_zona.nombre, p_zona.id, now());
  end if;
end
$$;

-- ── 4. Datos actuales: cada mesa a su zona + mesas base que falten ───────────
do $$
declare
  m record;
  z public.zonas;
  n integer;
begin
  for m in select numero_mesa, zona from public.mesas where zona_id is null order by numero_mesa loop
    z := public._zona_resolver(coalesce(nullif(public._zona_limpia(m.zona), ''), public._zona_por_defecto(m.numero_mesa)));
    update public.mesas set zona_id = z.id, zona = z.nombre where numero_mesa = m.numero_mesa;
  end loop;
  for n in select g from generate_series(1, 30) g
            where not exists (select 1 from public.mesas x where x.numero_mesa = g) loop
    perform public._mesa_crear(n, public._zona_resolver(public._zona_por_defecto(n)));
  end loop;
end $$;

-- ── 5. Operaciones del admin ─────────────────────────────────────────────────
create or replace function public._mesas_exigir_admin()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NO_AUTORIZADO' using errcode = '42501';
  end if;
end
$$;

-- Renombra una zona. p_actual = el nombre que veía el admin: si otro
-- dispositivo ya lo cambió, no se pisa ese cambio.
create or replace function public.zona_renombrar(p_zona uuid, p_actual text, p_nuevo text)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_nuevo text;
  z       public.zonas;
  otra    public.zonas;
begin
  perform public._mesas_exigir_admin();
  v_nuevo := public._zona_validar(p_nuevo);
  perform pg_advisory_xact_lock(hashtext('mesas_distribucion'));

  select * into z from public.zonas where id = p_zona for update;
  if not found then raise exception 'ZONA_NO_EXISTE'; end if;
  if z.nombre is distinct from p_actual then raise exception 'ZONA_CAMBIO'; end if;
  if z.nombre = v_nuevo then return v_nuevo; end if;

  perform 1 from public.mesas order by numero_mesa for update;

  select * into otra from public.zonas
   where public._zona_clave(nombre) = public._zona_clave(v_nuevo) and id <> p_zona;
  if found then
    if exists (select 1 from public.mesas where zona_id = otra.id and activa) then
      raise exception 'ZONA_DUPLICADA';
    end if;
    -- Zona vacía (ya no se ve en ninguna pantalla): cede su nombre
    update public.mesas set zona_id = p_zona where zona_id = otra.id;
    delete from public.zonas where id = otra.id;
  end if;

  update public.zonas set nombre = v_nuevo, updated_at = now() where id = p_zona;
  update public.mesas set zona = v_nuevo where zona_id = p_zona;
  return v_nuevo;
end
$$;

-- Agrega mesas a una zona (por ID) o a una zona nueva (por nombre). Todo o nada.
create or replace function public.mesas_agregar(p_zona uuid, p_zona_nueva text, p_numeros integer[])
returns text
language plpgsql security definer set search_path = public as $$
declare
  z public.zonas;
  n integer;
begin
  perform public._mesas_exigir_admin();
  if coalesce(cardinality(p_numeros), 0) not between 1 and 20
     or exists (select 1 from unnest(p_numeros) x where x is null or x not between 1 and 200)
     or (select count(distinct x) from unnest(p_numeros) x) <> cardinality(p_numeros) then
    raise exception 'CANTIDAD_INVALIDA';
  end if;
  if p_zona is null then p_zona_nueva := public._zona_validar(p_zona_nueva); end if;
  perform pg_advisory_xact_lock(hashtext('mesas_distribucion'));

  if p_zona is not null then
    select * into z from public.zonas where id = p_zona;
    if not found then raise exception 'ZONA_NO_EXISTE'; end if;
  else
    z := public._zona_resolver(p_zona_nueva);
  end if;

  perform 1 from public.mesas where numero_mesa = any(p_numeros) order by numero_mesa for update;
  if exists (select 1 from public.mesas where numero_mesa = any(p_numeros) and activa) then
    raise exception 'MESAS_YA_EXISTEN';
  end if;

  foreach n in array p_numeros loop
    update public.mesas
       set activa = true, zona = z.nombre, zona_id = z.id, estado = 'libre', ultima_actualizacion = now()
     where numero_mesa = n;
    if not found then perform public._mesa_crear(n, z); end if;
  end loop;
  return z.nombre;
end
$$;

-- Quita mesas. Todo o nada. Devuelve:
--   { ok: true }
--   { ok: false, motivo: 'OCUPADAS', mesas: [n…] }            → no se puede
--   { ok: false, motivo: 'RESERVAS', reservas: [{id, mesa, cliente, fecha}…] }
--       → requiere confirmar: se vuelve a llamar con esos IDs en p_reservas_ok
--         y esas reservas quedan "sin mesa asignada" (no se cancelan).
create or replace function public.mesas_quitar(p_numeros integer[], p_reservas_ok uuid[] default '{}')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_ocup integer[];
  v_res  jsonb;
  v_ids  uuid[];
begin
  perform public._mesas_exigir_admin();
  if coalesce(cardinality(p_numeros), 0) not between 1 and 200
     or exists (select 1 from unnest(p_numeros) x where x is null) then
    raise exception 'CANTIDAD_INVALIDA';
  end if;
  perform pg_advisory_xact_lock(hashtext('mesas_distribucion'));
  perform 1 from public.mesas where numero_mesa = any(p_numeros) order by numero_mesa for update;

  if (select count(*) from public.mesas where numero_mesa = any(p_numeros) and activa)
     <> (select count(distinct x) from unnest(p_numeros) x) then
    raise exception 'MESAS_CAMBIARON';
  end if;
  if not exists (select 1 from public.mesas where activa and numero_mesa <> all(p_numeros)) then
    raise exception 'ULTIMA_MESA';
  end if;

  select array_agg(m.numero_mesa order by m.numero_mesa) into v_ocup
    from public.mesas m
   where m.numero_mesa = any(p_numeros)
     and (m.estado <> 'libre'
          or exists (select 1 from public.mesas u where to_jsonb(u)->>'unida_a' = m.numero_mesa::text)
          or exists (select 1 from public.orders o
                      where o.table_number = m.numero_mesa and public._mesa_pedido_abierto(o.status)));
  if v_ocup is not null then
    return jsonb_build_object('ok', false, 'motivo', 'OCUPADAS', 'mesas', to_jsonb(v_ocup));
  end if;

  if to_regclass('public.reservas') is not null then
    select array_agg(r.id), jsonb_agg(jsonb_build_object(
             'id', r.id, 'mesa', r.mesa_numero, 'cliente', r.cliente_nombre, 'fecha', r.fecha_hora) order by r.fecha_hora)
      into v_ids, v_res
      from public.reservas r
     where r.mesa_numero = any(p_numeros)
       and r.estado in ('pendiente', 'confirmada')
       and r.fecha_hora >= date_trunc('day', now() at time zone 'America/Lima') at time zone 'America/Lima';
    if v_ids is not null then
      -- Incluye las que entraron después de que el admin vio la lista
      if not (v_ids <@ coalesce(p_reservas_ok, '{}')) then
        return jsonb_build_object('ok', false, 'motivo', 'RESERVAS', 'reservas', v_res);
      end if;
      update public.reservas set mesa_numero = null, updated_at = now() where id = any(v_ids);
    end if;
  end if;

  update public.mesas
     set activa = false, mesero_nombre = null, mesero_color = null, ultima_actualizacion = now()
   where numero_mesa = any(p_numeros);
  return jsonb_build_object('ok', true);
end
$$;

-- ── 6. Permisos ──────────────────────────────────────────────────────────────
revoke all on function public._zona_resolver(text)                    from public, anon, authenticated;
revoke all on function public._mesa_crear(integer, public.zonas)      from public, anon, authenticated;
revoke all on function public._trg_mesas_distribucion()               from public, anon, authenticated;
revoke all on function public._trg_orders_reactiva_mesa()             from public, anon, authenticated;
revoke all on function public._mesas_exigir_admin()                   from public, anon, authenticated;
revoke all on function public.zona_renombrar(uuid, text, text)        from public, anon;
revoke all on function public.mesas_agregar(uuid, text, integer[])    from public, anon;
revoke all on function public.mesas_quitar(integer[], uuid[])         from public, anon;
grant execute on function public.zona_renombrar(uuid, text, text)     to authenticated;
grant execute on function public.mesas_agregar(uuid, text, integer[]) to authenticated;
grant execute on function public.mesas_quitar(integer[], uuid[])      to authenticated;

notify pgrst, 'reload schema';

-- Verificación (opcional):
-- select m.numero_mesa, m.activa, m.estado, z.nombre from public.mesas m join public.zonas z on z.id = m.zona_id order by 1;

commit;
