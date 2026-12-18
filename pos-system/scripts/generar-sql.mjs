// Genera los DOS archivos SQL para pegar en Supabase → SQL Editor:
//
//   sql/INSTALACION-COMPLETA.sql  → cuenta/proyecto NUEVO y vacío (todo el sistema)
//   sql/ACTUALIZACION.sql         → tu base ACTUAL (solo los cambios nuevos)
//
// Uso:  npm run sql
//
// Cada archivo corre en UNA transacción: si algo falla, no se aplica nada.
// Las migraciones sueltas (migracion-*.sql) siguen siendo la fuente; este
// script solo las une en el ORDEN correcto (probado en una base Postgres de
// Supabase en Docker). Para agregar una migración nueva: súmala al final de
// TODAS y también de NUEVAS, y vuelve a correr `npm run sql`.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const TODAS = [
  'supabase-schema.sql',
  'migracion-egresos-stock.sql',
  'migracion-catalogo-crud.sql',
  'migracion-comanda-rondas.sql',
  'migracion-caja-global-egresos.sql',
  'migracion-storage-imagenes.sql',
  'migracion-seguridad-pines-sesiones.sql',
  'migracion-endurecer-rls.sql',
  'migracion-auditoria.sql',
  'migracion-evaluaciones-mesero.sql',
  'migracion-reservas.sql',
  'migracion-config-negocio.sql',
  'migracion-mesas-meseros.sql',
  'migracion-pago-mixto.sql',
  'migracion-rondas-atomicas.sql',
  'migracion-descuento-stock.sql',
  'migracion-stock-alertas-ingresos.sql',
  'migracion-insumos-recetas.sql',
  'migracion-acceso-cocina.sql',
  'migracion-seguridad-auditoria.sql',
  'migracion-tamanos-platos.sql',
  'migracion-mejoras-local.sql',
  'migracion-cierres-turno.sql',
  'migracion-produccion-traspaso-mesas.sql',
  'migracion-cobro-offline.sql',
  'supabase/ejecutar_cierre_caja_total.sql',
  'migracion-seguridad-cierre-caja.sql',
  'migracion-seguridad-fase-a-sesiones.sql',
  'migracion-cocina-alertas.sql',
  'migracion-reportes.sql',
  'migracion-facturacion-nubefact.sql',
  'migracion-modo-solo-tiquetera.sql',
  'migracion-validar-tamanos.sql',
  'migracion-zonas-mesas.sql',
]

// Las que tu base actual todavía NO tiene (todas se pueden repetir sin daño)
export const NUEVAS = [
  'migracion-seguridad-cierre-caja.sql',
  'migracion-seguridad-fase-a-sesiones.sql',
  'migracion-cocina-alertas.sql',
  'migracion-reportes.sql',
  'migracion-facturacion-nubefact.sql',
  'migracion-modo-solo-tiquetera.sql',
  'migracion-validar-tamanos.sql',
  'migracion-zonas-mesas.sql',
]

const GUARDA_NUEVA = `-- Candado: este archivo es SOLO para un proyecto vacío.
do $guarda$
begin
  if to_regclass('public.orders') is not null then
    raise exception 'ESTA BASE YA TIENE EL SISTEMA. No uses INSTALACION-COMPLETA.sql aquí: usa ACTUALIZACION.sql';
  end if;
end
$guarda$;
`

const GUARDA_ACTUAL = `-- Verificación previa: la base debe tener lo que estas migraciones necesitan.
do $guarda$
declare
  faltan text[] := array[]::text[];
  t text;
begin
  foreach t in array array['public.orders','public.mesas','public.users','public.negocio_config',
                           'public.menu_items','public.insumos','public.recetas'] loop
    if to_regclass(t) is null then faltan := faltan || t; end if;
  end loop;
  if to_regprocedure('public.get_user_role()') is null then faltan := faltan || 'public.get_user_role()'; end if;
  if array_length(faltan, 1) > 0 then
    raise exception 'Faltan objetos previos: %. Esta base no tiene todas las migraciones anteriores (usa INSTALACION-COMPLETA.sql en un proyecto nuevo, o corre las migraciones que faltan).', array_to_string(faltan, ', ');
  end if;
end
$guarda$;
`

function armar(titulo, descripcion, archivos, guarda) {
  let out = `-- ══════════════════════════════════════════════════════════════════
-- ${titulo}
-- ${descripcion}
--
-- Cómo usarlo: Supabase → SQL Editor → New query → pegar TODO → Run.
-- Corre en UNA transacción: si algo falla no se aplica nada (se puede
-- corregir y volver a correr).
-- Archivo GENERADO por scripts/generar-sql.mjs — no lo edites a mano.
-- Incluye, en este orden:
${archivos.map((f, i) => `--   ${String(i + 1).padStart(2, ' ')}. ${f}`).join('\n')}
-- ══════════════════════════════════════════════════════════════════

begin;

${guarda}
`
  for (const f of archivos) {
    const sql = readFileSync(resolve(ROOT, f), 'utf8').replace(/^﻿/, '')
    if (/^\s*(begin|commit|rollback)\s*;/im.test(sql)) throw new Error(`${f} trae begin/commit propio`)
    out += `\n-- ┌──────────────────────────────────────────────────────────────────\n-- │ ${f}\n-- └──────────────────────────────────────────────────────────────────\n${sql.trimEnd()}\n`
  }
  out += '\ncommit;\n'
  return out
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(resolve(ROOT, 'sql'), { recursive: true })
  writeFileSync(resolve(ROOT, 'sql/INSTALACION-COMPLETA.sql'), armar(
    'INSTALACION-COMPLETA.sql — sistema completo en un proyecto Supabase NUEVO',
    'Todas las tablas, funciones, permisos y seguridad. NO usar en una base con datos.',
    TODAS, GUARDA_NUEVA))
  writeFileSync(resolve(ROOT, 'sql/ACTUALIZACION.sql'), armar(
    'ACTUALIZACION.sql — cambios nuevos para la base que YA está en uso',
    'Seguridad (sesiones de dispositivo, cierre de caja), alertas de cocina, reportes y facturación Nubefact.',
    NUEVAS, GUARDA_ACTUAL))
  console.log('Generados: sql/INSTALACION-COMPLETA.sql y sql/ACTUALIZACION.sql')
}
