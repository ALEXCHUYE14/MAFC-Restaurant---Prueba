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
