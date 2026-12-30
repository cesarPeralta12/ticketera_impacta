/**
 * Dejar el sistema limpio antes de empezar a trabajar en serio: borra eventos, ventas, compradores, organizadores,
 * clientes, recintos y cuentas. Quedan la organización de iPass y las cuentas de dueño que se indiquen, con su contraseña.
 *
 * No se puede deshacer. No se exporta en index.ts a propósito: solo la usa scripts/clean.ts, desde la terminal del servidor.
 */
import { prisma } from "../client";
import type { Prisma } from "../generated/prisma/client";
import { audit, DomainError } from "./shared";

type Raw = Pick<typeof prisma, "$queryRawUnsafe">;

/** Las tablas que conservan alguna fila: la plataforma y sus dueños. */
const KEPT = ["Organization", "StaffUser", "Membership"] as const;

const platformOwner = { active: true, memberships: { some: { role: "OWNER", organization: { isPlatform: true } } } } satisfies Prisma.StaffUserWhereInput;

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Todas las tablas, menos el historial de migraciones. Se leen de la base: una tabla nueva entra sola. */
async function tables(db: Raw) {
  const rows = await db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations' ORDER BY 1`,
  );
  return rows.map((r) => r.name);
}

export interface CleanupPlan {
  /** Los dueños activos de iPass: los únicos que se pueden conservar. */
  owners: { id: string; email: string; name: string }[];
  /** Lo que hay hoy en cada tabla que no está vacía. */
  counts: Record<string, number>;
  events: { title: string; organization: string; tickets: number; cashless: boolean }[];
}

/** Lo que hay y a quién se puede conservar. No cambia nada. */
export async function planCleanup(): Promise<CleanupPlan> {
  const owners = await prisma.staffUser.findMany({
    where: platformOwner,
    select: { id: true, email: true, name: true },
    orderBy: { createdAt: "asc" },
  });
  const counts: Record<string, number> = {};
  for (const table of await tables(prisma)) {
    const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${quoted(table)}`);
    if (row && row.n > 0) counts[table] = row.n;
  }
  const events = await prisma.event.findMany({
    select: { title: true, cashless: true, organization: { select: { name: true } }, sessions: { select: { _count: { select: { tickets: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  return {
    owners,
    counts,
    events: events.map((e) => ({ title: e.title, cashless: e.cashless, organization: e.organization.name, tickets: e.sessions.reduce((sum, s) => sum + s._count.tickets, 0) })),
  };
}

/** Borra todo menos iPass y las cuentas de dueño de `keepEmails`. Va en una sola transacción: o queda limpio o no cambia nada. */
export async function cleanEverything(keepEmails: string[]) {
  const emails = [...new Set(keepEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (emails.length === 0) throw new DomainError("NOT_ALLOWED", "Indica el correo de la cuenta que se queda.");
  return prisma.$transaction(
    async (tx) => {
      // Si alguien está usando el sistema, espera poco y falla en vez de dejarlo colgado.
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '15s'`);
      const all = await tables(tx);
      await tx.$executeRawUnsafe(`LOCK TABLE ${KEPT.map(quoted).join(", ")} IN ACCESS EXCLUSIVE MODE`);
      const owners = (await tx.staffUser.findMany({ where: platformOwner, select: { id: true, email: true } })).filter((o) => emails.includes(o.email.toLowerCase()));
      const missing = emails.filter((email) => !owners.some((o) => o.email.toLowerCase() === email));
      if (missing.length > 0) throw new DomainError("NOT_ALLOWED", `No es una cuenta activa de dueño de iPass: ${missing.join(", ")}. No se borró nada.`);

      const ids = owners.map((o) => o.id);
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE keep_org ON COMMIT DROP AS SELECT * FROM "Organization" WHERE "isPlatform"`);
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE keep_user ON COMMIT DROP AS SELECT * FROM "StaffUser" WHERE id = ANY($1::text[])`, ids);
      await tx.$executeRawUnsafe(
        `CREATE TEMP TABLE keep_member ON COMMIT DROP AS SELECT * FROM "Membership" WHERE "userId" = ANY($1::text[]) AND "organizationId" IN (SELECT id FROM keep_org)`,
        ids,
      );
      // Sin CASCADE: si apareciera una tabla de otro sistema apuntando a estas, falla y no se borra nada.
      await tx.$executeRawUnsafe(`TRUNCATE TABLE ${all.map(quoted).join(", ")}`);
      await tx.$executeRawUnsafe(`INSERT INTO "Organization" SELECT * FROM keep_org`);
      await tx.$executeRawUnsafe(`INSERT INTO "StaffUser" SELECT * FROM keep_user`);
      await tx.$executeRawUnsafe(`INSERT INTO "Membership" SELECT * FROM keep_member`);
      await audit(tx, { actorType: "system", action: "system.clean", entity: "Organization", entityId: "all", severity: "warn", data: { kept: owners.length } });
      return { kept: owners.map((o) => o.email) };
    },
    { timeout: 110_000, maxWait: 15_000 },
  );
}
