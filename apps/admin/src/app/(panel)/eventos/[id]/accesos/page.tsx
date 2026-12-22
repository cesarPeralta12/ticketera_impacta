import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatDateTime, formatTime } from "@ticketera/core";
import { ACCESS_REPORT_DELAY_MINUTES, ACCESS_REPORT_MAX_ATTEMPTS, accessReportRecipients, getAccessReport, prisma } from "@ticketera/db";
import { ActionForm } from "@/components/action-form";
import { Help } from "@/components/help";
import { STATUS_LABEL, maskAccessReport } from "@/lib/access-report";
import { saveAccessReportEmailsAction, sendAccessReportNowAction } from "@/lib/actions/control";
import { ACCESS_METHOD_LABEL, CONTROL_BADGE, SCAN_LABEL } from "@/lib/labels";
import { ROLES, requireStaff } from "@/lib/session";

export const metadata: Metadata = { title: "Reporte de accesos" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ funcion?: string; estado?: string }> };

/** Cuántas personas se listan en pantalla (el Excel trae todas). */
const SHOWN = 300;

const pct = (part: number, total: number) => (total > 0 ? `${Math.round((part / total) * 100)}%` : "—");
const scanLabel = (result: string) => SCAN_LABEL[result as keyof typeof SCAN_LABEL] ?? result;
const methodLabel = (method: string) => ACCESS_METHOD_LABEL[method as keyof typeof ACCESS_METHOD_LABEL] ?? (method === "MANUAL" ? "Código escrito" : method);

/**
 * Reporte de accesos de un evento (pensado para los de control): por función, quién entró, por qué puerta, a qué hora y
 * con qué portero, y quién no vino. Se descarga en Excel y sale solo por correo al terminar cada función.
 */
export default async function AccessReportPage({ params, searchParams }: Props) {
  await connection();
  const staff = await requireStaff(ROLES.manage);
  const { id } = await params;
  const { funcion, estado } = await searchParams;
  const event = await prisma.event.findFirst({
    where: { id, organizationId: staff.organization.id },
    select: {
      id: true,
      title: true,
      mode: true,
      accessReportEmails: true,
      sessions: { where: { cancelledAt: null }, orderBy: { startsAt: "asc" }, select: { id: true, startsAt: true, venue: { select: { name: true, timezone: true } } } },
    },
  });
  if (!event) notFound();
  const control = event.mode === "CONTROL";
  // Por defecto, la función de hoy o la última que empezó; si no, la primera.
  const now = new Date();
  const started = event.sessions.filter((s) => s.startsAt <= now);
  const selected = event.sessions.find((s) => s.id === funcion) ?? started.at(-1) ?? event.sessions[0];
  const full = selected ? await getAccessReport(selected.id) : null;
  // Nombres y carnets completos, solo para iPass (como en «Entradas vendidas»).
  const report = full && !staff.platform ? maskAccessReport(full) : full;
  const recipients = control ? await accessReportRecipients(event.id) : [];
  const usingFallback = control && event.accessReportEmails.length === 0 && recipients.length > 0;
  const status = estado === "ENTERED" || estado === "MISSING" || estado === "CANCELLED" ? estado : null;
  const people = report ? report.people.filter((p) => !status || p.status === status) : [];
  const here = (extra: Record<string, string>) =>
    `/eventos/${event.id}/accesos?${new URLSearchParams({ ...(selected ? { funcion: selected.id } : {}), ...extra }).toString()}`;
  const tz = report?.session.timezone ?? "America/La_Paz";
  const maxHour = Math.max(1, ...(report?.byHour.map((h) => h.entries) ?? [0]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href={`/eventos/${event.id}`} className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
            ← {event.title}
          </Link>
          <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
            Reporte de accesos
            <Help title="Reporte de accesos">
              Por cada función: cuántos accesos se cargaron, cuántos entraron y cuántos no, por tipo, por puerta, por hora y por
              portero, y las lecturas rechazadas. Con «Manillas con QR», también qué manilla tiene cada entrada y sus pasos por las
              zonas internas. El Excel trae el detalle persona por persona y lectura por lectura.
            </Help>
          </h1>
          <p className="text-sm text-[var(--ink-muted)]">
            {control && <span className={`badge mr-2 ${CONTROL_BADGE}`}>Evento de control</span>}
            {control
              ? `Sale solo por correo ${ACCESS_REPORT_DELAY_MINUTES} minutos después del fin de cada función.`
              : "Este evento no es de control: el reporte no sale solo por correo, pero se puede ver y descargar."}
          </p>
        </div>
        {report && (
          <a href={`/eventos/${event.id}/accesos/xlsx?funcion=${report.session.id}`} className="btn btn-dark" download>
            Descargar Excel
          </a>
        )}
      </div>

      {event.sessions.length === 0 ? (
        <p className="card p-6 text-sm text-[var(--ink-muted)]">El evento todavía no tiene funciones.</p>
      ) : (
        <>
          {event.sessions.length > 1 && (
            <nav aria-label="Funciones" className="flex flex-wrap gap-2">
              {event.sessions.map((s) => (
                <Link
                  key={s.id}
                  href={`/eventos/${event.id}/accesos?funcion=${s.id}`}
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

          {report && (
            <>
              <section className="card space-y-3 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-mono text-sm">{formatDateTime(report.session.startsAt, tz)}</p>
                    <p className="text-sm text-[var(--ink-muted)]">
                      {report.session.venue}
                      {report.session.endsAt ? ` · termina ${formatDateTime(report.session.endsAt, tz)}` : " · sin hora de fin"}
                    </p>
                  </div>
                  {control && (
                    <span
                      className={`badge ${
                        report.session.reportSentAt
                          ? "bg-[var(--success-soft)] text-[var(--success)]"
                          : report.session.reportAttempts >= ACCESS_REPORT_MAX_ATTEMPTS
                            ? "bg-[var(--danger-soft)] text-[var(--danger)]"
                            : "bg-[var(--info-soft)] text-[var(--info)]"
                      }`}
                    >
                      {report.session.reportSentAt
                        ? `Enviado solo el ${formatDateTime(report.session.reportSentAt, tz)}`
                        : report.session.reportAttempts >= ACCESS_REPORT_MAX_ATTEMPTS
                          ? `No se pudo enviar (${report.session.reportAttempts} intentos): usa «Enviar ahora»`
                          : `Sale solo: ${formatDateTime(report.session.reportDueAt, tz)}${report.session.reportAttempts ? ` · ${report.session.reportAttempts} intento(s) fallido(s)` : ""}`}
                    </span>
                  )}
                </div>
                {control && staff.platform && !staff.readOnly && (
                  <ActionForm action={sendAccessReportNowAction} className="flex flex-wrap items-end gap-3 border-t border-[var(--border)] pt-3">
                    <input type="hidden" name="sessionId" value={report.session.id} />
                    <label className="label">
                      Enviar ahora a (vacío: a los correos del reporte)
                      <input name="to" type="email" maxLength={120} placeholder={recipients[0] ?? "correo@ipass…"} className="field w-72" />
                    </label>
                    <button type="submit" className="btn">
                      Enviar ahora
                    </button>
                    <p className="basis-full text-xs text-[var(--ink-dim)]">
                      Manda el reporte como está en este momento (si la función sigue, dice «parcial»). No reemplaza al automático: ese igual
                      sale al terminar, con los números finales.
                    </p>
                  </ActionForm>
                )}
              </section>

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
                        href={here(f.key ? { estado: f.key } : {})}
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
                {!staff.platform && <p className="border-t border-[var(--border)] px-5 py-3 text-xs text-[var(--ink-dim)]">Los nombres y carnets completos solo los ve iPass.</p>}
              </section>
            </>
          )}
        </>
      )}

      {control && (
        <section id="correos" className="card scroll-mt-6 space-y-3 p-6">
          <h2 className="eyebrow">Correos que reciben el reporte</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Al terminar cada función ({ACCESS_REPORT_DELAY_MINUTES} minutos después de su hora de fin, para que lleguen las lecturas hechas
            sin conexión) sale un correo con el resumen y el Excel adjunto. Solo para iPass: el reporte lleva nombres y carnets.
          </p>
          {usingFallback && (
            <p className="rounded-md bg-[var(--warn-soft)] px-3 py-2 text-xs text-[var(--warn)]">
              No hay correos guardados: por ahora le llega al correo de contacto de iPass ({recipients.join(", ")}).
            </p>
          )}
          {control && recipients.length === 0 && (
            <p className="rounded-md bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">Sin correos: el reporte no le llega a nadie. Agrega al menos uno.</p>
          )}
          {staff.platform && !staff.readOnly ? (
            <ActionForm action={saveAccessReportEmailsAction} className="flex flex-col gap-3">
              <input type="hidden" name="eventId" value={event.id} />
              <label className="label">
                Correos (uno por línea o separados por coma, hasta 10)
                <textarea name="emails" rows={3} defaultValue={event.accessReportEmails.join("\n")} className="field font-mono text-sm" />
              </label>
              <button type="submit" className="btn btn-dark w-fit">
                Guardar correos
              </button>
            </ActionForm>
          ) : (
            <p className="text-sm">{event.accessReportEmails.length > 0 ? "Los correos los define iPass." : ""}</p>
          )}
        </section>
      )}
    </div>
  );
}
