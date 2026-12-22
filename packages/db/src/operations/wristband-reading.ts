/**
 * Lectura de manillas en la puerta (eventos con «Manillas con QR»): de quién es la manilla leída y qué pasa con ella en
 * una zona interna. La entrada y la puerta principal siguen en access.ts; vincular y dar de baja, en qr-wristbands.ts.
 */
import { credentialOpensGate, gateAccess, normalizeWristbandCode, parseChipCredential, type AccessCredentialName } from "@ticketera/core";
import { prisma } from "../client";
import type { ScanResult } from "../generated/prisma/client";

export type WristbandRead = {
  ticketId: string;
  /** Vacío si se leyó el chip NFC vinculado a la entrada (no hay una manilla con QR). */
  wristbandId: string | null;
  /** Se cambió por otra o se dio de baja: ya no abre nada. */
  revoked: boolean;
};

/**
 * La manilla que corresponde a lo leído, o null. Primero la vigente en esta función, después una dada de baja aquí y por
 * último la de otra función del mismo evento (para decir «función equivocada» y no «no existe»).
 */
export async function findWristband(sessionId: string, raw: string, method?: string): Promise<WristbandRead | null> {
  const session = await prisma.eventSession.findUnique({ where: { id: sessionId }, select: { eventId: true, event: { select: { wristbandAccess: true } } } });
  if (!session?.event.wristbandAccess) return null;

  const chip = method === "NFC" ? parseChipCredential(raw) : null;
  if (chip) {
    const ticket = await prisma.ticket.findFirst({ where: { code: chip, nfcUid: { not: null }, session: { eventId: session.eventId } }, select: { id: true } });
    return ticket ? { ticketId: ticket.id, wristbandId: null, revoked: false } : null;
  }

  const key = normalizeWristbandCode(raw);
  if (!key) return null;
  const rows = await prisma.ticketWristband.findMany({
    where: { key, session: { eventId: session.eventId } },
    orderBy: { linkedAt: "desc" },
    select: { id: true, ticketId: true, sessionId: true, activeKey: true },
  });
  const here = rows.filter((r) => r.sessionId === sessionId);
  const found = here.find((r) => r.activeKey !== null) ?? here[0] ?? rows.find((r) => r.activeKey !== null);
  return found ? { ticketId: found.ticketId, wristbandId: found.id, revoked: found.activeKey === null } : null;
}

type Gate = {
  id: string;
  venueId: string;
  direction: "IN" | "OUT" | "BOTH";
  zoneId: string | null;
  zone: { id: string; name: string; capacity: number | null; blockWhenFull: boolean; internal: boolean } | null;
  sections: { id: string }[];
};

type ReadTicket = {
  id: string;
  status: "VALID" | "USED" | "CANCELLED";
  inside: boolean;
  zoneId: string | null;
  sessionId: string;
  ticketType: { sectionId: string | null; zones: { id: string }[] };
};

/** Las puertas (de entrada) donde sí se lee esta credencial, para decirle a la persona a dónde ir. */
export async function gatesForCredential(venueId: string, credential: AccessCredentialName, type: ReadTicket["ticketType"]): Promise<string[]> {
  const zoneIds = type.zones.map((z) => z.id);
  const gates = await prisma.accessPoint.findMany({
    where: { venueId, direction: { not: "OUT" } },
    orderBy: { name: "asc" },
    select: { name: true, zoneId: true, zone: { select: { internal: true } }, sections: { select: { id: true } } },
  });
  return gates
    .filter(
      (g) =>
        credentialOpensGate({ separate: true, credential, gate: gateAccess(g) }) &&
        (g.sections.length === 0 || g.sections.some((s) => s.id === type.sectionId)) &&
        (!g.zoneId || zoneIds.length === 0 || zoneIds.includes(g.zoneId)),
    )
    .map((g) => g.name);
}

export type ZonePass = { result: ScanResult; movement?: "ZONE_CHANGE"; zoneAfter?: { id: string; name: string } | null; allowedGates?: string[] };

/**
 * Una manilla en la puerta de una zona interna. No consume la entrada ni cuenta como ingreso al evento: es un paso de
 * zona (ZONE_CHANGE).
 *
 * - Solo pasa si el tipo de entrada abre esa zona (y la sección de la puerta, si la tiene) y la zona no está llena.
 * - Entra las veces que haga falta. Si la zona controla también la salida (tiene una puerta de salida o de ida y vuelta),
 *   quien figura adentro tiene que salir antes de volver a entrar: así una copia del QR no pasa dos veces.
 * - Si la entrada todavía no figura en la puerta principal (se leyó sin conexión y no llegó, o no se leyó), igual pasa: el
 *   paso queda registrado y el reporte lo marca como «sin ingreso principal».
 */
export async function passInternalZone(input: { ticket: ReadTicket; gate: Gate; scannedAt: Date; offline: boolean }): Promise<ZonePass> {
  const { ticket, gate, scannedAt } = input;
  const zone = gate.zone!;
  const type = ticket.ticketType;
  if (ticket.status === "CANCELLED") return { result: "CANCELLED" };

  const inVenue = ticket.status === "USED" && ticket.inside;
  const inZone = inVenue && ticket.zoneId === zone.id;

  if (gate.direction === "OUT" || (gate.direction === "BOTH" && inZone)) {
    // Sale de la zona, no del evento: vuelve al área general.
    if (ticket.status === "USED" && !inZone) return { result: "NOT_INSIDE" };
    const zoneIds = type.zones.map((z) => z.id);
    const back = await prisma.accessZone.findFirst({
      where: { venueId: gate.venueId, internal: false, gates: { some: {} }, ...(zoneIds.length > 0 ? { id: { in: zoneIds } } : {}) },
      orderBy: { level: "desc" },
      select: { id: true, name: true },
    });
    if (inZone) {
      const { count } = await prisma.ticket.updateMany({
        where: { id: ticket.id, inside: true, zoneId: zone.id },
        data: { zoneId: back?.id ?? null, lastMovementAt: scannedAt },
      });
      if (count === 0) return { result: "NOT_INSIDE" };
    }
    return { result: "ACCEPTED", movement: "ZONE_CHANGE", zoneAfter: back };
  }

  const zoneIds = type.zones.map((z) => z.id);
  if ((gate.sections.length > 0 && !gate.sections.some((s) => s.id === type.sectionId)) || (zoneIds.length > 0 && !zoneIds.includes(zone.id))) {
    const allowedGates = await gatesForCredential(gate.venueId, "WRISTBAND", type);
    return { result: "WRONG_GATE", allowedGates };
  }

  if (inZone) {
    if (await zoneChecksExit(zone.id)) return { result: "ALREADY_USED" };
    // La zona no controla la salida: salió y volvió sin leerse. Se registra otra vez.
    await prisma.ticket.updateMany({ where: { id: ticket.id, inside: true, zoneId: zone.id }, data: { lastMovementAt: scannedAt } });
    return { result: "ACCEPTED", movement: "ZONE_CHANGE", zoneAfter: zone };
  }

  // Zona con aforo que bloquea y ya llena. Una lectura sin conexión ya dejó pasar a la persona: se registra igual.
  if (!input.offline && zone.blockWhenFull && zone.capacity) {
    const inside = await prisma.ticket.count({ where: { sessionId: ticket.sessionId, inside: true, zoneId: zone.id } });
    if (inside >= zone.capacity) return { result: "ZONE_FULL" };
  }
  if (inVenue) {
    const { count } = await prisma.ticket.updateMany({
      where: { id: ticket.id, status: "USED", inside: true, zoneId: ticket.zoneId },
      data: { zoneId: zone.id, lastMovementAt: scannedAt },
    });
    // Dos teléfonos leyeron la misma manilla a la vez: en una zona que controla la salida solo pasa el primero.
    if (count === 0 && (await zoneChecksExit(zone.id))) return { result: "ALREADY_USED" };
  }
  return { result: "ACCEPTED", movement: "ZONE_CHANGE", zoneAfter: zone };
}

/** ¿La zona controla también la salida? (tiene una puerta de salida o de ida y vuelta). */
export async function zoneChecksExit(zoneId: string): Promise<boolean> {
  return (await prisma.accessPoint.count({ where: { zoneId, direction: { not: "IN" } } })) > 0;
}
