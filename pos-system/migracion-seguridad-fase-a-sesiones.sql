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
