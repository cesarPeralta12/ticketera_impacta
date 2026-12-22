import { formatDateTime, formatTime } from "@ticketera/core";
import { accessReportRecipients, claimAccessReport, dueAccessReports, getAccessReport, releaseAccessReport, type AccessReport } from "@ticketera/db";
import { accessReportMessage, sendEmail, type AccessReportSummary } from "@ticketera/mail";
import { ACCESS_METHOD_LABEL, CREDENTIAL_LABEL, MOVEMENT_LABEL, SCAN_LABEL } from "@/lib/labels";
import { xlsx } from "@/lib/xlsx";

/**
 * Reporte de accesos de una función: el Excel con todo el detalle, el resumen del correo y el envío (automático al
 * terminar la función de un evento de control, o con «Enviar ahora»). Los datos salen de getAccessReport (@ticketera/db).
 */

const baseUrl = () => (process.env.ADMIN_URL ?? "http://localhost:3001").replace(/\/$/, "");

export const STATUS_LABEL = { ENTERED: "Ingresó", MISSING: "No ingresó", CANCELLED: "Anulado" } as const;

const methodLabel = (method: string | null) => (method ? (ACCESS_METHOD_LABEL[method as keyof typeof ACCESS_METHOD_LABEL] ?? (method === "MANUAL" ? "Código escrito" : method)) : "");
const scanLabel = (result: string) => SCAN_LABEL[result as keyof typeof SCAN_LABEL] ?? result;
const movementLabel = (movement: string | null) => (movement ? (MOVEMENT_LABEL[movement as keyof typeof MOVEMENT_LABEL] ?? movement) : "");
const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);

export function sessionLabel(report: AccessReport) {
  return `${formatDateTime(report.session.startsAt, report.session.timezone)} · ${report.session.venue}`;
}

/** Fecha y hora completa en la hora del recinto ("vie, 19 dic 2026, 21:04:33"). */
function moment(date: Date | null, timeZone: string) {
  if (!date) return "";
  return `${formatDateTime(date, timeZone)}:${formatTime(date, timeZone).slice(-2)}`;
}

/** Nombre del archivo: reporte-accesos-<evento>-<fecha>.xlsx */
export function accessReportFilename(report: AccessReport) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: report.session.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(report.session.startsAt);
  const title = report.event.title
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 50);
  return `reporte-accesos-${title || "evento"}-${day}.xlsx`;
}

/** «María Pérez» → «M. P.»; «1234567» → «•••567»: lo que ve quien no es de iPass (como en «Entradas vendidas»). */
export const maskName = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `${part[0]!.toUpperCase()}.`)
    .join(" ");
export const maskDocument = (doc: string | null) => (doc ? `•••${doc.slice(-3)}` : null);

/** El reporte sin nombres, carnets ni correos completos. */
export function maskAccessReport(report: AccessReport): AccessReport {
  return {
    ...report,
    people: report.people.map((p) => ({ ...p, name: maskName(p.name), document: maskDocument(p.document), email: p.email ? "•••" : null })),
    scans: report.scans.map((s) => ({ ...s, name: s.name ? maskName(s.name) : null })),
  };
}

/** El Excel del reporte: Resumen (con todas las tablas), Personas (una fila por acceso) y Lecturas (cada lectura). */
export function accessReportWorkbook(report: AccessReport): Uint8Array {
  const tz = report.session.timezone;
  const t = report.totals;
  // Con «Manillas con QR»: la relación entre la entrada y la manilla, y los pasos por las zonas internas.
  const wristbands = report.event.wristbands;
  const summary: (string | number)[][] = [
    ["Reporte de accesos", ""],
    ["Evento", report.event.title],
    ["Función", sessionLabel(report)],
    ["Organizador", report.event.organization],
    ["Generado", moment(report.generatedAt, tz)],
    [],
    ["Totales", "Cantidad", "%"],
    ["Accesos cargados", t.loaded, 100],
    ["Ingresaron", t.entered, pct(t.entered, t.loaded)],
    ["No ingresaron", t.missing, pct(t.missing, t.loaded)],
    ["Anulados (no cuentan)", t.cancelled, ""],
    ["Reingresos", t.reentries, ""],
    ["Salidas", t.exits, ""],
    ["Adentro al generar el reporte", t.insideNow, ""],
    ...(wristbands
      ? [
          ["Con manilla vinculada", t.wristbands, pct(t.wristbands, t.loaded)],
          ["Pasos a zonas internas (con manilla)", t.zonePasses, ""],
          ["Pasaron a una zona interna sin ingreso principal", t.withoutMainEntry, ""],
        ]
      : []),
    ["Lecturas rechazadas", t.rejected, ""],
    ["Lecturas en total", t.scans, ""],
    ["Lecturas hechas sin conexión", t.offline, ""],
    ["Primer ingreso", moment(t.firstEntryAt, tz), ""],
    ["Último ingreso", moment(t.lastEntryAt, tz), ""],
    ["Hora pico", t.peakHour ? `${t.peakHour.label} (${t.peakHour.entries} ingresos)` : "", ""],
    [],
    ["Por tipo de acceso", "Cargados", "Ingresaron", "No ingresaron", "% ingreso", "Sección"],
    ...report.byType.map((r) => [r.name, r.loaded, r.entered, r.missing, pct(r.entered, r.loaded), r.section ?? ""]),
    [],
    ["Por puerta", "Ingresos", "Salidas", "Rechazos", ...(wristbands ? ["Pasos a zona interna"] : [])],
    ...report.byGate.map((r) => [r.name, r.entries, r.exits, r.rejected, ...(wristbands ? [r.passes] : [])]),
    ...(report.byZone.length > 0 ? [[], ["Por zona interna", "Personas", "Pasos", "Rechazos"], ...report.byZone.map((r) => [r.name, r.people, r.passes, r.rejected])] : []),
    [],
    ["Ingresos por hora", "Ingresos"],
    ...report.byHour.map((r) => [r.label, r.entries]),
    [],
    ["Por portero", "Ingresos", "Rechazos", "Lecturas", ...(wristbands ? ["Pasos a zona interna"] : [])],
    ...report.byOperator.map((r) => [r.name, r.entries, r.rejected, r.total, ...(wristbands ? [r.passes] : [])]),
    [],
    ["Cómo se leyó (ingresos)", "Ingresos"],
    ...report.byMethod.map((r) => [methodLabel(r.method), r.count]),
    [],
    ["Lecturas rechazadas por motivo", "Lecturas"],
    ...report.rejectedByResult.map((r) => [scanLabel(r.result), r.count]),
    [],
    ["Porteros asignados", "Puerta"],
    ...report.porters.map((p) => [p.name, p.gate ?? "Todas"]),
  ];
  const peopleHeader = [
    "Código",
    "Tipo de acceso",
    "Sección",
    "Butaca",
    "Nombre",
    "Carnet",
    "Correo",
    "Estado",
    "Hora de ingreso",
    "Puerta",
    "Portero",
    "Cómo se leyó",
    "Ingresos",
    "Salidas",
    "Adentro",
    "Lecturas rechazadas",
    ...(wristbands ? ["Manilla (QR)", "Manilla vinculada", "Vinculada por", "Manillas anteriores", "Pasos a zonas internas", "Última zona interna", "Hora en esa zona", "Aviso"] : []),
  ];
  const people = report.people.map((p) => [
    p.code,
    p.type,
    p.section ?? "",
    p.place ?? "",
    p.name,
    p.document ?? "",
    p.email ?? "",
    STATUS_LABEL[p.status],
    moment(p.firstEntryAt, tz),
    p.gate ?? "",
    p.operator ?? "",
    methodLabel(p.method),
    p.entries,
    p.exits,
    p.inside ? "Sí" : "",
    p.rejected,
    ...(wristbands
      ? [
          p.wristband ?? "",
          moment(p.wristbandLinkedAt, tz),
          p.wristbandLinkedBy ?? "",
          p.previousWristbands.join(", "),
          p.zonePasses,
          p.lastZone ?? "",
          moment(p.lastZoneAt, tz),
          p.withoutMainEntry ? "Zona interna sin ingreso principal" : "",
        ]
      : []),
  ]);
  const scanHeader = ["Fecha y hora", "Resultado", "Movimiento", "Código", "Nombre", "Tipo de acceso", "Puerta", "Portero", "Cómo se leyó", "Sin conexión", "Dispositivo", ...(wristbands ? ["Con qué", "Manilla", "Acceso", "Zona"] : [])];
  const scans = report.scans.map((s) => [
    moment(s.at, tz),
    scanLabel(s.result),
    movementLabel(s.movement),
    s.code,
    s.name ?? "",
    s.type ?? "",
    s.gate ?? "",
    s.operator ?? "",
    methodLabel(s.method),
    s.offline ? "Sí" : "",
    s.device ?? "",
    ...(wristbands ? [s.credential ? CREDENTIAL_LABEL[s.credential] : "", s.wristband ?? "", s.gate ? (s.internalGate ? "Zona interna" : "Principal") : "", s.zone ?? ""] : []),
  ]);
  // Títulos de cada tabla del resumen, en negrita.
  const titles = new Set(["Reporte de accesos", "Totales", "Por tipo de acceso", "Por puerta", "Por zona interna", "Ingresos por hora", "Por portero", "Cómo se leyó (ingresos)", "Lecturas rechazadas por motivo", "Porteros asignados"]);
  const boldRows = summary.flatMap((row, i) => (typeof row[0] === "string" && titles.has(row[0]) ? [i] : []));
  return xlsx([
    { name: "Resumen", rows: summary, widths: [40, 34, 14, 14, 12, 24], boldRows },
    // Código y carnet como texto: Excel no los convierte en números (ni les quita ceros).
    { name: "Personas", header: true, rows: [peopleHeader, ...people], widths: [24, 22, 18, 10, 32, 14, 30, 12, 28, 18, 22, 16, 10, 10, 10, 12, 24, 28, 22, 24, 12, 18, 28, 32], textColumns: [0, 5, ...(wristbands ? [16, 19] : [])] },
    { name: "Lecturas", header: true, rows: [scanHeader, ...scans], widths: [28, 26, 16, 24, 32, 22, 18, 22, 16, 12, 22, 12, 24, 14, 18], textColumns: [3, ...(wristbands ? [12] : [])] },
  ]);
}

/** Los números del correo, ya como texto. */
export function accessReportSummary(report: AccessReport, final: boolean): AccessReportSummary {
  const tz = report.session.timezone;
  const clock = (d: Date | null) => (d ? formatTime(d, tz) : null);
  return {
    eventTitle: report.event.title,
    sessionLabel: sessionLabel(report),
    generatedLabel: moment(report.generatedAt, tz),
    final,
    totals: report.totals,
    firstEntry: clock(report.totals.firstEntryAt),
    lastEntry: clock(report.totals.lastEntryAt),
    peak: report.totals.peakHour ? `${report.totals.peakHour.label} (${report.totals.peakHour.entries} ingresos)` : null,
    byType: report.byType,
    byGate: report.byGate,
    wristbands: report.event.wristbands
      ? { linked: report.totals.wristbands, passes: report.totals.zonePasses, withoutMainEntry: report.totals.withoutMainEntry, byZone: report.byZone }
      : null,
    byHour: report.byHour,
    byOperator: report.byOperator,
    rejected: report.rejectedByResult.map((r) => ({ label: scanLabel(r.result), count: r.count })),
    link: `${baseUrl()}/eventos/${report.event.id}/accesos?funcion=${report.session.id}`,
  };
}

export type SendResult = { recipients: string[]; sent: string[]; failed: string[] };

/** Arma el reporte de una función y lo manda a cada correo. `final`: el automático al terminar (no «parcial»). */
export async function sendAccessReport(sessionId: string, options: { final: boolean; to?: string[] }): Promise<SendResult | null> {
  const report = await getAccessReport(sessionId);
  if (!report) return null;
  const recipients = options.to ?? (await accessReportRecipients(report.event.id));
  const attachment = { filename: accessReportFilename(report), content: Buffer.from(accessReportWorkbook(report)) };
  const summary = accessReportSummary(report, options.final);
  const sent: string[] = [];
  const failed: string[] = [];
  for (const to of recipients) {
    try {
      await sendEmail(accessReportMessage({ ...summary, to, attachment }));
      sent.push(to);
    } catch (error) {
      console.error(`[reporte de accesos] No se pudo enviar a ${to}:`, error instanceof Error ? error.message : error);
      failed.push(to);
    }
  }
  return { recipients, sent, failed };
}

/**
 * Envío automático: las funciones de eventos de control que ya terminaron y no mandaron su reporte. Cada una se toma
 * antes de enviar (dos procesos no la mandan dos veces) y, si no llegó a nadie, se devuelve para reintentar.
 */
export async function runDueAccessReports(now = new Date()) {
  const due = await dueAccessReports(now);
  const done: string[] = [];
  for (const sessionId of due) {
    if (!(await claimAccessReport(sessionId, now))) continue;
    try {
      const result = await sendAccessReport(sessionId, { final: true });
      if (!result || result.recipients.length === 0 || result.sent.length === 0) {
        await releaseAccessReport(sessionId);
        if (result && result.recipients.length === 0) console.warn(`[reporte de accesos] La función ${sessionId} no tiene correos para el reporte.`);
        continue;
      }
      done.push(sessionId);
    } catch (error) {
      await releaseAccessReport(sessionId);
      console.error(`[reporte de accesos] Falló la función ${sessionId}:`, error instanceof Error ? error.message : error);
    }
  }
  return done;
}
