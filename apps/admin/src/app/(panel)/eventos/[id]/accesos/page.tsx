import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatDateTime } from "@ticketera/core";
import { ACCESS_REPORT_DELAY_MINUTES, ACCESS_REPORT_MAX_ATTEMPTS, accessReportRecipients, getAccessReport, prisma } from "@ticketera/db";
import { AccessReportBody, peopleStatus } from "@/components/access-report-body";
import { ActionForm } from "@/components/action-form";
import { Help } from "@/components/help";
import { maskAccessReport } from "@/lib/access-report";
import { saveAccessReportEmailsAction, sendAccessReportNowAction } from "@/lib/actions/control";
import { CONTROL_BADGE } from "@/lib/labels";
import { ROLES, requireStaff } from "@/lib/session";

export const metadata: Metadata = { title: "Reporte de accesos" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ funcion?: string; estado?: string }> };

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
  const status = peopleStatus(estado);
  const here = (extra: Record<string, string>) =>
    `/eventos/${event.id}/accesos?${new URLSearchParams({ ...(selected ? { funcion: selected.id } : {}), ...extra }).toString()}`;
  const tz = report?.session.timezone ?? "America/La_Paz";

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

              <AccessReportBody
                report={report}
                status={status}
                hrefFor={(key) => here(key ? { estado: key } : {})}
                note={staff.platform ? undefined : "Los nombres y carnets completos solo los ve iPass."}
              />
            </>
          )}
        </>
      )}

      {control && (
        <section id="correos" className="card scroll-mt-6 space-y-3 p-6">
          <h2 className="eyebrow">Correos que reciben el reporte</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Al terminar cada función ({ACCESS_REPORT_DELAY_MINUTES} minutos después de su hora de fin, para que lleguen las lecturas hechas
            sin conexión) sale un correo con el resumen y el Excel adjunto. Lleva nombres y carnets: escribe solo correos que puedan verlos.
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
