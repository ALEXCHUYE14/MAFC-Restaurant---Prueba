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
