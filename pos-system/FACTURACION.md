# Facturación electrónica (SUNAT) con Nubefact

Boletas y facturas desde el panel: **Pedidos → tarjeta de un pedido cobrado → "Comprobante
electrónico"**. Caja y admin emiten; solo el admin anula.

## Cómo funciona

```
Panel (caja/admin) ──► Edge Function "emitir-comprobante" ──► Nubefact ──► SUNAT
                            │  verifica rol admin/cajero
                            │  fe_preparar_comprobante(): arma montos desde el pedido
                            └► guarda resultado en la tabla "comprobantes"
```

- El **token de Nubefact solo vive en los secretos de la Edge Function**. No está en la base,
  ni en el código, ni en el navegador.
- Los montos los calcula el servidor desde el pedido guardado (platos + envases) y deben
  cuadrar al céntimo con lo cobrado; si no cuadran, no se emite.
- Numeración por serie sin duplicados aunque dos cajas emitan a la vez. Un número que
  Nubefact rechazó por datos inválidos se reutiliza (no deja huecos).
- Si se corta internet al emitir, el comprobante queda "Sin confirmar" con su número
  reservado; **Reintentar** consulta a Nubefact primero, así nunca se duplica.
- Un pedido no puede tener dos comprobantes vigentes.

## Puesta en marcha (una sola vez)

1. **Base de datos:** corre `sql/ACTUALIZACION.sql` (ya incluye
   `migracion-facturacion-nubefact.sql`).
2. **Nubefact:** en tu cuenta, menú *API (Integración)*, copia la **RUTA** y el **TOKEN**.
   Empieza con la cuenta/RUTA **de pruebas** (DEMO) y cambia a la real cuando todo salga bien.
3. **Crear la función** (elige una forma):
   - Panel de Supabase → *Edge Functions* → *Deploy a new function* → *Via Editor* →
     nombre `emitir-comprobante` → pega el contenido de
     `supabase/functions/emitir-comprobante/index.ts` → *Deploy*.
   - O desde esta carpeta (`pos-system`):
     `npx supabase login` y luego
     `npx supabase functions deploy emitir-comprobante --project-ref <REF_DEL_PROYECTO>`
   Deja activado **Verify JWT** (viene así por defecto).
4. **Secretos:** Supabase → *Edge Functions* → *Secrets* → agrega:
   - `NUBEFACT_RUTA` = la RUTA (empieza con `https://api.nubefact.com/…`)
   - `NUBEFACT_TOKEN` = el TOKEN
   - `ALLOWED_ORIGINS` = la dirección del panel, p. ej. `https://tu-sistema.vercel.app`
     (opcional, pero recomendado)
5. **Ajustes → Facturación electrónica** (como admin): series (`B001`, `F001` o las que te dio
   Nubefact), el número inicial si ya emitiste antes con esa serie, el **IGV** (confírmalo con
   tu contador: los restaurantes MYPE pueden tener tasa reducida) y el formato del PDF. Marca
   **Emitir boletas y facturas** y guarda.
6. Prueba: cobra un pedido y emite una boleta con la cuenta DEMO; abre el PDF.

## Reglas que aplica el sistema

| Caso | Regla |
|---|---|
| Boleta sin documento | Permitida solo por debajo de S/ 700 (SUNAT) |
| Boleta con DNI | 8 dígitos + nombre |
| Carnet de extranjería / pasaporte | 4–15 letras o números + nombre |
| Factura | RUC de 11 dígitos (empieza en 10, 15, 16, 17 o 20) + razón social |
| Pedido no cobrado o anulado | No se puede emitir |
| Anular | Solo admin, con motivo; se envía la comunicación de baja a SUNAT |

## Si algo falla

- *"La función emitir-comprobante no está desplegada"*: falta el paso 3.
- *"Falta configurar NUBEFACT_RUTA / NUBEFACT_TOKEN"*: falta el paso 4, o la RUTA no es
  de nubefact.com.
- *"Sin confirmar"*: pulsa **Reintentar** cuando vuelva internet.
- *"El total del pedido no cuadra"*: el pedido tiene un precio con más de 2 decimales o una
  cantidad no entera; corrígelo antes de emitir.
