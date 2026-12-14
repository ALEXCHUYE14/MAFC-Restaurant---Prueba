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
