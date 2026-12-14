-- ══════════════════════════════════════════════════════════════════
-- REINICIAR-BASE.sql — BORRA todo el sistema de la base de Supabase
-- para volver a instalarlo con INSTALACION-COMPLETA.sql.
--
-- ⚠ IRREVERSIBLE: se pierden pedidos, mesas, carta, stock, caja, ventas,
--   comprobantes, meseros, PINs, configuración… TODO lo del esquema public.
--   Si hay datos que importan, haz antes un respaldo
--   (Database → Backups, o el workflow de backup).
--
-- Qué borra:
--   · Todas las tablas, vistas, funciones, secuencias y tipos de "public"
--     (no borra el esquema: se conservan sus permisos de Supabase, y no
--     toca nada que pertenezca a una extensión).
--   · Las 4 políticas de fotos (menu_images_*) en storage.objects.
--   (Al borrar las tablas salen solas de la publicación de Realtime.)
--
-- Qué NO toca:
--   · Las cuentas de inicio de sesión (Authentication → Users).
--   · El bucket "menu-images" y sus fotos (Supabase no deja borrarlas por
--     SQL; la instalación lo reutiliza sin problema).
--   · Los esquemas propios de Supabase (auth, storage, realtime, extensions…).
--
-- Guarda una copia de public.users (admin / cajeros) en el esquema
-- "respaldo_reinicio" para devolverla después de instalar (PASO 3 abajo).
--
-- Corre en UNA transacción: si algo falla, no se borra nada.
--
-- ══════════════════════════════════════════════════════════════════
-- CÓMO USARLO
--   PASO 0. Comprueba en el panel de Supabase que estás en el proyecto
--           correcto (fvzosidupnnjowbbipbo).
--   PASO 1. Cambia 'NO' por 'SI' en la línea de CONFIRMACIÓN de abajo.
--           SQL Editor → New query → pega TODO este archivo → Run.
--   PASO 2. New query → pega TODO sql/INSTALACION-COMPLETA.sql → Run.
--   PASO 3. New query → pega el bloque "RESTAURAR USUARIOS" del final
--           (quitándole los "--") → Run.
-- ══════════════════════════════════════════════════════════════════

begin;

-- ── CONFIRMACIÓN: cambia 'NO' por 'SI' ──────────────────────────────────────
select set_config('reinicio.confirmar', 'NO', true);

do $guarda$
begin
  if current_setting('reinicio.confirmar', true) is distinct from 'SI' then
    raise exception 'No se borró nada. Para confirmar, cambia ''NO'' por ''SI'' en la línea de CONFIRMACIÓN.';
  end if;
end
$guarda$;

-- ── 1. Respaldo de public.users (admin / cajeros) ───────────────────────────
create schema if not exists respaldo_reinicio;
revoke all on schema respaldo_reinicio from public, anon, authenticated;

do $respaldo$
begin
  if to_regclass('public.users') is not null then
    drop table if exists respaldo_reinicio.users;
    create table respaldo_reinicio.users as
      select id, email, name, role, avatar, color from public.users;
    revoke all on table respaldo_reinicio.users from public, anon, authenticated;
    raise notice 'Respaldo de public.users: % fila(s)', (select count(*) from respaldo_reinicio.users);
  else
    raise notice 'public.users no existe: no hay usuarios que respaldar';
  end if;
end
$respaldo$;

-- ── 2. Políticas de fotos en storage.objects ────────────────────────────────
do $storage$
declare p text;
begin
  foreach p in array array['menu_images_select_public', 'menu_images_insert_admin',
                           'menu_images_update_admin', 'menu_images_delete_admin'] loop
    execute format('drop policy if exists %I on storage.objects', p);
  end loop;
end
$storage$;

-- ── 3. Borrar todos los objetos del esquema public ──────────────────────────
do $borrar$
declare
  r record;
  n_tablas int := 0;
  n_func   int := 0;
begin
  -- Vistas y vistas materializadas
  for r in
    select c.relname, c.relkind from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm')
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
                         and d.objid = c.oid and d.deptype = 'e')
  loop
    if r.relkind = 'm' then
      execute format('drop materialized view if exists public.%I cascade', r.relname);
    else
      execute format('drop view if exists public.%I cascade', r.relname);
    end if;
  end loop;

  -- Tablas (y con ellas: triggers, políticas RLS, índices y Realtime)
  for r in
    select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'f')
       and not c.relispartition
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
                         and d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('drop table if exists public.%I cascade', r.relname);
    n_tablas := n_tablas + 1;
  end loop;

  -- Secuencias sueltas
  for r in
    select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
       and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
                         and d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('drop sequence if exists public.%I cascade', r.relname);
  end loop;

  -- Funciones, procedimientos y agregados
  for r in
    select p.proname, p.prokind, pg_get_function_identity_arguments(p.oid) as args
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
                         and d.objid = p.oid and d.deptype = 'e')
  loop
    if r.prokind = 'a' then
      execute format('drop aggregate if exists public.%I(%s) cascade', r.proname, r.args);
    else
      execute format('drop routine if exists public.%I(%s) cascade', r.proname, r.args);
    end if;
    n_func := n_func + 1;
  end loop;

  -- Tipos propios (enum, dominio, compuesto, rango)
  for r in
    select t.typname, t.typtype from pg_type t
      left join pg_class c on c.oid = t.typrelid
     where t.typnamespace = 'public'::regnamespace
       and (t.typtype in ('e', 'd', 'r') or (t.typtype = 'c' and c.relkind = 'c'))
       and not exists (select 1 from pg_depend d where d.classid = 'pg_type'::regclass
                         and d.objid = t.oid and d.deptype = 'e')
  loop
    if r.typtype = 'd' then
      execute format('drop domain if exists public.%I cascade', r.typname);
    else
      execute format('drop type if exists public.%I cascade', r.typname);
    end if;
  end loop;

  raise notice 'Borradas % tabla(s) y % función(es) de public', n_tablas, n_func;
end
$borrar$;

-- ── 4. Comprobación: public debe quedar vacío (salvo extensiones) ───────────
do $verifica$
declare quedan int;
begin
  select count(*) into quedan from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
                       and d.objid = c.oid and d.deptype = 'e');
  if quedan > 0 then
    raise exception 'Quedaron % tabla(s)/vista(s) en public: no se aplicó nada', quedan;
  end if;
end
$verifica$;

notify pgrst, 'reload schema';

commit;

-- ══════════════════════════════════════════════════════════════════
-- RESTAURAR USUARIOS — correr DESPUÉS de INSTALACION-COMPLETA.sql
-- (quita los "--" del inicio de cada línea, pega en una query nueva → Run)
-- Devuelve admin/cajeros cuya cuenta sigue existiendo en Authentication y
-- luego borra el respaldo.
-- ══════════════════════════════════════════════════════════════════
-- begin;
-- insert into public.users (id, email, name, role, avatar, color)
-- select r.id, r.email, r.name, r.role, r.avatar, r.color
--   from respaldo_reinicio.users r
--  where exists (select 1 from auth.users a where a.id = r.id)
-- on conflict (id) do nothing;
-- drop schema respaldo_reinicio cascade;
-- commit;
-- select id, email, role from public.users;   -- comprobar
