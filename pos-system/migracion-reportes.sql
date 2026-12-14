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
