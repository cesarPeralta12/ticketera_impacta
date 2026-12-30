/**
 * Cuentas de operación: pasar a otra organización una cuenta creada en el lugar equivocado y la lista de accesos con
 * contraseñas temporales nuevas. El equipo de un cliente de iPass se prueba en equipo-del-cliente.test.ts.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomCode } from "@ticketera/core";
import { prisma } from "../src/client";
import { changeStaffPassword, createStaffUser, moveStaffAccount, renewTemporaryPasswords, updateStaffIdentity, verifyStaffCredentials } from "../src/operations/accounts";
import { requestStaffPasswordReset, resetStaffPassword } from "../src/operations/email-tokens";
import { authenticateDevice, getDoorAssignments, startDeviceSession } from "../src/operations/mobile";
import { SIMULATED_PROVIDER, assignPromoter, promoterEvents, sellAsPromoter } from "../src/operations/promoters";
import { salesAccess } from "../src/operations/sales-scope";
import { createGeneralAdmissionEvent } from "./fixtures";

afterAll(() => prisma.$disconnect());

const unique = () => randomCode(6).toLowerCase();
const TEMP = "Temporal2026";

async function organization(isPlatform = false) {
  const suffix = unique();
  return prisma.organization.create({ data: { name: `Impacta Eventos ${suffix}`, slug: `impacta-${suffix}`, currency: "BOB", isPlatform } });
}

async function account(organizationId: string, role: "OPERATOR" | "CASHIER" | "BAR" | "PROMOTER" | "ADMIN", extra: { mustChangePassword?: boolean; salesScope?: "ALL" | "ASSIGNED" } = {}) {
  const user = await createStaffUser({ organizationId, name: "Operador", email: `op-${unique()}@prueba.test`, password: TEMP, role, mustChangePassword: true, ...extra });
  return user!;
}

/** Evento de iPass con una función próxima y su puerta. */
async function platformEvent() {
  const { session } = await createGeneralAdmissionEvent({ sectionCapacity: 10, types: [{ name: "General", capacity: 10, unitAmount: 1000 }] });
  const full = await prisma.eventSession.findUniqueOrThrow({ where: { id: session.id }, include: { event: true } });
  await prisma.organization.update({ where: { id: full.event.organizationId }, data: { isPlatform: true } });
  const gate = await prisma.accessPoint.create({ data: { venueId: full.venueId, name: `Puerta ${unique()}` } });
  return { session: full, organizationId: full.event.organizationId, gate };
}

describe("pasar una cuenta a otra organización", () => {
  it("el portero creado para el organizador no ve el evento de iPass; al pasarlo a iPass, sí", async () => {
    const event = await platformEvent();
    const impacta = await organization();
    const user = await account(impacta.id, "OPERATOR", { mustChangePassword: false });
    await prisma.doorAssignment.create({ data: { userId: user.id, sessionId: event.session.id, accessPointId: event.gate.id } });
    const seen = async () => {
      const phone = await startDeviceSession({ email: user.email, password: TEMP, deviceId: `dev-${unique()}`, deviceName: "Moto" });
      if ("error" in phone) throw new Error(phone.error);
      return getDoorAssignments(phone.staff);
    };
    // Ni siquiera con la asignación puesta: el servidor filtra por la organización de la cuenta.
    expect(await seen()).toEqual([]);

    const moved = await moveStaffAccount({ userId: user.id, fromOrganizationId: impacta.id, toOrganizationId: event.organizationId });
    expect(moved).toMatchObject({ role: "OPERATOR", organizationName: "iPass" });
    // Conserva lo asignado que la nueva organización también trabaja.
    expect(await prisma.doorAssignment.count({ where: { userId: user.id } })).toBe(1);
    expect((await seen()).map((s) => s.sessionId)).toEqual([event.session.id]);
  });

  it("cierra los teléfonos y las sesiones que tenía abiertas", async () => {
    const [from, to] = [await organization(), await organization()];
    const user = await account(from.id, "OPERATOR");
    const phone = await startDeviceSession({ email: user.email, password: TEMP, deviceId: `dev-${unique()}`, deviceName: "Moto" });
    if ("error" in phone) throw new Error(phone.error);
    await moveStaffAccount({ userId: user.id, fromOrganizationId: from.id, toOrganizationId: to.id });
    expect(await authenticateDevice(phone.token)).toBeNull();
    expect((await prisma.staffUser.findUniqueOrThrow({ where: { id: user.id } })).sessionVersion).toBe(user.sessionVersion + 1);
  });

  it("un cajero que vendía todo pasa a vender solo lo que se le asigne", async () => {
    const [from, to] = [await organization(), await organization(true)];
    const user = await account(from.id, "CASHIER", { salesScope: "ALL" });
    await moveStaffAccount({ userId: user.id, fromOrganizationId: from.id, toOrganizationId: to.id });
    expect(await salesAccess(prisma, user.id, to.id)).toMatchObject({ all: false });
    expect((await salesAccess(prisma, user.id, from.id)).all).toBe(false);
  });

  it("un promotor sin ventas pasa sin lo del organizador y vende el evento de iPass con un código nuevo", async () => {
    const [event, own] = [await platformEvent(), await platformEvent()];
    const user = await account(own.organizationId, "PROMOTER");
    const rule = { commissionType: "PERCENT", commissionValue: 10 } as const;
    const before = await assignPromoter({ organizationId: own.organizationId, userId: user.id, eventId: own.session.eventId, rule });
    const discount = await prisma.promoCode.create({
      data: { organizationId: own.organizationId, code: `DESC-${unique()}`.toUpperCase(), discountType: "PERCENT", discountValue: 20, promoterId: user.id },
    });
    // Antes de pasarlo, iPass no le puede asignar su evento.
    await expect(assignPromoter({ organizationId: event.organizationId, userId: user.id, eventId: event.session.eventId, rule })).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(await moveStaffAccount({ userId: user.id, fromOrganizationId: own.organizationId, toOrganizationId: event.organizationId })).toMatchObject({ role: "PROMOTER" });
    expect(await prisma.promoterAssignment.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.salesAssignment.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.promoCode.findUnique({ where: { id: before.code.id } })).toBeNull();
    // El descuento es del organizador: sigue, pero ya no le suma comisión a quien se fue.
    expect(await prisma.promoCode.findUniqueOrThrow({ where: { id: discount.id } })).toMatchObject({ promoterId: null, active: true });

    const after = await assignPromoter({ organizationId: event.organizationId, userId: user.id, eventId: event.session.eventId, rule });
    expect(after.code).toMatchObject({ organizationId: event.organizationId, promoterId: user.id });
    expect((await promoterEvents(user.id, event.organizationId)).map((e) => e.eventId)).toEqual([event.session.eventId]);
  });

  it("un promotor que ya vendió no se pasa: su comisión es de la organización anterior", async () => {
    const event = await platformEvent();
    const to = await organization();
    const user = await account(event.organizationId, "PROMOTER");
    await assignPromoter({ organizationId: event.organizationId, userId: user.id, eventId: event.session.eventId, rule: { commissionType: "PERCENT", commissionValue: 10 } });
    const type = await prisma.ticketType.findFirstOrThrow({ where: { sessionId: event.session.id } });
    await sellAsPromoter(
      { sessionId: event.session.id, items: [{ ticketTypeId: type.id, quantity: 1 }], buyer: { name: "Ana Prueba", email: `ana-${unique()}@prueba.test`, document: "7654321" } },
      { promoterId: user.id, provider: SIMULATED_PROVIDER },
    );
    await expect(moveStaffAccount({ userId: user.id, fromOrganizationId: event.organizationId, toOrganizationId: to.id })).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await prisma.promoterAssignment.count({ where: { userId: user.id } })).toBe(1);
  });

  it("un administrador solo pasa de iPass a un organizador; tampoco se pasa nada a uno suspendido", async () => {
    const [platform, from, to] = [await organization(true), await organization(), await organization()];
    const admin = await account(from.id, "ADMIN");
    for (const target of [to, platform]) {
      await expect(moveStaffAccount({ userId: admin.id, fromOrganizationId: from.id, toOrganizationId: target.id })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    }
    // Un administrador creado en iPass por error ve todo. En su organizador deja de ser administrador de iPass.
    const wrong = await account(platform.id, "ADMIN");
    expect((await salesAccess(prisma, wrong.id, to.id)).all).toBe(true);
    await moveStaffAccount({ userId: wrong.id, fromOrganizationId: platform.id, toOrganizationId: from.id });
    expect((await salesAccess(prisma, wrong.id, to.id)).all).toBe(false);
    expect(await prisma.membership.findMany({ where: { userId: wrong.id }, select: { organizationId: true, role: true } })).toEqual([{ organizationId: from.id, role: "ADMIN" }]);
    await prisma.organization.update({ where: { id: to.id }, data: { status: "SUSPENDED" } });
    const operator = await account(from.id, "OPERATOR");
    await expect(moveStaffAccount({ userId: operator.id, fromOrganizationId: from.id, toOrganizationId: to.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("una cuenta que ya trabajó no se pasa: su historial es de la organización anterior", async () => {
    const event = await platformEvent();
    const to = await organization();
    const user = await account(event.organizationId, "OPERATOR");
    await prisma.seatHold.create({ data: { sessionId: event.session.id, name: `Prensa ${unique()}`, createdById: user.id } });
    await expect(moveStaffAccount({ userId: user.id, fromOrganizationId: event.organizationId, toOrganizationId: to.id })).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect((await prisma.membership.findFirstOrThrow({ where: { userId: user.id } })).organizationId).toBe(event.organizationId);
  });
});

describe("lista de accesos", () => {
  it("da una contraseña nueva por cuenta, distinta, y la anterior deja de servir", async () => {
    const org = await organization();
    const users = [await account(org.id, "OPERATOR"), await account(org.id, "CASHIER"), await account(org.id, "BAR")];
    const list = await renewTemporaryPasswords({ userIds: users.map((u) => u.id), organizationId: org.id });
    expect(list).toHaveLength(3);
    expect(new Set(list.map((r) => r.password)).size).toBe(3);
    for (const row of list) {
      expect(await verifyStaffCredentials(row.email, TEMP)).toBeNull();
      expect(await verifyStaffCredentials(row.email, row.password)).toMatchObject({ role: row.role });
      // Sigue siendo temporal: la persona elige la suya al entrar.
      expect((await prisma.staffUser.findUniqueOrThrow({ where: { id: row.userId } })).mustChangePassword).toBe(true);
    }
  });

  it("no toca a quien ya eligió su contraseña, a los administradores, a los desactivados ni a otra organización", async () => {
    const [org, other] = [await organization(), await organization()];
    const own = await account(org.id, "OPERATOR");
    expect(await changeStaffPassword(own.id, TEMP, "LaMiaPropia2026")).toBe(true);
    const admin = await account(org.id, "ADMIN");
    const off = await account(org.id, "CASHIER");
    await prisma.staffUser.update({ where: { id: off.id }, data: { active: false } });
    const foreign = await account(other.id, "OPERATOR");
    const list = await renewTemporaryPasswords({ userIds: [own.id, admin.id, off.id, foreign.id], organizationId: org.id });
    expect(list).toEqual([]);
    expect(await verifyStaffCredentials(own.email, "LaMiaPropia2026")).not.toBeNull();
    expect(await verifyStaffCredentials(foreign.email, TEMP)).not.toBeNull();
    // iPass (sin límite de organización) sí puede con las de cualquiera.
    expect(await renewTemporaryPasswords({ userIds: [foreign.id], organizationId: null })).toHaveLength(1);
  });
});

describe("nombre y correo de una cuenta", () => {
  it("cambia los dos: entra con el correo nuevo y la misma contraseña, y el anterior ya no sirve", async () => {
    const org = await organization();
    const user = await account(org.id, "CASHIER");
    const email = `nuevo-${randomCode(6).toLowerCase()}@prueba.test`;
    const link = await requestStaffPasswordReset(user.email);
    if (link.status !== "SENT") throw new Error("sin enlace");
    expect(await updateStaffIdentity({ userId: user.id, name: "  Admin iPass ", email: ` ${email.toUpperCase()} ` })).toEqual({ ok: true, emailChanged: true, nameChanged: true });
    expect(await verifyStaffCredentials(email, TEMP)).toMatchObject({ id: user.id, name: "Admin iPass", email });
    expect(await verifyStaffCredentials(user.email, TEMP)).toBeNull();
    // El enlace que ya se había enviado al correo anterior no puede abrir la cuenta.
    expect(await resetStaffPassword(link.token, "OtraClave2026")).toMatchObject({ ok: false, reason: "INVALID_LINK" });
  });

  it("para el correo propio pide la contraseña; para el nombre, no", async () => {
    const user = await account((await organization()).id, "ADMIN");
    const email = `propio-${randomCode(6).toLowerCase()}@prueba.test`;
    expect(await updateStaffIdentity({ userId: user.id, name: "Otro nombre", email, password: "equivocada" })).toEqual({ ok: false, reason: "WRONG_PASSWORD" });
    expect(await updateStaffIdentity({ userId: user.id, name: "Otro nombre", email: user.email, password: "" })).toEqual({ ok: true, emailChanged: false, nameChanged: true });
    expect(await updateStaffIdentity({ userId: user.id, name: "Otro nombre", email, password: TEMP })).toMatchObject({ ok: true, emailChanged: true });
  });

  it("no deja usar el correo de otra cuenta, y no cambia nada", async () => {
    const org = await organization();
    const [one, two] = [await account(org.id, "OPERATOR"), await account(org.id, "OPERATOR")];
    expect(await updateStaffIdentity({ userId: one.id, name: "Cambiado", email: two.email })).toEqual({ ok: false, reason: "EMAIL_TAKEN" });
    expect(await prisma.staffUser.findUniqueOrThrow({ where: { id: one.id }, select: { name: true, email: true } })).toEqual({ name: one.name, email: one.email });
    expect(await updateStaffIdentity({ userId: "no-existe", name: "Nadie", email: "nadie@prueba.test" })).toEqual({ ok: false, reason: "NOT_FOUND" });
  });
});
