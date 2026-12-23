/**
 * Manillas con QR: vincular el QR de una entrada con el de una manilla; la entrada abre la puerta principal y la manilla,
 * las zonas internas; el teléfono (sin conexión) decide lo mismo que el servidor; cambio y baja de la manilla; y un evento
 * sin manillas sigue como siempre.
 */
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_CODE_RULE, parseMappedTable, randomCode, signTicketPayload, type ImportMapping } from "@ticketera/core";
import { prisma } from "../src/client";
import { scanTicket } from "../src/operations/access";
import { getAccessReport } from "../src/operations/access-report";
import { deleteEventCompletely } from "../src/operations/event-delete";
import { confirmImport, createImportDraft, undoImport } from "../src/operations/imports";
import { getLiveAccess } from "../src/operations/live";
import { getDoorAssignments, getDoorDownload } from "../src/operations/mobile";
import { linkNfcCard } from "../src/operations/nfc-cards";
import { canRedeemNfc, canRedeemSession, findTicketForRedeem, redeemSessions } from "../src/operations/nfc-redeem";
import { getZoneOccupancy } from "../src/operations/presence";
import { activeWristbands, getWristbandSetup, linkWristband, unlinkWristband } from "../src/operations/qr-wristbands";
import { issueGuestTickets } from "../src/operations/sales";
import { listSoldTickets } from "../src/operations/sold";
import { acceptTransfer, createTransfer } from "../src/operations/transfers";
import { Phone } from "./app-validator";
import { createGeneralAdmissionEvent } from "./fixtures";

afterAll(() => prisma.$disconnect());

const secret = () => process.env.TICKET_QR_SECRET!;
type GateName = "principal" | "vip" | "camerinos" | "salida" | "salidaVip";

/** General (principal), VIP y Camerinos (internas). Ana: General; Vera: VIP; Caro: VIP y Camerinos. */
async function setup(opts: { wristbands?: boolean; exits?: boolean; maxEntries?: number; vipCapacity?: number } = {}) {
  const { session, types } = await createGeneralAdmissionEvent({
    sectionCapacity: 60,
    types: [
      { name: "General", capacity: 20 },
      { name: "VIP", capacity: 20 },
      { name: "Artista", capacity: 20 },
    ],
  });
  const venueId = session.venueId;
  const zone = (name: string, level: number, extra = {}) => prisma.accessZone.create({ data: { venueId, name, level, internal: level >= 2, ...extra } });
  const general = await zone("General", 1);
  const vip = await zone("VIP", 2, opts.vipCapacity ? { capacity: opts.vipCapacity, blockWhenFull: true } : {});
  const camerinos = await zone("Camerinos", 3);
  await prisma.accessPoint.deleteMany({ where: { venueId } });
  const gate = (name: string, zoneId: string | null, direction: "IN" | "OUT" | "BOTH" = "IN") => prisma.accessPoint.create({ data: { venueId, name, zoneId, direction } });
  const gates = {
    principal: await gate("Puerta principal", general.id),
    vip: await gate("Acceso VIP", vip.id),
    camerinos: await gate("Acceso camerinos", camerinos.id),
    salida: opts.exits ? await gate("Salida", null, "OUT") : null,
    salidaVip: opts.exits ? await gate("Salida VIP", vip.id, "OUT") : null,
  };
  const [generalType, vipType, artistType] = ["General", "VIP", "Artista"].map((n) => types.find((t) => t.name === n)!);
  const open = (id: string, zones: { id: string }[]) => prisma.ticketType.update({ where: { id }, data: { maxEntries: opts.maxEntries ?? 1, zones: { connect: zones.map((z) => ({ id: z.id })) } } });
  await open(generalType!.id, [general]);
  await open(vipType!.id, [general, vip]);
  await open(artistType!.id, [general, vip, camerinos]);
  const event = await prisma.event.update({ where: { id: session.eventId }, data: { wristbandAccess: opts.wristbands ?? true } });
  const user = await prisma.staffUser.create({ data: { email: `mq-${randomCode(8).toLowerCase()}@prueba.test`, name: "Mostrador", passwordHash: "!" } });
  const staff = { id: user.id, role: "ADMIN" as const, organizationId: event.organizationId, name: user.name, email: user.email };
  await issueGuestTickets({ ticketTypeId: generalType!.id, guests: [{ name: "Ana" }], staffId: user.id });
  await issueGuestTickets({ ticketTypeId: vipType!.id, guests: [{ name: "Vera" }, { name: "Vito" }], staffId: user.id });
  await issueGuestTickets({ ticketTypeId: artistType!.id, guests: [{ name: "Caro" }], staffId: user.id });
  const people = await prisma.ticket.findMany({ where: { sessionId: session.id } });
  const [ana, vera, vito, caro] = ["Ana", "Vera", "Vito", "Caro"].map((n) => people.find((t) => t.holderName === n)!);
  const id = (name: GateName) => gates[name]!.id;
  const scan = (raw: string, name: GateName, extra: { method?: "QR" | "NFC" | "MANUAL"; offline?: boolean } = {}) =>
    scanTicket({ sessionId: session.id, raw, accessPointId: id(name), operatorId: user.id, method: "QR", ...extra });
  const link = (ticket: { code: string }, wristband: string, replace = false) => linkWristband(staff, { sessionId: session.id, code: ticket.code, wristband, replace });
  const download = async (name: GateName | null, since?: Date) => (await getDoorDownload({ sessionId: session.id, accessPointId: name ? id(name) : undefined, since }))!;
  const phone = async (name: GateName | null) => new Phone(await download(name));
  return { session, event, staff, gates, zones: { general, vip, camerinos }, ana: ana!, vera: vera!, vito: vito!, caro: caro!, scan, link, download, phone };
}

describe("vincular", () => {
  it("guarda la manilla, quién la vinculó y queda en Seguridad; la misma otra vez no hace nada", async () => {
    const { vera, link, staff } = await setup();
    expect(await link(vera, " mn-0001 ")).toEqual({ ok: true, code: vera.code, wristband: "mn-0001", replaced: false });
    expect((await link(vera, "MN0001")).ok).toBe(true);
    const rows = await prisma.ticketWristband.findMany({ where: { ticketId: vera.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code: "mn-0001", key: "MN0001", activeKey: "MN0001", linkedById: staff.id, revokedAt: null });
    expect(await prisma.auditLog.count({ where: { entityId: vera.id, action: "ticket.wristband_linked" } })).toBe(1);
  });

  it("una manilla es de una sola persona y una persona tiene una sola manilla", async () => {
    const { vera, vito, link } = await setup();
    await link(vera, "MN-0001");
    expect(await link(vito, "mn 0001")).toEqual({ ok: false, reason: "IN_USE", detail: vera.code });
    expect(await link(vera, "MN-0002")).toEqual({ ok: false, reason: "ALREADY_LINKED", detail: "MN-0001" });
  });

  it("dos mostradores a la vez: ni una manilla para dos personas ni dos manillas para una", async () => {
    const { vera, vito, link } = await setup();
    const same = await Promise.all([link(vera, "MN-0001"), link(vito, "MN-0001")]);
    expect(same.filter((r) => r.ok)).toHaveLength(1);
    const free = same[0]!.ok ? vito : vera;
    const two = await Promise.all([link(free, "MN-0002"), link(free, "MN-0003")]);
    expect(two.filter((r) => r.ok)).toHaveLength(1);
    expect(await prisma.ticketWristband.count({ where: { ticketId: free.id, activeKey: { not: null } } })).toBe(1);
  });

  it("no acepta el QR de una entrada, un código cortado, una entrada anulada ni un evento sin manillas", async () => {
    const { vera, vito, link, session, event } = await setup();
    expect(await link(vera, await signTicketPayload(vito.code, secret()))).toEqual({ ok: false, reason: "INVALID_CODE" });
    expect(await link(vera, vito.code)).toEqual({ ok: false, reason: "IS_TICKET" });
    expect(await link(vera, "12")).toEqual({ ok: false, reason: "INVALID_CODE" });
    await prisma.ticket.update({ where: { id: vito.id }, data: { status: "CANCELLED" } });
    expect(await link(vito, "MN-0001")).toEqual({ ok: false, reason: "TICKET_INACTIVE" });
    expect(await link({ code: "ZZZZZZZZZZ" }, "MN-0001")).toEqual({ ok: false, reason: "TICKET_NOT_FOUND" });
    await prisma.event.update({ where: { id: event.id }, data: { wristbandAccess: false } });
    expect(await link(vera, "MN-0001")).toEqual({ ok: false, reason: "NOT_ENABLED" });
    expect(await activeWristbands(prisma, session.eventId)).toBe(0);
  });

  it("solo quien puede canjear: un portero sin permiso no; el evento aparece en su lista aunque no use NFC", async () => {
    const { vera, session, staff } = await setup();
    const user = await prisma.staffUser.create({ data: { email: `p-${randomCode(8).toLowerCase()}@prueba.test`, name: "P", passwordHash: "!", memberships: { create: { organizationId: staff.organizationId, role: "OPERATOR" } } } });
    const porter = { ...staff, id: user.id, role: "OPERATOR" as const };
    expect(await canRedeemNfc(porter)).toBe(false);
    expect(await linkWristband(porter, { sessionId: session.id, code: vera.code, wristband: "MN-1" })).toEqual({ ok: false, reason: "FORBIDDEN" });
    expect((await redeemSessions(staff)).map((s) => s.id)).toContain(session.id);
  });

  it("en el mostrador: reconoce la entrada (también si ya ingresó), avisa si su tipo no abre zonas y si se leyó la manilla", async () => {
    const { ana, vera, link, scan, session, staff } = await setup();
    await scan(vera.code, "principal");
    expect(await findTicketForRedeem(staff, session.id, vera.code)).toMatchObject({ ok: true, ticket: { qrWristbands: true, nfc: false, currentWristband: null, notice: null } });
    await link(vera, "MN-0001");
    expect(await findTicketForRedeem(staff, session.id, vera.code)).toMatchObject({ ok: true, ticket: { currentWristband: "MN-0001" } });
    expect(await findTicketForRedeem(staff, session.id, "MN-0001")).toEqual({ ok: false, reason: "IS_WRISTBAND" });
    const general = await findTicketForRedeem(staff, session.id, ana.code);
    expect(general.ok && general.ticket.notice).toMatch(/no incluye ninguna zona interna/);
  });
});

describe("en la puerta", () => {
  it("la entrada abre la principal y la manilla las zonas internas; al revés, puerta equivocada", async () => {
    const { vera, link, scan } = await setup();
    await link(vera, "MN-0001");
    expect(await scan("MN-0001", "principal")).toMatchObject({ result: "WRONG_GATE", allowedGates: ["Acceso VIP"], ticket: { code: vera.code } });
    expect(await scan(await signTicketPayload(vera.code, secret()), "principal")).toMatchObject({ result: "ACCEPTED", movement: "ENTRY", zone: "General" });
    expect(await scan(vera.code, "vip")).toMatchObject({ result: "WRONG_GATE", allowedGates: ["Puerta principal"] });
    expect(await scan("mn 0001", "vip")).toMatchObject({ result: "ACCEPTED", movement: "ZONE_CHANGE", zone: "VIP" });
    const scans = await prisma.accessScan.findMany({ where: { ticketId: vera.id }, orderBy: { scannedAt: "asc" }, include: { wristband: true } });
    expect(scans.map((s) => [s.credential, s.result, s.wristband?.code ?? null])).toEqual([
      ["WRISTBAND", "WRONG_GATE", "MN-0001"],
      ["TICKET", "ACCEPTED", null],
      ["TICKET", "WRONG_GATE", null],
      ["WRISTBAND", "ACCEPTED", "MN-0001"],
    ]);
  });

  it("cada manilla abre solo las zonas de su tipo; el paso no cuenta como ingreso y el aforo por zona se mueve", async () => {
    const { vera, caro, ana, link, scan, session } = await setup();
    await link(vera, "MN-0001");
    await link(caro, "MN-0002");
    await link(ana, "MN-0003");
    for (const t of [vera, caro, ana]) await scan(t.code, "principal");
    expect(await scan("MN-0001", "camerinos")).toMatchObject({ result: "WRONG_GATE", allowedGates: ["Acceso VIP"] });
    expect(await scan("MN-0002", "camerinos")).toMatchObject({ result: "ACCEPTED", zone: "Camerinos" });
    expect(await scan("MN-0003", "vip")).toMatchObject({ result: "WRONG_GATE", allowedGates: [] });
    const zones = await getZoneOccupancy(session.id);
    expect(zones!.zones.map((z) => [z.name, z.inside])).toEqual([["General", 2], ["VIP", 0], ["Camerinos", 1]]);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: caro.id } })).entries).toBe(1);
  });

  it("sin control de salida la manilla entra las veces que haga falta; la entrada usada no vuelve a pasar", async () => {
    const { vera, link, scan } = await setup();
    await link(vera, "MN-0001");
    await scan(vera.code, "principal");
    expect((await scan("MN-0001", "vip")).result).toBe("ACCEPTED");
    expect((await scan("MN-0001", "vip")).result).toBe("ACCEPTED");
    // La persona está en el VIP y alguien prueba una copia de su entrada en la puerta principal.
    expect((await scan(vera.code, "principal")).result).toBe("ALREADY_USED");
  });

  it("con puerta de salida en la zona: tiene que salir para volver a entrar; salir de la zona no es salir del evento", async () => {
    const { vera, link, scan } = await setup({ exits: true });
    await link(vera, "MN-0001");
    await scan(vera.code, "principal");
    expect((await scan("MN-0001", "salidaVip")).result).toBe("NOT_INSIDE");
    expect((await scan("MN-0001", "vip")).result).toBe("ACCEPTED");
    expect((await scan("MN-0001", "vip")).result).toBe("ALREADY_USED");
    expect(await scan("MN-0001", "salidaVip")).toMatchObject({ result: "ACCEPTED", movement: "ZONE_CHANGE", zone: "General" });
    expect(await prisma.ticket.findUniqueOrThrow({ where: { id: vera.id } })).toMatchObject({ inside: true, status: "USED" });
    expect((await scan("MN-0001", "vip")).result).toBe("ACCEPTED");
    // La salida del evento se lee con la entrada.
    expect((await scan("MN-0001", "salida")).result).toBe("WRONG_GATE");
    expect(await scan(vera.code, "salida")).toMatchObject({ result: "ACCEPTED", movement: "EXIT" });
  });

  it("sin ingreso principal registrado la manilla pasa igual y la entrada sigue sin usar", async () => {
    const { vera, link, scan } = await setup();
    await link(vera, "MN-0001");
    expect(await scan("MN-0001", "vip")).toMatchObject({ result: "ACCEPTED", movement: "ZONE_CHANGE" });
    expect(await prisma.ticket.findUniqueOrThrow({ where: { id: vera.id } })).toMatchObject({ status: "VALID", inside: false, entries: 0 });
    expect(await scan(vera.code, "principal")).toMatchObject({ result: "ACCEPTED", movement: "ENTRY" });
  });

  it("zona llena, entrada anulada y manilla de otra función del mismo evento", async () => {
    const { vera, vito, link, scan, session, event } = await setup({ vipCapacity: 1 });
    await link(vera, "MN-0001");
    await link(vito, "MN-0002");
    for (const t of [vera, vito]) await scan(t.code, "principal");
    expect((await scan("MN-0001", "vip")).result).toBe("ACCEPTED");
    expect((await scan("MN-0002", "vip")).result).toBe("ZONE_FULL");
    await prisma.ticket.update({ where: { id: vito.id }, data: { status: "CANCELLED" } });
    expect((await scan("MN-0002", "vip")).result).toBe("CANCELLED");
    const other = await prisma.eventSession.create({ data: { eventId: event.id, venueId: session.venueId, startsAt: new Date(Date.now() + 40 * 24 * 60 * 60_000) } });
    expect((await scanTicket({ sessionId: other.id, raw: "MN-0001", method: "QR" })).result).toBe("WRONG_SESSION");
    expect((await scanTicket({ sessionId: other.id, raw: "NO-EXISTE-9", method: "QR" })).result).toBe("INVALID");
  });
});

describe("cambio y baja", () => {
  it("una manilla perdida se cambia: la vieja no abre, la nueva sí, y queda el historial", async () => {
    const { vera, link, scan } = await setup();
    await link(vera, "MN-0001");
    await scan(vera.code, "principal");
    expect(await link(vera, "MN-0002", true)).toMatchObject({ ok: true, replaced: true });
    expect((await scan("MN-0001", "vip")).result).toBe("CANCELLED");
    expect((await scan("MN-0002", "vip")).result).toBe("ACCEPTED");
    const rows = await prisma.ticketWristband.findMany({ where: { ticketId: vera.id }, orderBy: { linkedAt: "asc" } });
    expect(rows.map((r) => [r.code, r.activeKey !== null, r.revokeReason])).toEqual([["MN-0001", false, "Se cambió por otra manilla"], ["MN-0002", true, null]]);
  });

  it("vinculada por error: se da de baja con motivo y se puede vincular a quien corresponde", async () => {
    const { vera, vito, link, scan, staff } = await setup();
    await link(vera, "MN-0001");
    await expect(unlinkWristband(staff, { ticketId: vera.id, reason: " " })).rejects.toThrow(/motivo/);
    await unlinkWristband(staff, { ticketId: vera.id, reason: "Era de Vito" });
    await expect(unlinkWristband(staff, { ticketId: vera.id, reason: "Otra vez" })).rejects.toThrow(/no tiene una manilla/);
    expect((await scan("MN-0001", "vip")).result).toBe("CANCELLED");
    expect((await link(vito, "MN-0001")).ok).toBe(true);
    expect(await scan("MN-0001", "vip")).toMatchObject({ result: "ACCEPTED", ticket: { code: vito.code } });
  });
});

describe("la app de puerta, sin conexión, decide lo mismo que el servidor", () => {
  it("puerta principal: lee la entrada y no la manilla", async () => {
    const { vera, link, phone } = await setup();
    await link(vera, "MN-0001");
    const main = await phone("principal");
    expect(main.total).toBe(4); // las manillas no se cuentan como entradas
    expect(main.read("MN-0001")).toMatchObject({ verdict: "WRONG_GATE", type: "VIP · la manilla es para las zonas internas" });
    expect(main.read(await signTicketPayload(vera.code, secret()))).toMatchObject({ verdict: "ACCEPTED", movement: "ENTRY" });
    expect(main.read(vera.code)).toMatchObject({ verdict: "ALREADY_USED" });
    expect((await phone(null)).read("MN-0001").verdict).toBe("WRONG_GATE");
  });

  it("zona interna: lee la manilla y no la entrada, con y sin ingreso principal conocido", async () => {
    const { ana, vera, vito, caro, link, scan, phone } = await setup();
    await link(vera, "https://manillas.bo/w/MN-0001");
    await link(caro, "MN-0002");
    await link(ana, "MN-0003");
    await scan(vera.code, "principal");
    const vip = await phone("vip");
    expect(vip.read(vera.code)).toMatchObject({ verdict: "WRONG_GATE", type: "VIP · aquí se lee la manilla" });
    expect(vip.read(vito.code)).toMatchObject({ verdict: "WRONG_GATE", type: "VIP · todavía no tiene manilla" });
    expect(vip.read("https://manillas.bo/w/MN-0001")).toMatchObject({ verdict: "ACCEPTED", movement: "ZONE_CHANGE" });
    expect(vip.read("MN-0002")).toMatchObject({ verdict: "ACCEPTED", movement: "ENTRY" }); // todavía no llegó su ingreso principal
    expect(vip.read("MN-0003")).toMatchObject({ verdict: "WRONG_GATE", detail: "Esta entrada no abre esta zona." });
    expect(vip.read("MN-9999").verdict).toBe("NOT_FOUND");
    const dressing = await phone("camerinos");
    expect(dressing.read("MN-0001")).toMatchObject({ verdict: "WRONG_GATE", detail: "No abre esta zona. Debe entrar por: Acceso VIP" });
    expect(dressing.read("MN-0002").verdict).toBe("ACCEPTED");
  });

  it("al sincronizar, la manilla vuelve a pasar; en una zona con salida, solo después de salir", async () => {
    for (const exits of [false, true]) {
      const { vera, link, scan, phone, download } = await setup({ exits });
      await link(vera, "MN-0001");
      await scan(vera.code, "principal");
      const vip = await phone("vip");
      const since = new Date(Date.now() - 1000);
      expect(vip.read("MN-0001").verdict).toBe("ACCEPTED");
      expect((await scan("MN-0001", "vip")).result).toBe("ACCEPTED");
      vip.apply(await download("vip", since));
      const again = vip.read("MN-0001").verdict;
      expect(again).toBe(exits ? "ALREADY_USED" : "ACCEPTED");
      expect((await scan("MN-0001", "vip")).result).toBe(again);
      if (!exits) continue;
      const out = await phone("salidaVip");
      expect(out.read("MN-0001")).toMatchObject({ verdict: "ACCEPTED", movement: "EXIT", askExit: false });
      expect((await scan("MN-0001", "salidaVip")).result).toBe("ACCEPTED");
      expect((await phone("salidaVip")).read("MN-0001").verdict).toBe("NOT_INSIDE");
      expect((await phone("vip")).read("MN-0001").verdict).toBe("ACCEPTED");
    }
  });

  it("con reingreso permitido y sin puertas de salida, la manilla no se confunde con una salida", async () => {
    const { vera, link, scan, phone } = await setup({ maxEntries: 0 });
    await link(vera, "MN-0001");
    await scan(vera.code, "principal");
    await scan("MN-0001", "vip");
    expect((await phone("vip")).read("MN-0001")).toMatchObject({ verdict: "ACCEPTED", movement: "ZONE_CHANGE" });
    expect(await scan("MN-0001", "vip")).toMatchObject({ result: "ACCEPTED", movement: "ZONE_CHANGE" });
    // En la principal, la entrada de quien está en el VIP es una salida (el portero confirma), igual que antes.
    expect((await phone("principal")).read(vera.code)).toMatchObject({ verdict: "ACCEPTED", movement: "EXIT", askExit: true });
    expect(await scan(vera.code, "principal")).toMatchObject({ result: "ACCEPTED", movement: "EXIT" });
  });

  it("los cambios llegan solos: recién vinculada, cambiada, dada de baja y pasada a otra persona", async () => {
    const { vera, vito, link, staff, phone, download } = await setup();
    const vip = await phone("vip");
    const since = new Date(Date.now() - 1000);
    expect(vip.read("MN-0001").verdict).toBe("NOT_FOUND");
    await link(vera, "MN-0001");
    vip.apply(await download("vip", since));
    expect(vip.read("MN-0001").verdict).toBe("ACCEPTED");
    await link(vera, "MN-0002", true);
    vip.apply(await download("vip", since));
    expect([vip.read("MN-0001").verdict, vip.read("MN-0002").verdict]).toEqual(["NOT_FOUND", "ACCEPTED"]);
    await unlinkWristband(staff, { ticketId: vera.id, reason: "Perdida" });
    vip.apply(await download("vip", since));
    expect(vip.read("MN-0002").verdict).toBe("CANCELLED");
    const later = new Date(Date.now() + 1);
    await new Promise((r) => setTimeout(r, 20));
    await link(vito, "MN-0002");
    vip.apply(await download("vip", later));
    expect(vip.read("MN-0002").verdict).toBe("ACCEPTED");
    expect((await phone("vip")).read("MN-0002").verdict).toBe("ACCEPTED");
  });

  it("el chip NFC también vale como manilla en las zonas internas, y su texto no sirve como QR", async () => {
    const { vera, staff, session, scan, phone } = await setup();
    await prisma.ticketType.updateMany({ where: { sessionId: session.id }, data: { accessMethods: ["QR", "NFC"] } });
    const uid = "047F8C520F7A80";
    expect((await linkNfcCard(staff, { sessionId: session.id, code: vera.code, uid })).ok).toBe(true);
    await scan(vera.code, "principal");
    const vip = await phone("vip");
    expect(vip.chip(uid)).toMatchObject({ verdict: "ACCEPTED", movement: "ZONE_CHANGE" });
    const [read] = vip.pending;
    expect(await scan(read!.raw, "vip", { method: "NFC" })).toMatchObject({ result: "ACCEPTED", zone: "VIP" });
    expect((await phone("vip")).read(read!.raw, "QR").verdict).toBe("METHOD_NOT_ALLOWED");
    expect((await scan(read!.raw, "vip", { method: "QR" })).result).not.toBe("ACCEPTED");
  });

  it("la lista de funciones de la app ofrece leer QR aunque las entradas solo admitan NFC", async () => {
    const { session, staff } = await setup();
    await prisma.ticketType.updateMany({ where: { sessionId: session.id }, data: { accessMethods: ["NFC"] } });
    const mine = (await getDoorAssignments(staff)).find((a) => a.sessionId === session.id);
    expect(mine!.methods).toEqual(["QR", "NFC"]);
  });
});

describe("importar con la manilla", () => {
  const mapping: ImportMapping = { headerRow: 0, columns: { code: 0, name: 1, wristband: 2 }, fixed: { type: "VIP" }, values: {}, codeRule: DEFAULT_CODE_RULE };
  const draftOf = (eventId: string, staffId: string, rows: string[][]) =>
    createImportDraft({
      eventId,
      staffId,
      fileName: "accesos.xlsx",
      parsed: parseMappedTable([["Código", "Nombre", "Manilla"], ...rows], mapping),
      external: { sourceName: "Otro", codeRule: DEFAULT_CODE_RULE, readMethod: "QR", mapping },
    });
  const messages = (draft: { errors: unknown }) => (draft.errors as { line: number; message: string }[]).map((e) => `${e.line}: ${e.message}`);

  it("cada fila queda vinculada al confirmar; en la puerta funcionan los dos códigos y al deshacer se liberan", async () => {
    const { session, staff, vera, scan } = await setup();
    const draft = await draftOf(session.eventId, staff.id, [["EXT-1", "Iris", "MN-100"], ["EXT-2", "Ivo", ""]]);
    expect(messages(draft)).toEqual([]);
    await confirmImport({ batchId: draft.id, staffId: staff.id });
    const iris = await prisma.ticket.findFirstOrThrow({ where: { sessionId: session.id, externalKey: "EXT1" }, include: { wristbands: true } });
    expect(iris.wristbands).toMatchObject([{ code: "MN-100", activeKey: "MN100", source: "IMPORT", linkedById: staff.id }]);
    expect(await scan("EXT-1", "principal")).toMatchObject({ result: "ACCEPTED", movement: "ENTRY" });
    expect((await scan("EXT-1", "vip")).result).toBe("WRONG_GATE");
    expect(await scan("mn100", "vip")).toMatchObject({ result: "ACCEPTED", zone: "VIP" });

    // Otra carga con esa manilla, o con un código igual al de una manilla vinculada, no pasa.
    expect(messages(await draftOf(session.eventId, staff.id, [["EXT-3", "Ada", "MN-100"]]))).toEqual([expect.stringMatching(/^2: La manilla MN-100 ya está vinculada/)]);
    expect(messages(await draftOf(session.eventId, staff.id, [["MN-100", "Leo", ""]]))).toEqual([expect.stringMatching(/^2: .*manilla ya vinculada/)]);
    expect(messages(await draftOf(session.eventId, staff.id, [["EXT-3", "Ada", vera.code]]))).toEqual([expect.stringMatching(/^2: .*mismo código que una entrada/)]);

    const other = await draftOf(session.eventId, staff.id, [["EXT-9", "Zoe", "MN-900"]]);
    await confirmImport({ batchId: other.id, staffId: staff.id });
    await undoImport({ batchId: other.id, staffId: staff.id });
    expect(await prisma.ticketWristband.count({ where: { sessionId: session.id, key: "MN900", activeKey: { not: null } } })).toBe(0);
    expect(messages(await draftOf(session.eventId, staff.id, [["EXT-9", "Zoe", "MN-900"]]))).toEqual([]);
  });

  it("si la manilla se entregó en el mostrador entre la vista previa y la confirmación, no se carga nada", async () => {
    const { session, staff, vera, link } = await setup();
    const draft = await draftOf(session.eventId, staff.id, [["EXT-1", "Iris", "MN-100"]]);
    await link(vera, "MN-100");
    await expect(confirmImport({ batchId: draft.id, staffId: staff.id })).rejects.toThrow(/manilla del archivo se vinculó/);
    expect(await prisma.ticket.count({ where: { sessionId: session.id, externalKey: "EXT1" } })).toBe(0);
  });

  it("en un evento sin manillas, la columna no se usa", async () => {
    const { session, staff } = await setup({ wristbands: false });
    const draft = await draftOf(session.eventId, staff.id, [["EXT-1", "Iris", "MN-100"]]);
    await confirmImport({ batchId: draft.id, staffId: staff.id });
    expect(await prisma.ticketWristband.count({ where: { sessionId: session.id } })).toBe(0);
  });
});

describe("reportes", () => {
  it("el reporte de accesos relaciona cada entrada con su manilla y separa el ingreso de los pasos por zonas", async () => {
    const { session, staff, vera, vito, caro, ana, link, scan } = await setup();
    await link(vera, "MN-01");
    await link(vera, "MN-02", true);
    await link(caro, "MN-03");
    await scan(vera.code, "principal");
    await scan("MN-02", "vip");
    await scan("MN-02", "vip");
    await scan("MN-03", "camerinos"); // sin ingreso principal
    await scan("MN-01", "vip"); // la vieja: rechazada
    await scan(ana.code, "vip"); // la entrada en una zona interna: rechazada
    const report = (await getAccessReport(session.id))!;
    expect(report.totals).toMatchObject({ loaded: 4, entered: 1, missing: 3, wristbands: 2, zonePasses: 3, withoutMainEntry: 1, rejected: 2, reentries: 0, exits: 0 });
    expect(report.byZone).toEqual([
      { name: "VIP", people: 1, passes: 2, rejected: 2 },
      { name: "Camerinos", people: 1, passes: 1, rejected: 0 },
    ]);
    const person = (name: string) => report.people.find((p) => p.name === name)!;
    expect(person("Vera")).toMatchObject({ wristband: "MN-02", previousWristbands: ["MN-01"], wristbandLinkedBy: staff.name, zonePasses: 2, lastZone: "VIP", entries: 1, withoutMainEntry: false });
    expect(person("Caro")).toMatchObject({ status: "MISSING", wristband: "MN-03", zonePasses: 1, lastZone: "Camerinos", withoutMainEntry: true });
    expect(person("Vito")).toMatchObject({ wristband: null, zonePasses: 0 });
    expect(report.scans.map((s) => [s.credential, s.wristband, s.internalGate, s.result])).toEqual([
      ["TICKET", null, false, "ACCEPTED"],
      ["WRISTBAND", "MN-02", true, "ACCEPTED"],
      ["WRISTBAND", "MN-02", true, "ACCEPTED"],
      ["WRISTBAND", "MN-03", true, "ACCEPTED"],
      ["WRISTBAND", "MN-01", true, "CANCELLED"],
      ["TICKET", null, true, "WRONG_GATE"],
    ]);
    expect(report.byGate.find((g) => g.name === "Acceso VIP")).toMatchObject({ entries: 0, passes: 2, rejected: 2 });
    // En «Entradas vendidas» se ve y se busca por la manilla.
    const found = await listSoldTickets({ eventId: session.eventId, q: "mn02" });
    expect(found.rows.map((r) => [r.code, r.wristband])).toEqual([[vera.code, "MN-02"]]);
    expect(vito.code).not.toBe(vera.code);
  });
});

describe("permisos, anuladas y transferencias", () => {
  it("evento de control: lo vincula quien lo administra desde el panel; en la app, solo la cuenta asignada", async () => {
    const { session, staff, vera } = await setup();
    await prisma.event.update({ where: { id: session.eventId }, data: { mode: "CONTROL" } });
    expect(await canRedeemSession(staff, session.id)).toBe(false);
    const panel = { ...staff, panel: true };
    expect(await canRedeemSession(panel, session.id)).toBe(true);
    expect((await redeemSessions(panel)).map((s) => s.id)).toContain(session.id);
    expect((await redeemSessions(staff)).map((s) => s.id)).not.toContain(session.id);
    expect((await linkWristband(panel, { sessionId: session.id, code: vera.code, wristband: "MN-01" })).ok).toBe(true);
    // Sin «Manillas con QR» sigue la regla de siempre, y un cajero no entra aunque trabaje en el panel.
    expect(await canRedeemSession({ ...panel, role: "CASHIER" }, session.id)).toBe(false);
    await prisma.event.update({ where: { id: session.eventId }, data: { wristbandAccess: false } });
    expect(await canRedeemSession(panel, session.id)).toBe(false);
  });

  it("la manilla de una entrada anulada se puede entregar a otra persona", async () => {
    const { vera, vito, link, scan } = await setup();
    await link(vera, "MN-01");
    await prisma.ticket.update({ where: { id: vera.id }, data: { status: "CANCELLED" } });
    expect((await link(vito, "MN-01")).ok).toBe(true);
    expect(await scan("MN-01", "vip")).toMatchObject({ result: "ACCEPTED", ticket: { code: vito.code } });
  });

  it("app de canje: en un evento de control vincula el portero asignado que tiene el permiso; los demás, no", async () => {
    const { session, event, vera } = await setup();
    await prisma.event.update({ where: { id: event.id }, data: { mode: "CONTROL", status: "PUBLISHED" } });
    const door = async (canRedeemNfc: boolean, assigned: boolean) => {
      const email = `pq-${randomCode(8).toLowerCase()}@prueba.test`;
      const user = await prisma.staffUser.create({ data: { email, name: "Portero", passwordHash: "!", memberships: { create: { organizationId: event.organizationId, role: "OPERATOR", canRedeemNfc } } } });
      if (assigned) await prisma.doorAssignment.create({ data: { userId: user.id, sessionId: session.id } });
      return { id: user.id, role: "OPERATOR" as const, organizationId: event.organizationId, name: "Portero", email };
    };
    const [ready, noPermission, notAssigned] = [await door(true, true), await door(false, true), await door(true, false)];
    // La app se entera de que el evento usa manillas con QR por la lista de funciones.
    expect(await getDoorAssignments(ready)).toMatchObject([{ sessionId: session.id, wristbands: true }]);
    expect(await findTicketForRedeem(ready, session.id, vera.code)).toMatchObject({ ok: true, ticket: { holder: "Vera", qrWristbands: true, currentWristband: null } });
    for (const staff of [noPermission, notAssigned]) {
      expect(await findTicketForRedeem(staff, session.id, vera.code)).toEqual({ ok: false, reason: "FORBIDDEN" });
      expect(await linkWristband(staff, { sessionId: session.id, code: vera.code, wristband: "MN-01" })).toEqual({ ok: false, reason: "FORBIDDEN" });
    }
    expect(await linkWristband(ready, { sessionId: session.id, code: vera.code, wristband: "MN-01" })).toMatchObject({ ok: true, wristband: "MN-01" });
    await prisma.event.update({ where: { id: event.id }, data: { wristbandAccess: false } });
    expect((await getDoorAssignments(ready))[0]).not.toHaveProperty("wristbands");
  });

  it("ingreso en vivo: qué hizo cada portero y las últimas lecturas, aceptadas y rechazadas", async () => {
    const { session, staff, gates, vera, ana, link, scan } = await setup();
    const idle = await prisma.staffUser.create({ data: { email: `iv-${randomCode(8).toLowerCase()}@prueba.test`, name: "Aún no empezó", passwordHash: "!" } });
    await prisma.doorAssignment.create({ data: { userId: idle.id, sessionId: session.id, accessPointId: gates.vip.id } });
    await link(vera, "MN-01");
    await scan(vera.code, "principal");
    await scan("MN-01", "vip");
    await scan(ana.code, "vip");
    await scan("NO-EXISTE-1", "principal");
    const live = (await getLiveAccess(session.id))!;
    expect(live.operators).toEqual([
      { id: idle.id, name: "Aún no empezó", gate: "Acceso VIP", assigned: true, entered: 0, moves: 0, rejected: 0, lastAt: null },
      { id: staff.id, name: "Mostrador", gate: null, assigned: false, entered: 1, moves: 1, rejected: 2, lastAt: expect.any(String) },
    ]);
    expect(live.recent.map((r) => [r.holder, r.result, r.movement, r.wristband, r.gate])).toEqual([
      [null, "INVALID", null, false, "Puerta principal"],
      ["Ana", "WRONG_GATE", null, false, "Acceso VIP"],
      ["Vera", "ACCEPTED", "ZONE_CHANGE", true, "Acceso VIP"],
      ["Vera", "ACCEPTED", "ENTRY", false, "Puerta principal"],
    ]);
    expect(live.rejected.map((r) => r.result)).toEqual(["INVALID", "WRONG_GATE"]);
  });

  it("borrar el evento también borra sus manillas y sus lecturas", async () => {
    const { session, vera, link, scan } = await setup();
    await link(vera, "MN-01");
    await link(vera, "MN-02", true);
    await scan(vera.code, "principal");
    await scan("MN-02", "vip");
    expect(await deleteEventCompletely(session.eventId)).toMatchObject({ tickets: 4, scans: 2 });
    expect(await prisma.ticketWristband.count({ where: { sessionId: session.id } })).toBe(0);
  });

  it("una entrada con manilla no se ofrece ni se acepta", async () => {
    const { vera, link } = await setup();
    const person = (name: string) =>
      prisma.customer.create({ data: { email: `${name}-${randomCode(8).toLowerCase()}@prueba.test`, name, passwordHash: "!", documentId: String(1_000_000 + Math.floor(Math.random() * 8_999_999)), emailVerified: true } });
    const [from, to] = [await person("vera"), await person("luis")];
    await prisma.ticket.update({ where: { id: vera.id }, data: { customer: { connect: { id: from.id } }, order: { update: { channel: "ONLINE" } } } });
    const offer = await createTransfer({ ticketId: vera.id, fromCustomerId: from.id, to: { email: to.email } });
    await link(vera, "MN-01");
    await expect(acceptTransfer(offer.transfer.id, to.id)).rejects.toThrow(/manilla vinculada/);
    expect((await prisma.ticketTransfer.findUniqueOrThrow({ where: { id: offer.transfer.id } })).status).toBe("CANCELLED");
    await expect(createTransfer({ ticketId: vera.id, fromCustomerId: from.id, to: { email: to.email } })).rejects.toThrow(/manilla vinculada/);
  });
});

describe("sin «Manillas con QR» todo sigue igual", () => {
  it("la entrada abre la principal y el VIP, y la descarga no trae nada nuevo", async () => {
    const { vera, ana, scan, download, session } = await setup({ wristbands: false });
    expect(await scan(vera.code, "principal")).toMatchObject({ result: "ACCEPTED", movement: "ENTRY" });
    expect(await scan(vera.code, "vip")).toMatchObject({ result: "ACCEPTED", movement: "ZONE_CHANGE", zone: "VIP" });
    expect((await scan(ana.code, "vip")).result).toBe("WRONG_GATE");
    expect((await scan("MN-0001", "vip")).result).toBe("INVALID");
    const data = await download("vip");
    expect(data.tickets).toHaveLength(4);
    expect(data.tickets.every((t) => t.mine)).toBe(true);
    expect("codeRules" in data.session).toBe(false);
    const setupInfo = await getWristbandSetup(session.eventId);
    expect(setupInfo[0]).toMatchObject({ people: 4, linked: 0, mainGates: ["Puerta principal"], problems: [] });
    expect(setupInfo[0]!.zones.map((z) => [z.name, z.types])).toEqual([["VIP", ["VIP", "Artista"]], ["Camerinos", ["Artista"]]]);
  });
});
