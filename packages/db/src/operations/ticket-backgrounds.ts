/**
 * Fondo de la entrada digital: el organizador sube una imagen para todas las entradas del evento y, si quiere, otra por
 * sección. Lo toman la web (Mis entradas, la compra y el QR dinámico), la imagen que se descarga, el correo y la entrada
 * a color de boletería. Al cambiarlo se elige si también cambian las ya vendidas o solo las que se vendan desde ahora.
 */
import { prisma } from "../client";
import { DomainError } from "./shared";

/** Lo que hace falta para mostrarlo (nunca los bytes: la imagen se pide aparte). */
export const ticketBackgroundSelect = { id: true, sectionId: true, width: true, height: true, validFrom: true } as const;

/** La sección tiene que venderse en este evento (o null: todo el evento). */
async function assertSection(eventId: string, sectionId: string | null) {
  if (!sectionId) return;
  const type = await prisma.ticketType.findFirst({ where: { sectionId, session: { eventId } }, select: { id: true } });
  if (!type) throw new DomainError("INVALID_ITEMS", "Esa sección no se vende en este evento.");
}

/**
 * Pone o cambia el fondo de una sección (o el de todo el evento). Normalmente reemplaza al anterior en todas las
 * entradas; con `onlyNew`, las ya vendidas conservan el suyo y el nuevo vale para las que se emitan desde ahora.
 */
export async function setTicketBackground(
  input: { eventId: string; sectionId: string | null; mimeType: string; width: number; height: number; data: Uint8Array<ArrayBuffer> },
  options: { onlyNew?: boolean; now?: Date } = {},
) {
  const { eventId, sectionId } = input;
  await assertSection(eventId, sectionId);
  return prisma.$transaction(async (tx) => {
    // El evento se bloquea: dos subidas a la vez no dejan dos fondos para lo mismo.
    await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
    if (!options.onlyNew) {
      await tx.ticketBackground.deleteMany({ where: { eventId, sectionId } });
      return tx.ticketBackground.create({ data: input, select: ticketBackgroundSelect });
    }
    // Si con el último no se llegó a emitir ninguna, nadie lo tiene: se reemplaza en vez de guardarlo.
    const last = await tx.ticketBackground.findFirst({ where: { eventId, sectionId, validFrom: { not: null } }, orderBy: { validFrom: "desc" }, select: ticketBackgroundSelect });
    const used = last && (await tx.ticket.findFirst({ where: { session: { eventId }, issuedAt: { gte: last.validFrom! }, ...(sectionId ? { ticketType: { sectionId } } : {}) }, select: { id: true } }));
    if (last && !used) await tx.ticketBackground.delete({ where: { id: last.id }, select: { id: true } });
    return tx.ticketBackground.create({ data: { ...input, validFrom: options.now ?? new Date() }, select: ticketBackgroundSelect });
  });
}

/** Quita el fondo de una sección (vuelve al de todo el evento) o el de todo el evento, en todas sus entradas. Devuelve si había uno. */
export async function removeTicketBackground(eventId: string, sectionId: string | null): Promise<boolean> {
  const { count } = await prisma.ticketBackground.deleteMany({ where: { eventId, sectionId } });
  return count > 0;
}
