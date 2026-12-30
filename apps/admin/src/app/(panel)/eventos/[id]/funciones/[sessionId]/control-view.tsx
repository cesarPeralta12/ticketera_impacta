import Link from "next/link";
import { formatClock, formatDateTime, parseProgram, sessionNoun, sessionTimesInput, timeZoneLabel, utcToZonedInput } from "@ticketera/core";
import { ACCESS_REPORT_DELAY_MINUTES, ACCESS_REPORT_FALLBACK_HOURS, accessReportDueAt, eventTeamIds, prisma } from "@ticketera/db";
import { AccessMethodsField } from "@/components/access-methods-field";
import { AccessTypeForm } from "@/components/access-type-form";
import { ActionForm } from "@/components/action-form";
import { Help } from "@/components/help";
import { ProgramEditor } from "@/components/program-editor";
import { SessionTimesFields } from "@/components/session-times-fields";
import { assignDoorAction, unassignDoorAction } from "@/lib/actions/door";
import {
  deleteSessionAction,
  deleteTicketTypeAction,
  duplicateSessionAction,
  updateAccessMethodsAction,
  updateEntryRulesAction,
  updateProgramAction,
  updateSessionAction,
} from "@/lib/actions/events";
import { ACCESS_METHOD_LABEL, seatingLabel } from "@/lib/labels";
import { ROLES, can, type Staff } from "@/lib/session";

const TABS = [
  { key: "tipos", label: "Tipos de acceso" },
  { key: "porteros", label: "Porteros" },
  { key: "horarios", label: "Horarios" },
  { key: "mas", label: "Más opciones" },
] as const;
type Tab = (typeof TABS)[number]["key"];

/**
 * Una función de un evento de control (privado, solo iPass): sus tipos de acceso (sin precio), los porteros que la
 * controlan (los únicos que la ven en la app), los horarios y el estado del reporte de accesos.
 */
export async function ControlSessionView({ staff, eventId, sessionId, requested }: { staff: Staff; eventId: string; sessionId: string; requested?: string }) {
  const tab: Tab = TABS.some((t) => t.key === requested) ? (requested as Tab) : "tipos";
  const session = await prisma.eventSession.findFirstOrThrow({
    where: { id: sessionId, eventId, event: { organizationId: staff.organization.id } },
    include: {
      event: { select: { id: true, title: true, category: true, status: true, accessReportEmails: true, organizationId: true, client: { select: { teamOrganizationId: true } } } },
      venue: {
        select: {
          id: true,
          name: true,
          timezone: true,
          accessPoints: { orderBy: { name: "asc" }, select: { id: true, name: true } },
          zones: { orderBy: [{ level: "asc" }, { name: "asc" }], select: { id: true, name: true, color: true } },
          sections: { where: { archivedAt: null }, orderBy: { sortOrder: "asc" }, include: { seats: { select: { id: true } } } },
        },
      },
      ticketTypes: { orderBy: { sortOrder: "asc" }, include: { section: true, zones: { select: { id: true } }, _count: { select: { orderItems: true } } } },
      doorAssignments: { orderBy: { createdAt: "asc" }, include: { user: { select: { id: true, name: true, email: true, active: true } }, accessPoint: { select: { name: true } } } },
    },
  });
  const [counts, operators, lastImport] = await Promise.all([
    prisma.ticket.groupBy({ by: ["ticketTypeId", "status"], where: { sessionId: session.id }, _count: true }),
    prisma.staffUser.findMany({
      where: { active: true, memberships: { some: { organizationId: { in: eventTeamIds(session.event) }, role: "OPERATOR" } } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, email: true, memberships: { take: 1, select: { organization: { select: { name: true, isPlatform: true } } } } },
    }),
    prisma.importBatch.findFirst({ where: { eventId, status: "CONFIRMED" }, orderBy: { confirmedAt: "desc" }, select: { confirmedAt: true, ticketCount: true } }),
  ]);
  const count = (typeId: string | null, statuses: string[]) =>
    counts.filter((c) => (typeId === null || c.ticketTypeId === typeId) && statuses.includes(c.status)).reduce((sum, c) => sum + c._count, 0);
  const loaded = count(null, ["VALID", "USED"]);
  const entered = count(null, ["USED"]);
  const tz = session.venue.timezone;
  const noun = sessionNoun(session.event.category);
  const base = `/eventos/${eventId}/funciones/${session.id}`;
  const tabHref = (key: Tab) => (key === "tipos" ? base : `${base}?tab=${key}`);
  const canAssign = can(staff, ROLES.users) && !staff.readOnly;
  const assigned = new Set(session.doorAssignments.map((a) => a.userId));
  const freeOperators = operators.filter((o) => !assigned.has(o.id));
  const dueAt = accessReportDueAt(session);
  const nextWeek = utcToZonedInput(new Date(session.startsAt.getTime() + 7 * 86_400_000), tz).slice(0, 10);

  const stats = [
    { label: "Accesos cargados", value: loaded, of: null, tone: "blue" },
    { label: "Ya ingresaron", value: entered, of: loaded > 0 ? `${Math.round((entered / loaded) * 100)}%` : null, tone: "magenta" },
    { label: "Faltan ingresar", value: loaded - entered, of: null, tone: "amber" },
    { label: "Porteros asignados", value: session.doorAssignments.length, of: null, tone: "blue" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <Link href={`/eventos/${eventId}`} className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
          ← {session.event.title}
        </Link>
        <p className="eyebrow mt-2">
          {noun.One} · <span className="badge bg-[var(--ink)] text-[var(--surface)]">Evento de control</span>
        </p>
        <h1 className="font-mono text-2xl font-medium tracking-tight">{formatDateTime(session.startsAt, tz)}</h1>
        <p className="text-sm text-[var(--ink-muted)]">
          {session.venue.name}
          {session.doorsOpenAt && ` · puertas ${formatClock(session.doorsOpenAt, tz)}`}
          {session.endsAt && ` · termina ${formatDateTime(session.endsAt, tz)}`} · {timeZoneLabel(tz)}
        </p>
      </div>

      <dl className="stats grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className={`card tone-${s.tone} p-4`}>
            <dt className="eyebrow">{s.label}</dt>
            <dd className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-semibold tabular-nums">{s.value.toLocaleString("es-BO")}</span>
              {s.of && <span className="text-xs text-[var(--ink-dim)]">{s.of}</span>}
            </dd>
          </div>
        ))}
      </dl>

      {session.event.status !== "PUBLISHED" && session.event.status !== "CANCELLED" && (
        <p role="alert" className="rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-soft)] px-4 py-3 text-sm text-[var(--warn)]">
          El evento está en borrador: los porteros no lo ven en la app hasta que lo actives.{" "}
          <Link href={`/eventos/${eventId}/asistente/publicar`} className="font-medium underline">
            Activar evento
          </Link>
        </p>
      )}

      {session.doorAssignments.length === 0 && (
        <p role="alert" className="rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-soft)] px-4 py-3 text-sm text-[var(--warn)]">
          Nadie puede controlar esta {noun.one} todavía: en un evento de control solo la ven en la app los porteros asignados.{" "}
          <Link href={tabHref("porteros")} className="font-medium underline">
            Asignar porteros
          </Link>
        </p>
      )}

      <section aria-label="Accesos rápidos" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Link href={`${base}/en-vivo`} className="card border-[var(--accent)] p-3.5">
          <span className="block font-medium">Ingreso en vivo</span>
          <span className="block text-xs text-[var(--ink-dim)]">Quién entró y por qué puerta, al momento</span>
        </Link>
        <Link href={`/eventos/${eventId}/importar`} className="card p-3.5">
          <span className="block font-medium">Importar accesos</span>
          <span className="block text-xs text-[var(--ink-dim)]">
            {lastImport?.confirmedAt ? `Última: ${formatDateTime(lastImport.confirmedAt, tz)}` : "El archivo con los códigos"}
          </span>
        </Link>
        <Link href={`/eventos/${eventId}/accesos?funcion=${session.id}`} className="card p-3.5">
          <span className="block font-medium">Reporte de accesos</span>
          <span className="block text-xs text-[var(--ink-dim)]">
            {session.accessReportSentAt ? `Enviado el ${formatDateTime(session.accessReportSentAt, tz)}` : `Sale solo: ${formatDateTime(dueAt, tz)}`}
          </span>
        </Link>
        <Link href={`/eventos/${eventId}/vendidas`} className="card p-3.5">
          <span className="block font-medium">Accesos cargados</span>
          <span className="block text-xs text-[var(--ink-dim)]">Cada persona con su código</span>
        </Link>
      </section>

      <nav aria-label={`Secciones de ${noun.the}`} className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-[var(--border)]">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={tabHref(t.key)}
            aria-current={tab === t.key ? "page" : undefined}
            className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm ${
              tab === t.key ? "border-[var(--accent)] font-semibold text-[var(--ink)]" : "border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]"
            }`}
          >
            {t.label}
            {t.key === "tipos" && session.ticketTypes.length > 0 && <span className="ml-1.5 text-xs text-[var(--ink-dim)]">{session.ticketTypes.length}</span>}
            {t.key === "porteros" && <span className="ml-1.5 text-xs text-[var(--ink-dim)]">{session.doorAssignments.length}</span>}
          </Link>
        ))}
      </nav>

      {tab === "tipos" && (
        <div className="space-y-6">
          <section className="space-y-3">
            <h2 className="eyebrow flex items-center gap-2">
              Tipos de acceso
              <Help title="Tipos de acceso">
                Agrupan a las personas que entran igual (Prensa, Staff, Artista, Producción…). No tienen precio. El nombre es el
                que va en la columna «Tipo de acceso» del archivo; el cupo es lo que se importa. Toca un tipo para cambiar cómo se
                lee en la puerta o si permite reingreso.
              </Help>
            </h2>
            {session.ticketTypes.length === 0 ? (
              <p className="card p-5 text-sm text-[var(--ink-muted)]">Todavía no hay tipos de acceso. Agrega el primero abajo.</p>
            ) : (
              <ul className="space-y-2.5">
                {session.ticketTypes.map((t) => {
                  const own = count(t.id, ["VALID", "USED"]);
                  const inn = count(t.id, ["USED"]);
                  return (
                    <li key={t.id} className="card overflow-hidden">
                      <details className="group">
                        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-6 gap-y-2 p-4 hover:bg-[color-mix(in_srgb,var(--surface-2)_45%,transparent)] [&::-webkit-details-marker]:hidden">
                          <span className="min-w-48 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">{t.name}</span>
                              {t.maxEntries !== 1 && (
                                <span className="badge bg-[var(--info-soft)] text-[var(--info)]">{t.maxEntries === 0 ? "con reingreso" : `${t.maxEntries} ingresos`}</span>
                              )}
                            </span>
                            <span className="mt-0.5 block text-xs text-[var(--ink-muted)]">
                              {t.section ? `${t.section.name} · ${seatingLabel(t.section)}` : "Sin sección"} · se lee con{" "}
                              {t.accessMethods.map((m) => ACCESS_METHOD_LABEL[m as keyof typeof ACCESS_METHOD_LABEL] ?? m).join(", ")}
                            </span>
                          </span>
                          <span className="w-40 font-mono text-xs">
                            <span className="block">
                              <strong>{own}</strong> cargados
                            </span>
                            <span className="block text-[var(--ink-dim)]">
                              {inn} ingresaron{own > 0 ? ` (${Math.round((inn / own) * 100)}%)` : ""}
                            </span>
                          </span>
                          <span className="text-xs text-[var(--accent)]">
                            <span className="group-open:hidden">Ajustes ▾</span>
                            <span className="hidden group-open:inline">Cerrar ▴</span>
                          </span>
                        </summary>
                        <div className="grid gap-5 border-t border-[var(--border)] bg-[color-mix(in_srgb,var(--surface-2)_35%,transparent)] p-4 text-sm lg:grid-cols-3">
                          <div className="space-y-2">
                            <p className="eyebrow">Lectura en puerta</p>
                            <ActionForm action={updateAccessMethodsAction} successMessage="Guardado." className="flex flex-col gap-2">
                              <input type="hidden" name="ticketTypeId" value={t.id} />
                              <AccessMethodsField defaultValue={t.accessMethods} />
                              <button type="submit" className="btn w-fit px-2.5 py-1 text-xs">
                                Guardar
                              </button>
                            </ActionForm>
                          </div>
                          <div className="space-y-2">
                            <p className="eyebrow">Ingresos y zonas</p>
                            <ActionForm action={updateEntryRulesAction} successMessage="Guardado." className="flex flex-col gap-2 text-xs">
                              <input type="hidden" name="ticketTypeId" value={t.id} />
                              <fieldset>
                                <legend className="mb-1.5 text-[var(--ink-muted)]">Reingreso</legend>
                                <div className="flex gap-4 text-sm">
                                  <label className="flex items-center gap-1.5">
                                    <input type="radio" name="maxEntries" value={1} defaultChecked={t.maxEntries === 1} className="accent-[var(--accent)]" /> No
                                  </label>
                                  <label className="flex items-center gap-1.5">
                                    <input type="radio" name="maxEntries" value={0} defaultChecked={t.maxEntries !== 1} className="accent-[var(--accent)]" /> Sí
                                  </label>
                                </div>
                              </fieldset>
                              {session.venue.zones.length > 0 && (
                                <fieldset className="flex flex-wrap gap-x-3 gap-y-1">
                                  <legend className="mb-1 text-[var(--ink-muted)]">Zonas que abre (ninguna = las de siempre)</legend>
                                  {session.venue.zones.map((z) => (
                                    <label key={z.id} className="flex items-center gap-1">
                                      <input type="checkbox" name="zoneIds" value={z.id} defaultChecked={t.zones.some((x) => x.id === z.id)} />
                                      <span className="h-2 w-2 rounded-full" style={{ background: z.color }} />
                                      {z.name}
                                    </label>
                                  ))}
                                </fieldset>
                              )}
                              <button type="submit" className="btn w-fit px-2.5 py-1 text-xs">
                                Guardar reglas
                              </button>
                            </ActionForm>
                          </div>
                          <div className="space-y-2">
                            <p className="eyebrow">Borrar</p>
                            {t._count.orderItems === 0 ? (
                              <ActionForm action={deleteTicketTypeAction} confirm={`¿Borrar "${t.name}"?`}>
                                <input type="hidden" name="ticketTypeId" value={t.id} />
                                <button type="submit" className="text-xs text-[var(--danger)] hover:underline">
                                  Borrar este tipo
                                </button>
                              </ActionForm>
                            ) : (
                              <p className="text-xs text-[var(--ink-muted)]">Tiene accesos importados: para borrarlo, primero deshaz esa importación.</p>
                            )}
                          </div>
                        </div>
                      </details>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {session.venue.sections.length === 0 ? (
            <p className="card p-5 text-sm">
              El recinto no tiene secciones.{" "}
              <Link href={`/recintos/${session.venue.id}`} className="text-[var(--accent)] underline">
                Configúralo
              </Link>
              .
            </p>
          ) : (
            !staff.readOnly && (
              <details className="card group" open={session.ticketTypes.length === 0}>
                <summary className="flex cursor-pointer list-none items-center justify-between p-4 [&::-webkit-details-marker]:hidden">
                  <span className="font-medium text-[var(--accent)]">+ Agregar tipo de acceso</span>
                  <span className="text-xs text-[var(--ink-dim)] group-open:hidden">Prensa, Staff, Artista, Producción…</span>
                </summary>
                <div className="border-t border-[var(--border)] p-4">
                  <AccessTypeForm sessionId={session.id} sectionOptions={session.venue.sections} />
                </div>
              </details>
            )
          )}
        </div>
      )}

      {tab === "porteros" && (
        <section id="porteros" className="card space-y-4 p-6">
          <div>
            <h2 className="eyebrow flex items-center gap-2">
              Porteros de esta {noun.one}
              <Help title="Porteros">
                En un evento de control, la {noun.one} aparece en la app de puerta solo para las cuentas asignadas aquí (ni el dueño ni
                los administradores la ven sin asignación). Cada portero trabaja una puerta.
              </Help>
            </h2>
            <p className="mt-1 text-sm text-[var(--ink-muted)]">
              Entran a la app de puerta con su cuenta, eligen esta {noun.one}, descargan los accesos y leen los códigos.
            </p>
          </div>
          {session.doorAssignments.length === 0 ? (
            <p className="rounded-md border border-dashed border-[var(--border)] p-4 text-sm text-[var(--ink-muted)]">Todavía no hay porteros asignados.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)] text-sm">
              {session.doorAssignments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span>
                    <Link href={`/usuarios/${a.user.id}`} className="font-medium hover:underline">
                      {a.user.name}
                    </Link>
                    <span className="text-[var(--ink-muted)]"> · {a.user.email}</span>
                    {!a.user.active && <span className="badge ml-2 bg-[var(--danger-soft)] text-[var(--danger)]">cuenta desactivada</span>}
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="badge bg-[var(--surface-2)] text-[var(--ink)]">{a.accessPoint?.name ?? "Todas las puertas"}</span>
                    {canAssign && (
                      <ActionForm action={unassignDoorAction} confirm={`¿Quitar a ${a.user.name} de esta ${noun.one}? Deja de verla en la app.`}>
                        <input type="hidden" name="assignmentId" value={a.id} />
                        <button type="submit" className="text-xs text-[var(--danger)] hover:underline">
                          Quitar
                        </button>
                      </ActionForm>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {!canAssign ? (
            <p className="text-xs text-[var(--ink-dim)]">Solo el dueño o un administrador asigna porteros.</p>
          ) : session.venue.accessPoints.length === 0 ? (
            <p className="text-sm">
              El recinto no tiene puertas.{" "}
              <Link href={`/recintos/${session.venue.id}`} className="text-[var(--accent)] underline">
                Agrega al menos una puerta
              </Link>{" "}
              para poder asignar porteros.
            </p>
          ) : freeOperators.length === 0 ? (
            <p className="text-sm">
              {operators.length === 0 ? "No hay cuentas de portero." : "Todos los porteros ya están asignados."}{" "}
              <Link href="/usuarios" className="text-[var(--accent)] underline">
                Crear una cuenta con el rol «Portero»
              </Link>
            </p>
          ) : (
            <ActionForm action={assignDoorAction} resetOnSuccess className="flex flex-wrap items-end gap-3 rounded-md bg-[var(--surface-2)] p-4">
              <input type="hidden" name="sessionId" value={session.id} />
              <label className="label">
                Portero
                <select name="userId" required className="field">
                  {freeOperators.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} · {o.email}
                      {o.memberships[0] && !o.memberships[0].organization.isPlatform && ` · ${o.memberships[0].organization.name}`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="label">
                Puerta
                <select name="accessPointId" required className="field">
                  {session.venue.accessPoints.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="btn btn-dark">
                Asignar
              </button>
            </ActionForm>
          )}
        </section>
      )}

      {tab === "horarios" && (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <section id="horarios" className="card p-6">
            <h2 className="eyebrow mb-1">Horarios</h2>
            <p className="mb-4 text-sm text-[var(--ink-muted)]">
              La hora de fin decide cuándo sale el reporte de accesos: {ACCESS_REPORT_DELAY_MINUTES} minutos después
              {session.endsAt ? "" : ` (sin hora de fin se cuentan ${ACCESS_REPORT_FALLBACK_HOURS} horas desde el inicio)`}. Ahora sale:{" "}
              {formatDateTime(dueAt, tz)}.
            </p>
            <ActionForm action={updateSessionAction} className="flex flex-col gap-4">
              <input type="hidden" name="sessionId" value={session.id} />
              <SessionTimesFields category={session.event.category} timeZone={tz} defaults={sessionTimesInput(session, tz)} hideSales />
              <button type="submit" className="btn btn-primary w-fit">
                Guardar horarios
              </button>
            </ActionForm>
          </section>
          <section className="card p-6">
            <h2 className="eyebrow mb-1">Programa (opcional)</h2>
            <ActionForm action={updateProgramAction} className="mt-3 flex flex-col gap-3">
              <input type="hidden" name="sessionId" value={session.id} />
              <ProgramEditor initial={parseProgram(session.program)} />
              <button type="submit" className="btn w-fit">
                Guardar programa
              </button>
            </ActionForm>
          </section>
        </div>
      )}

      {tab === "mas" && (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <section className="card p-6">
            <h2 className="eyebrow mb-1">Duplicar {noun.the}</h2>
            <p className="mb-4 text-sm text-[var(--ink-muted)]">Otro día a la misma hora, con sus tipos de acceso y porteros (los accesos se importan aparte).</p>
            <ActionForm action={duplicateSessionAction} className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="sessionId" value={session.id} />
              <label className="label">
                Día
                <input type="date" name="date" required defaultValue={nextWeek} className="field" />
              </label>
              <button type="submit" className="btn btn-dark">
                Duplicar
              </button>
            </ActionForm>
          </section>
          <section className="card p-6" style={{ borderColor: "color-mix(in srgb, var(--danger) 30%, var(--border))" }}>
            <h2 className="mb-1 font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-[var(--danger)]">Zona de peligro</h2>
            <p className="mb-3 text-sm text-[var(--ink-muted)]">Borrar {noun.the} no se puede deshacer.</p>
            <ActionForm action={deleteSessionAction} confirm={`¿Borrar ${noun.the}? No se puede deshacer.`}>
              <input type="hidden" name="sessionId" value={session.id} />
              <button type="submit" className="rounded-md border border-[var(--danger)]/40 px-4 py-2 text-sm font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)]">
                Borrar {noun.one}
              </button>
            </ActionForm>
          </section>
        </div>
      )}
    </div>
  );
}
