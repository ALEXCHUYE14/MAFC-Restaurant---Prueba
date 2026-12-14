-- ══════════════════════════════════════════════════════════════════
-- MIGRACIÓN: TAMAÑOS DE PLATO (Fuente P. / Fuente M. / Fuente G. …)
-- ══════════════════════════════════════════════════════════════════
-- Qué agrega:
--   · menu_items.variants → lista de tamaños con su precio, p. ej.
--       [{"k":"p","label":"Fuente P.","price":20},
--        {"k":"m","label":"Fuente M.","price":25},
--        {"k":"g","label":"Fuente G.","price":30}]
--     null = plato normal de un solo precio (como hasta ahora).
--   · Al vender, cada tamaño viaja en el pedido como '<id del plato>~m'.
--     El descuento de Stock se hace sobre el plato base (lo que va antes
--     de '~'), así un mismo plato comparte su stock entre tamaños.
--
-- Nada cambia para los platos sin tamaños. Si esta migración NO se
-- ejecuta, el sistema funciona igual que antes (solo que el panel avisa
-- al intentar guardar un plato con tamaños).
--
-- Orden recomendado (todas seguras de ejecutar más de una vez):
--   1. migracion-insumos-recetas.sql   (receta por tamaño / anulación)
--   2. ESTE archivo
--
-- Cómo ejecutarla: Supabase → SQL Editor → New query → pegar todo → Run.
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Columna de tamaños ──────────────────────────────────────────────────
alter table public.menu_items add column if not exists variants jsonb;

alter table public.menu_items drop constraint if exists menu_items_variants_check;
alter table public.menu_items add constraint menu_items_variants_check check (
  variants is null
  or (jsonb_typeof(variants) = 'array' and jsonb_array_length(variants) between 1 and 4)
);

-- ── 2. Descuento de Stock: un tamaño descuenta del plato base ──────────────
-- (misma función de migracion-descuento-stock.sql; solo cambia cómo se lee
--  el id). La usan el POS del admin y el mesero (por ronda).
create or replace function public._deduct_menu_items(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_out jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then return '[]'::jsonb; end if;

  -- Bloquea los platos involucrados SIEMPRE ordenados por id: dos ventas
  -- simultáneas con varios platos en común bloquean en la misma secuencia
  -- y nunca quedan esperándose una a la otra (deadlock).
  perform 1
    from public.menu_items m
   where m.stock is not null
     and m.id in (
       select split_part(e->>'id', '~', 1)::uuid
         from jsonb_array_elements(p_items) e
        where jsonb_typeof(e) = 'object'
          and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     )
   order by m.id
   for update;

  with req as (
    -- '<uuid>~m' (plato con tamaño, migracion-tamanos-platos.sql) descuenta
    -- del plato base: se toma lo que va antes de '~'.
    select lower(split_part(e->>'id', '~', 1)) as id,
           sum(least(greatest(floor(coalesce((e->>'qty')::numeric, 0)), 0), 1000))::int as qty
      from jsonb_array_elements(p_items) e
     where jsonb_typeof(e) = 'object'
       and split_part(e->>'id', '~', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and (e->>'qty') ~ '^[0-9]+(\.[0-9]+)?$'
     group by 1
  ), upd as (
    update public.menu_items m
       set stock      = greatest(0, m.stock - r.qty),
           available  = case when m.stock - r.qty <= 0 then false else m.available end,
           updated_at = now()
      from req r
     where m.id = r.id::uuid
       and m.stock is not null
       and r.qty > 0
    returning m.id, m.name, m.stock
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'stock', stock)), '[]'::jsonb)
    into v_out
    from upd;

  return v_out;
end
$$;
revoke all on function public._deduct_menu_items(jsonb) from public, anon, authenticated;

notify pgrst, 'reload schema';
