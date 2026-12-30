import Link from "next/link";
import { DEFAULT_TIMEZONE, formatDateTime } from "@ticketera/core";
import { getAccessReport, prisma } from "@ticketera/db";
import { AccessReportBody, peopleStatus } from "@/components/access-report-body";
import { AutoRefresh } from "@/components/auto-refresh";
import { PrintButton } from "@/components/print-button";
import { MODE_LABEL } from "@/lib/labels";

/**
 * El evento de control que un cliente le encargó a iPass, solo para mirar: el ingreso en vivo de cada función y su reporte
 * de accesos (ingresos, rechazos, puertas, porteros y personas). Aquí no hay ninguna acción que cambie algo.
 */
export async function ClientControlView({
  event,
  team = false,
  funcion,
  estado,
}: {
  event: { id: string; title: string; mode: "CONTROL" | "TICKETING" | "GUEST_LIST"; clientAccessUntil: Date | null };
  /** Lo mira el dueño o administrador del organizador (no una cuenta de cliente). */
  team?: boolean;
  funcion?: string;
  estado?: string;
}) {
  const sessions = await prisma.eventSession.findMany({
    where: { eventId: event.id, cancelledAt: null },
    orderBy: { startsAt: "asc" },
    select: { id: true, startsAt: true, venue: { select: { name: true, timezone: true } } },
  });
  // Por defecto, la función de hoy o la última que empezó; si no, la primera.
  const now = new Date();
  const selected = sessions.find((s) => s.id === funcion) ?? sessions.filter((s) => s.startsAt <= now).at(-1) ?? sessions[0];
  const report = selected ? await getAccessReport(selected.id) : null;
  const tz = selected?.venue.timezone ?? DEFAULT_TIMEZONE;
  const here = (extra: Record<string, string>) => `/cliente/${event.id}?${new URLSearchParams({ ...(selected ? { funcion: selected.id } : {}), ...extra }).toString()}`;

  return (
    <div className="space-y-6">
      <AutoRefresh seconds={30} />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href={team ? "/eventos" : "/cliente"} className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)] print:hidden">
            ← {team ? "Eventos" : "Mis eventos"}
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{event.title}</h1>
          <p className="text-sm text-[var(--ink-muted)]">
            {MODE_LABEL[event.mode]} · solo lectura · se actualiza cada 30 segundos
            {!team && event.clientAccessUntil && ` · tu acceso se cierra el ${formatDateTime(event.clientAccessUntil, tz)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <PrintButton />
          {report && (
            <a href={`/cliente/${event.id}/xlsx?funcion=${report.session.id}`} className="btn btn-dark" download>
              Descargar Excel
            </a>
          )}
        </div>
      </div>

      {sessions.length === 0 ? (
        <p className="card p-6 text-sm text-[var(--ink-muted)]">El evento todavía no tiene funciones.</p>
      ) : (
        <section className="card p-5 print:hidden">
          <h2 className="eyebrow mb-3">Ingreso en vivo</h2>
          <ul className="flex flex-col gap-2">
            {sessions.map((s) => (
              <li key={s.id}>
                <Link
                  href={`/cliente/${event.id}/en-vivo/${s.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] px-4 py-3 text-sm hover:border-[var(--accent)]"
                >
                  <span>
                    <span className="font-mono">{formatDateTime(s.startsAt, s.venue.timezone)}</span>
                    <span className="text-[var(--ink-muted)]"> · {s.venue.name}</span>
                  </span>
                  <span className="text-[var(--accent)]">Ver ingresos y rechazos en vivo →</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Reporte de accesos</h2>
            {sessions.length > 1 && (
              <nav aria-label="Funciones" className="flex flex-wrap gap-2 print:hidden">
                {sessions.map((s) => (
                  <Link
                    key={s.id}
                    href={`/cliente/${event.id}?funcion=${s.id}`}
                    aria-current={s.id === selected?.id ? "page" : undefined}
                    className={`rounded-full border px-3 py-1.5 font-mono text-xs ${
                      s.id === selected?.id ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]" : "border-[var(--border)] text-[var(--ink-muted)] hover:border-[var(--accent)]"
                    }`}
                  >
                    {formatDateTime(s.startsAt, s.venue.timezone)}
                  </Link>
                ))}
              </nav>
            )}
          </div>
          <AccessReportBody report={report} status={peopleStatus(estado)} hrefFor={(key) => here(key ? { estado: key } : {})} />
        </>
      )}
    </div>
  );
}
