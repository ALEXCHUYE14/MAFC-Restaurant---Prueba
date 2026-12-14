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
