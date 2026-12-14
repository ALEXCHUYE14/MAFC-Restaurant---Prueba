# Seguridad — accesos públicos, sesiones de dispositivo y despliegue

Este documento acompaña a las migraciones `migracion-seguridad-*.sql`. Explica qué
puede hacer cada tipo de cliente, por qué quedan algunos permisos para `anon` y en
qué orden se despliega todo.

## 1. Quién es quién

| Cliente | Cómo se autentica | Rol en Postgres |
|---|---|---|
| Admin / Caja (panel) | Correo + contraseña (Supabase Auth) | `authenticated` con fila en `users` (`get_user_role()` = admin/cashier) |
| Mesero (mesero.html) | Inicio de sesión **anónimo** del dispositivo + `abrir_sesion_mesero(waiter_id, pin)` | `authenticated` sin fila en `users`, con sesión en `sesiones_dispositivo` |
| Cocina (cocina.html) | Anónimo + `abrir_sesion_cocina(usuario, clave)` | Igual que mesero, rol `cocina` |
| Carta QR (carta.html) | Ninguna | `anon` (solo lectura del menú) |
| Agente de impresión (print-agent.js) | Token propio del agente | `anon` + token validado dentro de la función |

`_puede_operar()` = staff (admin/cajero) **o** sesión de dispositivo vigente. En fase A
(`modo_estricto = false`) también acepta `anon` para que los dispositivos que aún no se
actualizaron sigan funcionando. En fase B (`modo_estricto = true`) `anon` ya no escribe nada.

## 2. Ajustes del proyecto Supabase (hacerlo a mano en el panel)

1. **Authentication → Sign In / Providers → Allow anonymous sign-ins: ACTIVADO.**
   Los meseros y la cocina lo necesitan para abrir su sesión de dispositivo.
2. **Authentication → Sign In / Providers → Allow new users to sign up: DESACTIVADO.**
   Así nadie puede crearse una cuenta con correo. Las cuentas de admin/cajero se crean
   desde el panel de Supabase (Authentication → Users → Add user) y luego su fila en `users`.
   - Verificar después de cambiarlo que un mesero todavía puede entrar con su PIN: según la
     versión de Supabase, desactivar el registro puede bloquear también los anónimos. Si pasa,
     volver a activar el registro y dejar activada la protección de **CAPTCHA**/límites de
     Auth; una cuenta creada por correo no tiene fila en `users`, así que de todos modos
     no obtiene ningún permiso (`get_user_role()` devuelve NULL y `_es_staff()` es falso).
3. **Authentication → Rate limits:** dejar los valores por defecto o más bajos para
   inicios anónimos (cada dispositivo crea un usuario anónimo al iniciar sesión).
4. Limpieza opcional: los usuarios anónimos se acumulan en `auth.users`. Se pueden borrar
   los que tengan más de 30 días sin actividad desde Authentication → Users.

## 3. Revisión de cada permiso a `anon` (justificación)

Todas las funciones son `SECURITY DEFINER` con `search_path` fijo.

| Función | Por qué la puede llamar `anon` | Protección |
|---|---|---|
| `verify_mesero_pin`, `mesero_pin_configured` | Pantallas de login antiguas (antes de actualizar el dispositivo) | Bloqueo por intentos fallidos; no devuelve el PIN |
| `verify_cocina_login`, `cocina_sesion_vigente` | Login de cocina antiguo | Igual; la versión de acceso invalida sesiones viejas |
| `mi_sesion_dispositivo` | La app pregunta si la fase A existe **antes** de iniciar sesión anónima | Solo devuelve la sesión del propio `auth.uid()` (nada para `anon`) |
| `_puede_operar`, `_es_staff`, `_es_anon` | Las políticas RLS las evalúan con el rol del que consulta | Solo devuelven booleanos |
| `impresion_red_activa` | Saber si hay impresora de red antes de elegir Bluetooth | Solo devuelve un booleano |
| `agente_tomar_trabajos`, `agente_resultado` | El agente de impresión no inicia sesión | Exigen el token del agente (hash guardado en la base) |
| `append_order_round`, `set_order_round_status`, `orders_rounds_status`, `marcar_items_listos`, `deduct_order_round_stock`, `encolar_impresion`, `estado_impresion`, `unir_mesas`, `separar_mesa`, `registrar_cobro_mesero` | Usadas por mesero/cocina | Envueltas por `_seg_envolver`: exigen `_puede_operar()`. En fase B, `anon` queda fuera |

`registrar_cobro_mesero` además valida en el servidor cada precio contra la carta
(trigger `trg_0_orders_precios`: precio = el ya guardado o el de `menu_items`/tamaño
vigente; si no, `PRECIO_INVALIDO`) y el total lo recalcula `trg_a_orders_envases`.

Tablas: se borraron todas las políticas `using (true)` de escritura en `orders`, `mesas`,
`tables`, `inventory`, `ventas_meseros` y `mesero_sesiones`; las nuevas (`seg_*`) exigen
`_puede_operar()`. Siguen siendo de lectura pública solo `menu_items`, `negocio_config`,
`meseros` (sin PIN), `caja_estado` y `mesas` (estado libre/ocupada), que usa la carta.

## 4. Funciones para usuarios autenticados: control de rol

Toda función con `grant ... to authenticated` que modifica datos de caja, stock o
configuración comprueba `get_user_role()` dentro. Se revisaron todas; los únicos casos sin
control eran:

- `cerrar_turno_caja` → ahora envuelta: solo `admin` o `cashier`.
- `ejecutar_cierre_caja_total` y las antiguas `cerrar_caja_reset*` → solo `admin`; las
  antiguas ya no se pueden ejecutar desde la app (revocadas a `public/anon/authenticated`).
- `deduct_insumos_venta` → no hace nada (devuelve 0); se deja por compatibilidad.
- `reporte_ventas` (nueva) → solo `admin`.
- `fe_preparar_comprobante`, `fe_registrar_respuesta`, `fe_preparar_anulacion` → solo
  `service_role` (la Edge Function, que antes verifica rol admin/cajero).

## 5. Orden de despliegue

1–2. Pega **`sql/ACTUALIZACION.sql`** en Supabase → SQL Editor (incluye, en orden,
   `migracion-seguridad-cierre-caja.sql`, `migracion-seguridad-fase-a-sesiones.sql`,
   alertas de cocina, reportes y facturación). En un proyecto nuevo y vacío usa
   **`sql/INSTALACION-COMPLETA.sql`** en su lugar. Ambos se regeneran con `npm run sql`.
3. En Supabase: activar **anonymous sign-ins** (punto 2.1).
4. Publicar la app nueva (admin, mesero, cocina) y **actualizar print-agent.js** en la PC
   del local (versión 1.2.0: imprime teléfono y dirección en Delivery).
5. Probar: mesero entra con PIN, envía ronda, cobra; cocina entra y marca listo; caja cierra.
6. Asignar PIN a **todos** los meseros activos (Ajustes → Perfiles de meseros).
7. `migracion-seguridad-fase-b-estricto.sql` (falla a propósito si algún mesero activo no
   tiene PIN y lista sus nombres).
8. Desactivar el registro público (punto 2.2) y comprobar que los meseros siguen entrando.

Facturación electrónica: ver `FACTURACION.md` (Edge Function y secretos de Nubefact).

**Volver atrás de la fase B:** `update public.seguridad_config set modo_estricto = false;`

## 6. Riesgos conocidos que quedan

- Un dispositivo con sesión de cocina puede leer `orders.notes`, que en Delivery incluye
  teléfono y dirección del cliente (lo necesita para la comanda).
- Si el precio de un plato cambia en la carta con una mesa abierta, unir o traspasar esa mesa
  puede dar `PRECIO_INVALIDO` para los platos nuevos agregados con el precio viejo. Solución:
  cobrar o cerrar la mesa antes de cambiar precios, o volver a agregar el plato.
