/* ══════════════════════════════════════════════════════════════════
   PROYECTO SUPABASE — ÚNICO lugar donde se define a qué base se conecta
   el sistema (panel admin, mesero.html, cocina.html, carta.html y las
   pruebas). Para llevar el sistema a otra cuenta, cambia SOLO estas dos
   líneas (ver MIGRAR-A-OTRA-CUENTA.md).

   Ambos datos son PÚBLICOS por diseño (van dentro de la app del
   navegador). La seguridad la dan las políticas RLS y las funciones de la
   base, no esconder esta clave. NUNCA pongas aquí la clave secreta
   (service_role / sb_secret_…): esa no va en ningún archivo de la app.

   Se dejan fijas a propósito (no import.meta.env) para que Vercel no
   inyecte valores de otro proyecto.
   ══════════════════════════════════════════════════════════════════ */
export const SUPABASE_URL = 'https://fvzosidupnnjowbbipbo.supabase.co'
export const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ2em9zaWR1cG5uam93YmJpcGJvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ4NjY4OTksImV4cCI6MjExMDQ0Mjg5OX0.3id3WPV4KdaCYJEMmwARkR45PaanLGEUlpofc45nFNk'

// "fvzosidupnnjowbbipbo" — identificador del proyecto (lo usan las pruebas)
export const SUPABASE_PROJECT_REF = new URL(SUPABASE_URL).hostname.split('.')[0]

if (/sb_secret_|service_role/i.test(SUPABASE_KEY)) {
  throw new Error('SUPABASE_KEY debe ser la clave PÚBLICA (publishable/anon), nunca la secreta')
}
