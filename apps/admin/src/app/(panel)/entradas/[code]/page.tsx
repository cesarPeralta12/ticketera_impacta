import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatCode, formatDateTime, formatMoney, tableLabel } from "@ticketera/core";
import { getTicketAccessHistory, prisma, soldTicketHistory } from "@ticketera/db";
import { ActionForm } from "@/components/action-form";
import { correctPresenceAction } from "@/lib/actions/presence";
import { unlinkWristbandAction } from "@/lib/actions/redeem";
import { CHANNEL_LABEL, CREDENTIAL_LABEL, DIRECTION_LABEL, MOVEMENT_LABEL, SCAN_LABEL, TICKET_STATUS } from "@/lib/labels";
import { ROLES, eventScope, isGlobalView, requireStaff } from "@/lib/session";

export const metadata: Metadata = { title: "Entrada" };

type Props = { params: Promise<{ code: string }>; searchParams: Promise<{ volver?: string }> };

/** A dónde vuelve la flecha: la pantalla de la que se llegó (solo rutas internas conocidas), o el ingreso en vivo. */
function backTarget(volver: string | undefined, fallback: { href: string; label: string }) {
  if (!volver || !volver.startsWith("/") || volver.startsWith("//") || volver.includes("\\")) return fallback;
  const known: [RegExp, string][] = [
    [/^\/eventos\/[^/?]+\/vendidas(\?|$)/, "Entradas vendidas"],
    [/^\/eventos\/[^/?]+\/funciones\/[^/?]+\/en-vivo(\?|$)/, "Ingreso en vivo"],
    [/^\/ordenes\/[^/?]+(\?|$)/, "Venta"],
    [/^\/buscar(\?|$)/, "Búsqueda"],
    [/^\/eventos\/[^/?]+\/accesos(\?|$)/, "Reporte de accesos"],
  ];
  const match = known.find(([re]) => re.test(volver));
  return match ? { href: volver, label: match[1] } : fallback;
}

/** Una entrada: de quién es, si está adentro y en qué zona, cada lectura en puerta y la corrección manual. */
export default async function TicketPage({ params, searchParams }: Props) {
  await connection();
  const staff = await requireStaff(ROLES.manage);
  const code = (await params).code.replace(/-/g, "").toUpperCase();
  const { volver } = await searchParams;
  const ticket = await prisma.ticket.findFirst({
    where: { code, session: { event: eventScope(staff) } },
    include: {
      ticketType: { select: { name: true, maxEntries: true, zones: { select: { name: true } } } },
      zone: { select: { name: true, color: true } },
      wristbands: {
        orderBy: { linkedAt: "desc" },
        select: { id: true, code: true, activeKey: true, source: true, linkedAt: true, revokedAt: true, revokeReason: true, linkedBy: { select: { name: true } }, revokedBy: { select: { name: true } } },
      },
      seat: { select: { label: true } },
      credit: { select: { tableNumber: true, seat: { select: { label: true } } } },
      order: { select: { code: true, channel: true, buyerName: true, buyerDocument: true, importBatch: { select: { sourceName: true } } } },
      session: {
        select: {
          id: true,
          eventId: true,
          startsAt: true,
          event: { select: { title: true, wristbandAccess: true, organizationId: true } },
          venue: { select: { name: true, timezone: true, zones: { orderBy: [{ level: "asc" }, { name: "asc" }], select: { id: true, name: true } } } },
        },
      },
    },
  });
  if (!ticket) notFound();
  const [history, sold] = await Promise.all([getTicketAccessHistory(ticket.id), soldTicketHistory(ticket.id)]);
  const showNames = isGlobalView(staff);
  const who = (name: string) => (showNames ? name : name.split(/\s+/).filter(Boolean).map((p) => `${p[0]!.toUpperCase()}.`).join(" "));
  const currency = staff.organization.currency;
  const tz = ticket.session.venue.timezone;
  const status = TICKET_STATUS[ticket.status];
  const place = tableLabel(ticket.ticketType.name, ticket.credit?.tableNumber, ticket.credit?.seat?.label) ?? ticket.seat?.label;
  const max = ticket.ticketType.maxEntries;
  // Un evento que le opera iPass solo lo mira.
  const canEdit = !staff.readOnly && (isGlobalView(staff) || ticket.session.event.organizationId === staff.organization.id);
  const editable = canEdit && ticket.status !== "CANCELLED";
  // Manilla con QR: la vigente y las que tuvo antes.
  const separate = ticket.session.event.wristbandAccess;
  const wristband = ticket.wristbands.find((w) => w.activeKey !== null);
  const back = backTarget(volver, { href: `/eventos/${ticket.session.eventId}/funciones/${ticket.session.id}/en-vivo`, label: "Ingreso en vivo" });

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <Link href={back.href} className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
          ← {back.label} · {ticket.session.event.title}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="font-mono text-2xl font-medium">{formatCode(ticket.code)}</h1>
          <span className={`badge ${status.className}`}>{status.text}</span>
        </div>
        <p className="text-sm text-[var(--ink-muted)]">
          {ticket.holderName ?? ticket.order.buyerName}
          {ticket.order.buyerDocument && ` · CI ${ticket.order.buyerDocument}`} · {ticket.ticketType.name}
          {place && ` · ${place}`} · {CHANNEL_LABEL[ticket.order.channel]} (orden {formatCode(ticket.order.code)}) ·{" "}
          {formatDateTime(ticket.session.startsAt, tz)}
        </p>
        {ticket.externalCode && (
          <p className="mt-1 text-sm">
            Código del proveedor: <span className="font-mono font-medium">{ticket.externalCode}</span>
            {ticket.order.importBatch?.sourceName && <span className="text-[var(--ink-muted)]"> · origen: {ticket.order.importBatch.sourceName}</span>}
            <span className="text-[var(--ink-dim)]"> · en la puerta se lee con este código</span>
          </p>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="card p-4">
          <dt className="text-xs text-[var(--ink-dim)]">Ahora</dt>
          <dd className="mt-1 text-lg font-semibold">
            {ticket.status === "CANCELLED" ? "Anulada" : ticket.inside ? "Adentro" : ticket.status === "USED" ? "Salió" : "No ingresó"}
          </dd>
        </div>
        <div className="card p-4">
          <dt className="text-xs text-[var(--ink-dim)]">Zona</dt>
          <dd className="mt-1 flex items-center gap-2 text-lg font-semibold">
            {ticket.zone && <span className="h-3 w-3 rounded-full" style={{ background: ticket.zone.color }} />}
            {ticket.inside ? (ticket.zone?.name ?? "General") : "—"}
          </dd>
        </div>
        <div className="card p-4">
          <dt className="text-xs text-[var(--ink-dim)]">Ingresos</dt>
          <dd className="mt-1 text-lg font-semibold">
            {ticket.entries} {max === 0 ? "(sin límite)" : `de ${max}`}
          </dd>
        </div>
        <div className="card p-4">
          <dt className="text-xs text-[var(--ink-dim)]">Abre</dt>
          <dd className="mt-1 text-sm font-medium">{ticket.ticketType.zones.length ? ticket.ticketType.zones.map((z) => z.name).join(", ") : "Las de siempre"}</dd>
        </div>
      </dl>

      {sold && (
        <section className="card space-y-3 p-6">
          <h2 className="eyebrow">Historia de la entrada</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            {sold.stage.text}
            {sold.stage.estimated && <span className="text-[var(--ink-dim)]"> (estimado)</span>} ·{" "}
            <span className="font-mono">{formatMoney(sold.price, currency)}</span>
            {sold.extra > 0 && <span> + {formatMoney(sold.extra, currency)} de consumo</span>} · titular ahora:{" "}
            <span className="font-medium text-[var(--ink)]">{who(sold.holderName)}</span>
            {sold.changedHands && <span className="text-[var(--warn)]"> (cambió de manos)</span>}
          </p>
          <ol className="space-y-2 border-l border-[var(--border)] pl-4 text-sm">
            {sold.steps.map((step, i) => (
              <li key={i}>
                <p className="font-mono text-xs text-[var(--ink-dim)]">{formatDateTime(step.at, tz)}</p>
                {step.kind === "purchase" ? (
                  <p>
                    Comprada por <span className="font-medium">{who(step.fromName)}</span> · {CHANNEL_LABEL[sold.channel]} (orden {formatCode(sold.orderCode)})
                  </p>
                ) : (
                  <p>
                    Transferida de <span className="font-medium">{who(step.fromName)}</span> a <span className="font-medium">{who(step.toName ?? "—")}</span>
                    {step.oldCode && step.newCode && <span className="text-xs text-[var(--ink-dim)]"> · su código cambió</span>}
                  </p>
                )}
              </li>
            ))}
          </ol>
          {!showNames && <p className="text-xs text-[var(--ink-dim)]">Los nombres completos solo los ve el superadmin de iPass.</p>}
        </section>
      )}

      {(separate || ticket.wristbands.length > 0) && (
        <section className="card space-y-3 p-6">
          <h2 className="eyebrow">Manilla con QR</h2>
          {wristband ? (
            <p className="text-sm">
              <span className="font-mono text-base font-medium">{wristband.code}</span>
              <span className="text-[var(--ink-muted)]">
                {" "}
                · vinculada el {formatDateTime(wristband.linkedAt, tz)}
                {wristband.source === "IMPORT" ? " al importar" : ""}
                {wristband.linkedBy && ` por ${wristband.linkedBy.name}`}
              </span>
              <span className="mt-1 block text-[var(--ink-muted)]">La entrada abre la puerta principal y esta manilla, las zonas internas.</span>
            </p>
          ) : (
            <p className="text-sm text-[var(--ink-muted)]">
              Todavía no tiene una manilla vinculada: solo pasa por la puerta principal.
              {editable && (
                <>
                  {" "}
                  {/* Carga completa: la pantalla de canje es la única con permiso de cámara. */}
                  <a href={`/boleteria/canje/${ticket.session.id}`} className="text-[var(--accent)] hover:underline">
                    Vincular manillas →
                  </a>
                </>
              )}
            </p>
          )}
          {ticket.wristbands.some((w) => w.activeKey === null) && (
            <ul className="space-y-1 border-l border-[var(--border)] pl-4 text-xs text-[var(--ink-muted)]">
              {ticket.wristbands
                .filter((w) => w.activeKey === null)
                .map((w) => (
                  <li key={w.id}>
                    <span className="font-mono">{w.code}</span> · dada de baja{w.revokedAt ? ` el ${formatDateTime(w.revokedAt, tz)}` : ""}
                    {w.revokedBy && ` por ${w.revokedBy.name}`}
                    {w.revokeReason && ` · ${w.revokeReason}`}
                  </li>
                ))}
            </ul>
          )}
          {wristband && canEdit && (
            <ActionForm action={unlinkWristbandAction} confirm="¿Dar de baja esta manilla? Deja de abrir las zonas internas." className="flex flex-wrap items-end gap-3 border-t border-[var(--border)] pt-3">
              <input type="hidden" name="ticketId" value={ticket.id} />
              <label className="label min-w-[16rem] flex-1">
                Motivo de la baja
                <input name="reason" required minLength={3} maxLength={200} placeholder="ej. se perdió, se vinculó por error" className="field" />
              </label>
              <button type="submit" className="btn">
                Dar de baja la manilla
              </button>
            </ActionForm>
          )}
        </section>
      )}

      <section className="card p-6">
        <h2 className="eyebrow mb-3">Historial en puerta</h2>
        {history.length === 0 ? (
          <p className="text-sm text-[var(--ink-muted)]">Todavía no se leyó en ninguna puerta.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-sm">
              <thead className="text-left text-xs text-[var(--ink-dim)]">
                <tr>
                  <th className="py-1 font-normal">Hora</th>
                  <th className="py-1 font-normal">Qué pasó</th>
                  {separate && <th className="py-1 font-normal">Con qué</th>}
                  <th className="py-1 font-normal">Puerta</th>
                  <th className="py-1 font-normal">Zona</th>
                  <th className="py-1 font-normal">Quién</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="py-1.5 font-mono text-xs">{formatDateTime(h.scannedAt, tz)}</td>
                    <td className="py-1.5">
                      {h.result === "ACCEPTED" ? (
                        <span className="font-medium text-[var(--accent)]">{MOVEMENT_LABEL[h.movement ?? "ENTRY"]}</span>
                      ) : (
                        <span className="text-[var(--danger)]">Rechazada: {SCAN_LABEL[h.result]}</span>
                      )}
                      {h.offline && <span className="badge ml-2 bg-[var(--warn-soft)] text-[var(--warn)]">sin conexión</span>}
                      {h.movement === "MANUAL" && <span className="block text-xs text-[var(--ink-dim)]">{h.rawCode}</span>}
                    </td>
                    {separate && (
                      <td className="py-1.5">
                        {h.credential ? CREDENTIAL_LABEL[h.credential] : "—"}
                        {h.wristband && <span className="block font-mono text-xs text-[var(--ink-dim)]">{h.wristband.code}</span>}
                      </td>
                    )}
                    <td className="py-1.5">
                      {h.accessPoint ? gateWithDirection(h.accessPoint.name, DIRECTION_LABEL[h.accessPoint.direction].toLowerCase()) : "—"}
                    </td>
                    <td className="py-1.5">{h.zone?.name ?? "—"}</td>
                    <td className="py-1.5">{h.operator?.name ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editable && (
        <section className="card space-y-3 p-6">
          <div>
            <h2 className="eyebrow">Corregir presencia</h2>
            <p className="text-sm text-[var(--ink-muted)]">
              Para cuando la puerta se equivocó (salió sin leer la salida, se leyó por error, se cortó la luz). Queda en el
              historial y en Seguridad con tu nombre y el motivo.
            </p>
          </div>
          <ActionForm action={correctPresenceAction} resetOnSuccess className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="ticketId" value={ticket.id} />
            <label className="label">
              Corrección
              <select name="action" defaultValue={ticket.inside ? "OUT" : "IN"} className="field">
                <option value="OUT">Está afuera (salió)</option>
                <option value="IN">Está adentro</option>
                {ticket.status === "USED" && <option value="RESET">No ingresó (se leyó por error)</option>}
              </select>
            </label>
            {ticket.session.venue.zones.length > 0 && (
              <label className="label">
                Zona (si está adentro)
                <select name="zoneId" defaultValue="" className="field">
                  <option value="">Sin zona (ingreso general)</option>
                  {ticket.session.venue.zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="label min-w-[16rem] flex-1">
              Motivo
              <input name="reason" required minLength={3} maxLength={160} placeholder="ej. salió por la emergencia sin leer" className="field" />
            </label>
            <button type="submit" className="btn btn-dark">
              Guardar corrección
            </button>
          </ActionForm>
        </section>
      )}
    </div>
  );
}

/** "Puerta principal (entrada)"; sin repetir cuando el nombre ya lo dice ("Salida", no "Salida (salida)"). */
function gateWithDirection(name: string, direction: string) {
  return name.toLowerCase().includes(direction) ? name : `${name} (${direction})`;
}
