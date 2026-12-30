import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import {
  DEFAULT_TIMEZONE,
  formatCode,
  formatDateTime,
  formatMoney,
  formatTime,
  utcToZonedInput,
  zonedDateTimeToUtc,
} from "@ticketera/core";
import { BOX_OFFICE_HOURS_AFTER_START, prisma, redeemSessions, salesAccess, salesCutoff, sellableSessionsWhere, type SalesAccess } from "@ticketera/db";
import { ROLES, isNightlife, requireStaff, workEvents, type Staff } from "@/lib/session";

export const metadata: Metadata = { title: "Boletería" };

const METHOD_LABEL: Record<string, string> = { pos_efectivo: "Efectivo", pos_qr: "QR", pos_tarjeta: "Tarjeta" };

/** Funciones que la boletería puede vender ahora (también durante el evento): de ellas, las que la cuenta tiene permitidas. */
async function sessionsOnSale(staff: Staff, access: SalesAccess) {
  const now = new Date();
  const sessions = await prisma.eventSession.findMany({
    where: {
      ...sellableSessionsWhere(access),
      cancelledAt: null,
      startsAt: { gt: new Date(now.getTime() - 48 * 60 * 60_000) },
      event: { ...workEvents(staff), status: "PUBLISHED", mode: "TICKETING" },
      ticketTypes: { some: {} },
    },
    orderBy: { startsAt: "asc" },
    include: { event: { select: { title: true } }, venue: { select: { name: true, timezone: true } } },
  });
  return sessions
    .filter((s) => salesCutoff(s, "POS") > now)
    .map((s) => ({ ...s, started: s.startsAt <= now }));
}

/** Ventas de hoy (hora de Bolivia) de este cajero: su arqueo de caja. */
async function myDay(staffId: string) {
  const today = utcToZonedInput(new Date(), DEFAULT_TIMEZONE).slice(0, 10);
  const since = zonedDateTimeToUtc(`${today}T00:00`, DEFAULT_TIMEZONE);
  const sales = await prisma.order.findMany({
    where: { channel: "POS", issuedById: staffId, status: "PAID", paidAt: { gte: since } },
    orderBy: { paidAt: "desc" },
    include: {
      payments: { where: { status: "APPROVED" }, select: { provider: true }, take: 1 },
      items: { take: 1, select: { ticketType: { select: { session: { select: { event: { select: { title: true } } } } } } } },
      _count: { select: { tickets: true } },
    },
  });
  const byMethod = new Map<string, { tickets: number; total: number }>();
  for (const sale of sales) {
    const method = METHOD_LABEL[sale.payments[0]?.provider ?? ""] ?? "—";
    const line = byMethod.get(method) ?? { tickets: 0, total: 0 };
    line.tickets += sale._count.tickets;
    line.total += sale.totalAmount;
    byMethod.set(method, line);
  }
  return { sales, byMethod: [...byMethod.entries()] };
}

export default async function BoxOfficePage() {
  await connection();
  const staff = await requireStaff(ROLES.pos);
  const access = await salesAccess(prisma, staff.id, staff.organization.id);
  const [sessions, day, redeemable] = await Promise.all([
    sessionsOnSale(staff, access),
    myDay(staff.id),
    staff.readOnly ? [] : redeemSessions({ id: staff.id, role: staff.role, organizationId: staff.organization.id, panel: true }),
  ]);
  const currency = staff.organization.currency;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Boletería</h1>
        <p className="text-sm text-[var(--ink-muted)]">
          Venta presencial. Comparte el mismo cupo que la venta online: nunca se vende de más. Se puede vender durante
          el evento (hasta que termina o {BOX_OFFICE_HOURS_AFTER_START} h después del inicio).
        </p>
      </div>

      <section data-tour="funciones-venta" className="space-y-2">
        <h2 className="eyebrow">{isNightlife(staff) ? "Noches a la venta" : "Funciones a la venta"}</h2>
        {sessions.length === 0 ? (
          <p className="card p-5 text-sm text-[var(--ink-muted)]">
            {access.all
              ? "No hay funciones publicadas a la venta."
              : "No tienes funciones asignadas para vender ahora. Pídele a iPass que te asigne los eventos o funciones que vas a vender."}
          </p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {sessions.map((s) => (
              <li key={s.id}>
                <Link href={`/boleteria/${s.id}`} className="card block p-5 transition-colors hover:border-[var(--accent)]">
                  <p className="font-medium">{s.event.title}</p>
                  <p className="text-sm text-[var(--ink-muted)]">
                    {formatDateTime(s.startsAt, s.venue.timezone)} · {s.venue.name}
                  </p>
                  {s.started && <span className="badge mt-2 bg-[var(--warn-soft)] text-[var(--warn)]">En curso</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {redeemable.length > 0 && (
        <section className="space-y-2">
          <h2 className="eyebrow">Tarjetas y manillas</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Una a una: lee la entrada del cliente y vincúlale su manilla con QR o su tarjeta NFC. Carga masiva: lee muchas manillas NFC
            nuevas seguidas.
          </p>
          <ul className="grid gap-3 md:grid-cols-2">
            {redeemable.map((s) => (
              <li key={s.id} className="card space-y-3 p-5">
                <div>
                  <p className="font-medium">{s.event.title}</p>
                  <p className="text-sm text-[var(--ink-muted)]">
                    {formatDateTime(s.startsAt, s.venue.timezone)} · {s.venue.name}
                  </p>
                  {s.event.status !== "PUBLISHED" && <span className="badge mt-2 bg-[var(--surface-2)] text-[var(--ink-muted)]">Sin publicar</span>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {/* Carga completa (no Link): la pantalla de canje es la única con permiso de cámara. */}
                  <a href={`/boleteria/canje/${s.id}`} className="btn btn-primary">
                    {s.event.wristbandAccess ? "Vincular manillas" : "Canjear una a una"}
                  </a>
                  {s.event.mode !== "CONTROL" && s.ticketTypes.some((t) => t.accessMethods.includes("NFC")) && (
                    <Link href={`/boleteria/lotes/${s.id}`} className="btn">
                      Carga masiva{s.event.wristbandAccess ? " NFC" : ""}
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card p-5">
        <h2 className="eyebrow mb-3">Mi caja de hoy</h2>
        {day.sales.length === 0 ? (
          <p className="text-sm text-[var(--ink-muted)]">Todavía no vendiste hoy.</p>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap gap-6">
              {day.byMethod.map(([method, line]) => (
                <div key={method}>
                  <p className="eyebrow">{method}</p>
                  <p className="font-mono text-lg">{formatMoney(line.total, currency)}</p>
                  <p className="text-xs text-[var(--ink-dim)]">{line.tickets} entradas</p>
                </div>
              ))}
              <div>
                <p className="eyebrow">Total</p>
                <p className="font-mono text-lg font-semibold">
                  {formatMoney(
                    day.byMethod.reduce((sum, [, l]) => sum + l.total, 0),
                    currency,
                  )}
                </p>
              </div>
            </div>
            <ul className="divide-y divide-[var(--border)] text-sm">
              {day.sales.slice(0, 15).map((sale) => (
                <li key={sale.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-mono text-xs">{formatTime(sale.paidAt!, DEFAULT_TIMEZONE)}</span> ·{" "}
                    {sale.items[0]?.ticketType.session.event.title} · {sale._count.tickets} entrada(s)
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="font-mono">{formatMoney(sale.totalAmount, sale.currency)}</span>
                    <Link href={`/boleteria/ticket/${sale.code}`} className="text-xs text-[var(--accent)] hover:underline">
                      {formatCode(sale.code)} · reimprimir
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
