/**
 * Eventos de control (privados, solo iPass): no se venden por ningún canal, los accesos se importan con su código (que es
 * obligatorio), el cupo de cada tipo sale de lo importado, en la app de puerta los ven solo las cuentas asignadas a la
 * función (ni el dueño sin asignación) y al terminar cada función sale el reporte de accesos (una sola vez).
 */
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_CODE_RULE, parseMappedTable, randomCode, valueKey, type ImportMapping } from "@ticketera/core";
import { prisma } from "../src/client";
import { scanTicket } from "../src/operations/access";
import {
  ACCESS_REPORT_DELAY_MINUTES,
  accessReportDueAt,
  claimAccessReport,
  dueAccessReports,
  getAccessReport,
  releaseAccessReport,
} from "../src/operations/access-report";
import { confirmImport, createImportDraft, undoImport } from "../src/operations/imports";
import { canControlSession, getDoorAssignments } from "../src/operations/mobile";
import { canRedeemSession } from "../src/operations/nfc-redeem";
import { buyer, createGeneralAdmissionEvent, createPendingOrder } from "./fixtures";

afterAll(() => prisma.$disconnect());

/** Un evento de control con un tipo «Prensa» (sin precio, cupo 0) y cuentas de dueño y portero en su organización. */
async function controlEvent() {
  const { session, types } = await createGeneralAdmissionEvent({ sectionCapacity: 100, types: [{ name: "Prensa", capacity: 0, unitAmount: 0 }] });
  await prisma.event.update({ where: { id: session.eventId }, data: { mode: "CONTROL", accessReportEmails: ["reportes@ipass.test"] } });
  const event = await prisma.event.findUniqueOrThrow({ where: { id: session.eventId }, select: { organizationId: true } });
  const suffix = randomCode(6).toLowerCase();
  const member = (role: "OWNER" | "OPERATOR", name: string) =>
    prisma.staffUser.create({
      data: { email: `${name}-${suffix}@prueba.test`, name, passwordHash: "!", memberships: { create: { organizationId: event.organizationId, role } } },
    });
  const [owner, operator, importer] = await Promise.all([member("OWNER", "duena"), member("OPERATOR", "portero"), member("OWNER", "importa")]);
  const gates = await prisma.accessPoint.findMany({ where: { venueId: session.venueId }, orderBy: { name: "asc" } });
  const asDoor = (user: { id: string; name: string; email: string }, role: "OWNER" | "OPERATOR") => ({ ...user, role, organizationId: event.organizationId });
  return { session, type: types[0]!, owner: asDoor(owner, "OWNER"), operator: asDoor(operator, "OPERATOR"), importer, gates, organizationId: event.organizationId };
}

/** El archivo de accesos: Código, Nombre, Monto (que no cuenta); el tipo es «Prensa» para todas. */
async function importAccesses(eventId: string, staffId: string, rows: string[][]) {
  const table = [["Código de acceso", "Nombre", "Monto"], ...rows];
  const mapping: ImportMapping = { headerRow: 0, columns: { code: 0, name: 1, amount: 2 }, fixed: { type: "Prensa" }, values: {}, codeRule: DEFAULT_CODE_RULE };
  return createImportDraft({
    eventId,
    staffId,
    fileName: "acreditados.xlsx",
    parsed: parseMappedTable(table, mapping),
    external: { sourceName: "Acreditación", codeRule: DEFAULT_CODE_RULE, readMethod: "QR", mapping },
  });
}

describe("eventos de control", () => {
  it("no se venden por ningún canal", async () => {
    const { type } = await controlEvent();
    await prisma.ticketType.update({ where: { id: type.id }, data: { capacity: 10, unitAmount: 10_000 } });
    await expect(createPendingOrder({ sessionId: type.sessionId, items: [{ ticketTypeId: type.id, quantity: 1 }], buyer: buyer(9101) })).rejects.toMatchObject({
      code: "NOT_ON_SALE",
    });
  });

  it("el código es obligatorio, no se cobra nada y el cupo de cada tipo es lo importado (también al deshacer)", async () => {
    const { session, type, importer } = await controlEvent();
    const draft = await importAccesses(session.eventId, importer.id, [
      ["ACR-0001", "Ana Pérez", "150"],
      ["ACR-0002", "Luis Rojas", ""],
      ["", "Sin código", ""],
    ]);
    // Sin cupo previo (0) no hay errores de cupo: solo la fila sin código. Con un error no se carga nada.
    expect((draft.errors as { line: number; message: string }[]).map((e) => [e.line, e.message.startsWith("Falta el código de acceso")])).toEqual([[4, true]]);
    await expect(confirmImport({ batchId: draft.id, staffId: importer.id })).rejects.toMatchObject({ code: "INVALID_ITEMS" });
    expect(await prisma.ticket.count({ where: { sessionId: session.id } })).toBe(0);

    // El archivo corregido.
    const fixed = await importAccesses(session.eventId, importer.id, [
      ["ACR-0001", "Ana Pérez", "150"],
      ["ACR-0002", "Luis Rojas", ""],
    ]);
    expect(fixed.errors).toEqual([]);
    await confirmImport({ batchId: fixed.id, staffId: importer.id });

    expect((await prisma.ticketType.findUniqueOrThrow({ where: { id: type.id } })).capacity).toBe(2);
    const orders = await prisma.order.findMany({ where: { importBatchId: fixed.id }, select: { totalAmount: true } });
    expect(orders.map((o) => o.totalAmount)).toEqual([0, 0]);

    // Un segundo archivo se suma.
    const more = await importAccesses(session.eventId, importer.id, [["ACR-0003", "Marta Quispe", ""]]);
    await confirmImport({ batchId: more.id, staffId: importer.id });
    expect((await prisma.ticketType.findUniqueOrThrow({ where: { id: type.id } })).capacity).toBe(3);

    await undoImport({ batchId: fixed.id, staffId: importer.id });
    expect((await prisma.ticketType.findUniqueOrThrow({ where: { id: type.id } })).capacity).toBe(1);
  });

  it("la misma credencial (código y carnet) se carga en dos funciones y en la puerta vale en cada una", async () => {
    const { session, type, importer, operator, gates } = await controlEvent();
    const day2 = await prisma.eventSession.create({
      data: {
        eventId: session.eventId,
        venueId: session.venueId,
        startsAt: new Date(session.startsAt.getTime() + 24 * 60 * 60_000),
        ticketTypes: { create: { name: "Prensa", sectionId: type.sectionId, unitAmount: 0, currency: "CLP", capacity: 0 } },
      },
    });
    const mapping: ImportMapping = {
      headerRow: 0,
      columns: { code: 0, name: 1, document: 2, session: 3 },
      fixed: { type: "Prensa" },
      values: { session: { [valueKey("Día 1")]: "1", [valueKey("Día 2")]: "2" } },
      codeRule: DEFAULT_CODE_RULE,
    };
    const load = (rows: string[][]) =>
      createImportDraft({
        eventId: session.eventId,
        staffId: importer.id,
        fileName: "acreditados.xlsx",
        parsed: parseMappedTable([["Código", "Nombre", "Carnet", "Función"], ...rows], mapping),
        external: { sourceName: "Acreditación", codeRule: DEFAULT_CODE_RULE, readMethod: "QR", mapping },
      });

    const draft = await load([
      ["PR-001", "Ana Pérez", "4455667", "Día 1"],
      ["PR-001", "Ana Pérez", "4455667", "Día 2"],
    ]);
    expect(draft.errors).toEqual([]);
    expect(draft.warnings).toEqual([]);
    await confirmImport({ batchId: draft.id, staffId: importer.id });

    const scan = (sessionId: string) => scanTicket({ sessionId, raw: "PR-001", method: "QR", accessPointId: gates[0]!.id, operatorId: operator.id });
    expect((await scan(session.id)).result).toBe("ACCEPTED");
    expect((await scan(session.id)).result).toBe("ALREADY_USED");
    // El día 2 la misma credencial vuelve a entrar: es otro acceso, el de esa función.
    expect((await scan(day2.id)).result).toBe("ACCEPTED");

    // Otra carga para el día 2 con el mismo carnet avisa (ya tiene acceso en esa función); para el día 1 de otra
    // persona, no avisa nada.
    const again = await load([
      ["PR-002", "Ana Pérez", "4455667", "Día 2"],
      ["PR-003", "Luis Rojas", "7788990", "Día 1"],
    ]);
    expect(again.errors).toEqual([]);
    expect((again.warnings as { line: number; message: string }[]).map((w) => [w.line, w.message.startsWith("El carnet 4455667 ya tiene un acceso en esta función")])).toEqual([
      [2, true],
    ]);
  });

  it("en la app de puerta la ven solo las cuentas asignadas, aunque sean el dueño", async () => {
    const { session, owner, operator, gates } = await controlEvent();
    expect((await getDoorAssignments(owner)).map((a) => a.sessionId)).not.toContain(session.id);
    expect(await canControlSession(owner, session.id)).toBeNull();
    expect(await getDoorAssignments(operator)).toHaveLength(0);
    expect(await canControlSession(operator, session.id)).toBeNull();
    expect(await canRedeemSession(owner, session.id)).toBe(false);

    await prisma.doorAssignment.create({ data: { userId: operator.id, sessionId: session.id, accessPointId: gates[0]!.id } });
    await prisma.doorAssignment.create({ data: { userId: owner.id, sessionId: session.id, accessPointId: gates[1]!.id } });
    expect((await getDoorAssignments(operator)).map((a) => a.sessionId)).toEqual([session.id]);
    expect(await canControlSession(operator, session.id)).toMatchObject({ assignedGateId: gates[0]!.id });
    // El dueño asignado la ve, con su puerta (no todas).
    const mine = (await getDoorAssignments(owner)).find((a) => a.sessionId === session.id);
    expect(mine?.gates.map((g) => g.id)).toEqual([gates[1]!.id]);
    expect(await canControlSession(owner, session.id)).toMatchObject({ assignedGateId: gates[1]!.id });
    expect(await canRedeemSession(owner, session.id)).toBe(true);

    // En borrador (sin activar) no lo ve nadie, ni asignado.
    await prisma.event.update({ where: { id: session.eventId }, data: { status: "DRAFT" } });
    expect(await getDoorAssignments(operator)).toHaveLength(0);
    expect(await canControlSession(operator, session.id)).toBeNull();
    expect(await canRedeemSession(owner, session.id)).toBe(false);
    // Un evento con venta en borrador sigue igual que siempre (el dueño lo ve para probar).
    const sale = await createGeneralAdmissionEvent({ sectionCapacity: 10, types: [{ name: "General", capacity: 10 }] });
    await prisma.event.update({ where: { id: sale.session.eventId }, data: { status: "DRAFT" } });
    const saleOwner = { ...owner, organizationId: (await prisma.event.findUniqueOrThrow({ where: { id: sale.session.eventId } })).organizationId };
    expect(await canControlSession(saleOwner, sale.session.id)).not.toBeNull();
  });

  it("el reporte cuenta cargados, ingresos, faltantes y rechazos por tipo, puerta y portero", async () => {
    const { session, importer, operator, gates } = await controlEvent();
    const draft = await importAccesses(session.eventId, importer.id, [
      ["ACR-0001", "Ana Pérez", ""],
      ["ACR-0002", "Luis Rojas", ""],
    ]);
    await confirmImport({ batchId: draft.id, staffId: importer.id });
    const gate = gates[0]!;
    expect((await scanTicket({ sessionId: session.id, raw: "acr 0001", method: "QR", accessPointId: gate.id, operatorId: operator.id })).result).toBe("ACCEPTED");
    expect((await scanTicket({ sessionId: session.id, raw: "ACR-0001", method: "QR", accessPointId: gate.id, operatorId: operator.id })).result).toBe("ALREADY_USED");
    expect((await scanTicket({ sessionId: session.id, raw: "NO-EXISTE", method: "QR", accessPointId: gate.id, operatorId: operator.id })).result).not.toBe("ACCEPTED");

    const report = (await getAccessReport(session.id))!;
    expect(report.event.control).toBe(true);
    expect(report.totals).toMatchObject({ loaded: 2, entered: 1, missing: 1, rejected: 2, scans: 3 });
    expect(report.byType).toEqual([{ name: "Prensa", section: "Cancha", loaded: 2, entered: 1, missing: 1 }]);
    expect(report.byGate).toEqual([{ name: gate.name, entries: 1, exits: 0, rejected: 2, passes: 0 }]);
    expect(report.byOperator).toMatchObject([{ name: "portero", entries: 1, rejected: 2 }]);
    expect(report.byHour.reduce((sum, h) => sum + h.entries, 0)).toBe(1);
    expect(report.people.map((p) => [p.code, p.name, p.status, p.gate])).toEqual([
      ["ACR-0001", "Ana Pérez", "ENTERED", gate.name],
      ["ACR-0002", "Luis Rojas", "MISSING", null],
    ]);
    expect(report.people[0]!.rejected).toBe(1);
  });

  it("el reporte automático sale al terminar la función, una sola vez, y se reintenta si falló", async () => {
    const { session, importer } = await controlEvent();
    const draft = await importAccesses(session.eventId, importer.id, [["ACR-0001", "Ana Pérez", ""]]);
    await confirmImport({ batchId: draft.id, staffId: importer.id });

    // Todavía no terminó: no sale.
    expect(await dueAccessReports()).not.toContain(session.id);

    const now = new Date();
    const endsAt = new Date(now.getTime() - (ACCESS_REPORT_DELAY_MINUTES + 1) * 60_000);
    await prisma.eventSession.update({ where: { id: session.id }, data: { startsAt: new Date(endsAt.getTime() - 3 * 3_600_000), endsAt } });
    expect(accessReportDueAt({ startsAt: session.startsAt, endsAt }) <= now).toBe(true);
    expect(await dueAccessReports(now)).toContain(session.id);

    // Dos procesos a la vez: solo uno lo toma.
    const claims = await Promise.all([claimAccessReport(session.id, now), claimAccessReport(session.id, now)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await dueAccessReports(now)).not.toContain(session.id);

    // El correo falló: vuelve a la fila con el intento contado.
    await releaseAccessReport(session.id);
    expect(await prisma.eventSession.findUniqueOrThrow({ where: { id: session.id }, select: { accessReportSentAt: true, accessReportAttempts: true } })).toEqual({
      accessReportSentAt: null,
      accessReportAttempts: 1,
    });
    expect(await dueAccessReports(now)).toContain(session.id);
  });

  it("una función sin accesos cargados o de un evento que no es de control no manda reporte", async () => {
    const { session } = await controlEvent();
    const endsAt = new Date(Date.now() - 2 * 3_600_000);
    await prisma.eventSession.update({ where: { id: session.id }, data: { startsAt: new Date(endsAt.getTime() - 3_600_000), endsAt } });
    expect(await dueAccessReports()).not.toContain(session.id);

    const sale = await createGeneralAdmissionEvent({ sectionCapacity: 10, types: [{ name: "General", capacity: 10 }] });
    await prisma.eventSession.update({ where: { id: sale.session.id }, data: { startsAt: new Date(endsAt.getTime() - 3_600_000), endsAt } });
    expect(await dueAccessReports()).not.toContain(sale.session.id);
  });
});
