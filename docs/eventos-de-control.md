# Eventos de control (privados, solo iPass)

Eventos que **no se venden**: iPass carga en el panel la lista de personas con su código de acceso (acreditaciones,
eventos corporativos, credenciales de prensa o de staff), los porteros asignados controlan el ingreso con la app de
puerta y, al terminar cada función, le llega a iPass el reporte de accesos completo por correo, con el Excel adjunto.

## Cómo se usa (panel)

1. **Crear**: Eventos → «+ Evento de control» (solo cuentas de iPass). Es el asistente de siempre, con estos cambios:
   el paso «Precios» se llama «Tipos de acceso» (sin precio, con su sección, reingreso y cómo se lee el código) y el
   último paso es «Activar» en vez de «Publicar». También se puede pasar un evento existente a «Evento de control»
   desde su ficha (Tipo de evento).
2. **Funciones**: cada función con día, hora de inicio y **hora de fin** (el reporte sale 30 minutos después del fin;
   sin hora de fin, 6 horas después del inicio).
3. **Tipos de acceso**: en cada función (Funciones → la función → Tipos de acceso). El cupo no se escribe: es la
   cantidad de accesos cargados de ese tipo, y se actualiza solo al importar o deshacer una importación.
4. **Importar accesos**: Evento → «Importar accesos» → «Descargar la plantilla de accesos». El Excel trae la hoja
   *Accesos* (con listas desplegables de tipos y funciones), *Instrucciones*, *Tipos de acceso*, *Puertas y porteros*,
   *Ejemplo* y *Listas*. Columnas: **Código de acceso\***, **Tipo de acceso\***, **Nombre\***, Carnet, Correo, Función
   (si hay más de una) y Butaca. Se sube en «Sube el archivo y revisa»: antes de cargar nada se ve cada fila con su
   error (código repetido, tipo que no existe, falta el código…). Con un solo error no se carga nada; se corrige el
   archivo y se vuelve a subir. Un lote se puede deshacer.
   - **Varias funciones (por ejemplo, una acreditación de dos días)**: cada persona lleva una fila por función, y puede
     repetir el mismo código y el mismo carnet en cada una. Los repetidos se revisan **dentro de cada función**: en
     la puerta, el código vale una vez por función.
   - Si después de bajar la plantilla cambia la hora de una función, la columna «Función» igual se empareja sola
     (mismo número, día y lugar). Si cambió algo más, se elige a mano en la ventana antes de revisar.
5. **Porteros**: Funciones → la función → pestaña «Porteros». Se asigna cada cuenta de portero (rol Portero) y,
   opcionalmente, su puerta. **Solo las cuentas asignadas ven el evento en la app**, aunque sean dueños o
   administradores de la organización.
6. **Activar**: el evento queda «Activo» y **recién ahí** los porteros asignados lo ven en la app (en borrador no lo
   ve nadie). Nunca aparece en la web, en «Mis entradas», en la boletería, en los promotores ni en los reportes de
   venta.
7. **Reporte de accesos**: Evento → «Reporte de accesos». Por función: cargados, ingresaron, no ingresaron,
   rechazados; por tipo, por puerta, por hora, por portero y por motivo de rechazo; y la lista de personas filtrable
   por estado. «Descargar Excel» trae tres hojas: *Resumen*, *Personas* (una fila por acceso, con primer y último
   ingreso, puerta, portero, salidas y rechazos) y *Lecturas* (cada lectura). Abajo se definen los **correos** que lo
   reciben (hasta 10). «Enviar ahora» lo manda en el momento (dice «parcial» si la función no terminó) y no reemplaza al
   automático.

8. **Que el cliente lo mire en vivo** (opcional): Clientes → «Nuevo cliente»; Usuarios → crear su cuenta con el rol
   «Cliente (solo lectura)»; y en el evento, Configuración → elegir el cliente → «Espacio del cliente» → marcar que puede
   verlo y guardar. Entra al mismo panel con su correo y ve **solo ese evento y solo para mirar**:
   - *Ingreso en vivo* (se actualiza cada 5 segundos): cuántos ingresaron, cuántos hay en cada zona, qué hizo cada portero
     (puerta, ingresos, rechazos y su última lectura) y las últimas 50 lecturas, aceptadas y rechazadas con su motivo.
   - *Reporte de accesos* por función, para imprimir o descargar en Excel.
   El acceso se cierra solo en la fecha indicada (por defecto, 24 horas después de la última función).

**Con manillas:** si el evento activa «Manillas con QR», cada acceso puede llevar además una manilla para las zonas
internas (VIP, camerinos). La plantilla suma la columna «Código de manilla» y el reporte, la relación entre ambos códigos.
Ver [manillas-con-qr.md](manillas-con-qr.md).

## Reporte automático por correo

- Lo envía el propio servidor del panel (`apps/admin/src/instrumentation.ts` → `lib/access-report-timer.ts`): revisa
  cada 5 minutos (la primera vez, un minuto después de arrancar) las funciones de control que ya terminaron hace 30
  minutos o más, que tienen accesos cargados y cuyo reporte no salió. **No hace falta una tarea programada en Coolify.**
- Cada función se envía **una sola vez** (se marca `accessReportSentAt` con una actualización atómica, así que dos
  procesos no lo mandan dos veces). Si el correo falla, vuelve a la fila y se reintenta hasta 5 veces; el estado se ve
  en la página del reporte.
- Destinatarios: los correos del evento; si no hay, el correo de contacto de iPass. Al crear el evento se pone el
  correo de quien lo crea.
- Para apagarlo en un servidor: `ACCESS_REPORTS_DISABLED=1`.
- Solo revisa funciones que empezaron en los últimos 4 días: si el panel estuvo caído más tiempo, el reporte de esas
  funciones se manda con «Enviar ahora».

## Permisos

- Crear un evento de control, activarlo, definir los correos y enviar el reporte: solo cuentas de iPass.
- Los nombres y carnets completos (en pantalla y en el Excel) los ven iPass y el cliente al que se le abrió el evento (es su
  propia lista); el resto ve iniciales.
- El **cliente** solo mira, y solo los eventos que tiene asignados con el espacio abierto. No puede importar, editar, asignar
  porteros, vincular manillas, leer entradas ni enviar el reporte. Al cerrarse el espacio deja de ver el evento.
- No aparece en los filtros de Ventas ni en Promociones (nunca tiene ventas).
- App de puerta y canje NFC: solo cuentas asignadas a la función y con el evento activo (en los eventos con venta,
  los dueños y administradores siguen viendo todas las funciones).

## Datos

Migración `20261217120000_eventos_de_control`: valor `CONTROL` en `EventMode`, `Event.accessReportEmails` y, en
`EventSession`, `accessReportSentAt` y `accessReportAttempts`. Se aplica en el pre-deploy de la **web**
(`db:deploy`): desplegar primero la web y después el panel.

## Pruebas

`packages/db/test/eventos-de-control.test.ts`: no se vende por ningún canal; código obligatorio, monto 0 y cupo igual a
lo importado (también al deshacer); en la app solo las cuentas asignadas; números del reporte; envío automático una
sola vez y con reintentos; sin reporte para funciones sin accesos o eventos con venta; en borrador no lo ve nadie en la
app; la misma credencial (código y carnet) en dos funciones se carga y entra una vez en cada una.
`packages/core/src/import-mapping.test.ts` y `import-tickets.test.ts`: repetidos por función.
