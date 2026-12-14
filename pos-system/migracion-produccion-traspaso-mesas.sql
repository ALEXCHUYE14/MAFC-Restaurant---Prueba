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
