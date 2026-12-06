# Integración con el sistema cashless (lado iPass)

El acuerdo entre los dos sistemas es el **contrato v1**, que vive en el repositorio de cashless:
`docs/integracion-ipass.md`. Es la fuente de verdad: si algo tiene que cambiar, se cambia primero allá. Aquí está lo
que hace iPass para cumplirlo.

## Configuración (solo el panel)

| Variable | Valor |
|---|---|
| `CASHLESS_URL` | `https://cashless.proshop.lat` |
| `CASHLESS_SECRET` | la **misma** clave que `IPASS_SECRET` en cashless (64 caracteres al azar) |

Generar la clave: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
Sin las dos variables, el panel no avisa nada y rechaza los pedidos de cashless con `401`.
En cashless, `IPASS_URL` es la URL del panel (no la del sitio).

## «Usa cashless»

`Event.cashless` (migración `20261205120000_eventos_cashless`). La casilla está en el formulario del evento (crear y
Configuración) y **solo la ve y la cambia iPass** (`staff.platform`); un organizador no la toca.

## Aviso a cashless (webhook)

`apps/admin/src/lib/cashless.ts` → `POST {CASHLESS_URL}/api/integracion/ipass/eventos`, firmado con HMAC-SHA256 de
`X-Ipass-Fecha + "." + cuerpo` (`cashlessSignature` en `packages/db/src/operations/cashless.ts`). Se manda con el
evento completo (`cashlessEvent`) cuando un evento con «Usa cashless»:

- se crea, se edita (título, casilla) o se le quita «Usa cashless» (este último se avisa con `cashless: false`);
- se publica, se envía a revisión, se aprueba, se rechaza o pasa a borrador;
- gana, cambia o pierde funciones (crear, editar horarios, duplicar, repetir noches, borrar);
- gana o pierde tipos de entrada: precio nuevo, fases, tipo de invitación, tipo para importar, borrar un precio o una
  sección sin ventas (hoy un tipo de entrada no se puede renombrar en iPass);
- se borra: se avisa como `CANCELLED` (en cashless nunca se borra, puede tener saldo).

### `tiposEntrada`

El evento lleva `tiposEntrada: [{ id, nombre }]`, igual en el aviso y en la lista: **todos** los `TicketType` de todas
sus funciones (también agotados, ocultos, sin venta o de una función cancelada), en el orden de las funciones y, dentro
de cada una, en el de la página del evento; `[]` si todavía no tiene. El aviso manda siempre la lista entera. Con eso
cashless arma un tipo de cliente por tipo de entrada y lo reconoce por el `id` aunque cambie el nombre.

Un evento con varias funciones tiene un tipo por función: tres noches con «General» mandan tres «General» con `id`
distinto.

Se envía con `after()` de Next, después de responder: si falla, lo guardado en iPass no cambia. Si cashless no responde
o responde 5xx, se reintenta a los 1, 5 y 30 minutos con el evento como esté en ese momento; un 401 o 400 no se
reintenta (revisar la clave o la hora del servidor). Los reintentos viven en la memoria del proceso: si el panel se
reinicia antes, el botón «Sincronizar con iPass» de cashless trae lo que falte.

## Pedidos de cashless

Entran con `Authorization: Bearer <CASHLESS_SECRET>` (comparación de tiempo constante). El proxy del panel las deja
pasar sin sesión; cada ruta verifica la clave.

- `GET /api/integracion/cashless/eventos` → `{ eventos: [...] }`: todos los eventos con «Usa cashless» (en cualquier
  estado), y los cancelados solo de los últimos 90 días.
- `GET /api/integracion/cashless/entradas/{codigo}?evento={Event.id}`: lee lo escaneado igual que la puerta (QR `TK1`,
  QR dinámico `TK2` vigente, código escrito con o sin guiones, código de otro proveedor importado). **No marca la
  entrada ni cuenta un ingreso.** Respuestas:
  - `200 { valida: true, codigo, motivo: null, titular: { nombre, doc, email }, tipoEntrada, funcion: { id, inicio } }`;
  - `200 { valida: false, motivo }` con `Otro evento`, `Anulada`, `Vencida`, `No pagada` (impresa sin vender),
    `Función cancelada`, `QR vencido: muestra el QR en vivo` o `QR no válido`;
  - `404 { valida: false, motivo: "No existe" }`.

Una entrada ya usada en la puerta sigue siendo válida para el canje: «una entrada, una manilla» lo controla cashless.

## Pruebas

- `packages/db/test/cashless.test.ts`: formato del evento y de la lista (con `tiposEntrada`), firma del aviso,
  reintentos, clave y canje (válida, otro evento, no existe, anulada).
- Probado de punta a punta el 5/12/2026 con el código real de cashless en local: aviso al crear, al agregar la fecha, al
  publicar, al cambiar el título y al quitar «Usa cashless»; reintento con cashless caído; «Sincronizar con iPass»; canje
  de una entrada por manilla (con su tipo y crédito), entrada repetida, de otro evento y que no existe.
- `tiposEntrada`, el 6/12/2026 en local con un receptor que verifica la firma como cashless: al marcar «Usa cashless»,
  al agregar un precio y al borrarlo llegó el evento con la lista entera de tipos; la lista con la clave también la trae.
