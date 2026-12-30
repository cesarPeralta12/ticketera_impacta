/**
 * Fondo de la entrada digital: uno para todo el evento y otro por sección. Lo que ve el comprador en Mis entradas y en su
 * compra, qué pasa al cambiarlo o quitarlo, y que no se cruce entre eventos.
 */
import { afterAll, describe, expect, it } from "vitest";
import { pickTicketBackground, randomCode } from "@ticketera/core";
import { prisma } from "../src/client";
import { deleteEventCompletely } from "../src/operations/event-delete";
import { getOrderByCode } from "../src/operations/orders";
import { sellAtBoxOffice } from "../src/operations/sales";
import { applyPaymentUpdate, startPayment } from "../src/operations/payments";
import { removeTicketBackground, setTicketBackground } from "../src/operations/ticket-backgrounds";
import { listCustomerTickets } from "../src/operations/transfers";
import { createGeneralAdmissionEvent, createPendingOrder } from "./fixtures";

afterAll(() => prisma.$disconnect());

const image = (n: number) => ({ mimeType: "image/jpeg", width: 1080, height: 1920, data: new Uint8Array([0xff, 0xd8, n]) });

/** Evento con dos secciones (Cancha y VIP) y una compra pagada con una entrada de cada una. */
async function eventWithTwoSections() {
  const { session, types } = await createGeneralAdmissionEvent({ sectionCapacity: 20, types: [{ name: "General", capacity: 20 }] });
  const vip = await prisma.section.create({ data: { venueId: session.venueId, name: "VIP", seatingMode: "GENERAL_ADMISSION", capacity: 10 } });
  const vipType = await prisma.ticketType.create({ data: { sessionId: session.id, sectionId: vip.id, name: "VIP", unitAmount: 20_000, currency: "CLP", capacity: 10 } });
  const owner = await prisma.customer.create({
    data: { email: `fondo-${randomCode(6).toLowerCase()}@prueba.test`, name: "Ana Prueba", passwordHash: "!", documentId: String(1_000_000 + Math.floor(Math.random() * 8_999_999)), emailVerified: true },
  });
  const order = await createPendingOrder(
    { sessionId: session.id, items: [{ ticketTypeId: types[0]!.id, quantity: 1 }, { ticketTypeId: vipType.id, quantity: 1 }], buyer: { name: "Ana Prueba", email: owner.email, document: "1234567" } },
    { customerId: owner.id },
  );
  const payment = await startPayment(order.code, "directo");
  await applyPaymentUpdate({ paymentId: payment.id, provider: "directo", providerPaymentId: `directo_${payment.id}`, status: "APPROVED", providerStatus: "pase_directo", amount: payment.amount, currency: payment.currency });
  const seen = async () => Object.fromEntries((await listCustomerTickets(owner.id)).map((t) => [t.typeName, t.background?.id ?? null]));
  return { eventId: session.eventId, session, vip, order, seen };
}

describe("fondo de la entrada digital", () => {
  it("el de todo el evento sale en todas; el de la sección, solo en la suya; al quitarlo vuelve al general", async () => {
    const { eventId, vip, order, seen } = await eventWithTwoSections();
    expect(await seen()).toEqual({ General: null, VIP: null });

    const all = await setTicketBackground({ eventId, sectionId: null, ...image(1) });
    expect(await seen()).toEqual({ General: all.id, VIP: all.id });

    const own = await setTicketBackground({ eventId, sectionId: vip.id, ...image(2) });
    expect(await seen()).toEqual({ General: all.id, VIP: own.id });

    // La página de la compra y el correo leen lo mismo, y nunca traen los bytes de la imagen.
    const read = (await getOrderByCode(order.code))!;
    const backgrounds = read.items[0]!.ticketType.session.event.ticketBackgrounds;
    expect(backgrounds.map((b) => Object.keys(b).sort())).toEqual([["height", "id", "sectionId", "validFrom", "width"], ["height", "id", "sectionId", "validFrom", "width"]]);
    expect(pickTicketBackground(backgrounds, { sectionId: vip.id, issuedAt: new Date() })?.id).toBe(own.id);

    expect(await removeTicketBackground(eventId, vip.id)).toBe(true);
    expect(await seen()).toEqual({ General: all.id, VIP: all.id });
    expect(await removeTicketBackground(eventId, null)).toBe(true);
    expect(await seen()).toEqual({ General: null, VIP: null });
    expect(await removeTicketBackground(eventId, null)).toBe(false);
  });

  it("cambiarlo deja uno solo, con dirección nueva, también si llegan dos subidas a la vez", async () => {
    const { eventId } = await eventWithTwoSections();
    const first = await setTicketBackground({ eventId, sectionId: null, ...image(1) });
    const both = await Promise.all([setTicketBackground({ eventId, sectionId: null, ...image(2) }), setTicketBackground({ eventId, sectionId: null, ...image(3) })]);
    const left = await prisma.ticketBackground.findMany({ where: { eventId }, select: { id: true } });
    expect(left).toHaveLength(1);
    expect(left[0]!.id).not.toBe(first.id);
    expect(both.map((b) => b.id)).toContain(left[0]!.id);
  });

  it("«solo para las nuevas»: las vendidas conservan el suyo y las que se vendan después llevan el nuevo", async () => {
    const { eventId, session, vip, seen } = await eventWithTwoSections();
    const type = await prisma.ticketType.findFirstOrThrow({ where: { sessionId: session.id, sectionId: vip.id } });
    const cashier = await prisma.staffUser.create({ data: { email: `caja-${randomCode(6).toLowerCase()}@prueba.test`, name: "Caja", passwordHash: "!", memberships: { create: { organizationId: (await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).organizationId, role: "CASHIER" } } } });
    /** Vende una VIP en boletería y dice con qué imagen sale. */
    const sell = async () => {
      const sold = await sellAtBoxOffice(
        { sessionId: session.id, items: [{ ticketTypeId: type.id, quantity: 1 }], buyer: { name: "Luis Prueba", email: "luis@prueba.test", document: "7654321" } },
        { staffId: cashier.id, method: "EFECTIVO" },
      );
      const order = (await getOrderByCode(sold.code))!;
      const ticket = order.tickets[0]!;
      return pickTicketBackground(order.items[0]!.ticketType.session.event.ticketBackgrounds, { sectionId: ticket.ticketType.sectionId, issuedAt: ticket.issuedAt })?.id ?? null;
    };
    const first = await setTicketBackground({ eventId, sectionId: vip.id, ...image(1) });
    expect(await sell()).toBe(first.id);

    const second = await setTicketBackground({ eventId, sectionId: vip.id, ...image(2) }, { onlyNew: true });
    expect((await seen()).VIP).toBe(first.id);
    // Nadie compró con el segundo: el tercero lo reemplaza y no queda guardado.
    const third = await setTicketBackground({ eventId, sectionId: vip.id, ...image(3) }, { onlyNew: true });
    expect(await prisma.ticketBackground.findUnique({ where: { id: second.id } })).toBeNull();
    expect(await sell()).toBe(third.id);
    expect((await seen()).VIP).toBe(first.id);

    // Con una vendida, el cuarto ya no borra al tercero.
    await setTicketBackground({ eventId, sectionId: vip.id, ...image(4) }, { onlyNew: true });
    expect(await prisma.ticketBackground.count({ where: { eventId, sectionId: vip.id } })).toBe(3);
    // «Para todas» deja uno solo, también para las ya vendidas.
    const last = await setTicketBackground({ eventId, sectionId: vip.id, ...image(5) });
    expect(await prisma.ticketBackground.count({ where: { eventId, sectionId: vip.id } })).toBe(1);
    expect((await seen()).VIP).toBe(last.id);
  });

  it("no sale en otro evento, no acepta una sección ajena y se borra con su evento", async () => {
    const a = await eventWithTwoSections();
    const b = await eventWithTwoSections();
    await setTicketBackground({ eventId: a.eventId, sectionId: null, ...image(1) });
    expect(await b.seen()).toEqual({ General: null, VIP: null });
    await expect(setTicketBackground({ eventId: b.eventId, sectionId: a.vip.id, ...image(2) })).rejects.toMatchObject({ code: "INVALID_ITEMS" });

    await deleteEventCompletely(a.eventId);
    expect(await prisma.ticketBackground.count({ where: { eventId: a.eventId } })).toBe(0);
  });
});
