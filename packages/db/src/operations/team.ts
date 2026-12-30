/**
 * El equipo de un cliente. Cuando iPass opera un evento para una empresa (su cliente), el personal de esa empresa sigue
 * siendo suyo: sus cuentas están en su organizador y trabajan ese evento desde ahí. Los une `Client.teamOrganizationId`.
 *
 * - Portero, cajero, barra y promotor trabajan los eventos de su organización y los de su cliente (`teamEventWhere`).
 * - El dueño y los administradores del organizador miran los de su cliente, sin cambiar nada (`visibleEventWhere`): el
 *   evento es de iPass. Por eso no venden, no leen entradas ni lo editan (`workEventWhere`).
 */
import { prisma } from "../client";
import type { Prisma, StaffRole } from "../generated/prisma/client";
import { DomainError, type Db } from "./shared";

// Los filtros van dentro de AND: así se pueden combinar con otro OR (una búsqueda) sin que uno pise al otro.

/** Eventos que se le pueden asignar al personal de una organización: los suyos y los que iPass le opera. */
export const teamEventWhere = (organizationId: string) =>
  ({ AND: [{ OR: [{ organizationId }, { client: { teamOrganizationId: organizationId } }] }] }) satisfies Prisma.EventWhereInput;

const MANAGERS: StaffRole[] = ["OWNER", "ADMIN"];

/** Eventos en los que la cuenta puede vender, leer o entregar (después cada rol tiene sus asignaciones). */
export const workEventWhere = (staff: { role: StaffRole; organizationId: string }): Prisma.EventWhereInput =>
  MANAGERS.includes(staff.role) ? { organizationId: staff.organizationId } : teamEventWhere(staff.organizationId);

/** Los eventos de otro (iPass) que esta organización mira como cliente, desde que se publican. */
export const operatedEventWhere = (organizationId: string) =>
  ({ organizationId: { not: organizationId }, client: { teamOrganizationId: organizationId }, status: { not: "DRAFT" } }) satisfies Prisma.EventWhereInput;

/** Eventos que miran el dueño y los administradores: los suyos y los que iPass le opera, desde que se publican. */
export const visibleEventWhere = (organizationId: string) =>
  ({ AND: [{ OR: [{ organizationId }, operatedEventWhere(organizationId)] }] }) satisfies Prisma.EventWhereInput;

/** Las organizaciones cuyo personal puede trabajar el evento: la que lo maneja y, si su cliente tiene equipo, la suya. */
export const eventTeamIds = (event: { organizationId: string; client?: { teamOrganizationId: string | null } | null }) => [
  event.organizationId,
  ...(event.client?.teamOrganizationId ? [event.client.teamOrganizationId] : []),
];

/** Nombre sin acentos, mayúsculas ni espacios de más: «Impacta  Eventos» y «impacta eventos» son el mismo. */
export const plainName = (name: string) => name.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();

/** El organizador que se llama como el cliente, si hay uno solo: es la misma empresa. */
export async function organizerNamed(db: Db, name: string) {
  const organizers = await db.organization.findMany({ where: { isPlatform: false }, select: { id: true, name: true } });
  const same = organizers.filter((o) => plainName(o.name) === plainName(name));
  return same.length === 1 ? same[0]! : null;
}

/** Une un cliente con el organizador que es la misma empresa, o lo separa (null). */
export async function setClientTeam(input: { clientId: string; organizationId: string | null }) {
  const client = await prisma.client.findFirst({ where: { id: input.clientId, organization: { isPlatform: true } }, select: { id: true } });
  if (!client) throw new DomainError("NOT_FOUND", "Cliente no encontrado.");
  if (input.organizationId) {
    const organizer = await prisma.organization.findFirst({ where: { id: input.organizationId, isPlatform: false }, select: { id: true } });
    if (!organizer) throw new DomainError("NOT_FOUND", "Organizador no encontrado.");
  }
  return prisma.client.update({ where: { id: client.id }, data: { teamOrganizationId: input.organizationId }, include: { teamOrganization: { select: { id: true, name: true } } } });
}

/** El cliente de iPass que corresponde a un organizador: el que ya está unido, el que se llama igual, o uno nuevo. */
export async function clientForOrganizer(platformId: string, organizerId: string) {
  const organizer = await prisma.organization.findFirst({ where: { id: organizerId, isPlatform: false }, select: { id: true, name: true, taxId: true, contactEmail: true } });
  if (!organizer) return null;
  return prisma.$transaction(async (tx) => {
    const linked = await tx.client.findFirst({ where: { organizationId: platformId, teamOrganizationId: organizer.id }, orderBy: { createdAt: "asc" } });
    if (linked) return linked;
    const free = await tx.client.findMany({ where: { organizationId: platformId, teamOrganizationId: null } });
    const same = free.find((c) => plainName(c.name) === plainName(organizer.name));
    if (same) return tx.client.update({ where: { id: same.id }, data: { teamOrganizationId: organizer.id } });
    return tx.client.create({
      data: { organizationId: platformId, name: organizer.name, taxId: organizer.taxId, contactEmail: organizer.contactEmail, teamOrganizationId: organizer.id },
    });
  });
}

/** Cuentas activas que miran los eventos del cliente desde su organizador (dueño y administradores). */
export const teamManagers = (organizationId: string) =>
  prisma.membership.count({ where: { organizationId, role: { in: MANAGERS }, user: { active: true } } });
