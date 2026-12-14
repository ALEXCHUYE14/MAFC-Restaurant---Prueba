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
