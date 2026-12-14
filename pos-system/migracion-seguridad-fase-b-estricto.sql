-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN — SEGURIDAD FASE B: modo estricto (la clave pública ya no opera)
-- ══════════════════════════════════════════════════════════════════
-- Qué hace: a partir de aquí la clave anon (pública) YA NO puede leer ni
-- modificar pedidos, mesas, stock ni ventas. Solo pueden:
--   · el personal con cuenta del panel (admin, cajero…), y
--   · los teléfonos/tablets de mesero y cocina que ingresaron su PIN /
--     clave (sesión de dispositivo, ver migracion-seguridad-fase-a-sesiones.sql).
-- Además se apaga el PIN compartido "1414": cada mesero usa SU PIN.
--
-- EJECÚTALA SOLO CUANDO:
--   1. Ya corriste migracion-seguridad-fase-a-sesiones.sql.
--   2. Activaste Authentication → "Allow anonymous sign-ins" en Supabase.
--   3. Publicaste la versión nueva de la app (mesero.html / cocina.html /
--      panel) y probaste: login de mesero con PIN, enviar comanda, cobrar,
--      login de cocina y marcar listo.
--   4. Todos los meseros ACTIVOS tienen PIN propio (Panel → Ajustes →
--      Meseros). Si falta alguno, esta migración se detiene y dice cuál.
--
-- VOLVER ATRÁS (si algo falla en pleno servicio), en el SQL Editor:
--   update public.seguridad_config set modo_estricto = false, pin_compartido_permitido = true where id = 1;
--
-- Seguro de ejecutar más de una vez.
-- ══════════════════════════════════════════════════════════════════

do $$
declare
  v_sin_pin text;
begin
  if to_regclass('public.seguridad_config') is null then
    raise exception 'Primero ejecuta migracion-seguridad-fase-a-sesiones.sql';
  end if;

  if to_regclass('public.meseros') is not null and to_regclass('public.mesero_pins') is not null then
    select string_agg(m.name, ', ' order by m.name)
      into v_sin_pin
      from public.meseros m
     where m.active
       and not exists (select 1 from public.mesero_pins p where p.waiter_id = m.id);
    if v_sin_pin is not null then
      raise exception 'Estos meseros activos aún NO tienen PIN propio: %. Asígnales un PIN en Panel → Ajustes → Meseros (o desactívalos) y vuelve a ejecutar.', v_sin_pin;
    end if;
  end if;

  update public.seguridad_config
     set modo_estricto = true, pin_compartido_permitido = false, updated_at = now()
   where id = 1;
end $$;

-- Las funciones antiguas de verificación siguen disponibles (solo devuelven
-- sí/no y tienen límite de intentos), pero ya no dan acceso a nada: todo
-- dato exige la sesión de dispositivo.

notify pgrst, 'reload schema';

-- Verificación: debe mostrar modo_estricto = true
-- select * from public.seguridad_config;
