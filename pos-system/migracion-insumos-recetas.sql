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
