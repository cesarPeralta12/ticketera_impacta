/**
 * Espacio del cliente: elegir el cliente de un evento no se lo muestra; hay que abrirle el acceso con una fecha que
 * todavía no llegó. La fecha propuesta nunca puede nacer vencida.
 */
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../src/client";
import { CLIENT_ACCESS_HOURS_AFTER, clientAccessOpen, defaultClientAccessUntil } from "../src/operations/report";
import { createGeneralAdmissionEvent } from "./fixtures";

afterAll(() => prisma.$disconnect());

const HOUR = 60 * 60_000;
const eventAt = async (startsAt: Date, endsAt: Date | null) => {
  const { session } = await createGeneralAdmissionEvent({ sectionCapacity: 10, types: [{ name: "General", capacity: 10, unitAmount: 1000 }] });
  await prisma.eventSession.update({ where: { id: session.id }, data: { startsAt, endsAt } });
  return session.eventId;
};

describe("espacio del cliente", () => {
  it("sin abrirlo, el cliente no ve el evento", () => {
    expect(clientAccessOpen({ clientAccessEnabled: false, clientAccessUntil: null })).toBe(false);
  });

  it("propone 24 h después de la última función", async () => {
    const now = new Date("2026-12-29T15:00:00Z");
    const endsAt = new Date("2027-01-01T08:00:00Z");
    const until = await defaultClientAccessUntil(await eventAt(new Date("2027-01-01T01:00:00Z"), endsAt), now);
    expect(until.getTime()).toBe(endsAt.getTime() + CLIENT_ACCESS_HOURS_AFTER * HOUR);
  });

  it("si la función ya pasó, propone 24 h desde ahora: abrirlo lo deja abierto de verdad", async () => {
    const now = new Date("2026-12-29T15:00:00Z");
    const until = await defaultClientAccessUntil(await eventAt(new Date("2026-12-20T01:00:00Z"), new Date("2026-12-20T08:00:00Z")), now);
    expect(until.getTime()).toBe(now.getTime() + CLIENT_ACCESS_HOURS_AFTER * HOUR);
    expect(clientAccessOpen({ clientAccessEnabled: true, clientAccessUntil: until }, now)).toBe(true);
  });
});
