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
