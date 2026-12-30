/**
 * Dejar el sistema limpio: se va todo menos iPass y la cuenta de dueño indicada, que sigue entrando con su contraseña.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomCode } from "@ticketera/core";
import { prisma } from "../src/client";
import { createStaffUser, verifyStaffCredentials } from "../src/operations/accounts";
import { bootstrapPlatform } from "../src/operations/bootstrap";
import { cleanEverything, planCleanup } from "../src/operations/cleanup";
import { sellAtBoxOffice } from "../src/operations/sales";
import { createGeneralAdmissionEvent } from "./fixtures";

afterAll(() => prisma.$disconnect());

const unique = () => randomCode(6).toLowerCase();
const PASSWORD = "Temporal2026";

async function busyPlatform() {
  const { session } = await createGeneralAdmissionEvent({ sectionCapacity: 20, types: [{ name: "General", capacity: 20, unitAmount: 1000 }] });
  const full = await prisma.eventSession.findUniqueOrThrow({ where: { id: session.id }, include: { event: true, ticketTypes: true } });
  const platform = await prisma.organization.update({ where: { id: full.event.organizationId }, data: { isPlatform: true } });
  const make = async (organizationId: string, role: "OWNER" | "ADMIN" | "CASHIER") =>
    (await createStaffUser({ organizationId, name: `Cuenta ${role}`, email: `${unique()}@prueba.test`, password: PASSWORD, role }))!;
  const organizer = await prisma.organization.create({ data: { name: "Impacta Eventos", slug: `org-${unique()}`, currency: "BOB" } });
  await prisma.client.create({ data: { organizationId: platform.id, name: "Impacta Eventos", teamOrganizationId: organizer.id } });
  const [owner, admin, cashier, outsider] = [await make(platform.id, "OWNER"), await make(platform.id, "ADMIN"), await make(platform.id, "CASHIER"), await make(organizer.id, "OWNER")];
  await sellAtBoxOffice(
    { sessionId: full.id, items: [{ ticketTypeId: full.ticketTypes[0]!.id, quantity: 2 }], buyer: { name: "Ana Prueba", email: `ana-${unique()}@prueba.test`, document: "7654321" } },
    { staffId: cashier.id, method: "EFECTIVO" },
  );
  return { platform, owner, admin, outsider, event: full.event };
}

describe("dejar el sistema limpio", () => {
  it("no borra nada si la cuenta que se queda no es de un dueño activo de iPass", async () => {
    const { admin, outsider, owner, event } = await busyPlatform();
    const before = await planCleanup();
    expect(before.owners.map((o) => o.email)).toContain(owner.email);
    expect(before.events.map((e) => e.title)).toContain(event.title);
    for (const emails of [[], [" "], ["nadie@prueba.test"], [admin.email], [outsider.email], [owner.email, "nadie@prueba.test"]]) {
      await expect(cleanEverything(emails)).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    }
    await prisma.staffUser.update({ where: { id: owner.id }, data: { active: false } });
    await expect(cleanEverything([owner.email])).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    expect((await planCleanup()).counts).toEqual(before.counts);
  });

  it("deja solo iPass y su dueño, que entra con la misma contraseña y puede volver a empezar", async () => {
    const { platform, owner } = await busyPlatform();
    expect(await cleanEverything([` ${owner.email.toUpperCase()} `])).toEqual({ kept: [owner.email] });
    const platforms = await prisma.organization.count({ where: { isPlatform: true } });
    expect((await planCleanup()).counts).toEqual({ Organization: platforms, StaffUser: 1, Membership: 1, AuditLog: 1 });
    expect(await prisma.organization.count()).toBe(platforms);
    expect(await verifyStaffCredentials(owner.email, PASSWORD)).toMatchObject({ id: owner.id });
    expect(await prisma.membership.findFirstOrThrow()).toMatchObject({ userId: owner.id, organizationId: platform.id, role: "OWNER" });
    expect(await bootstrapPlatform({ email: `otro-${unique()}@prueba.test`, name: "Otro" })).toEqual({ created: false, reason: "ALREADY_EXISTS" });
    await busyPlatform();
    expect(await prisma.ticket.count()).toBe(2);
  });
});
