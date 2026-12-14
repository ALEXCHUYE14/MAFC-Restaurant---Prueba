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
