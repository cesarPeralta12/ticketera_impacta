import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatDateTime, formatMoney } from "@ticketera/core";
import { getImportContext, getImportSummary, prisma } from "@ticketera/db";
import { ActionForm } from "@/components/action-form";
import { ArtSelect } from "@/components/art-select";
import { confirmImportAction, discardImportAction, emailImportAction, undoImportAction } from "@/lib/actions/imports";
import { PAPER_FORMATS, PAPER_LABEL } from "@/lib/print/tickets-pdf";
import { IMPORT_STATUS, ticketStatusLabel } from "@/lib/labels";
import { ROLES, requireStaff, visibleEvent } from "@/lib/session";

export const metadata: Metadata = { title: "Importación" };

type Props = { params: Promise<{ id: string; batchId: string }> };

const SHOWN_ROWS = 300;

/** Vista previa de una importación (errores por fila, resumen por tipo) y, ya confirmada, sus entradas, PDF, correos y deshacer. */
export default async function ImportBatchPage({ params }: Props) {
  await connection();
  const staff = await requireStaff(ROLES.manage);
  const { id, batchId } = await params;
  const event = await visibleEvent(staff, id);
  if (!event) notFound();
  const summary = await getImportSummary(batchId);
  if (!summary || summary.batch.eventId !== event.id) notFound();
  const { batch } = summary;
  const sessions = await getImportContext(prisma, event.id);
  const sessionNumber = new Map(sessions.map((s, i) => [s.id, i + 1]));
  const timeZone = sessions[0]?.timeZone ?? "America/La_Paz";
  const currency = staff.organization.currency;
  const status = IMPORT_STATUS[batch.status];
  const editable = !staff.readOnly;
  const arts = await prisma.ticketArt.findMany({ where: { organizationId: staff.organization.id }, orderBy: { createdAt: "desc" }, select: { id: true, name: true } });
  // Evento de control: se cargan accesos con su código, sin cobro y sin enviar nada a nadie.
  const control = event.mode === "CONTROL";
  const noun = control ? { one: "acceso", many: "accesos", Many: "Accesos", type: "Tipo de acceso" } : { one: "entrada", many: "entradas", Many: "Entradas", type: "Tipo de entrada" };

  // Resumen por función y tipo de entrada.
  const byType = new Map<string, { label: string; rows: number; tickets: number; amount: number }>();
  for (const row of batch.rows) {
    const key = `${row.sessionId}|${row.ticketTypeId}`;
    const line = byType.get(key) ?? { label: `${sessions.length > 1 ? `Función ${sessionNumber.get(row.sessionId)} · ` : ""}${row.typeName}`, rows: 0, tickets: 0, amount: 0 };
    line.rows++;
    line.tickets += row.people;
    line.amount += row.amount;
    byType.set(key, line);
  }
  const declared = batch.rows.reduce((sum, r) => sum + r.amount, 0);
  // Entradas de otro proveedor: se leen con su propio código y no se les envía otra entrada.
  const external = batch.codeRule !== null;
  const withCode = batch.rows.filter((r) => r.externalCode).length;
  const withWristband = event.wristbandAccess ? batch.rows.filter((r) => r.wristbandCode).length : 0;
  // Si todos los errores son de falta de cupo, se puede importar igual pasando el cupo, con una confirmación expresa.
  const seatRows = batch.errors.filter((e) => e.kind === "seat" && e.pendingRow).map((e) => e.pendingRow as { ticketTypeId: string; typeName: string });
  const seatTypes = [...new Map(seatRows.map((r) => [r.ticketTypeId, r.typeName])).entries()].map(([typeId, name]) => ({ typeId, name, count: seatRows.filter((r) => r.ticketTypeId === typeId).length }));
  const overflowTickets = batch.errors.reduce((sum, e) => sum + ((e.pendingRow as { people?: number } | undefined)?.people ?? 0), 0);
  const onlyCapacity = batch.errors.length > 0 && batch.errors.every((e) => e.kind === "capacity" && e.pendingRow);

  const orders =
    batch.status === "DRAFT" || batch.status === "DISCARDED"
      ? []
      : await prisma.order.findMany({
          where: { importBatchId: batch.id },
          orderBy: { createdAt: "asc" },
          take: SHOWN_ROWS,
          select: {
            code: true,
            buyerName: true,
            buyerDocument: true,
            buyerEmail: true,
            totalAmount: true,
            ticketsEmailedAt: true,
            items: { select: { name: true, seat: { select: { label: true } } } },
            tickets: { select: { status: true, externalCode: true, credit: { select: { tableNumber: true } }, wristbands: { where: { activeKey: { not: null } }, select: { code: true } } } },
          },
        });

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <Link href={`/eventos/${event.id}/importar`} className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
          ← Importar {noun.many} · {event.title}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{batch.fileName}</h1>
          <span className={`badge ${status.className}`}>{status.text}</span>
        </div>
        <p className="text-sm text-[var(--ink-muted)]">
          Subido por {batch.staff.name} el {formatDateTime(batch.createdAt, timeZone)}
          {batch.confirmedAt && ` · confirmado el ${formatDateTime(batch.confirmedAt, timeZone)}`}
          {batch.undoneAt && ` · deshecho el ${formatDateTime(batch.undoneAt, timeZone)}`}
          {batch.sourceName && ` · origen: ${batch.sourceName}`}
        </p>
        {external && control && (
          <p className="mt-2 rounded-md bg-[var(--info-soft)] px-3 py-2 text-sm text-[var(--info)]">
            Cada acceso entra con el código del archivo. iPass no le envía nada a nadie. Los teléfonos de puerta necesitan la app{" "}
            <strong>1.8.0</strong> o más nueva para leerlos.
          </p>
        )}
        {external && !control && (
          <p className="mt-2 rounded-md bg-[var(--warn-soft)] px-3 py-2 text-sm text-[var(--warn)]">
            {withCode} entrada(s) traen el código de otro proveedor: en la puerta se leen con ese código y no se les envía otra entrada
            por correo (ya tienen la suya). Los teléfonos de puerta necesitan la app <strong>1.8.0</strong> o más nueva para leerlas.
          </p>
        )}
        {withWristband > 0 && batch.status !== "UNDONE" && (
          <p className="mt-2 rounded-md bg-[var(--info-soft)] px-3 py-2 text-sm text-[var(--info)]">
            {withWristband} fila(s) traen su manilla con QR: {batch.status === "CONFIRMED" ? "quedaron vinculadas" : "quedan vinculadas al confirmar"}.
            {batch.rows.length > withWristband && ` ${batch.rows.length - withWristband} sin manilla: se vinculan una por una, desde el evento o en Boletería.`}
          </p>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Filas en el archivo" value={batch.totalRows} />
        <Stat label="Listas para importar" value={batch.validRows} tone="ok" />
        <Stat label="Con error" value={batch.errors.length} tone={batch.errors.length ? "bad" : undefined} />
        <Stat label={control ? "Accesos que carga" : "Entradas que emite"} value={batch.ticketCount} />
      </dl>

      {batch.status === "DRAFT" && (
        <>
          {batch.errors.length > 0 && (
            <section className="card space-y-3 border-[var(--danger)]/40 p-6">
              <h2 className="eyebrow text-[var(--danger)]">Filas con error ({batch.errors.length})</h2>
              <p className="text-sm text-[var(--ink-muted)]">
                Corrígelas en el Excel y vuelve a subirlo: mientras haya una fila con error no se importa ninguna.
              </p>
              <IssueTable issues={batch.errors} />
            </section>
          )}
          {seatTypes.length > 0 && editable && (
            <section className="card space-y-3 border-[var(--warn)]/40 p-6">
              <h2 className="eyebrow text-[var(--warn)]">Filas sin butaca ({seatRows.length})</h2>
              <p className="text-sm text-[var(--ink-muted)]">
                Estas filas son de un tipo numerado y el archivo no trae su butaca. Elígelas en el mapa y se les asigna una a cada una, sin volver a subir el
                archivo.
              </p>
              <ul className="flex flex-wrap gap-2">
                {seatTypes.map((t) => (
                  <li key={t.typeId}>
                    <Link href={`/eventos/${event.id}/importar/${batch.id}/butacas?tipo=${t.typeId}`} className="btn btn-primary">
                      Asignar en el mapa: {t.name} ({t.count})
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {batch.warnings.length > 0 && (
            <section className="card space-y-3 p-6">
              <h2 className="eyebrow text-[var(--warn)]">Avisos ({batch.warnings.length})</h2>
              <p className="text-sm text-[var(--ink-muted)]">No impiden importar; revísalos por si acaso.</p>
              <IssueTable issues={batch.warnings} />
            </section>
          )}

          {byType.size > 0 && (
            <section className="card space-y-3 p-6">
              <h2 className="eyebrow">Qué se va a importar</h2>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-[var(--ink-dim)]">
                  <tr>
                    <th className="py-1 font-normal">{noun.type}</th>
                    <th className="py-1 text-right font-normal">Filas</th>
                    <th className="py-1 text-right font-normal">{noun.Many}</th>
                    {!control && <th className="py-1 text-right font-normal">Cobrado (declarado)</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {[...byType.values()].map((line) => (
                    <tr key={line.label}>
                      <td className="py-2">{line.label}</td>
                      <td className="py-2 text-right font-mono">{line.rows}</td>
                      <td className="py-2 text-right font-mono">{line.tickets}</td>
                      {!control && <td className="py-2 text-right font-mono">{formatMoney(line.amount, currency)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
              <details>
                <summary className="cursor-pointer text-sm text-[var(--accent)]">
                  Ver las filas listas{batch.rows.length > SHOWN_ROWS ? ` (las primeras ${SHOWN_ROWS})` : ""}
                </summary>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[640px] text-sm">
                    <thead className="text-left text-xs text-[var(--ink-dim)]">
                      <tr>
                        <th className="py-1 font-normal">Fila</th>
                        {external && <th className="py-1 font-normal">Código</th>}
                        {withWristband > 0 && <th className="py-1 font-normal">Manilla</th>}
                        <th className="py-1 font-normal">Nombre</th>
                        <th className="py-1 font-normal">Carnet</th>
                        <th className="py-1 font-normal">Correo</th>
                        <th className="py-1 font-normal">Tipo</th>
                        <th className="py-1 font-normal">Butaca o mesa</th>
                        {!control && <th className="py-1 text-right font-normal">Monto</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {batch.rows.slice(0, SHOWN_ROWS).map((r) => (
                        <tr key={r.line}>
                          <td className="py-1.5 font-mono text-xs text-[var(--ink-dim)]">{r.line}</td>
                          {external && <td className="py-1.5 font-mono text-xs">{r.externalCode ?? "— (iPass le da uno)"}</td>}
                          {withWristband > 0 && <td className="py-1.5 font-mono text-xs">{r.wristbandCode ?? "—"}</td>}
                          <td className="py-1.5">{r.name}</td>
                          <td className="py-1.5">{r.document ?? "—"}</td>
                          <td className="py-1.5">{r.email ?? "—"}</td>
                          <td className="py-1.5">{r.typeName}</td>
                          <td className="py-1.5">{r.place ?? "—"}</td>
                          {!control && <td className="py-1.5 text-right font-mono">{formatMoney(r.amount, currency)}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>
          )}

          {editable && (
            <section className="card flex flex-wrap items-start justify-between gap-4 p-6">
              {onlyCapacity ? (
                <ActionForm action={confirmImportAction} className="flex flex-col gap-3">
                  <input type="hidden" name="batchId" value={batch.id} />
                  <p className="text-sm text-[var(--warn)]">
                    {batch.errors.length} fila(s) no caben en el cupo. Corrige el Excel y vuelve a subirlo, o importa todo pasando el cupo.
                  </p>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" name="overCapacity" required className="mt-1" />
                    <span>Entiendo que se venderán más entradas que el cupo de esos tipos y quiero importarlas igual.</span>
                  </label>
                  <button type="submit" className="btn btn-primary w-fit">
                    Importar {batch.ticketCount + overflowTickets} entrada(s) pasando el cupo
                  </button>
                  <Link href={`/eventos/${event.id}/importar`} className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
                    Mejor subir el archivo corregido
                  </Link>
                </ActionForm>
              ) : batch.errors.length > 0 ? (
                // Con errores no se emite nada (ni las filas buenas): se corrige el Excel y se sube de nuevo.
                <div className="flex flex-col gap-3">
                  <p className="text-sm text-[var(--danger)]">
                    Hay {batch.errors.length} fila(s) con error. {control ? "No se carga ningún acceso" : "No se emite ninguna entrada"} hasta que
                    el archivo esté sin errores: corrígelas en el Excel y vuelve a subirlo.
                  </p>
                  <Link href={`/eventos/${event.id}/importar`} className="btn btn-primary w-fit">
                    Subir el archivo corregido
                  </Link>
                </div>
              ) : (
                <ActionForm action={confirmImportAction} className="flex flex-col gap-3">
                  <input type="hidden" name="batchId" value={batch.id} />
                  <button type="submit" disabled={batch.validRows === 0} className="btn btn-primary w-fit disabled:cursor-not-allowed disabled:opacity-50">
                    {control ? `Confirmar y cargar ${batch.ticketCount} acceso(s)` : `Confirmar e importar ${batch.ticketCount} entrada(s)`}
                  </button>
                  <p className="text-xs text-[var(--ink-dim)]">
                    {control
                      ? "Se cargan todos juntos o ninguno. El cupo de cada tipo de acceso queda igual a lo cargado. Para que los porteros los lean, descargan la función en la app."
                      : `Se emiten todas juntas o ninguna. Ocupan cupo y suman ${formatMoney(declared, currency)} al reporte (lo declarado como cobrado).`}
                  </p>
                </ActionForm>
              )}
              <ActionForm action={discardImportAction}>
                <input type="hidden" name="batchId" value={batch.id} />
                <button type="submit" className="btn">
                  Descartar
                </button>
              </ActionForm>
            </section>
          )}
        </>
      )}

      {(batch.status === "CONFIRMED" || batch.status === "UNDONE") && (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label={control ? "Sin usar" : "Válidas"} value={summary.tickets.valid} tone="ok" />
            <Stat label="Ya entraron" value={summary.tickets.used} />
            <Stat label={control ? "Anulados" : "Anuladas"} value={summary.tickets.cancelled} tone={summary.tickets.cancelled ? "bad" : undefined} />
            {!control && <Stat label="Cobrado (declarado)" value={formatMoney(summary.revenue, currency)} />}
          </dl>

          {batch.status === "CONFIRMED" && editable && (
            <section className="card grid gap-6 p-6 md:grid-cols-2">
              {control ? (
                <div className="space-y-3">
                  <h2 className="eyebrow">Qué sigue</h2>
                  <p className="text-sm text-[var(--ink-muted)]">
                    En un evento de control no se entrega nada: cada persona entra con el código que ya tiene. Revisa que cada función tenga
                    sus porteros asignados y que el evento esté activo; el día del evento sigue los ingresos en el reporte.
                  </p>
                  <Link href={`/eventos/${event.id}/accesos`} className="btn btn-dark w-fit">
                    Reporte de accesos
                  </Link>
                </div>
              ) : (
              <div className="space-y-3">
                <h2 className="eyebrow">Entregar las entradas</h2>
                <form action="/imprimir" method="get" target="_blank" className="flex flex-wrap items-end gap-3">
                  <input type="hidden" name="importacion" value={batch.id} />
                  <label className="label">
                    Formato
                    <select name="formato" defaultValue="carta3" className="field">
                      {PAPER_FORMATS.map((f) => (
                        <option key={f} value={f}>
                          {PAPER_LABEL[f]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="label">
                    Orden
                    <select name="orden" defaultValue="nombre" className="field">
                      <option value="nombre">Por nombre</option>
                      <option value="serie">Como en el archivo</option>
                    </select>
                  </label>
                  <label className="label">
                    Diseño de fondo
                    <ArtSelect name="diseno" arts={arts} />
                  </label>
                  <button type="submit" className="btn">
                    PDF de todas
                  </button>
                </form>
                <ActionForm action={emailImportAction} className="space-y-2">
                  <input type="hidden" name="batchId" value={batch.id} />
                  <button type="submit" disabled={summary.email.pending === 0} className="btn btn-dark disabled:cursor-not-allowed disabled:opacity-50">
                    {summary.email.pending > 0 ? `Enviar por correo (${summary.email.pending} pendiente(s))` : "Correos enviados"}
                  </button>
                  <p className="text-xs text-[var(--ink-dim)]">
                    {summary.email.sent} enviado(s) · {summary.email.without} sin correo (a esas, imprímelas). Se envían de a 50 por clic.
                  </p>
                </ActionForm>
              </div>
              )}
              <ActionForm action={undoImportAction} className="space-y-3">
                <h2 className="eyebrow text-[var(--danger)]">Deshacer la importación</h2>
                <input type="hidden" name="batchId" value={batch.id} />
                <p className="text-sm text-[var(--ink-muted)]">
                  {control
                    ? "Anula los accesos que no se usaron (ya no entran) y el cupo baja a lo que queda cargado. Los que ya entraron quedan como usados."
                    : "Anula las entradas que no se usaron y libera su cupo. Las que ya entraron quedan como usadas."}
                </p>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="confirm" />
                  Entiendo que se anulan {summary.tickets.valid} {noun.one}(s)
                </label>
                <button type="submit" className="btn border-[var(--danger)] text-[var(--danger)]">
                  Deshacer
                </button>
              </ActionForm>
            </section>
          )}

          <section className="card p-6">
            <h2 className="eyebrow mb-3">
              {control ? "Accesos cargados" : "Entradas importadas"}
              {orders.length === SHOWN_ROWS ? ` (${control ? "los primeros" : "las primeras"} ${SHOWN_ROWS})` : ""}
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-left text-xs text-[var(--ink-dim)]">
                  <tr>
                    <th className="py-1 font-normal">Nombre</th>
                    {external && <th className="py-1 font-normal">{control ? "Código de acceso" : "Código del proveedor"}</th>}
                    {event.wristbandAccess && <th className="py-1 font-normal">Manilla</th>}
                    <th className="py-1 font-normal">Carnet</th>
                    <th className="py-1 font-normal">Tipo</th>
                    <th className="py-1 font-normal">Butaca o mesa</th>
                    <th className="py-1 font-normal">Estado</th>
                    <th className="py-1 font-normal">Correo</th>
                    <th className="py-1 font-normal">Orden</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {orders.map((o) => {
                    const ticket = o.tickets[0];
                    const state = ticket ? ticketStatusLabel(o.tickets.some((t) => t.status === "USED") ? "USED" : ticket.status, control) : null;
                    const table = ticket?.credit?.tableNumber;
                    return (
                      <tr key={o.code}>
                        <td className="py-1.5">{o.buyerName}</td>
                        {external && <td className="py-1.5 font-mono text-xs">{ticket?.externalCode ?? "—"}</td>}
                        {event.wristbandAccess && <td className="py-1.5 font-mono text-xs">{ticket?.wristbands[0]?.code ?? "—"}</td>}
                        <td className="py-1.5">{o.buyerDocument ?? "—"}</td>
                        <td className="py-1.5">
                          {o.items[0]?.name}
                          {o.tickets.length > 1 && <span className="text-xs text-[var(--ink-dim)]"> · {o.tickets.length} personas</span>}
                        </td>
                        <td className="py-1.5">{o.items[0]?.seat?.label ?? (table ? `Mesa ${table}` : "—")}</td>
                        <td className="py-1.5">{state && <span className={`badge ${state.className}`}>{state.text}</span>}</td>
                        <td className="py-1.5 text-xs">{control ? o.buyerEmail || "—" : ticket?.externalCode ? "Ya tiene la suya" : o.buyerEmail ? (o.ticketsEmailedAt ? "Enviado" : "Pendiente") : "Sin correo"}</td>
                        <td className="py-1.5 font-mono text-xs">{o.code}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {batch.status === "DISCARDED" && (
        <p className="card p-6 text-sm text-[var(--ink-muted)]">Esta importación se descartó sin confirmar: no {control ? "cargó accesos" : "emitió entradas"}.</p>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "ok" | "bad" }) {
  const color = tone === "ok" ? "text-[var(--success)]" : tone === "bad" ? "text-[var(--danger)]" : "";
  return (
    <div className="card p-4">
      <dt className="text-xs text-[var(--ink-dim)]">{label}</dt>
      <dd className={`mt-1 text-2xl font-semibold ${color}`}>{value}</dd>
    </div>
  );
}

function IssueTable({ issues }: { issues: { line: number; message: string }[] }) {
  return (
    <ul className="max-h-80 divide-y divide-[var(--border)] overflow-y-auto rounded-md border border-[var(--border)] text-sm">
      {issues.slice(0, 500).map((issue, i) => (
        <li key={`${issue.line}-${i}`} className="flex gap-3 px-3 py-2">
          <span className="w-14 shrink-0 font-mono text-xs text-[var(--ink-dim)]">Fila {issue.line}</span>
          <span>{issue.message}</span>
        </li>
      ))}
      {issues.length > 500 && <li className="px-3 py-2 text-xs text-[var(--ink-dim)]">…y {issues.length - 500} más.</li>}
    </ul>
  );
}
