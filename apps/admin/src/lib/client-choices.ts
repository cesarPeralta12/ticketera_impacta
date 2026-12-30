import { plainName, prisma } from "@ticketera/db";

/** Prefijo de un organizador que todavía no es cliente: al elegirlo se crea (o se une) su cliente. */
export const ORGANIZER_PREFIX = "org:";

/**
 * Para quién puede operar iPass un evento: sus clientes y los organizadores que todavía no lo son. Una empresa que está
 * en los dos lados sale una sola vez.
 */
export async function clientChoices(platformId: string): Promise<{ id: string; name: string }[]> {
  const [clients, organizers] = await Promise.all([
    prisma.client.findMany({ where: { organizationId: platformId }, select: { id: true, name: true, teamOrganizationId: true } }),
    prisma.organization.findMany({ where: { isPlatform: false, status: "ACTIVE" }, select: { id: true, name: true } }),
  ]);
  const linked = new Set(clients.map((c) => c.teamOrganizationId));
  const names = new Set(clients.map((c) => plainName(c.name)));
  const others = organizers.filter((o) => !linked.has(o.id) && !names.has(plainName(o.name)));
  return [...clients.map((c) => ({ id: c.id, name: c.name })), ...others.map((o) => ({ id: `${ORGANIZER_PREFIX}${o.id}`, name: o.name }))].toSorted((a, b) =>
    a.name.localeCompare(b.name, "es"),
  );
}
