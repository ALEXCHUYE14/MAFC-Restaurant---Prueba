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
