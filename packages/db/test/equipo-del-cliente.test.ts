/**
 * El equipo de un cliente: el organizador que es la misma empresa trabaja, con sus propias cuentas, los eventos que iPass
 * le opera. Su personal vende, lee y cobra lo asignado; su administrador solo mira; los demás organizadores, nada.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomCode } from "@ticketera/core";
import { prisma } from "../src/client";
import { createStaffUser, moveStaffAccount } from "../src/operations/accounts";
import { getBarNights } from "../src/operations/bar";
import { canControlSession, getDoorAssignments, startDeviceSession } from "../src/operations/mobile";
import { canRedeemSession } from "../src/operations/nfc-redeem";
import { createOrganizer } from "../src/operations/organizations";
import { SIMULATED_PROVIDER, assignPromoter, createPromoterAccount, promoterEvents, sellAsPromoter, setPromoterCode } from "../src/operations/promoters";
import { createPromoCode, listPromoterCodes, previewPromo, updatePromoCode } from "../src/operations/promos";
import { addSessionSeller, assertCanSell, sessionSellers, setSalesAssignment } from "../src/operations/sales-scope";
import { sellAtBoxOffice } from "../src/operations/sales";
import { clientForOrganizer, eventTeamIds, organizerNamed, setClientTeam, teamEventWhere, teamManagers, visibleEventWhere, workEventWhere } from "../src/operations/team";
import { createGeneralAdmissionEvent } from "./fixtures";

afterAll(() => prisma.$disconnect());

const unique = () => randomCode(6).toLowerCase();
const TEMP = "Temporal2026";
type Role = "OPERATOR" | "CASHIER" | "BAR" | "PROMOTER" | "ADMIN";

const organizer = (name = `Impacta Eventos ${unique()}`) => prisma.organization.create({ data: { name, slug: `org-${unique()}`, currency: "BOB" } });

async function account(organizationId: string, role: Role) {
  const user = await createStaffUser({ organizationId, name: `Cuenta ${role}`, email: `${unique()}@prueba.test`, password: TEMP, role, salesScope: "ASSIGNED" });
  return { id: user!.id, email: user!.email, role, organizationId };
}

/** Un evento de iPass a la venta, cuyo cliente es el organizador `team`. */
async function operatedEvent(teamId: string | null, name = `Cliente ${unique()}`) {
  const { session } = await createGeneralAdmissionEvent({ sectionCapacity: 20, types: [{ name: "General", capacity: 20, unitAmount: 1000 }] });
  const full = await prisma.eventSession.findUniqueOrThrow({ where: { id: session.id }, include: { event: true, ticketTypes: true } });
  const platformId = full.event.organizationId;
  await prisma.organization.update({ where: { id: platformId }, data: { isPlatform: true } });
  const client = await prisma.client.create({ data: { organizationId: platformId, name, teamOrganizationId: teamId } });
  await prisma.event.update({ where: { id: full.eventId }, data: { clientId: client.id } });
  const gate = await prisma.accessPoint.create({ data: { venueId: full.venueId, name: `Puerta ${unique()}` } });
  return { platformId, client, sessionId: full.id, eventId: full.eventId, typeId: full.ticketTypes[0]!.id, session: { id: full.id, eventId: full.eventId }, gateId: gate.id };
}

const buyer = () => ({ name: "Ana Prueba", email: `ana-${unique()}@prueba.test`, document: "7654321" });
const sees = async (where: object, eventId: string) => (await prisma.event.count({ where: { id: eventId, ...where } })) === 1;

describe("el personal del organizador trabaja los eventos que iPass le opera", () => {
  it("el portero entra a la app con su cuenta de siempre y controla solo lo asignado", async () => {
    const team = await organizer();
    const event = await operatedEvent(team.id);
    const [porter, idle] = [await account(team.id, "OPERATOR"), await account(team.id, "OPERATOR")];
    await prisma.doorAssignment.create({ data: { userId: porter.id, sessionId: event.sessionId, accessPointId: event.gateId } });
    const phone = await startDeviceSession({ email: porter.email, password: TEMP, deviceId: `dev-${unique()}`, deviceName: "Moto" });
    if ("error" in phone) throw new Error(phone.error);
    expect((await getDoorAssignments(phone.staff)).map((s) => s.sessionId)).toEqual([event.sessionId]);
    expect(await canControlSession(phone.staff, event.sessionId)).toBeTruthy();
    expect(await getDoorAssignments({ ...phone.staff, id: idle.id })).toEqual([]);
    // Si el evento cambia de cliente, deja de ser suyo aunque la asignación siga ahí.
    await setClientTeam({ clientId: event.client.id, organizationId: null });
    expect(await getDoorAssignments(phone.staff)).toEqual([]);
    expect(await canControlSession(phone.staff, event.sessionId)).toBeFalsy();
  });

  it("el cajero vende la función asignada y no otra", async () => {
    const team = await organizer();
    const [event, other] = [await operatedEvent(team.id), await operatedEvent(team.id)];
    const cashier = await account(team.id, "CASHIER");
    const sell = (e: typeof event) =>
      sellAtBoxOffice({ sessionId: e.sessionId, items: [{ ticketTypeId: e.typeId, quantity: 1 }], buyer: buyer() }, { staffId: cashier.id, method: "EFECTIVO" });
    await expect(sell(event)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await setSalesAssignment(prisma, { organizationId: team.id, userId: cashier.id, eventId: event.eventId, sessionIds: [event.sessionId] });
    await sell(event);
    expect(await prisma.ticket.count({ where: { sessionId: event.sessionId, order: { issuedById: cashier.id } } })).toBe(1);
    await expect(sell(other)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
  });

  it("iPass lo suma desde la función y lo ve en «Quién puede vender»", async () => {
    const team = await organizer();
    const event = await operatedEvent(team.id);
    const [cashier, stranger] = [await account(team.id, "CASHIER"), await account((await organizer()).id, "CASHIER")];
    await addSessionSeller({ organizationId: event.platformId, userId: cashier.id, sessionId: event.sessionId });
    await expect(addSessionSeller({ organizationId: event.platformId, userId: stranger.id, sessionId: event.sessionId })).rejects.toThrow();
    const ids = eventTeamIds({ organizationId: event.platformId, client: { teamOrganizationId: team.id } });
    expect((await sessionSellers(event.session, ids)).assigned.map((a) => a.userId)).toEqual([cashier.id]);
    await assertCanSell(prisma, { userId: cashier.id, session: event.session });
  });

  it("la barra ve y cobra las noches asignadas, y el cajero autorizado canjea", async () => {
    const team = await organizer();
    const event = await operatedEvent(team.id);
    const bar = await account(team.id, "BAR");
    await expect(assertCanSell(prisma, { userId: bar.id, session: event.session })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await setSalesAssignment(prisma, { organizationId: team.id, userId: bar.id, eventId: event.eventId, sessionIds: [event.sessionId] });
    await assertCanSell(prisma, { userId: bar.id, session: event.session });
    expect(await getBarNights({ id: bar.id, name: "Barra", email: bar.email, role: "BAR", organizationId: team.id })).toBeInstanceOf(Array);
    const cashier = await account(team.id, "CASHIER");
    await prisma.membership.updateMany({ where: { userId: cashier.id }, data: { canRedeemNfc: true } });
    await setSalesAssignment(prisma, { organizationId: team.id, userId: cashier.id, eventId: event.eventId, sessionIds: [event.sessionId] });
    expect(await canRedeemSession({ ...cashier, role: "CASHIER" }, event.sessionId)).toBeTruthy();
    expect(await canRedeemSession({ ...(await account((await organizer()).id, "CASHIER")), role: "CASHIER" }, event.sessionId)).toBeFalsy();
  });

  it("iPass le cambia el código al promotor del cliente y le da un descuento en su evento", async () => {
    const team = await organizer();
    const [event, other] = [await operatedEvent(team.id), await operatedEvent(team.id)];
    await prisma.event.update({ where: { id: other.eventId }, data: { organizationId: event.platformId } });
    const [promoter, stranger] = [await account(team.id, "PROMOTER"), await account((await organizer()).id, "PROMOTER")];
    const cart = { sessionId: event.sessionId, items: [{ ticketTypeId: event.typeId, quantity: 2 }] };
    const assigned = await assignPromoter({ organizationId: team.id, userId: promoter.id, eventId: event.eventId, rule: { commissionType: "PERCENT", commissionValue: 10 } });

    // Su código personal: el nuevo vale en la web y el anterior deja de valer.
    const [mine, busy, offer] = [`PEPITO${unique()}`, `OCUPADO${unique()}`, `PEPITO5${unique()}`].map((c) => c.toUpperCase()) as [string, string, string];
    expect(await setPromoterCode({ organizationId: team.id, userId: promoter.id, code: ` ${mine.toLowerCase()} ` })).toEqual({ previous: assigned.code.code, code: mine });
    expect(await previewPromo({ ...cart, code: mine })).toMatchObject({ code: mine });
    await expect(previewPromo({ ...cart, code: assigned.code.code })).rejects.toMatchObject({ code: "PROMO_INVALID" });
    expect((await setPromoterCode({ organizationId: team.id, userId: promoter.id, code: mine })).previous).toBe(mine);
    // Ni uno mal escrito, ni uno que ya use quien maneja el evento (le ganaría y la venta no sumaría), ni en una cuenta de otra organización.
    await createPromoCode(event.platformId, { code: busy, discountType: "PERCENT", discountValue: 5 }, promoter.id);
    await expect(setPromoterCode({ organizationId: team.id, userId: promoter.id, code: "a b!" })).rejects.toMatchObject({ code: "INVALID_ITEMS" });
    await expect(setPromoterCode({ organizationId: team.id, userId: promoter.id, code: busy })).rejects.toMatchObject({ code: "DUPLICATE" });
    await expect(setPromoterCode({ organizationId: team.id, userId: stranger.id, code: `X${mine}` })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      createPromoterAccount({ organizationId: team.id, name: "Otro", email: `${unique()}@prueba.test`, password: TEMP, code: busy, assignment: { eventId: event.eventId, rule: { commissionType: "PERCENT", commissionValue: 5 } } }),
    ).rejects.toMatchObject({ code: "DUPLICATE" });

    // Un descuento de iPass a su nombre, solo en el evento que tiene asignado.
    const give = (userId: string, eventId: string | null) => createPromoCode(event.platformId, { code: offer, eventId, discountType: "PERCENT", discountValue: 5, promoterId: userId }, promoter.id);
    await expect(give(promoter.id, null)).rejects.toMatchObject({ code: "PROMO_INVALID" });
    await expect(give(promoter.id, other.eventId)).rejects.toMatchObject({ code: "PROMO_INVALID" });
    await expect(give(stranger.id, event.eventId)).rejects.toMatchObject({ code: "PROMO_INVALID" });
    const promo = await give(promoter.id, event.eventId);
    expect(await previewPromo({ ...cart, code: offer })).toMatchObject({ discountAmount: 100 });
    // Él lo aplica al vender y gana su comisión sobre lo cobrado.
    const { order } = await sellAsPromoter({ ...cart, buyer: buyer() }, { promoterId: promoter.id, provider: SIMULATED_PROVIDER, promoCode: offer });
    expect(await prisma.order.findUniqueOrThrow({ where: { code: order.code } })).toMatchObject({ discountAmount: 100, promoterId: promoter.id, commissionAmount: Math.round((order.totalAmount * 10) / 100) });
    // Cambiar sus límites no lo suelta, y en su ficha se ven los dos.
    expect(await updatePromoCode(event.platformId, promo.id, { maxUses: 50, promoterId: promoter.id }, promoter.id)).toMatchObject({ promoterId: promoter.id, maxUses: 50 });
    expect((await listPromoterCodes(team.id, promoter.id)).map((c) => c.code).sort()).toEqual([mine, offer].sort());
  });

  it("el promotor vende con su comisión y su código personal vale en la web", async () => {
    const team = await organizer();
    const event = await operatedEvent(team.id);
    const promoter = await account(team.id, "PROMOTER");
    const { code } = await assignPromoter({ organizationId: team.id, userId: promoter.id, eventId: event.eventId, rule: { commissionType: "PERCENT", commissionValue: 10 } });
    expect(code.organizationId).toBe(team.id);
    expect((await promoterEvents(promoter.id, team.id)).map((e) => e.eventId)).toEqual([event.eventId]);
    await sellAsPromoter({ sessionId: event.sessionId, items: [{ ticketTypeId: event.typeId, quantity: 1 }], buyer: buyer() }, { promoterId: promoter.id, provider: SIMULATED_PROVIDER });
    const cart = { sessionId: event.sessionId, items: [{ ticketTypeId: event.typeId, quantity: 1 }] };
    expect(await previewPromo({ ...cart, code: code.code })).toMatchObject({ code: code.code });
    // Un descuento del organizador no vale en el evento de iPass, ni el código personal en el evento de otro.
    const discount = await createPromoCode(team.id, { code: `DESC${unique()}`.toUpperCase(), discountType: "PERCENT", discountValue: 50 }, promoter.id);
    await expect(previewPromo({ ...cart, code: discount.code })).rejects.toMatchObject({ code: "PROMO_INVALID" });
    const foreign = await operatedEvent((await organizer()).id);
    await expect(previewPromo({ sessionId: foreign.sessionId, items: [{ ticketTypeId: foreign.typeId, quantity: 1 }], code: code.code })).rejects.toMatchObject({ code: "PROMO_INVALID" });
  });
});

describe("quién mira y quién no", () => {
  it("el administrador del organizador mira el evento desde que se publica, y no lo trabaja", async () => {
    const team = await organizer();
    const event = await operatedEvent(team.id);
    const admin = await account(team.id, "ADMIN");
    expect(await teamManagers(team.id)).toBe(1);
    expect(await sees(visibleEventWhere(team.id), event.eventId)).toBe(true);
    expect(await sees(workEventWhere(admin), event.eventId)).toBe(false);
    await expect(assertCanSell(prisma, { userId: admin.id, session: event.session })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    expect(await canControlSession({ ...admin, role: "ADMIN" } as never, event.sessionId)).toBeFalsy();
    expect(await canRedeemSession({ ...admin, role: "ADMIN" }, event.sessionId)).toBeFalsy();
    await prisma.event.update({ where: { id: event.eventId }, data: { status: "DRAFT" } });
    expect(await sees(visibleEventWhere(team.id), event.eventId)).toBe(false);
  });

  it("otro organizador no ve ni trabaja nada, y el filtro se puede combinar con una búsqueda", async () => {
    const [team, other] = [await organizer(), await organizer()];
    const event = await operatedEvent(team.id);
    expect(await sees(visibleEventWhere(other.id), event.eventId)).toBe(false);
    expect(await sees(teamEventWhere(other.id), event.eventId)).toBe(false);
    expect(await sees({ ...teamEventWhere(other.id), OR: [{ id: event.eventId }, { slug: "x" }] }, event.eventId)).toBe(false);
    const cashier = await account(other.id, "CASHIER");
    await prisma.membership.updateMany({ where: { userId: cashier.id }, data: { salesScope: "ALL" } });
    await expect(assertCanSell(prisma, { userId: cashier.id, session: event.session })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(setSalesAssignment(prisma, { organizationId: other.id, userId: cashier.id, eventId: event.eventId, sessionIds: [event.sessionId] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("devolver una cuenta creada en iPass a su organizador", () => {
  it("el portero conserva los eventos de ese cliente y pierde los demás", async () => {
    const team = await organizer();
    const event = await operatedEvent(team.id);
    const porter = await account(event.platformId, "OPERATOR");
    const own = await prisma.event.create({ data: { organizationId: event.platformId, title: "Otro de iPass", slug: `otro-${unique()}`, category: "OTRO", status: "PUBLISHED" } });
    const venue = await prisma.eventSession.findUniqueOrThrow({ where: { id: event.sessionId }, select: { venueId: true } });
    const ownSession = await prisma.eventSession.create({ data: { eventId: own.id, venueId: venue.venueId, startsAt: new Date(Date.now() + 86_400_000) } });
    for (const sessionId of [event.sessionId, ownSession.id]) await prisma.doorAssignment.create({ data: { userId: porter.id, sessionId, accessPointId: event.gateId } });
    await moveStaffAccount({ userId: porter.id, fromOrganizationId: event.platformId, toOrganizationId: team.id });
    expect((await prisma.doorAssignment.findMany({ where: { userId: porter.id } })).map((a) => a.sessionId)).toEqual([event.sessionId]);
  });
});

describe("unir un cliente con su organizador", () => {
  it("el organizador nuevo queda unido al cliente que ya se llamaba igual", async () => {
    const name = `Producción ${unique()}`;
    const event = await operatedEvent(null, name);
    const { organization } = await createOrganizer({
      name: `  ${name.toUpperCase().normalize("NFD").replace(/\p{Diacritic}/gu, "")} `,
      admin: { name: "Admin", email: `${unique()}@prueba.test`, password: TEMP },
      actorId: (await account(event.platformId, "ADMIN")).id,
    });
    expect((await prisma.client.findUniqueOrThrow({ where: { id: event.client.id } })).teamOrganizationId).toBe(organization.id);
    expect((await organizerNamed(prisma, name))?.id).toBe(organization.id);
    // Con dos del mismo nombre no se adivina.
    await organizer(name);
    expect(await organizerNamed(prisma, name)).toBeNull();
  });

  it("elegir un organizador para el evento crea su cliente una sola vez", async () => {
    const team = await organizer();
    const { platformId } = await operatedEvent(null);
    const first = await clientForOrganizer(platformId, team.id);
    expect(first).toMatchObject({ name: team.name, teamOrganizationId: team.id, organizationId: platformId });
    expect((await clientForOrganizer(platformId, team.id))?.id).toBe(first!.id);
    expect(await clientForOrganizer(platformId, platformId)).toBeNull();
    await expect(setClientTeam({ clientId: first!.id, organizationId: platformId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
