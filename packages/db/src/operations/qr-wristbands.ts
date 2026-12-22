/**
 * Vincular el QR de una entrada con el QR de una manilla (eventos con «Manillas con QR»), cambiarla, darla de baja y
 * revisar que el evento esté listo para usarlas. Cómo se lee después en la puerta: wristband-reading.ts.
 */
import { gateAccess, normalizeWristbandCode } from "@ticketera/core";
import { prisma } from "../client";
import { findExternalTicket } from "./access";
import { canRedeemSession, type RedeemStaff } from "./nfc-redeem";
import { recordAuditSafely, type AuditContext } from "./security";
import { DomainError, isUniqueViolation, type Db } from "./shared";

export type LinkWristbandResult =
  | { ok: true; code: string; wristband: string; replaced: boolean }
  | {
      ok: false;
      reason: "FORBIDDEN" | "NOT_ENABLED" | "INVALID_CODE" | "IS_TICKET" | "TICKET_NOT_FOUND" | "TICKET_INACTIVE" | "ALREADY_LINKED" | "IN_USE";
      /** Para ALREADY_LINKED: la manilla que ya tiene. Para IN_USE: el código de la otra entrada. */
      detail?: string;
    };

/** ¿Lo leído ya es de una entrada (de iPass o importada) de este evento? Entonces no puede ser también una manilla. */
export async function isTicketCode(sessionId: string, eventId: string, raw: string, key: string): Promise<boolean> {
  const own = await prisma.ticket.count({ where: { code: key, session: { eventId } } });
  return own > 0 || (await findExternalTicket(sessionId, raw)) !== null;
}

/**
 * Vincula una manilla con QR a una entrada. Quién puede: ver canRedeemSession.
 *
 * - La entrada tiene que ser de esa función y no estar anulada. Puede haber ingresado ya: lo normal es entregar la manilla
 *   en un mostrador, antes o después de la puerta principal.
 * - Una manilla es de una sola entrada por función. Si ya es de otra, no se pisa.
 * - Una entrada con manilla no se cambia sin `replace` (perdida o dañada): la anterior queda dada de baja y no abre más.
 */
export async function linkWristband(
  staff: RedeemStaff,
  input: { sessionId: string; code: string; wristband: string; replace?: boolean },
  context: AuditContext = {},
  now = new Date(),
): Promise<LinkWristbandResult> {
  if (!(await canRedeemSession(staff, input.sessionId))) return { ok: false, reason: "FORBIDDEN" };
  const session = await prisma.eventSession.findUniqueOrThrow({ where: { id: input.sessionId }, select: { eventId: true, event: { select: { wristbandAccess: true } } } });
  if (!session.event.wristbandAccess) return { ok: false, reason: "NOT_ENABLED" };

  const raw = input.wristband.trim();
  const key = normalizeWristbandCode(raw);
  if (!key) return { ok: false, reason: "INVALID_CODE" };
  if (await isTicketCode(input.sessionId, session.eventId, raw, key)) return { ok: false, reason: "IS_TICKET" };

  const code = input.code.replace(/-/g, "").toUpperCase();
  const outcome = await prisma
    .$transaction(async (tx): Promise<LinkWristbandResult & { ticketId?: string; previous?: string | null }> => {
      // Con la entrada bloqueada: dos mostradores no le vinculan una manilla distinta a la vez.
      await tx.$queryRaw`SELECT "id" FROM "Ticket" WHERE "code" = ${code} AND "sessionId" = ${input.sessionId} FOR UPDATE`;
      const ticket = await tx.ticket.findFirst({
        where: { sessionId: input.sessionId, code },
        select: { id: true, code: true, status: true, printState: true, wristbands: { where: { activeKey: { not: null } }, select: { id: true, code: true, key: true } } },
      });
      if (!ticket) return { ok: false, reason: "TICKET_NOT_FOUND" };
      if (ticket.status === "CANCELLED" || ticket.printState === "VOID") return { ok: false, reason: "TICKET_INACTIVE" };
      const current = ticket.wristbands[0];
      // La misma manilla otra vez: no hay nada que decidir.
      if (current?.key === key) return { ok: true, code: ticket.code, wristband: current.code, replaced: false };
      if (current && !input.replace) return { ok: false, reason: "ALREADY_LINKED", detail: current.code };
      const taken = await tx.ticketWristband.findFirst({ where: { sessionId: input.sessionId, activeKey: key }, select: { id: true, ticket: { select: { code: true, status: true } } } });
      if (taken && taken.ticket.status !== "CANCELLED") return { ok: false, reason: "IN_USE", detail: taken.ticket.code };
      // Era de una entrada que se anuló: esa manilla se puede volver a entregar.
      if (taken) await tx.ticketWristband.update({ where: { id: taken.id }, data: { activeKey: null, revokedAt: now, revokedById: staff.id, revokeReason: "Su entrada se anuló y la manilla se entregó a otra" } });
      if (current) {
        await tx.ticketWristband.update({ where: { id: current.id }, data: { activeKey: null, revokedAt: now, revokedById: staff.id, revokeReason: "Se cambió por otra manilla" } });
      }
      await tx.ticketWristband.create({ data: { sessionId: input.sessionId, ticketId: ticket.id, code: raw.slice(0, 200), key, activeKey: key, source: "DESK", linkedAt: now, linkedById: staff.id } });
      return { ok: true, code: ticket.code, wristband: raw, replaced: Boolean(current), ticketId: ticket.id, previous: current?.code ?? null };
    })
    .catch((error: unknown): LinkWristbandResult => {
      // Dos mostradores leyeron la misma manilla a la vez: gana el primero (la clave única lo impide).
      if (isUniqueViolation(error)) return { ok: false, reason: "IN_USE" };
      throw error;
    });

  if (!outcome.ok) return outcome;
  const { ticketId, previous, ...result } = outcome as Extract<LinkWristbandResult, { ok: true }> & { ticketId?: string; previous?: string | null };
  if (ticketId) {
    await recordAuditSafely({
      actorType: "staff",
      actorId: staff.id,
      organizationId: staff.organizationId,
      action: result.replaced ? "ticket.wristband_replaced" : "ticket.wristband_linked",
      entity: "Ticket",
      entityId: ticketId,
      data: { code: result.code, wristband: raw.slice(0, 100), previous: previous ?? null },
      context,
    });
  }
  return result;
}

/** Da de baja la manilla vigente de una entrada (perdida, robada o vinculada por error): deja de abrir y su código se libera. */
export async function unlinkWristband(staff: RedeemStaff, input: { ticketId: string; reason: string }, context: AuditContext = {}, now = new Date()) {
  const reason = input.reason.trim().slice(0, 200);
  if (reason.length < 3) throw new DomainError("INVALID_STATE", "Escribe el motivo de la baja.");
  const ticket = await prisma.ticket.findUnique({
    where: { id: input.ticketId },
    select: {
      id: true,
      code: true,
      sessionId: true,
      session: { select: { event: { select: { organizationId: true } } } },
      wristbands: { where: { activeKey: { not: null } }, select: { id: true, code: true } },
    },
  });
  // Quien administra el evento, siempre (también en borrador); los demás, solo donde pueden vincular.
  const manages = (staff.role === "OWNER" || staff.role === "ADMIN") && ticket?.session.event.organizationId === staff.organizationId;
  if (!ticket || !(manages || (await canRedeemSession(staff, ticket.sessionId)))) throw new DomainError("NOT_FOUND", "Entrada no encontrada.");
  const current = ticket.wristbands[0];
  if (!current) throw new DomainError("INVALID_STATE", "Esta entrada no tiene una manilla vinculada.");
  const { count } = await prisma.ticketWristband.updateMany({
    where: { id: current.id, activeKey: { not: null } },
    data: { activeKey: null, revokedAt: now, revokedById: staff.id, revokeReason: reason },
  });
  if (count === 0) throw new DomainError("INVALID_STATE", "Esta manilla ya se había dado de baja.");
  await recordAuditSafely({
    actorType: "staff",
    actorId: staff.id,
    organizationId: staff.organizationId,
    action: "ticket.wristband_revoked",
    entity: "Ticket",
    entityId: ticket.id,
    data: { code: ticket.code, wristband: current.code.slice(0, 100), reason },
    severity: "warn",
    context,
  });
}

/** Manillas vigentes de un evento (con alguna, no se puede apagar «Manillas con QR»: dejarían de abrir las zonas). */
export const activeWristbands = (db: Db, eventId: string) => db.ticketWristband.count({ where: { activeKey: { not: null }, session: { eventId }, ticket: { status: { not: "CANCELLED" } } } });

/**
 * Cómo queda el control de un evento con manillas, función por función: qué puertas leen la entrada, qué zonas leen la
 * manilla, qué tipos abren cada zona, cuántas personas ya la tienen y qué falta configurar.
 */
export async function getWristbandSetup(eventId: string) {
  const sessions = await prisma.eventSession.findMany({
    where: { eventId, cancelledAt: null },
    orderBy: { startsAt: "asc" },
    select: {
      id: true,
      startsAt: true,
      venue: {
        select: {
          id: true,
          name: true,
          timezone: true,
          accessPoints: { orderBy: { name: "asc" }, select: { id: true, name: true, direction: true, zone: { select: { id: true, name: true, internal: true } } } },
          zones: { orderBy: [{ level: "asc" }, { name: "asc" }], select: { id: true, name: true, color: true, internal: true } },
        },
      },
      ticketTypes: { orderBy: { sortOrder: "asc" }, select: { id: true, name: true, zones: { select: { id: true } } } },
    },
  });
  return Promise.all(
    sessions.map(async (s) => {
      const [people, linked] = await Promise.all([
        prisma.ticket.count({ where: { sessionId: s.id, status: { not: "CANCELLED" } } }),
        prisma.ticketWristband.count({ where: { sessionId: s.id, activeKey: { not: null }, ticket: { status: { not: "CANCELLED" } } } }),
      ]);
      const internalZones = s.venue.zones.filter((z) => z.internal);
      const mainGates = s.venue.accessPoints.filter((g) => gateAccess(g) === "MAIN");
      const zones = internalZones.map((z) => ({
        id: z.id,
        name: z.name,
        color: z.color,
        gates: s.venue.accessPoints.filter((g) => g.zone?.id === z.id).map((g) => ({ name: g.name, direction: g.direction })),
        /** Tipos que la abren; uno sin zonas elegidas abre todas (la regla de siempre). */
        types: s.ticketTypes.filter((t) => t.zones.length === 0 || t.zones.some((tz) => tz.id === z.id)).map((t) => t.name),
      }));
      const problems = [
        ...(internalZones.length === 0 ? ["El recinto no tiene zonas internas: márcalas en Recintos → Zonas de acceso."] : []),
        ...zones.filter((z) => z.gates.every((g) => g.direction === "OUT")).map((z) => `La zona «${z.name}» no tiene una puerta de entrada: asígnasela en Recintos → Puertas.`),
        ...(mainGates.every((g) => g.direction === "OUT") ? ["No hay una puerta principal: todas las puertas dan a zonas internas."] : []),
      ];
      const openAll = internalZones.length > 0 ? s.ticketTypes.filter((t) => t.zones.length === 0).map((t) => t.name) : [];
      return { id: s.id, eventId, startsAt: s.startsAt, venue: { id: s.venue.id, name: s.venue.name, timezone: s.venue.timezone }, people, linked, mainGates: mainGates.map((g) => g.name), zones, openAll, problems };
    }),
  );
}
export type WristbandSetup = Awaited<ReturnType<typeof getWristbandSetup>>[number];
