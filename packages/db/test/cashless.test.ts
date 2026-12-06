/**
 * Integración con cashless, lado iPass (contrato v1, docs/integracion-cashless.md): el evento en el formato del
 * contrato (con sus funciones y tipos de entrada), el aviso firmado y cuándo se reintenta, la clave de los pedidos y la
 * consulta de una entrada para el canje.
 */
import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { formatCode, randomCode, signTicketPayload } from "@ticketera/core";
import { prisma } from "../src/client";
import { createStaffUser } from "../src/operations/accounts";
import {
  cashlessEvent,
  cashlessKeyMatches,
  cashlessSignature,
  checkCashlessTicket,
  deliverCashlessNotice,
  listCashlessEvents,
  type CashlessEvent,
} from "../src/operations/cashless";
import { sellAtBoxOffice } from "../src/operations/sales";
import { voidOrder } from "../src/operations/voids";
import { createGeneralAdmissionEvent } from "./fixtures";

afterAll(() => prisma.$disconnect());

const SECRET = "clave-compartida-de-prueba";

/**
 * Evento con «Usa cashless», dos funciones (una cancelada) en un recinto con ciudad, el tipo «VIP» en la primera y
 * «General» en la segunda, y una venta en boletería.
 */
async function setup(opts: { cashless?: boolean } = {}) {
  const { session, types } = await createGeneralAdmissionEvent({ sectionCapacity: 50, types: [{ name: "VIP", capacity: 20 }] });
  const event = await prisma.event.update({
    where: { id: (await prisma.eventSession.findUniqueOrThrow({ where: { id: session.id } })).eventId },
    data: { cashless: opts.cashless ?? true, title: "Carnaval de prueba", status: "PUBLISHED" },
    include: { organization: true },
  });
  await prisma.venue.update({ where: { id: session.venueId }, data: { name: "Arena Pampa", city: "Santa Cruz" } });
  const end = new Date(session.startsAt.getTime() + 8 * 3_600_000);
  await prisma.eventSession.update({ where: { id: session.id }, data: { endsAt: end } });
  const later = await prisma.eventSession.create({
    data: { eventId: event.id, venueId: session.venueId, startsAt: new Date(session.startsAt.getTime() + 86_400_000), cancelledAt: new Date() },
  });
  const general = await prisma.ticketType.create({
    data: { sessionId: later.id, sectionId: types[0]!.sectionId, name: "General", unitAmount: 100, currency: "BOB", capacity: 10 },
  });
  const staff = (await createStaffUser({ organizationId: event.organizationId, name: "Caja", email: `c-${randomCode(8).toLowerCase()}@prueba.test`, password: "Prueba2026!", role: "ADMIN" }))!;
  const sale = await sellAtBoxOffice(
    { sessionId: session.id, items: [{ ticketTypeId: types[0]!.id, quantity: 1 }], buyer: { name: "Juan Pérez", email: "juan@correo.test", document: "1234567" } },
    { staffId: staff.id, method: "EFECTIVO" },
  );
  const ticket = await prisma.ticket.findFirstOrThrow({ where: { orderId: sale.id } });
  return { event, session, later, end, staff, sale, ticket, vip: types[0]!, general };
}

describe("evento en el formato del contrato", () => {
  it("lleva id, título, estado, cashless, moneda, organizador, todas sus funciones (también la cancelada) y sus tipos de entrada", async () => {
    const { event, session, later, end, vip, general } = await setup();
    expect(await cashlessEvent(event.id)).toEqual({
      id: event.id,
      titulo: "Carnaval de prueba",
      estado: "PUBLISHED",
      cashless: true,
      moneda: event.organization.currency,
      organizador: { id: event.organizationId, nombre: event.organization.name },
      funciones: [
        { id: session.id, inicio: session.startsAt.toISOString(), fin: end.toISOString(), recinto: "Arena Pampa", ciudad: "Santa Cruz", cancelada: false },
        { id: later.id, inicio: later.startsAt.toISOString(), fin: null, recinto: "Arena Pampa", ciudad: "Santa Cruz", cancelada: true },
      ],
      // Los de todas las funciones, en el orden de las funciones (también los de la cancelada).
      tiposEntrada: [
        { id: vip.id, nombre: "VIP" },
        { id: general.id, nombre: "General" },
      ],
    } satisfies CashlessEvent);
    expect(await cashlessEvent("no-existe")).toBeNull();
  });

  it("tipos de entrada: todos, en el orden de la página (agotados o sin venta también); [] si todavía no tiene", async () => {
    const { event, session, vip, general } = await setup();
    const sold = await prisma.ticketType.create({
      data: { sessionId: session.id, sectionId: vip.sectionId, name: "Agotada", unitAmount: 100, currency: "BOB", capacity: 1, sortOrder: 1, salesEndAt: new Date(Date.now() - 60_000) },
    });
    expect((await cashlessEvent(event.id))!.tiposEntrada).toEqual([
      { id: vip.id, nombre: "VIP" },
      { id: sold.id, nombre: "Agotada" },
      { id: general.id, nombre: "General" },
    ]);
    await prisma.ticketType.delete({ where: { id: sold.id } });
    expect((await cashlessEvent(event.id))!.tiposEntrada.map((t) => t.id)).toEqual([vip.id, general.id]);

    const empty = await createGeneralAdmissionEvent({ sectionCapacity: 10, types: [] });
    expect((await cashlessEvent(empty.session.eventId))!.tiposEntrada).toEqual([]);
  });

  it("la lista trae los eventos con cashless, los cancelados solo de los últimos 90 días", async () => {
    const withCashless = await setup();
    const without = await setup({ cashless: false });
    const recent = await setup();
    const old = await setup();
    await prisma.event.update({ where: { id: recent.event.id }, data: { status: "CANCELLED" } });
    await prisma.event.update({ where: { id: old.event.id }, data: { status: "CANCELLED" } });
    await prisma.$executeRaw`UPDATE "Event" SET "updatedAt" = now() - interval '91 days' WHERE id = ${old.event.id}`;

    const ids = (await listCashlessEvents()).map((e) => e.id);
    expect(ids).toContain(withCashless.event.id);
    expect(ids).toContain(recent.event.id);
    expect(ids).not.toContain(without.event.id);
    expect(ids).not.toContain(old.event.id);
    const listed = (await listCashlessEvents()).find((e) => e.id === withCashless.event.id);
    expect(listed).toEqual(await cashlessEvent(withCashless.event.id));
    expect(listed!.tiposEntrada).toEqual([
      { id: withCashless.vip.id, nombre: "VIP" },
      { id: withCashless.general.id, nombre: "General" },
    ]);
  });
});

describe("aviso firmado", () => {
  const event: CashlessEvent = {
    id: "ev1",
    titulo: "Carnaval",
    estado: "PUBLISHED",
    cashless: true,
    moneda: "BOB",
    organizador: { id: "org1", nombre: "Andes Live" },
    funciones: [{ id: "s1", inicio: "2027-02-13T20:00:00.000Z", fin: null, recinto: "Arena", ciudad: null, cancelada: false }],
    tiposEntrada: [
      { id: "tt1", nombre: "General" },
      { id: "tt2", nombre: "VIP" },
    ],
  };

  it("manda el evento con la fecha y la firma HMAC de «fecha.cuerpo» que verifica cashless", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const result = await deliverCashlessNotice({
      url: "https://cashless.ejemplo/",
      secret: SECRET,
      event,
      now: 1_765_000_000_000,
      fetch: (async (url: string, init: RequestInit) => {
        sent = { url, init };
        return new Response(JSON.stringify({ ok: true, accion: "creado" }), { status: 200 });
      }) as typeof fetch,
    });
    expect(result).toEqual({ status: 200, retry: false });
    const { url, init } = sent!;
    expect(url).toBe("https://cashless.ejemplo/api/integracion/ipass/eventos");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["X-Ipass-Fecha"]).toBe("1765000000000");
    // Igual que cashless: createHmac(secreto).update(fecha + ".").update(cuerpo crudo).
    const expected = "sha256=" + createHmac("sha256", SECRET).update("1765000000000.").update(Buffer.from(init.body as string)).digest("hex");
    expect(headers["X-Ipass-Firma"]).toBe(expected);
    expect(JSON.parse(init.body as string)).toEqual(event);
    expect(cashlessSignature(SECRET, "1765000000000", init.body as string)).toBe(expected);
    expect(cashlessSignature("otra-clave", "1765000000000", init.body as string)).not.toBe(expected);
  });

  it("reintenta solo si cashless no responde o responde 5xx", async () => {
    const answering = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;
    const base = { url: "https://cashless.ejemplo", secret: SECRET, event };
    expect(await deliverCashlessNotice({ ...base, fetch: answering(503) })).toEqual({ status: 503, retry: true });
    expect(await deliverCashlessNotice({ ...base, fetch: answering(500) })).toEqual({ status: 500, retry: true });
    expect(await deliverCashlessNotice({ ...base, fetch: answering(401) })).toEqual({ status: 401, retry: false });
    expect(await deliverCashlessNotice({ ...base, fetch: answering(400) })).toEqual({ status: 400, retry: false });
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await deliverCashlessNotice({ ...base, fetch: down })).toEqual({ status: null, retry: true });
  });
});

describe("clave de los pedidos de cashless", () => {
  it("acepta solo «Bearer <clave>» con la clave configurada (una clave mala da 401)", () => {
    expect(cashlessKeyMatches(`Bearer ${SECRET}`, SECRET)).toBe(true);
    expect(cashlessKeyMatches(`bearer ${SECRET}`, SECRET)).toBe(true);
    expect(cashlessKeyMatches("Bearer otra-clave", SECRET)).toBe(false);
    expect(cashlessKeyMatches(`Bearer ${SECRET}x`, SECRET)).toBe(false);
    expect(cashlessKeyMatches(SECRET, SECRET)).toBe(false);
    expect(cashlessKeyMatches(null, SECRET)).toBe(false);
    expect(cashlessKeyMatches(`Bearer ${SECRET}`, undefined)).toBe(false);
    expect(cashlessKeyMatches("Bearer ", "")).toBe(false);
  });
});

describe("entrada para el canje", () => {
  it("válida: código canónico, titular, tipo y función, leída del QR firmado o escrita; no la marca", async () => {
    const { event, session, ticket } = await setup();
    const qr = await signTicketPayload(ticket.code, process.env.TICKET_QR_SECRET!);
    const expected = {
      status: 200,
      body: {
        valida: true,
        codigo: formatCode(ticket.code),
        motivo: null,
        titular: { nombre: "Juan Pérez", doc: "1234567", email: "juan@correo.test" },
        tipoEntrada: "VIP",
        funcion: { id: session.id, inicio: session.startsAt.toISOString() },
      },
    };
    expect(await checkCashlessTicket(event.id, qr)).toEqual(expected);
    expect(await checkCashlessTicket(event.id, formatCode(ticket.code).toLowerCase())).toEqual(expected);
    // Solo consulta: la entrada sigue vigente y sin ingresos.
    const after = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
    expect([after.status, after.entries]).toEqual(["VALID", ticket.entries]);
    expect(await prisma.accessScan.count({ where: { ticketId: ticket.id } })).toBe(0);
  });

  it("de otro evento: válida no, con el motivo «Otro evento»", async () => {
    const mine = await setup();
    const other = await setup();
    expect(await checkCashlessTicket(other.event.id, mine.ticket.code)).toMatchObject({
      status: 200,
      body: { valida: false, motivo: "Otro evento", codigo: formatCode(mine.ticket.code), titular: null },
    });
  });

  it("que no existe: 404 «No existe» (también un QR con la firma falsificada)", async () => {
    const { event, ticket } = await setup();
    expect(await checkCashlessTicket(event.id, "ZZZZZ-ZZZZZ")).toEqual({ status: 404, body: { valida: false, motivo: "No existe" } });
    expect(await checkCashlessTicket(event.id, `TK1.${ticket.code}.firmaFalsa1234567890`)).toEqual({ status: 404, body: { valida: false, motivo: "No existe" } });
    expect(await checkCashlessTicket(event.id, "")).toEqual({ status: 404, body: { valida: false, motivo: "No existe" } });
  });

  it("anulada: válida no, con el motivo «Anulada»", async () => {
    const { event, staff, sale, ticket } = await setup();
    await voidOrder({ orderCode: sale.code, organizationId: event.organizationId, staffId: staff.id, reason: "Prueba de anulación", refund: false });
    expect(await checkCashlessTicket(event.id, ticket.code)).toMatchObject({ status: 200, body: { valida: false, motivo: "Anulada" } });
  });
});
