# Llevar el sistema a otra cuenta de Supabase

Este documento tiene dos partes:

- **Parte 1:** guía paso a paso para hacerlo tú mismo.
- **Parte 2:** un prompt completo para que un asistente de IA (Claude Code u otro) lo haga
  contigo sin romper nada.

> Regla de oro: en una cuenta **nueva** se pega **un solo archivo SQL**
> (`sql/INSTALACION-COMPLETA.sql`). No se pegan las migraciones sueltas una por una ni
> `sql/ACTUALIZACION.sql`, porque ya vienen dentro.

---

## Parte 1 — Guía paso a paso

### Antes de empezar, ten a mano

- Una cuenta de **Supabase** (supabase.com) y una de **Vercel** (vercel.com).
- Una copia del código en **GitHub** (un repositorio nuevo para este local).
- Un correo y una contraseña **nuevos** para el administrador. No reutilices los de otro
  local ni los que aparecen de ejemplo en el README.
- Opcional: una cuenta de **Nubefact** si vas a emitir boletas y facturas.

### Paso 1. Crear el proyecto en Supabase

1. supabase.com → **New project**.
2. Nombre: el del local. **Region: South America (São Paulo)**, la más cercana a Perú.
3. Define la **Database password**, guárdala en un lugar seguro y no la pegues en el código.
4. Espera a que el proyecto termine de crearse (1–2 minutos).

### Paso 2. Crear la base de datos (un solo archivo)

1. En el proyecto nuevo: menú izquierdo → **SQL Editor** → **New query**.
2. Abre `pos-system/sql/INSTALACION-COMPLETA.sql`, copia **todo** y pégalo.
3. Pulsa **Run**. Debe terminar en **Success**.
   - Si dice *"ESTA BASE YA TIENE EL SISTEMA"*: estás en un proyecto que ya tiene datos.
     Revisa que sea la cuenta nueva.
   - Si sale cualquier otro error: no se aplicó nada (corre en una sola transacción).
     Copia el mensaje y revísalo antes de volver a intentar.
4. Comprueba: **Table Editor** debe mostrar unas 32 tablas (orders, mesas, menu_items,
   comprobantes…).

### Paso 3. Ajustes de inicio de sesión

1. **Authentication** → **Sign In / Providers**.
2. En **User Signups**:
   - Activa **Allow anonymous sign-ins** (los celulares de los mozos y la tablet de cocina
     lo necesitan).
   - Deja **Allow new users to sign up** activado por ahora. Lo apagas en el paso 11.
3. **Save changes**.

### Paso 4. Crear el administrador

1. **Authentication** → **Users** → **Add user** → **Create new user**.
2. Escribe el correo y la contraseña nuevos y marca **Auto Confirm User**. Créalo.
3. Copia su **UID** (el código largo de la columna UID).
4. **SQL Editor** → **New query** → pega esto, cambiando los 3 datos → **Run**:

```sql
insert into public.users (id, email, name, role, avatar, color)
values ('PEGA-AQUI-EL-UID', 'correo@del-admin.com', 'Nombre del Admin', 'admin', '👑', '#f5a623');
```

Para un **cajero**, repite el paso con `'cashier'` en lugar de `'admin'`.

### Paso 5. Conectar el código a la cuenta nueva (un solo archivo)

1. En Supabase: **Project Settings** (engranaje) → **API Keys**. Copia la clave
   **Publishable** (empieza con `sb_publishable_`). En proyectos antiguos se llama
   **anon public**.
   - **Nunca** copies la **Secret** / **service_role**: esa no va en el código.
2. **Project Settings** → **Data API**: copia la **Project URL**
   (`https://XXXX.supabase.co`).
3. Abre **`pos-system/src/config/supabaseProject.js`** y cambia **solo** estas dos líneas:

```js
export const SUPABASE_URL = 'https://XXXX.supabase.co'
export const SUPABASE_KEY = 'sb_publishable_XXXXXXXX'
```

   Es el único lugar: panel, mesero, cocina, carta y pruebas leen de aquí. Si pones por
   error la clave secreta, la app se niega a arrancar.
4. Comprueba en la carpeta `pos-system`:

```bash
npm install
npm run build
npx playwright test
```

   Todo debe pasar. Luego guarda y sube los cambios a GitHub (commit y push).

### Paso 6. Publicar en Vercel

1. vercel.com → **Add New… → Project** → elige el repositorio de GitHub.
2. Configuración:
   - **Root Directory:** `pos-system`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. **Deploy**. Anota la dirección (por ejemplo `https://mi-local.vercel.app`).
4. Abre `https://mi-local.vercel.app/admin` y entra con el admin del paso 4.

### Paso 7. Configurar el local desde el panel (Ajustes)

En este orden:

1. **Datos del Negocio y Yape:** nombre, RUC/DNI, dirección, Yape y QR.
2. **Mesas del Local:** las mesas reales.
3. **Perfiles de Meseros:** crea o edita los mozos y **asigna un PIN a cada uno**. Los
   perfiles de ejemplo que no uses, desactívalos.
4. **Acceso de Cocina:** **cambia el usuario y la clave** (vienen `comanda` / `2026` de
   fábrica).
5. **Stock / Carta:** carga los platos, precios y fotos.
6. Precio por envase y minutos de alerta de cocina (en **Datos del Negocio**).
7. **Comandas:** elige "Pantalla de cocina + ticket" o "Solo tiquetera (sin pantalla)",
   según cómo trabaje la cocina del cliente. En modo solo tiquetera, prueba antes que la
   tiquetera imprima bien.
8. **Insumos:** si usas recetas, carga el **costo por unidad** de cada insumo para ver el
   margen en Reportes.

### Paso 8. Impresora de cocina por red (si la usas)

1. En la PC del local: copia `print-agent.js` y `print-agent.config.example.json` (están en la carpeta principal del repositorio, fuera de `pos-system`).
   Renombra el segundo a `print-agent.config.json`.
2. Panel → **Ajustes → Impresión por red** → **Generar token del agente**. Copia el token,
   que se muestra una sola vez.
3. En `print-agent.config.json` pon `supabaseUrl` y `anonKey` (los mismos del paso 5; la
   clave pública) y el `token`. Inícialo con `node print-agent.js` (ver
   `IMPRESION-POR-RED.md`, también en la carpeta principal).

### Paso 9. Probar todo (antes de cerrar la seguridad)

- Un mozo entra con **su PIN** en `/mesero.html`, abre una mesa y envía una comanda.
- La cocina entra en `/cocina.html` y marca el pedido como listo.
- La comanda se imprime.
- El mozo cobra (prueba también un pago mixto).
- La caja abre y cierra el turno; sale el PDF.
- La carta pública `/carta.html` muestra los platos.

### Paso 10. Activar la seguridad completa (fase B)

Hazlo solo si **todos** los mozos activos ya tienen PIN y el paso 9 salió bien.

1. **SQL Editor** → pega todo `pos-system/migracion-seguridad-fase-b-estricto.sql` → **Run**.
2. Si dice *"Estos meseros activos aún NO tienen PIN propio: …"*, asígnales PIN (o
   desactívalos) y vuelve a correrlo.
3. Repite las pruebas del paso 9.

Volver atrás en caso de emergencia (en **SQL Editor**):

```sql
update public.seguridad_config set modo_estricto = false, pin_compartido_permitido = true where id = 1;
```

### Paso 11. Cerrar el registro público

1. **Authentication** → **Sign In / Providers** → **User Signups**.
2. Apaga **Allow new users to sign up**. Deja encendido **Allow anonymous sign-ins**.
3. **Save changes** y comprueba enseguida que un mozo entra con su PIN.
   - Si ya no puede entrar, vuelve a encender **Allow new users to sign up**. Es seguro: una
     cuenta creada así no tiene ningún permiso en el sistema.

### Paso 12. Boletas y facturas (Nubefact, opcional)

Sigue `FACTURACION.md`. En resumen:

1. **Edge Functions** → **Deploy a new function** → **Via Editor** → nombre
   `emitir-comprobante` → pega `pos-system/supabase/functions/emitir-comprobante/index.ts`
   → **Deploy**.
2. **Edge Functions** → **Secrets**: `NUBEFACT_RUTA`, `NUBEFACT_TOKEN` y
   `ALLOWED_ORIGINS` (la dirección de Vercel del paso 6).
3. Panel → **Ajustes → Facturación electrónica**: series, IGV (confírmalo con el contador),
   activar → **Guardar**.
4. Primero prueba con la cuenta **DEMO** de Nubefact.

### Paso 13. Copias de seguridad automáticas

1. Supabase → botón **Connect** (arriba) → **Connection string** → **Session pooler**.
   Copia la cadena y reemplaza `[YOUR-PASSWORD]` por la contraseña del paso 1.
2. GitHub → el repositorio → **Settings → Secrets and variables → Actions → New
   repository secret**:
   - Nombre: `SUPABASE_DB_URL`
   - Valor: la cadena de conexión.
3. La copia diaria corre sola (ver `.github/workflows/backup-supabase.yml`).

### Lo que NO debes hacer

- No pegues las migraciones `migracion-*.sql` una por una en la cuenta nueva.
- No pegues `INSTALACION-COMPLETA.sql` en una base que ya tiene datos (el candado lo impide
  igual).
- No borres tablas desde **Table Editor**: todas las usa el sistema.
- No pongas la clave **secret / service_role**, la contraseña de la base ni el token de
  Nubefact en ningún archivo del código.
- No actives la fase B (paso 10) antes de que todos los mozos tengan PIN y la app nueva esté
  publicada.

### Si algo falla

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| El panel dice "Inicia sesión" y no entra | Falta la fila en `public.users` | Repite el paso 4.4 con el UID correcto |
| El mozo no puede entrar o enviar pedidos | Falta **Allow anonymous sign-ins**, o fase B sin PIN | Paso 3; o la línea de emergencia del paso 10 |
| Una pantalla muestra datos de otro local | `supabaseProject.js` con datos viejos, o Vercel sin volver a publicar | Paso 5 y luego volver a publicar en Vercel |
| "La función emitir-comprobante no está desplegada" | Falta el paso 12.1 | Desplegar la función |
| El agente de impresión no imprime | Token o URL del proyecto viejo | Paso 8 |

---

## Parte 2 — Prompt para un asistente de IA

Copia todo lo que está dentro del bloque y pégalo en una sesión nueva de Claude Code abierta en
la carpeta del proyecto. Rellena los datos entre `<…>`.

````text
Vas a llevar el sistema POS de restaurante de este repositorio a una cuenta NUEVA de Supabase y
a un proyecto nuevo de Vercel. Trabaja en español. Regla absoluta: no causar fallas, errores,
bugs ni vulnerabilidades en ninguna parte de la lógica del sistema. Ante cualquier duda de
negocio o paso irreversible, PREGÚNTAME antes de actuar.

## Contexto del sistema (léelo, no lo cambies sin motivo)
- Frontend React + Vite multipágina en pos-system/: panel admin (index.html, src/), mesero.html,
  cocina.html y carta.html (src-apps/*/main.jsx). Alias '@' = pos-system/src.
- Backend: Supabase (Postgres con RLS, funciones SECURITY DEFINER, Realtime, Storage, Auth con
  inicio anónimo para equipos de mesero/cocina y correo+contraseña para admin/cajero).
- La conexión a Supabase está SOLO en pos-system/src/config/supabaseProject.js (SUPABASE_URL y
  SUPABASE_KEY públicos). Todo lo demás la importa de ahí, incluidas las pruebas
  (tests/helpers/supabaseMock.js).
- Base de datos: las migraciones fuente son pos-system/supabase-schema.sql y
  pos-system/migracion-*.sql (+ pos-system/supabase/ejecutar_cierre_caja_total.sql).
  `npm run sql` (scripts/generar-sql.mjs) las une en el orden correcto en:
    · sql/INSTALACION-COMPLETA.sql → proyecto NUEVO y vacío (trae un candado que aborta si
      public.orders ya existe). Corre en una sola transacción.
    · sql/ACTUALIZACION.sql → solo para una base EXISTENTE (no se usa en una cuenta nueva).
  El orden está probado en Postgres de Supabase en Docker. No lo cambies sin volver a probarlo.
- migracion-seguridad-fase-b-estricto.sql NO va en la instalación: se corre al final, cuando
  todos los mozos activos tienen PIN (la propia migración lo verifica). Activa el modo
  estricto: la clave pública ya no lee ni escribe pedidos/mesas/stock/ventas.
- Facturación SUNAT: Edge Function pos-system/supabase/functions/emitir-comprobante/index.ts
  (Deno) + migracion-facturacion-nubefact.sql. El token de Nubefact va SOLO en los secretos de
  la función (NUBEFACT_RUTA, NUBEFACT_TOKEN, ALLOWED_ORIGINS). Ver FACTURACION.md.
- Documentación: MIGRAR-A-OTRA-CUENTA.md (guía), SEGURIDAD.md, FACTURACION.md,
  IMPRESION-POR-RED.md (raíz del repo), README.md. print-agent.js está en la raíz del repo.

## Datos de la cuenta nueva
- Project URL: <https://XXXX.supabase.co>
- Clave pública (Publishable / anon): <sb_publishable_...>
- Dirección de Vercel (cuando exista): <https://....vercel.app>
NUNCA me pidas ni escribas en archivos la clave secret/service_role, la contraseña de la base
ni el token de Nubefact.

## Tareas, en este orden
1. Revisión inicial (solo lectura): git status, que existan sql/INSTALACION-COMPLETA.sql,
   scripts/generar-sql.mjs, src/config/supabaseProject.js. Busca con grep cualquier URL
   *.supabase.co o clave sb_publishable_/eyJ... fuera de src/config/supabaseProject.js y
   print-agent.config.example.json; si hay alguna, repórtala y centralízala antes de seguir.
2. Ejecuta `npm run sql` desde pos-system y confirma que sql/INSTALACION-COMPLETA.sql quedó
   igual o solo cambió por migraciones nuevas. Si hay migraciones nuevas que no están en las
   listas TODAS/NUEVAS del script, agrégalas al final respetando dependencias y avísame.
3. Si Docker está disponible, prueba la instalación antes de que yo la pegue:
   docker run de public.ecr.aws/supabase/postgres (misma versión mayor que Supabase), crea con
   el usuario supabase_admin un stub de storage.buckets/storage.objects (en Supabase real ya
   existen), y corre sql/INSTALACION-COMPLETA.sql como usuario postgres con ON_ERROR_STOP.
   Debe terminar sin errores, y una segunda corrida debe fallar con el mensaje del candado.
   Prueba también: un mozo (authenticated sin fila en users) no ejecuta reporte_ventas ni
   fe_preparar_comprobante; anon en modo estricto no ve pedidos; un precio alterado en
   orders.items da PRECIO_INVALIDO. Borra el contenedor al terminar.
4. Cambia SOLO las dos constantes de src/config/supabaseProject.js por los datos nuevos.
   No toques nada más del código para esto.
5. `npx vite build` sin errores y `npx playwright test` en verde (si falla por carga de la
   máquina, repite con --workers=1 antes de concluir nada). No borres ni debilites pruebas
   para que pasen.
6. Explícame (no lo hagas tú) los pasos manuales en el panel de Supabase, en el orden de
   MIGRAR-A-OTRA-CUENTA.md: pegar INSTALACION-COMPLETA.sql, Allow anonymous sign-ins, crear el
   admin y su fila en public.users, Vercel (Root pos-system, build `npm run build`, output
   dist), Ajustes del panel (cambiar la clave de cocina por defecto comanda/2026, PIN de cada
   mozo), agente de impresión, fase B, cerrar el registro público, Nubefact y el secreto
   SUPABASE_DB_URL de los backups.
7. Haz commit solo cuando yo te lo pida, en una rama, nunca con secretos.

## Reglas de calidad y seguridad (obligatorias)
- Antes de cambiar una función, busca TODOS sus usos (src, src-apps, print-agent.js, *.sql).
- SQL nuevo: idempotente, con encabezado explicativo, SECURITY DEFINER con
  `set search_path = public` (o `public, extensions` si usa pgcrypto: en Supabase vive en el
  esquema extensions), `revoke all ... from public, anon, authenticated` y grants mínimos. Nada
  `to anon` sin justificarlo por escrito en SEGURIDAD.md. Cualquier rol se verifica DENTRO de
  la función con get_user_role().
- La app debe seguir funcionando si una migración aún no se ejecutó (detectar función o
  columna inexistente y degradar con aviso).
- Dinero en céntimos enteros; el servidor recalcula, nunca confía en totales del cliente.
- escHtml en todo HTML, sin caracteres de control en tickets, validar en cliente Y servidor.
- Guardas useRef contra doble clic; operaciones de varios pasos en UNA función SQL
  transaccional.
- Nunca borrar la cola offline (IndexedDB) con operaciones pendientes.
- No borrar ni fusionar tablas: todas se usan, y fusionarlas rompe RLS y código.
- Al terminar, entrégame: qué cambiaste (archivo:línea), resultado de build y pruebas, y la
  lista de pasos manuales pendientes.
````
