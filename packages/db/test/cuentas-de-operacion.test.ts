/**
 * Cuentas de operación: pasar una cuenta a la organización dueña del evento (el caso «Impacta Eventos»: existe como
 * organizador y como cliente de iPass) y la lista de accesos con contraseñas temporales nuevas.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomCode } from "@ticketera/core";
import { prisma } from "../src/client";
import { changeStaffPassword, createStaffUser, moveStaffAccount, renewTemporaryPasswords, verifyStaffCredentials } from "../src/operations/accounts";
import { authenticateDevice, getDoorAssignments, startDeviceSession } from "../src/operations/mobile";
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
    expect(await prisma.doorAssignment.count({ where: { userId: user.id } })).toBe(0);
    await prisma.doorAssignment.create({ data: { userId: user.id, sessionId: event.session.id, accessPointId: event.gate.id } });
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

  it("no pasa administradores ni promotores, ni a un organizador suspendido", async () => {
    const [from, to] = [await organization(), await organization()];
    for (const role of ["ADMIN", "PROMOTER"] as const) {
      const user = await account(from.id, role);
      await expect(moveStaffAccount({ userId: user.id, fromOrganizationId: from.id, toOrganizationId: to.id })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    }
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
