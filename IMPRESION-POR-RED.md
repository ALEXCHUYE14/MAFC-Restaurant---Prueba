# Impresión por red (Wi-Fi / LAN)

Permite que los meseros impriman comandas y pre-cuentas en tiketeras conectadas
al router, desde cualquier parte del local (incluso con datos móviles).
Si algo de esto no está funcionando, el sistema imprime por Bluetooth /
navegador como siempre: nunca se pierde una comanda.

## Qué se necesita

1. **Tiketeras con puerto de red** (Ethernet RJ45 o Wi-Fi) y protocolo ESC/POS,
   que impriman por el puerto 9100. Ejemplos: Epson TM-T20III / TM-m30,
   Xprinter XP-N160II LAN, 3nStar RPT008, Bixolon SRP-350. Mejor por cable.
2. **Una PC del local encendida durante el servicio** (puede ser la PC de caja).
   Ahí corre el *agente*, el programa que recibe los tickets de la nube y los
   manda a la tiketera. (Un celular no puede hacerlo: el navegador no tiene
   permiso de hablar directo con una impresora.)

## Pasos (una sola vez)

1. **IP fija para cada tiketera**: en el router, reserva una IP para cada una
   (ej. Cocina `192.168.1.50`, Barra `192.168.1.51`). La IP actual se ve
   imprimiendo la hoja de prueba de la tiketera (mantener FEED al encender).
2. **Supabase**: ejecuta `pos-system/migracion-mejoras-local.sql` en el SQL Editor.
3. **Panel admin → Ajustes → Impresión por red**:
   - Agrega cada tiketera (nombre, IP, papel). Marca una como **Principal**
     (recibe pre-cuentas y todo lo que no tenga categoría). A las demás asígnales
     categorías (ej. *Bebidas* → Barra).
   - Pulsa **Generar token del agente** y copia el texto que aparece.
4. **En la PC del local**:
   - Instala Node.js 18 o superior (https://nodejs.org, versión LTS).
   - Copia `print-agent.js` a una carpeta, por ejemplo `C:\AgenteImpresion`.
   - En esa carpeta crea `print-agent.config.json` y pega el texto copiado
     (hay un ejemplo en `print-agent.config.example.json`).
   - Abre una terminal en esa carpeta y ejecuta: `node print-agent.js`
   - Deja la ventana abierta. En el panel debe aparecer **"Activo · agente en línea"**.

## Si el ticket sale con letras raras o desordenado

Ajustes opcionales en `print-agent.config.json` (reinicia el agente después):

```json
"impresion": { "escpos": true, "codificacion": "cp850", "columnas": 0 },
"impresoras": { "192.168.1.60": { "escpos": false, "columnas": 32 } }
```

| Síntoma en el papel | Solución |
|---|---|
| Salen `E`, `!` o cuadraditos sueltos junto al texto | Ese equipo no entiende comandos ESC/POS: `"escpos": false` (para esa IP en `impresoras`). El ticket sale en texto plano, sin negrita ni letra grande. |
| Tildes/ñ salen como otros símbolos | `"codificacion": "ascii"` (imprime sin tildes) o `"latin1"`. |
| Líneas `====` con un `=` sobrante en la línea siguiente, precios que bajan de renglón | El ancho no coincide con el papel: `"columnas": 32` (58 mm) o `48` (80 mm). |

`"columnas": 0` usa el ancho elegido en el panel. Por defecto se imprime con
ESC/POS y página de códigos PC850 (tildes, ñ, ¿, ¡).

## Que arranque solo al prender la PC (Windows)

1. Crea en la carpeta un archivo `iniciar-agente.bat` con:
   ```
   cd /d C:\AgenteImpresion
   node print-agent.js
   ```
2. Presiona `Win + R`, escribe `shell:startup` y Enter.
3. Copia ahí un **acceso directo** a `iniciar-agente.bat`.

## Seguridad

- El token se guarda cifrado en la base de datos y se muestra **una sola vez**.
  No lo compartas. Si se filtra, genera uno nuevo en el panel (el anterior deja
  de funcionar al instante).
- `print-agent.config.json` está en `.gitignore`: nunca se sube al repositorio.
- El agente solo puede tomar trabajos de impresión e informar si salieron. Arma
  cada ticket con los datos reales del pedido: un teléfono no puede mandar a
  imprimir textos inventados.
