-- ══════════════════════════════════════════════════════════════════
-- ACTUALIZACION.sql — cambios nuevos para la base que YA está en uso
-- Seguridad (sesiones de dispositivo, cierre de caja), alertas de cocina, reportes y facturación Nubefact.
--
-- Cómo usarlo: Supabase → SQL Editor → New query → pegar TODO → Run.
-- Corre en UNA transacción: si algo falla no se aplica nada (se puede
-- corregir y volver a correr).
-- Archivo GENERADO por scripts/generar-sql.mjs — no lo edites a mano.
-- Incluye, en este orden:
--    1. migracion-seguridad-cierre-caja.sql
--    2. migracion-seguridad-fase-a-sesiones.sql
--    3. migracion-cocina-alertas.sql
--    4. migracion-reportes.sql
--    5. migracion-facturacion-nubefact.sql
--    6. migracion-modo-solo-tiquetera.sql
--    7. migracion-validar-tamanos.sql
--    8. migracion-zonas-mesas.sql
-- ══════════════════════════════════════════════════════════════════

begin;

-- Verificación previa: la base debe tener lo que estas migraciones necesitan.
do $guarda$
declare
  faltan text[] := array[]::text[];
  t text;
begin
  foreach t in array array['public.orders','public.mesas','public.users','public.negocio_config',
                           'public.menu_items','public.insumos','public.recetas'] loop
    if to_regclass(t) is null then faltan := faltan || t; end if;
  end loop;
  if to_regprocedure('public.get_user_role()') is null then faltan := faltan || 'public.get_user_role()'; end if;
  if array_length(faltan, 1) > 0 then
    raise exception 'Faltan objetos previos: %. Esta base no tiene todas las migraciones anteriores (usa INSTALACION-COMPLETA.sql en un proyecto nuevo, o corre las migraciones que faltan).', array_to_string(faltan, ', ');
  end if;
end
$guarda$;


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
