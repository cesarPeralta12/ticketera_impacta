import { MAX_IMPORT_ROWS } from "@ticketera/core";
import { prisma, type getImportContext } from "@ticketera/db";
import { ACCESS_METHOD_LABEL } from "@/lib/labels";
import { columnName, xlsx, type XlsxSheet } from "@/lib/xlsx";

type Context = Awaited<ReturnType<typeof getImportContext>>;

/** Columnas de la hoja «Accesos»: el título, si es obligatoria y qué va. El orden es el del archivo. */
export const CONTROL_COLUMNS = [
  { header: "Código de acceso*", note: "Obligatorio. Lo que lee el portero: el contenido del QR o del código de barras, o el código impreso. Único: no se repite en el archivo ni en el evento." },
  { header: "Tipo de acceso*", note: "Obligatorio. Uno de la lista (hoja «Tipos de acceso»). Se elige en la lista desplegable." },
  { header: "Nombre*", note: "Obligatorio. Nombre y apellido de la persona: lo ve el portero al leer el código." },
  { header: "Carnet", note: "Opcional. Carnet de identidad: el portero lo ve para comparar." },
  { header: "Correo", note: "Opcional. Solo queda en el reporte: iPass no le envía nada." },
  { header: "Función", note: "Si el evento tiene una sola función, déjala vacía. Si tiene varias, elígela de la lista." },
  { header: "Butaca", note: "Solo si el tipo de acceso es de una sección numerada (ej. F-12). Si no, vacía." },
  { header: "Código de manilla", note: "Opcional. El código del QR impreso en la manilla de esa persona: queda vinculada al cargar el archivo. Vacía: se vincula después en Boletería." },
] as const;
/** Solo la llevan los eventos con «Manillas con QR». */
const WRISTBAND_HEADER = "Código de manilla";

/**
 * Plantilla completa para importar los accesos de un evento de control: la hoja para llenar (con listas desplegables y
 * el código en formato texto), las instrucciones paso a paso, los tipos de acceso con cómo se leen, las puertas con sus
 * porteros, un ejemplo y las listas. Se sube en «Importar accesos» (el asistente reconoce estas columnas solo).
 */
export async function controlTemplate(event: { id: string; title: string; wristbandAccess: boolean }, context: Context): Promise<Uint8Array> {
  const columns = CONTROL_COLUMNS.filter((c) => c.header !== WRISTBAND_HEADER || event.wristbandAccess);
  const sessions = context.filter((s) => !s.cancelled);
  const typeNames = [...new Set(sessions.flatMap((s) => s.ticketTypes.filter((t) => t.qrMode === "STATIC").map((t) => t.name)))];
  const [assignments, loaded, gates] = await Promise.all([
    prisma.doorAssignment.findMany({
      where: { sessionId: { in: sessions.map((s) => s.id) } },
      select: { sessionId: true, user: { select: { name: true } }, accessPoint: { select: { name: true } } },
    }),
    prisma.ticket.groupBy({ by: ["ticketTypeId"], where: { sessionId: { in: sessions.map((s) => s.id) }, status: { in: ["VALID", "USED"] } }, _count: true }),
    prisma.accessPoint.findMany({
      where: { venue: { sessions: { some: { id: { in: sessions.map((s) => s.id) } } } } },
      orderBy: { name: "asc" },
      select: { name: true, venue: { select: { name: true } } },
    }),
  ]);
  const loadedOf = new Map(loaded.map((l) => [l.ticketTypeId, l._count]));
  const last = MAX_IMPORT_ROWS + 1;
  const col = (header: (typeof CONTROL_COLUMNS)[number]["header"]) => columnName(CONTROL_COLUMNS.findIndex((c) => c.header === header));

  const accesses: XlsxSheet = {
    name: "Accesos",
    header: true,
    rows: [columns.map((c) => c.header)],
    widths: [26, 24, 34, 14, 30, 44, 12, 26],
    // Código, carnet y manilla como texto: un código 000123 o de 16 dígitos no se convierte en número ni pierde ceros.
    textColumns: [0, 3, ...(event.wristbandAccess ? [7] : [])],
    lists: [
      ...(typeNames.length > 0
        ? [{ range: `${col("Tipo de acceso*")}2:${col("Tipo de acceso*")}${last}`, source: `Listas!$B$2:$B$${typeNames.length + 1}`, prompt: "Elige el tipo de acceso de la lista." }]
        : []),
      ...(sessions.length > 0
        ? [{ range: `${col("Función")}2:${col("Función")}${last}`, source: `Listas!$A$2:$A$${sessions.length + 1}`, prompt: sessions.length === 1 ? "Una sola función: puedes dejarla vacía." : "Elige la función de la lista." }]
        : []),
    ],
  };

  const steps: string[][] = [
    [`Importar accesos · ${event.title}`],
    [],
    ["Cómo llenarla"],
    ["1. Llena la hoja «Accesos»: una fila por persona. No cambies los títulos de la primera fila."],
    ["2. «Código de acceso»: el código que la persona ya tiene (el contenido de su QR o código de barras, o lo que está impreso)."],
    ["   Es lo que lee el portero en la puerta. No se puede repetir: si dos filas tienen el mismo código, se marcan con error."],
    ["   Si los códigos son números largos, pégalos en esa columna tal cual: ya tiene formato de texto y no se redondean."],
    ["3. «Tipo de acceso»: elígelo en la lista desplegable. Tiene que ser uno de la hoja «Tipos de acceso» (Prensa, Staff…)."],
    ["4. «Nombre» es obligatorio; «Carnet» y «Correo» son opcionales (iPass no le envía correos a nadie en un evento de control)."],
    [sessions.length > 1 ? "5. «Función»: elígela en la lista (este evento tiene varias funciones)." : "5. «Función»: el evento tiene una sola función, déjala vacía."],
    ["6. «Butaca»: solo para tipos de una sección numerada (ej. F-12). En las demás, vacía."],
    ...(event.wristbandAccess
      ? [["   «Código de manilla»: si ya sabes qué manilla lleva cada persona, pon el código de su QR. La manilla abre las zonas internas; el código de acceso, la puerta principal."]]
      : []),
    [`7. Hasta ${MAX_IMPORT_ROWS.toLocaleString("es-BO")} filas por archivo. Si son más, divídelo en varios archivos.`],
    [],
    ["Cómo subirla"],
    ["1. En el panel: el evento → «Importar accesos» → sube este archivo."],
    ["2. Elige cómo se leen los códigos en la puerta (QR o código de barras). El asistente reconoce las columnas solo; revísalas."],
    ["3. Antes de cargar nada ves cada fila con su error (código repetido, tipo que no existe, falta el nombre…). Mientras haya un error no se carga nada: corrige el archivo y vuelve a subirlo."],
    ["4. Al confirmar, el cupo de cada tipo de acceso queda igual a lo cargado. Puedes subir más archivos después: se suman."],
    ["5. Si te equivocaste, abre la importación y «Deshacer»: se anulan sus accesos (los que ya entraron quedan) y puedes volver a cargar el archivo corregido."],
    [],
    ["En la puerta"],
    ["• Solo los porteros asignados a la función ven el evento en la app de puerta (versión 1.8.0 o más nueva), y recién cuando iPass lo activa."],
    ["• Antes de abrir, cada portero entra a la función y descarga los accesos (así funciona también sin conexión)."],
    ["• Lee el código: aparece el nombre, el tipo y el carnet. Un código que no está cargado, ya usado o de otra función se rechaza."],
    [],
    ["El reporte"],
    ["• Al terminar cada función, iPass recibe por correo el reporte de accesos con este detalle en Excel: quién entró, a qué hora, por qué puerta y con qué portero, y quién no vino."],
    ["• También se ve y se descarga en el panel: el evento → «Reporte de accesos»."],
  ];
  const instructions: XlsxSheet = { name: "Instrucciones", rows: steps, widths: [140], boldRows: steps.flatMap((r, i) => (i === 0 || ["Cómo llenarla", "Cómo subirla", "En la puerta", "El reporte"].includes(r[0] ?? "") ? [i] : [])) };

  const methodText = (methods: string[]) => methods.map((m) => ACCESS_METHOD_LABEL[m as keyof typeof ACCESS_METHOD_LABEL] ?? m).join(" o ");
  const typeRows: (string | number)[][] = [["Función", "Tipo de acceso", "Sección", "Butaca", "Se lee con", "Cargados hasta hoy"]];
  for (const s of sessions) {
    for (const t of s.ticketTypes) {
      typeRows.push([
        s.label,
        t.name,
        t.section?.name ?? "",
        t.section?.seatingMode === "RESERVED" ? "Obligatoria" : "No lleva",
        t.qrMode === "DYNAMIC" ? "No se importa (QR dinámico)" : methodText(t.accessMethods),
        loadedOf.get(t.id) ?? 0,
      ]);
    }
  }
  if (typeRows.length === 1) typeRows.push(["Todavía no hay tipos de acceso: créalos en cada función antes de importar."]);
  const types: XlsxSheet = { name: "Tipos de acceso", header: true, rows: typeRows, widths: [44, 24, 22, 12, 26, 18] };

  const porterRows: string[][] = [["Función", "Portero", "Puerta"]];
  for (const s of sessions) {
    const own = assignments.filter((a) => a.sessionId === s.id);
    if (own.length === 0) porterRows.push([s.label, "Sin porteros asignados: nadie la ve en la app", ""]);
    for (const a of own) porterRows.push([s.label, a.user.name, a.accessPoint?.name ?? "Todas"]);
  }
  porterRows.push([], ["Puertas del recinto", "Recinto", ""], ...gates.map((g) => [g.name, g.venue.name, ""]));
  const porters: XlsxSheet = { name: "Puertas y porteros", header: true, rows: porterRows, widths: [44, 40, 20], boldRows: [porterRows.length - gates.length - 1] };

  const sampleType = typeNames[0] ?? "Prensa";
  const sampleSession = sessions.length > 1 ? sessions[0]!.label : "";
  const example: XlsxSheet = {
    name: "Ejemplo",
    header: true,
    rows: [
      columns.map((c) => c.header),
      ["ACR-0001", sampleType, "Ana Pérez", "4455667", "ana@correo.com", sampleSession, "", ...(event.wristbandAccess ? ["MN-0001"] : [])],
      ["ACR-0002", typeNames[1] ?? sampleType, "Luis Rojas", "", "", sampleSession, ""],
      ["7790001234567", sampleType, "Marta Quispe", "7788990", "", sampleSession, ""],
      [],
      ["Así se ve un archivo lleno. Esta hoja no se importa: llena la hoja «Accesos»."],
    ],
    widths: [26, 24, 34, 14, 30, 44, 12, 26],
  };

  const lists: string[][] = [["Funciones", "Tipos de acceso"]];
  const set = (row: number, colIndex: number, value: string) => {
    while (lists.length <= row) lists.push([]);
    lists[row]![colIndex] = value;
  };
  sessions.forEach((s, i) => set(i + 1, 0, s.label));
  typeNames.forEach((name, i) => set(i + 1, 1, name));
  const listSheet: XlsxSheet = { name: "Listas", header: true, rows: lists, widths: [50, 30] };

  // Columnas explicadas, al final de las instrucciones.
  steps.push([], ["Qué va en cada columna"], ...columns.map((c) => [`${c.header}: ${c.note}`]));
  instructions.boldRows!.push(steps.length - columns.length - 1);

  // «Accesos» va primero: es la que lee el asistente al subir el archivo.
  return xlsx([accesses, instructions, types, porters, example, listSheet]);
}

/** Nombre del archivo de la plantilla. */
export function controlTemplateName(event: { slug: string }) {
  return `accesos-${event.slug}`.replace(/[^a-z0-9-]/gi, "").slice(0, 60);
}

