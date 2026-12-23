# Manillas con QR (entrada + manilla)

En un evento con «Manillas con QR» cada persona tiene dos códigos vinculados:

- la **entrada** (QR, código de barras o código escrito) abre **solo la puerta principal**;
- la **manilla** (su QR impreso, o su chip NFC si lo tiene) abre **solo las zonas internas** que incluye el tipo de entrada.

El QR de la manilla viene impreso de fábrica: iPass no lo genera, solo lo vincula. La opción está apagada por defecto y en
los eventos que no la usan nada cambia. Sirve en eventos con venta y en [eventos de control](eventos-de-control.md).

## Cómo se usa (panel)

1. **Activar**: Evento → Configuración → «Manillas con QR». Una vez que hay manillas vinculadas ya no se puede apagar.
2. **Zonas**: Recintos → el recinto → «Zonas de acceso». Marcar «Zona interna» en las que se abren con la manilla (VIP,
   camerinos). Después, en «Puertas de acceso», elegir a qué zona da cada puerta. Una puerta sin zona, o que da a una zona
   no interna, es **principal**.
3. **Qué abre cada tipo**: en la función, en cada tipo, «Zonas que abre». Un tipo **sin ninguna zona elegida las abre
   todas**. Para que un tipo no pase a las internas, elegir solo la zona general (si no existe, crearla sin marcarla como
   interna).
4. **Revisar**: el Resumen del evento muestra por función qué lee cada puerta, qué tipos abren cada zona, cuántas manillas
   hay vinculadas y qué falta configurar.
5. **Vincular**, de tres formas:
   - **Una por una**: «Vincular manillas» (en el evento o en Boletería). Primero la entrada, después la manilla; con lector
     USB, cámara o escribiendo el código.
   - **Con la app iPass Canje (0.2.0 o posterior)**: «Canjear entrada», leer el QR de la entrada, «Leer la manilla» y leer el
     QR de la manilla. Necesita internet, el evento activo, la cuenta asignada a la función como portero y, en su ficha de
     Usuarios, el permiso «Puede vincular tarjetas y manillas a las entradas».
   - **Desde el Excel**: en «Importar», la columna «Código de manilla». Se revisa antes de cargar: manilla repetida, ya
     vinculada o con el mismo código que una entrada.
6. **Cambiar o dar de baja** (se perdió o se dañó): leer otra vez la entrada en «Vincular manillas» → «Cambiar la manilla»,
   o en la ficha de la entrada, «Dar de baja la manilla». La anterior deja de abrir en el momento.

**Antes de abrir puertas:** activar la opción y dejar las zonas configuradas, y recién entonces descargar la función en los
teléfonos. Si después cambia una puerta o una zona, hay que descargarla otra vez.

## Reglas

- Una manilla es de una sola entrada por función, y una entrada tiene una sola manilla vigente. El código necesita al menos
  4 letras o números; mayúsculas, espacios y guiones no importan («MN-0001» = «mn 0001»), y si el QR es un enlace se toma el
  código del final.
- La entrada en una zona interna, o la manilla en la puerta principal: **Puerta equivocada**, con las puertas que sí le
  corresponden.
- Manilla dada de baja o de una entrada anulada: **Anulada**. La de una entrada anulada se puede entregar a otra persona.
- El paso a una zona interna no gasta la entrada ni cuenta como ingreso: queda como «Cambio de zona». Se puede pasar las veces
  que haga falta. Si la zona tiene puerta de salida, hay que salir antes de volver a entrar.
- Si alguien pasa a una zona interna y su entrada no figura leída en la principal, pasa igual (la puerta principal puede estar
  sin internet) y el reporte lo marca «Sin ingreso principal».
- Aforo: si la zona tiene «Bloquear al llenarse», también vale para la manilla.
- Una entrada con manilla vinculada no se puede transferir: hay que dar de baja la manilla primero.

## Quién puede vincular

- Eventos con venta: las cuentas de boletería que ya podían vincular tarjetas NFC en esa función.
- Eventos de control: administradores de iPass desde el panel. En la app, solo las cuentas asignadas a la función.
- Todo queda en Seguridad: quién la vinculó, la cambió o la dio de baja y cuándo.

## Reportes

- **Reporte de accesos** (también en los eventos con venta que usan manillas) y su Excel: por persona, su manilla, cuándo y
  quién la vinculó, las anteriores, pasos por zonas internas, última zona y hora, y el aviso «Zona interna sin ingreso
  principal»; por lectura, si fue con la entrada o con la manilla y si la puerta es principal o interna; por zona, personas,
  pasos y rechazos. El correo automático lleva el resumen.
- **Entradas vendidas / Accesos cargados** y el buscador: muestran la manilla y buscan por su código.
- **Ficha de la entrada**: la manilla vigente, las anteriores y con qué se hizo cada lectura.
- **Ingresos en puerta** e **Ingreso en vivo**: dicen cuándo se leyó la manilla.

## App de puerta

No hace falta una versión nueva: con la **1.8.0 o posterior** alcanza. En la descarga (`/api/v1/sessions/:id/download`) cada
persona con manilla trae dos filas:

- la entrada, con su código de siempre;
- la manilla, con el código `QR-<código de la entrada>` y su clave en `externalKey` (y `NFC-<código>` para el chip, solo en
  puertas internas).

La fila que no corresponde a la puerta va con `mine: false`, y la app responde «Puerta equivocada» también sin internet.
`codeRules` incluye la regla con la que se limpia el QR de la manilla. En `POST /api/v1/scans` no cambia nada: se manda lo que
se leyó y el servidor decide.

**Límite conocido, solo sin internet:** en una zona sin puerta de salida, un teléfono sin conexión rechaza («Ya usada») la
segunda pasada de la misma manilla hasta que sincroniza. Con internet casi no se nota: la app sincroniza sola cada 15 segundos.

## App de canje

La función que usa manillas llega con `wristbands: true` en la lista de funciones de la app. Con eso, la app pregunta al
servidor por cada entrada leída y después vincula:

- `POST /api/v1/redeem` `{ sessionId, read }` → `{ ticket: { code, holder, document, type, seat, qrWristbands, currentWristband,
  nfc, currentUid, notice } }`. No cambia nada.
- `POST /api/v1/wristbands` `{ sessionId, code, wristband, replace? }` → `{ ok, code, wristband, replaced }`. Repetirlo con la
  misma manilla no hace nada. `replace` cambia la que ya tenía.
- Los errores llegan como `{ error, code, detail? }`: `error` es el texto para mostrar y `code`, el motivo (`IN_USE`,
  `ALREADY_LINKED`, `IS_TICKET`, `INVALID_CODE`, `NOT_ENABLED`, `FORBIDDEN`…).

El canje por NFC (`POST /api/v1/nfc-cards`) sigue igual, y una entrada puede tener las dos cosas.

## Datos

Migración `20261221120000_manillas_con_qr` (solo agrega): `Event.wristbandAccess`, `AccessZone.internal` (las zonas existentes de
nivel 2 o más quedan marcadas como internas; sin la opción activada no tiene efecto), la tabla `TicketWristband`, y
`credential` y `wristbandId` en `AccessScan`. Se aplica en el pre-deploy de la **web** (`db:deploy`): desplegar primero la web y
después el panel.

## Pruebas

- `packages/db/test/manillas-con-qr.test.ts`: vincular (también dos mostradores a la vez), validación en cada puerta, salida y
  aforo, importar y deshacer, reportes, permisos, transferencias y borrado. `test/app-validator.ts` repite la validación de la
  app para comprobar que el teléfono sin internet decide lo mismo que el servidor.
- `packages/core/src/qr-wristbands.test.ts` e `import-mapping.test.ts`: limpieza del código, tipo de puerta y columna del Excel.
