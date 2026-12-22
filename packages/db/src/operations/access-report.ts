/**
 * Reporte de accesos de una función (pensado para los eventos de control, sirve para cualquiera): cuántos accesos se
 * cargaron, cuántos entraron y cuántos faltan, por tipo de acceso, por puerta, por hora y por portero, las lecturas
 * rechazadas por motivo y el detalle persona por persona y lectura por lectura (para el Excel). Con «Manillas con QR»,
 * además qué manilla tiene cada entrada, quién la vinculó y cada paso por las zonas internas.
 *
 * En un evento de control sale solo por correo al terminar cada función: `dueAccessReports` encuentra las que ya
 * terminaron, `claimAccessReport` toma una sin que dos procesos la manden a la vez y `releaseAccessReport` la devuelve si
 * el correo falló (se reintenta hasta ACCESS_REPORT_MAX_ATTEMPTS veces).
 */
import { prisma } from "../client";

/** Minutos después del fin de la función: da tiempo a que lleguen las lecturas que se hicieron sin conexión. */
export const ACCESS_REPORT_DELAY_MINUTES = 30;
/** Sin hora de fin, la función se da por terminada estas horas después del inicio. */
export const ACCESS_REPORT_FALLBACK_HOURS = 6;
/** Intentos de envío antes de dejarlo (queda el botón «Enviar ahora»). */
export const ACCESS_REPORT_MAX_ATTEMPTS = 5;
/** No se envían reportes de funciones más viejas que esto (ej. si el envío automático estuvo apagado). */
const ACCESS_REPORT_LOOKBACK_DAYS = 4;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Cuándo sale el reporte automático de una función. */
export function accessReportDueAt(session: { startsAt: Date; endsAt: Date | null }): Date {
  const end = session.endsAt ?? new Date(session.startsAt.getTime() + ACCESS_REPORT_FALLBACK_HOURS * HOUR);
  return new Date(end.getTime() + ACCESS_REPORT_DELAY_MINUTES * MINUTE);
}

/** Una lectura aceptada que es un ingreso (o reingreso): no una salida, un cambio de zona ni una corrección. */
function isEntry(movement: string | null) {
  return movement === null || movement === "ENTRY" || movement === "REENTRY";
}

export type AccessReportPerson = {
  code: string;
  type: string;
  section: string | null;
  place: string | null;
  name: string;
  document: string | null;
  email: string | null;
  status: "ENTERED" | "MISSING" | "CANCELLED";
  firstEntryAt: Date | null;
  gate: string | null;
  operator: string | null;
  method: string | null;
  entries: number;
  exits: number;
  inside: boolean;
  rejected: number;
  /** Manilla con QR vinculada a esta entrada, cuándo y quién la vinculó, y las que tuvo antes (dadas de baja). */
  wristband: string | null;
  wristbandLinkedAt: Date | null;
  wristbandLinkedBy: string | null;
  previousWristbands: string[];
  /** Pasos aceptados por zonas internas, la última y cuándo. */
  zonePasses: number;
  lastZone: string | null;
  lastZoneAt: Date | null;
  /** Pasó por una zona interna y su entrada no figura leída en la puerta principal. */
  withoutMainEntry: boolean;
};

export type AccessReportScan = {
  at: Date;
  result: string;
  movement: string | null;
  code: string;
  name: string | null;
  type: string | null;
  gate: string | null;
  operator: string | null;
  method: string | null;
  offline: boolean;
  device: string | null;
  /** Con qué se leyó, la manilla (si fue con ella) y si la puerta es la principal o la de una zona interna. */
  credential: "TICKET" | "WRISTBAND" | null;
  wristband: string | null;
  zone: string | null;
  internalGate: boolean;
};

export type AccessReport = NonNullable<Awaited<ReturnType<typeof getAccessReport>>>;

/** Una lectura aceptada que es un ingreso a una zona interna con la manilla (no la salida de esa zona). */
function isZonePass(s: { result: string; credential: string | null; zone: { internal: boolean } | null }) {
  return s.result === "ACCEPTED" && s.credential === "WRISTBAND" && s.zone?.internal === true;
}

/** El reporte completo de una función, o null si no existe. */
export async function getAccessReport(sessionId: string, now = new Date()) {
  const session = await prisma.eventSession.findUnique({
    where: { id: sessionId },
    include: {
      event: { select: { id: true, title: true, mode: true, accessReportEmails: true, wristbandAccess: true, organization: { select: { name: true } } } },
      venue: { select: { name: true, timezone: true, zones: { where: { internal: true }, orderBy: [{ level: "asc" }, { name: "asc" }], select: { name: true } } } },
      ticketTypes: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, section: { select: { name: true } } } },
      doorAssignments: { select: { user: { select: { name: true } }, accessPoint: { select: { name: true } } } },
    },
  });
  if (!session) return null;

  const [tickets, scans] = await Promise.all([
    prisma.ticket.findMany({
      where: { sessionId },
      orderBy: [{ issuedAt: "asc" }],
      select: {
        id: true,
        code: true,
        externalCode: true,
        status: true,
        inside: true,
        holderName: true,
        holderDocument: true,
        ticketTypeId: true,
        seat: { select: { label: true } },
        order: { select: { buyerName: true, buyerDocument: true, buyerEmail: true } },
        wristbands: { orderBy: { linkedAt: "desc" }, select: { code: true, activeKey: true, linkedAt: true, linkedBy: { select: { name: true } } } },
      },
    }),
    prisma.accessScan.findMany({
      where: { sessionId },
      orderBy: { scannedAt: "asc" },
      select: {
        ticketId: true,
        result: true,
        movement: true,
        scannedAt: true,
        method: true,
        offline: true,
        deviceId: true,
        rawCode: true,
        accessPoint: { select: { name: true, zone: { select: { name: true, internal: true } } } },
        operator: { select: { name: true } },
        credential: true,
        wristband: { select: { code: true } },
        zone: { select: { name: true, internal: true } },
      },
    }),
  ]);

  const typeOf = new Map(session.ticketTypes.map((t) => [t.id, t]));
  const ticketOf = new Map(tickets.map((t) => [t.id, t]));
  const shownCode = (t: (typeof tickets)[number]) => t.externalCode ?? t.code;

  // Por entrada: su primer ingreso, cuántas veces entró y salió, y los intentos rechazados.
  const firstEntry = new Map<string, (typeof scans)[number]>();
  const entriesOf = new Map<string, number>();
  const exitsOf = new Map<string, number>();
  const rejectedOf = new Map<string, number>();
  const passesOf = new Map<string, (typeof scans)[number][]>();
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const s of scans) {
    if (!s.ticketId) continue;
    if (isZonePass(s)) passesOf.set(s.ticketId, [...(passesOf.get(s.ticketId) ?? []), s]);
    if (s.result !== "ACCEPTED") bump(rejectedOf, s.ticketId);
    else if (s.movement === "EXIT") bump(exitsOf, s.ticketId);
    else if (isEntry(s.movement)) {
      bump(entriesOf, s.ticketId);
      if (!firstEntry.has(s.ticketId)) firstEntry.set(s.ticketId, s);
    }
  }

  const people: AccessReportPerson[] = tickets.map((t) => {
    const type = typeOf.get(t.ticketTypeId);
    const entry = firstEntry.get(t.id);
    const wristband = t.wristbands.find((w) => w.activeKey !== null);
    const passes = passesOf.get(t.id) ?? [];
    return {
      code: shownCode(t),
      type: type?.name ?? "",
      section: type?.section?.name ?? null,
      place: t.seat?.label ?? null,
      name: t.holderName ?? t.order.buyerName,
      document: t.holderDocument ?? t.order.buyerDocument,
      email: t.order.buyerEmail || null,
      status: t.status === "CANCELLED" ? "CANCELLED" : t.status === "USED" ? "ENTERED" : "MISSING",
      firstEntryAt: entry?.scannedAt ?? null,
      gate: entry?.accessPoint?.name ?? null,
      operator: entry?.operator?.name ?? null,
      method: entry?.method ?? null,
      entries: entriesOf.get(t.id) ?? 0,
      exits: exitsOf.get(t.id) ?? 0,
      inside: t.status === "USED" && t.inside,
      rejected: rejectedOf.get(t.id) ?? 0,
      wristband: wristband?.code ?? null,
      wristbandLinkedAt: wristband?.linkedAt ?? null,
      wristbandLinkedBy: wristband?.linkedBy?.name ?? null,
      previousWristbands: t.wristbands.filter((w) => w.activeKey === null).map((w) => w.code),
      zonePasses: passes.length,
      lastZone: passes.at(-1)?.zone?.name ?? null,
      lastZoneAt: passes.at(-1)?.scannedAt ?? null,
      withoutMainEntry: passes.length > 0 && t.status !== "USED",
    };
  });
  // Primero los que entraron, por hora de ingreso; después los que faltan y los anulados, por tipo y nombre.
  const rank = { ENTERED: 0, MISSING: 1, CANCELLED: 2 } as const;
  people.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      (a.firstEntryAt?.getTime() ?? 0) - (b.firstEntryAt?.getTime() ?? 0) ||
      a.type.localeCompare(b.type) ||
      a.name.localeCompare(b.name),
  );

  const active = people.filter((p) => p.status !== "CANCELLED");
  const entered = active.filter((p) => p.status === "ENTERED");
  const acceptedEntries = scans.filter((s) => s.result === "ACCEPTED" && isEntry(s.movement));
  const rejectedScans = scans.filter((s) => s.result !== "ACCEPTED");

  const byType = session.ticketTypes.map((type) => {
    const own = tickets.filter((t) => t.ticketTypeId === type.id && t.status !== "CANCELLED");
    const inn = own.filter((t) => t.status === "USED").length;
    return { name: type.name, section: type.section?.name ?? null, loaded: own.length, entered: inn, missing: own.length - inn };
  });

  const gateNames = [...new Set(scans.map((s) => s.accessPoint?.name ?? "Sin puerta"))];
  const byGate = gateNames
    .map((name) => {
      const own = scans.filter((s) => (s.accessPoint?.name ?? "Sin puerta") === name);
      return {
        name,
        entries: own.filter((s) => s.result === "ACCEPTED" && isEntry(s.movement)).length,
        exits: own.filter((s) => s.result === "ACCEPTED" && s.movement === "EXIT").length,
        rejected: own.filter((s) => s.result !== "ACCEPTED").length,
        /** Pasos con manilla a la zona interna (no cuentan como ingresos). */
        passes: own.filter(isZonePass).length,
      };
    })
    .sort((a, b) => b.entries + b.passes - (a.entries + a.passes));

  const operatorNames = [...new Set(scans.map((s) => s.operator?.name ?? "Sin portero"))];
  const byOperator = operatorNames
    .map((name) => {
      const own = scans.filter((s) => (s.operator?.name ?? "Sin portero") === name);
      return {
        name,
        entries: own.filter((s) => s.result === "ACCEPTED" && isEntry(s.movement)).length,
        rejected: own.filter((s) => s.result !== "ACCEPTED").length,
        total: own.length,
        passes: own.filter(isZonePass).length,
      };
    })
    .sort((a, b) => b.total - a.total);

  // Ingresos por hora, en la hora del recinto. Si la función pasa la medianoche, la hora lleva el día.
  const tz = session.venue.timezone;
  const hourKey = new Intl.DateTimeFormat("es-BO", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const dayLabel = new Intl.DateTimeFormat("es-BO", { timeZone: tz, weekday: "short", day: "numeric" });
  const hours = new Map<string, { label: string; day: string; hour: string; entries: number }>();
  for (const s of acceptedEntries) {
    const parts = Object.fromEntries(hourKey.formatToParts(s.scannedAt).map((p) => [p.type, p.value]));
    const key = `${parts.year}-${parts.month}-${parts.day} ${parts.hour}`;
    const slot = hours.get(key) ?? { label: "", day: dayLabel.format(s.scannedAt), hour: `${parts.hour}:00`, entries: 0 };
    slot.entries++;
    hours.set(key, slot);
  }
  const hourSlots = [...hours.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, slot]) => slot);
  const manyDays = new Set(hourSlots.map((h) => h.day)).size > 1;
  const byHour = hourSlots.map((h) => ({ label: manyDays ? `${h.day} ${h.hour}` : h.hour, entries: h.entries }));
  const peak = byHour.reduce<(typeof byHour)[number] | null>((best, h) => (!best || h.entries > best.entries ? h : best), null);

  const resultCounts = new Map<string, number>();
  for (const s of rejectedScans) resultCounts.set(s.result, (resultCounts.get(s.result) ?? 0) + 1);
  const rejectedByResult = [...resultCounts.entries()].map(([result, count]) => ({ result, count })).sort((a, b) => b.count - a.count);

  const methodCounts = new Map<string, number>();
  for (const s of acceptedEntries) methodCounts.set(s.method ?? "QR", (methodCounts.get(s.method ?? "QR") ?? 0) + 1);
  const byMethod = [...methodCounts.entries()].map(([method, count]) => ({ method, count })).sort((a, b) => b.count - a.count);

  // Zonas internas: cuántas personas distintas pasaron, cuántas veces y los intentos rechazados en sus puertas.
  const zoneNames = [...new Set([...session.venue.zones.map((z) => z.name), ...scans.filter(isZonePass).map((s) => s.zone!.name)])];
  const byZone = zoneNames.map((name) => {
    const passes = scans.filter((s) => isZonePass(s) && s.zone!.name === name);
    return {
      name,
      people: new Set(passes.map((s) => s.ticketId)).size,
      passes: passes.length,
      rejected: scans.filter((s) => s.result !== "ACCEPTED" && s.accessPoint?.zone?.internal && s.accessPoint.zone.name === name).length,
    };
  });

  const scanRows: AccessReportScan[] = scans.map((s) => {
    const ticket = s.ticketId ? ticketOf.get(s.ticketId) : undefined;
    return {
      at: s.scannedAt,
      result: s.result,
      movement: s.result === "ACCEPTED" ? (s.movement ?? "ENTRY") : null,
      code: ticket ? shownCode(ticket) : s.rawCode.slice(0, 60),
      name: ticket ? (ticket.holderName ?? ticket.order.buyerName) : null,
      type: ticket ? (typeOf.get(ticket.ticketTypeId)?.name ?? null) : null,
      gate: s.accessPoint?.name ?? null,
      operator: s.operator?.name ?? null,
      method: s.method,
      offline: s.offline,
      device: s.deviceId,
      credential: s.credential,
      wristband: s.wristband?.code ?? null,
      zone: s.zone?.name ?? s.accessPoint?.zone?.name ?? null,
      internalGate: s.accessPoint?.zone?.internal ?? false,
    };
  });

  return {
    generatedAt: now,
    event: { id: session.event.id, title: session.event.title, control: session.event.mode === "CONTROL", wristbands: session.event.wristbandAccess, organization: session.event.organization.name, recipients: session.event.accessReportEmails },
    session: {
      id: session.id,
      startsAt: session.startsAt,
      endsAt: session.endsAt,
      venue: session.venue.name,
      timezone: tz,
      cancelled: session.cancelledAt !== null,
      reportSentAt: session.accessReportSentAt,
      reportAttempts: session.accessReportAttempts,
      reportDueAt: accessReportDueAt(session),
    },
    totals: {
      loaded: active.length,
      entered: entered.length,
      missing: active.length - entered.length,
      cancelled: people.length - active.length,
      insideNow: active.filter((p) => p.inside).length,
      reentries: Math.max(0, acceptedEntries.length - firstEntry.size),
      exits: scans.filter((s) => s.result === "ACCEPTED" && s.movement === "EXIT").length,
      rejected: rejectedScans.length,
      scans: scans.length,
      offline: scans.filter((s) => s.offline).length,
      firstEntryAt: acceptedEntries[0]?.scannedAt ?? null,
      lastEntryAt: acceptedEntries.at(-1)?.scannedAt ?? null,
      peakHour: peak,
      wristbands: active.filter((p) => p.wristband !== null).length,
      zonePasses: scans.filter(isZonePass).length,
      withoutMainEntry: active.filter((p) => p.withoutMainEntry).length,
    },
    porters: session.doorAssignments.map((a) => ({ name: a.user.name, gate: a.accessPoint?.name ?? null })),
    byType,
    byGate,
    /** Solo con «Manillas con QR»: el movimiento de cada zona interna. */
    byZone: session.event.wristbandAccess ? byZone : [],
    byHour,
    byOperator,
    byMethod,
    rejectedByResult,
    people,
    scans: scanRows,
  };
}

/** Funciones de eventos de control que ya terminaron y todavía no mandaron su reporte. */
export async function dueAccessReports(now = new Date()) {
  const sessions = await prisma.eventSession.findMany({
    where: {
      cancelledAt: null,
      accessReportSentAt: null,
      accessReportAttempts: { lt: ACCESS_REPORT_MAX_ATTEMPTS },
      startsAt: { gt: new Date(now.getTime() - ACCESS_REPORT_LOOKBACK_DAYS * 24 * HOUR), lte: now },
      event: { mode: "CONTROL", status: { not: "CANCELLED" } },
      // Sin accesos cargados no hay nada que reportar.
      tickets: { some: {} },
    },
    select: { id: true, startsAt: true, endsAt: true },
    take: 50,
  });
  return sessions.filter((s) => accessReportDueAt(s) <= now).map((s) => s.id);
}

/** Toma el envío de una función: true solo para uno aunque dos procesos lo intenten a la vez. */
export async function claimAccessReport(sessionId: string, now = new Date()) {
  const { count } = await prisma.eventSession.updateMany({ where: { id: sessionId, accessReportSentAt: null }, data: { accessReportSentAt: now } });
  return count === 1;
}

/** El correo falló: se devuelve para reintentarlo y se cuenta el intento. */
export async function releaseAccessReport(sessionId: string) {
  await prisma.eventSession.update({ where: { id: sessionId }, data: { accessReportSentAt: null, accessReportAttempts: { increment: 1 } } });
}

/** A quién va el reporte: los correos del evento o, si no hay, el de contacto de iPass. */
export async function accessReportRecipients(eventId: string) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { accessReportEmails: true } });
  if (event && event.accessReportEmails.length > 0) return event.accessReportEmails;
  const platform = await prisma.organization.findFirst({ where: { isPlatform: true, contactEmail: { not: null } }, select: { contactEmail: true } });
  return platform?.contactEmail ? [platform.contactEmail] : [];
}
