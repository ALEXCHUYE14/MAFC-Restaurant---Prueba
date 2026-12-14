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
