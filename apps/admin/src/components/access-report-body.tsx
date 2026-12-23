import Link from "next/link";
import { formatTime } from "@ticketera/core";
import type { AccessReport } from "@ticketera/db";
import { STATUS_LABEL } from "@/lib/access-report";
import { ACCESS_METHOD_LABEL, SCAN_LABEL } from "@/lib/labels";

/** Cuántas personas se listan en pantalla (el Excel trae todas). */
const SHOWN = 300;

const pct = (part: number, total: number) => (total > 0 ? `${Math.round((part / total) * 100)}%` : "—");
const scanLabel = (result: string) => SCAN_LABEL[result as keyof typeof SCAN_LABEL] ?? result;
const methodLabel = (method: string) => ACCESS_METHOD_LABEL[method as keyof typeof ACCESS_METHOD_LABEL] ?? (method === "MANUAL" ? "Código escrito" : method);

type PeopleStatus = AccessReport["people"][number]["status"];

/** El filtro de personas que viene en la dirección (?estado=…), o null para verlas todas. */
export const peopleStatus = (value: string | undefined): PeopleStatus | null =>
  value === "ENTERED" || value === "MISSING" || value === "CANCELLED" ? value : null;

/**
 * Los números y la lista de personas del reporte de accesos de una función. Lo ven iPass (Evento → Reporte de accesos) y,
 * en modo lectura, el cliente al que se le asignó el evento de control.
 */
export function AccessReportBody({
  report,
  status,
  hrefFor,
  note,
}: {
  report: AccessReport;
  status: PeopleStatus | null;
  /** Enlace que filtra la lista por estado ("" = todas). */
  hrefFor: (status: string) => string;
  /** Aviso al pie de la lista (por ejemplo, que los nombres van abreviados). */
  note?: string;
}) {
  const tz = report.session.timezone;
  const people = report.people.filter((p) => !status || p.status === status);
  const maxHour = Math.max(1, ...report.byHour.map((h) => h.entries));
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: "Accesos cargados", value: report.totals.loaded, note: report.totals.cancelled ? `${report.totals.cancelled} anulados no cuentan` : null },
          { label: "Ingresaron", value: report.totals.entered, note: pct(report.totals.entered, report.totals.loaded) },
          { label: "No ingresaron", value: report.totals.missing, note: pct(report.totals.missing, report.totals.loaded) },
          { label: "Lecturas rechazadas", value: report.totals.rejected, note: `de ${report.totals.scans} lecturas` },
        ].map((s) => (
          <div key={s.label} className="card p-4">
            <dt className="text-xs text-[var(--ink-dim)]">{s.label}</dt>
            <dd className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-semibold tabular-nums">{s.value.toLocaleString("es-BO")}</span>
              {s.note && <span className="text-xs text-[var(--ink-dim)]">{s.note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-[var(--ink-muted)]">
        {[
          report.totals.firstEntryAt && `Primer ingreso ${formatTime(report.totals.firstEntryAt, tz)}`,
          report.totals.lastEntryAt && `último ${formatTime(report.totals.lastEntryAt, tz)}`,
          report.totals.peakHour && `hora pico ${report.totals.peakHour.label} (${report.totals.peakHour.entries})`,
          report.totals.reentries > 0 && `${report.totals.reentries} reingreso(s)`,
          report.totals.exits > 0 && `${report.totals.exits} salida(s)`,
          report.event.wristbands && `${report.totals.wristbands} con manilla vinculada`,
          report.totals.zonePasses > 0 && `${report.totals.zonePasses} paso(s) a zonas internas`,
          report.totals.offline > 0 && `${report.totals.offline} lectura(s) sin conexión`,
        ]
          .filter(Boolean)
          .join(" · ") || "Todavía no hay lecturas en la puerta."}
      </p>

      {report.totals.withoutMainEntry > 0 && (
        <p className="rounded-md bg-[var(--warn-soft)] px-4 py-3 text-sm text-[var(--warn)]">
          {report.totals.withoutMainEntry} persona(s) pasaron a una zona interna con su manilla sin que su entrada figure leída en la puerta
          principal. En la lista salen marcadas.
        </p>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        {report.byZone.length > 0 && (
          <section className="card p-5 lg:col-span-2">
            <h2 className="eyebrow mb-3">Zonas internas (con manilla)</h2>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--ink-dim)]">
                <tr>
                  <th className="pb-2 font-normal">Zona</th>
                  <th className="pb-2 text-right font-normal">Personas</th>
                  <th className="pb-2 text-right font-normal">Pasos</th>
                  <th className="pb-2 text-right font-normal">Rechazos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {report.byZone.map((r) => (
                  <tr key={r.name}>
                    <td className="py-2">{r.name}</td>
                    <td className="py-2 text-right font-mono">{r.people}</td>
                    <td className="py-2 text-right font-mono">{r.passes}</td>
                    <td className="py-2 text-right font-mono">{r.rejected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        <section className="card p-5">
          <h2 className="eyebrow mb-3">Por tipo de acceso</h2>
          {report.byType.length === 0 ? (
            <p className="text-sm text-[var(--ink-muted)]">Sin tipos de acceso.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--ink-dim)]">
                <tr>
                  <th className="pb-2 font-normal">Tipo</th>
                  <th className="pb-2 text-right font-normal">Cargados</th>
                  <th className="pb-2 text-right font-normal">Ingresaron</th>
                  <th className="pb-2 text-right font-normal">Faltan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {report.byType.map((r) => (
                  <tr key={r.name}>
                    <td className="py-2">
                      {r.name}
                      {r.section && <span className="block text-xs text-[var(--ink-dim)]">{r.section}</span>}
                    </td>
                    <td className="py-2 text-right font-mono">{r.loaded}</td>
                    <td className="py-2 text-right font-mono">
                      {r.entered} <span className="text-xs text-[var(--ink-dim)]">{pct(r.entered, r.loaded)}</span>
                    </td>
                    <td className="py-2 text-right font-mono">{r.missing}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card p-5">
          <h2 className="eyebrow mb-3">Ingresos por hora</h2>
          {report.byHour.length === 0 ? (
            <p className="text-sm text-[var(--ink-muted)]">Todavía no entró nadie.</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {report.byHour.map((h) => (
                <li key={h.label} className="flex items-center gap-3">
                  <span className="w-24 shrink-0 font-mono text-xs">{h.label}</span>
                  <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-2)]">
                    <span className="block h-full rounded-full" style={{ width: `${Math.round((h.entries / maxHour) * 100)}%`, background: "var(--grad-brand)" }} />
                  </span>
                  <span className="w-10 text-right font-mono text-xs">{h.entries}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card p-5">
          <h2 className="eyebrow mb-3">Por puerta</h2>
          {report.byGate.length === 0 ? (
            <p className="text-sm text-[var(--ink-muted)]">Sin lecturas todavía.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--ink-dim)]">
                <tr>
                  <th className="pb-2 font-normal">Puerta</th>
                  <th className="pb-2 text-right font-normal">Ingresos</th>
                  <th className="pb-2 text-right font-normal">Salidas</th>
                  <th className="pb-2 text-right font-normal">Rechazos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {report.byGate.map((r) => (
                  <tr key={r.name}>
                    <td className="py-2">
                      {r.name}
                      {r.passes > 0 && <span className="block text-xs text-[var(--ink-dim)]">{r.passes} paso(s) con manilla</span>}
                    </td>
                    <td className="py-2 text-right font-mono">{r.entries}</td>
                    <td className="py-2 text-right font-mono">{r.exits}</td>
                    <td className="py-2 text-right font-mono">{r.rejected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="card p-5">
          <h2 className="eyebrow mb-3">Por portero</h2>
          {report.byOperator.length === 0 ? (
            <p className="text-sm text-[var(--ink-muted)]">
              Sin lecturas todavía.{" "}
              {report.porters.length > 0 ? `Asignados: ${report.porters.map((p) => p.name).join(", ")}.` : "No hay porteros asignados."}
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--ink-dim)]">
                <tr>
                  <th className="pb-2 font-normal">Portero</th>
                  <th className="pb-2 text-right font-normal">Ingresos</th>
                  <th className="pb-2 text-right font-normal">Rechazos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {report.byOperator.map((r) => (
                  <tr key={r.name}>
                    <td className="py-2">
                      {r.name}
                      {r.passes > 0 && <span className="block text-xs text-[var(--ink-dim)]">{r.passes} paso(s) con manilla</span>}
                    </td>
                    <td className="py-2 text-right font-mono">{r.entries}</td>
                    <td className="py-2 text-right font-mono">{r.rejected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {report.byMethod.length > 0 && (
            <p className="mt-3 text-xs text-[var(--ink-dim)]">Cómo se leyó: {report.byMethod.map((m) => `${methodLabel(m.method)} ${m.count}`).join(" · ")}</p>
          )}
        </section>

        {report.rejectedByResult.length > 0 && (
          <section className="card p-5 lg:col-span-2">
            <h2 className="eyebrow mb-3">Lecturas rechazadas</h2>
            <ul className="flex flex-wrap gap-2 text-sm">
              {report.rejectedByResult.map((r) => (
                <li key={r.result} className="badge bg-[var(--danger-soft)] text-[var(--danger)]">
                  {scanLabel(r.result)}: {r.count}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <h2 className="eyebrow">Personas</h2>
          <nav aria-label="Filtrar por estado" className="flex flex-wrap gap-1.5 text-xs">
            {[
              { key: "", label: `Todas (${report.people.length})` },
              { key: "ENTERED", label: `Ingresaron (${report.totals.entered})` },
              { key: "MISSING", label: `No ingresaron (${report.totals.missing})` },
              ...(report.totals.cancelled ? [{ key: "CANCELLED", label: `Anulados (${report.totals.cancelled})` }] : []),
            ].map((f) => (
              <Link
                key={f.key}
                href={hrefFor(f.key)}
                className={`rounded-full border px-2.5 py-1 ${(status ?? "") === f.key ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)] hover:border-[var(--accent)]"}`}
              >
                {f.label}
              </Link>
            ))}
          </nav>
        </div>
        {people.length === 0 ? (
          <p className="p-5 text-sm text-[var(--ink-muted)]">Nadie en esta lista.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[var(--surface-2)] text-xs text-[var(--ink-dim)]">
                <tr>
                  <th className="px-4 py-2 font-normal">Código</th>
                  <th className="px-4 py-2 font-normal">Nombre</th>
                  <th className="px-4 py-2 font-normal">Tipo</th>
                  <th className="px-4 py-2 font-normal">Estado</th>
                  <th className="px-4 py-2 font-normal">Ingreso</th>
                  <th className="px-4 py-2 font-normal">Puerta · portero</th>
                  {report.event.wristbands && <th className="px-4 py-2 font-normal">Manilla · zonas internas</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {people.slice(0, SHOWN).map((p) => (
                  <tr key={`${p.code}-${p.type}`}>
                    <td className="px-4 py-2 font-mono text-xs">{p.code}</td>
                    <td className="px-4 py-2">
                      {p.name}
                      {p.document && <span className="block text-xs text-[var(--ink-dim)]">CI {p.document}</span>}
                    </td>
                    <td className="px-4 py-2">{p.type}</td>
                    <td className="px-4 py-2">
                      <span
                        className={`badge ${
                          p.status === "ENTERED"
                            ? "bg-[var(--success-soft)] text-[var(--success)]"
                            : p.status === "MISSING"
                              ? "bg-[var(--warn-soft)] text-[var(--warn)]"
                              : "bg-[var(--surface-2)] text-[var(--ink-dim)]"
                        }`}
                      >
                        {STATUS_LABEL[p.status]}
                      </span>
                      {p.rejected > 0 && <span className="block text-xs text-[var(--danger)]">{p.rejected} rechazo(s)</span>}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs">
                      {p.firstEntryAt ? formatTime(p.firstEntryAt, tz) : "—"}
                      {p.entries > 1 && <span className="block text-[var(--ink-dim)]">{p.entries} ingresos</span>}
                    </td>
                    <td className="px-4 py-2 text-xs">{[p.gate, p.operator].filter(Boolean).join(" · ") || "—"}</td>
                    {report.event.wristbands && (
                      <td className="px-4 py-2 text-xs">
                        {p.wristband ? <span className="font-mono">{p.wristband}</span> : <span className="text-[var(--ink-dim)]">Sin manilla</span>}
                        {p.zonePasses > 0 && (
                          <span className="block text-[var(--ink-dim)]">
                            {p.lastZone} {p.lastZoneAt ? formatTime(p.lastZoneAt, tz) : ""} · {p.zonePasses} paso(s)
                          </span>
                        )}
                        {p.withoutMainEntry && <span className="block text-[var(--warn)]">Sin ingreso principal</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {people.length > SHOWN && (
          <p className="border-t border-[var(--border)] px-5 py-3 text-xs text-[var(--ink-dim)]">
            Se muestran {SHOWN} de {people.length}. El Excel trae a todas.
          </p>
        )}
        {note && <p className="border-t border-[var(--border)] px-5 py-3 text-xs text-[var(--ink-dim)]">{note}</p>}
      </section>
    </>
  );
}
