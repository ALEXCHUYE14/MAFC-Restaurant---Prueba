-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: Alerta de stock bajo + ajustes/ingresos de stock ATÓMICOS
-- ══════════════════════════════════════════════════════════════════
-- Qué resuelve:
--   1. ALERTA DE STOCK BAJO — los productos de `menu_items` no tenían dónde
--      guardar el mínimo ("avísame cuando queden 6"), así que el contador
--      "Stock bajo" de la pestaña Stock nunca se activaba. Se agrega la
--      columna `alert_at` (nula = sin alerta).
--
--   2 y 3. INGRESOS Y AJUSTES SEGUROS — los botones +/- de Stock y el
--      "Sumar al stock" de Compras guardaban el número que se veía en
--      pantalla. Si en ese mismo segundo un mesero vendía, esa venta se
--      perdía del conteo. La función adjust_menu_stock() suma/resta DENTRO
--      de la base de datos en una sola operación (stock = stock + delta),
--      igual que ya lo hace el descuento por ventas.
--      · Nunca baja de 0; al llegar a 0 el producto queda "Agotado".
--      · Si el producto estaba AGOTADO POR STOCK (stock = 0) y entra
--        mercadería, vuelve a quedar disponible automáticamente.
--      · Solo el ADMIN puede llamarla (public.get_user_role()).
--
-- Requiere: migracion-catalogo-crud.sql (tabla menu_items) y
--           migracion-egresos-stock.sql (public.get_user_role).
-- Seguro de ejecutar más de una vez.
-- Si NO se ejecuta, todo sigue funcionando como antes: los +/- y Compras
-- usan el método anterior y el campo "Avisar ≤" muestra un aviso.
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Umbral de alerta por producto ───────────────────────────────────────
alter table public.menu_items add column if not exists alert_at integer;

do $$ begin
  alter table public.menu_items
    add constraint menu_items_alert_at_check check (alert_at is null or alert_at >= 0);
exception when duplicate_object then null; end $$;


-- ── 2. Ajuste atómico de stock (ingresos de compras y botones +/-) ─────────
-- p_delta > 0 suma (ingreso), p_delta < 0 resta (ajuste/merma).
-- Devuelve { id, stock, available } ya guardados.
create or replace function public.adjust_menu_stock(p_item_id uuid, p_delta integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id        uuid;
  v_stock     integer;
  v_available boolean;
begin
  if coalesce(public.get_user_role(), '') <> 'admin' then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_item_id is null or p_delta is null or p_delta = 0 or abs(p_delta) > 100000 then
    raise exception 'DELTA_INVALID';
  end if;

  update public.menu_items m
     set stock      = greatest(0, coalesce(m.stock, 0) + p_delta),
         available  = case
                        when greatest(0, coalesce(m.stock, 0) + p_delta) = 0 then false
                        when p_delta > 0 and m.stock = 0                    then true
                        else m.available
                      end,
         updated_at = now()
   where m.id = p_item_id
  returning m.id, m.stock, m.available
       into v_id, v_stock, v_available;

  if v_id is null then raise exception 'ITEM_NOT_FOUND'; end if;

  return jsonb_build_object('id', v_id, 'stock', v_stock, 'available', v_available);
end
$$;

revoke all on function public.adjust_menu_stock(uuid, integer) from public, anon;
grant execute on function public.adjust_menu_stock(uuid, integer) to authenticated;

-- Que la API (PostgREST) vea la columna y la función nuevas de inmediato
notify pgrst, 'reload schema';
