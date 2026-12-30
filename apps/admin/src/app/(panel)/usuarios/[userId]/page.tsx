import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatDateTime, utcToZonedInput } from "@ticketera/core";
import { canMoveAccount, prisma, teamEventWhere } from "@ticketera/db";
import { AccountIdentityCard } from "@/components/account-identity";
import { AccountMoveNotice, AccountOwnerCard } from "@/components/account-owner";
import { ActionForm } from "@/components/action-form";
import { assignDoorAction, revokeDeviceAction, unassignDoorAction, updateDoorRedeemAction } from "@/lib/actions/door";
import { revokeUserSessionsAction } from "@/lib/actions/users";
import { DoorSessionPicker, type DoorPickSession } from "@/components/door-session-picker";
import { SalesAccessCard } from "@/components/sales-access-card";
import { ROLE_LABEL } from "@/lib/labels";
import { accountOrganizationId, canManageRole } from "@/lib/account-scope";
import { requireAccountAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Cuenta" };

const dayAgo = () => new Date(Date.now() - 24 * 60 * 60_000);
/** La sesión del teléfono sigue abierta mientras su token de renovación valga (el de acceso es corto). */
const sessionOpen = (d: { revokedAt: Date | null; expiresAt: Date; refreshExpiresAt: Date | null }) =>
  !d.revokedAt && (d.refreshExpiresAt ?? d.expiresAt) > new Date();

/** Un portero: qué funciones puede controlar con la app y qué teléfonos tienen su sesión abierta. */
export default async function OperatorPage({ params }: { params: Promise<{ userId: string }> }) {
  await connection();
  const staff = await requireAccountAdmin();
  const { userId } = await params;
  // iPass abre la cuenta de cualquier organizador sin "entrar" en él: se trabaja con la organización de la cuenta.
  const organizationId = await accountOrganizationId(staff, userId);
  if (!organizationId) notFound();

  const member = await prisma.membership.findFirst({
    where: { userId, organizationId },
    include: { user: true, organization: { select: { id: true, name: true, isPlatform: true } } },
  });
  if (!member || !canManageRole(staff, member.role)) notFound();
  const isOperator = member.role === "OPERATOR";
  const isAdmin = member.role === "ADMIN" || member.role === "OWNER";
  // Pasar la cuenta a otra organización: solo iPass, el personal de operación o un administrador creado en iPass por error.
  const canMove = staff.platform && userId !== staff.id && canMoveAccount(member.role, member.organization);

  const [assignments, sessions, devices] = await Promise.all([
    prisma.doorAssignment.findMany({
      where: { userId, session: { event: teamEventWhere(organizationId) } },
      orderBy: { session: { startsAt: "asc" } },
      include: { accessPoint: true, session: { include: { event: { select: { title: true } }, venue: { select: { name: true, timezone: true } } } } },
    }),
    prisma.eventSession.findMany({
      where: {
        cancelledAt: null,
        startsAt: { gte: dayAgo() },
        event: { ...teamEventWhere(organizationId), status: { not: "CANCELLED" } },
      },
      orderBy: { startsAt: "asc" },
      // Un boliche repite sus noches cada semana: con un tope chico las noches más lejanas no se podían elegir.
      take: 1000,
      include: {
        event: { select: { title: true, category: true, status: true, client: { select: { name: true } } } },
        venue: { select: { id: true, name: true, timezone: true, accessPoints: { orderBy: { name: "asc" } } } },
      },
    }),
    prisma.deviceToken.findMany({ where: { userId }, orderBy: { lastSeenAt: "desc" }, take: 20 }),
  ]);

  const assignedGate = new Map(assignments.map((a) => [a.sessionId, a.accessPoint?.name ?? null]));
  // Varios recintos tienen una "Puerta principal": cada función lleva solo las puertas de su recinto.
  const options: DoorPickSession[] = sessions.map((s) => ({
    id: s.id,
    title: s.event.title,
    when: formatDateTime(s.startsAt, s.venue.timezone),
    day: utcToZonedInput(s.startsAt, s.venue.timezone).slice(0, 10),
    venueId: s.venue.id,
    venueName: s.venue.name,
    clientName: s.event.client?.name ?? null,
    nightlife: s.event.category === "BOLICHE",
    published: s.event.status === "PUBLISHED",
    gates: s.venue.accessPoints.map((g) => ({ id: g.id, name: g.name, out: g.direction === "OUT" })),
    assignedGate: assignedGate.get(s.id) ?? null,
  }));

  return (
    <div className="space-y-6">
      <div>
        <Link href="/usuarios" className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
          ← Usuarios
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{member.user.name}</h1>
        <p className="text-sm text-[var(--ink-muted)]">
          {member.user.email} · {ROLE_LABEL[member.role]}
          {!member.organization.isPlatform && <> · {member.organization.name}</>}
        </p>
      </div>

      {member.organization.isPlatform && isAdmin && (
        <p role="note" className="rounded-md bg-[var(--warn-soft)] px-4 py-3 text-sm text-[var(--warn)]">
          Es administrador <strong>de iPass</strong>: ve y cambia todo, de todos los organizadores.
        </p>
      )}

      {canMove && <AccountMoveNotice userId={userId} organization={member.organization} />}

      {isOperator && (
        <section className="card p-6">
          <h2 className="eyebrow mb-1">Tarjetas y manillas (NFC o QR)</h2>
          <p className="mb-4 text-sm text-[var(--ink-muted)]">
            Con este permiso el portero puede, desde la app iPass Canje, vincular a una entrada una tarjeta o manilla NFC, o una
            manilla con QR si el evento las usa. Solo en sus funciones asignadas.
          </p>
          <ActionForm key={String(member.canRedeemNfc)} action={updateDoorRedeemAction} className="flex flex-wrap items-center gap-4">
            <input type="hidden" name="userId" value={userId} />
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" name="canRedeemNfc" defaultChecked={member.canRedeemNfc} className="accent-[var(--accent)]" /> Puede vincular tarjetas y manillas a las entradas
            </label>
            <button type="submit" className="btn">
              Guardar
            </button>
          </ActionForm>
        </section>
      )}

      {isOperator ? (
        <section className="card p-6">
          <h2 className="eyebrow mb-1">Funciones asignadas{assignments.length > 0 ? ` (${assignments.length})` : ""}</h2>
          <p className="mb-4 text-sm text-[var(--ink-muted)]">
            Una cuenta por puerta: al iniciar sesión en la app, el portero ve estas funciones y la app descarga
            sola las entradas de su puerta, sin pedirle que la elija.
          </p>

          {assignments.length === 0 ? (
            <p className="mb-4 rounded-md bg-[var(--warn-soft)] px-3 py-2 text-sm text-[var(--warn)]">
              Sin funciones asignadas: al iniciar sesión en la app no verá ningún evento.
            </p>
          ) : (
            <ul className="mb-5 max-h-72 divide-y divide-[var(--border)] overflow-y-auto rounded-lg border border-[var(--border)]">
              {assignments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span>
                    <span className="block font-medium">{a.session.event.title}</span>
                    <span className="text-sm text-[var(--ink-muted)]">
                      {formatDateTime(a.session.startsAt, a.session.venue.timezone)} · {a.session.venue.name} ·{" "}
                      {a.accessPoint ? a.accessPoint.name : "sin puerta (asígnala)"}
                    </span>
                  </span>
                  <ActionForm action={unassignDoorAction} confirm="¿Quitar esta función del portero?">
                    <input type="hidden" name="assignmentId" value={a.id} />
                    <button type="submit" className="text-xs text-[var(--danger)] hover:underline">
                      Quitar
                    </button>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}

          {sessions.length === 0 ? (
            <p className="text-sm text-[var(--ink-muted)]">
              No hay funciones próximas para asignar en <strong>{member.organization.isPlatform ? "iPass" : member.organization.name}</strong>, que es a quien
              pertenece esta cuenta. Hace falta{" "}
              {member.organization.isPlatform ? "un evento de iPass" : "un evento suyo, o uno de iPass que lo tenga como cliente,"} con una función con fecha futura.
            </p>
          ) : (
            <ActionForm action={assignDoorAction} successMessage="Asignado." className="space-y-3">
              <input type="hidden" name="userId" value={userId} />
              <DoorSessionPicker sessions={options} />
            </ActionForm>
          )}
        </section>
      ) : member.role === "CASHIER" || member.role === "BAR" ? (
        <SalesAccessCard userId={userId} organizationId={organizationId} organizationName={member.organization.isPlatform ? "iPass" : member.organization.name} bar={member.role === "BAR"} />
      ) : (
        <p className="card p-5 text-sm text-[var(--ink-muted)]">
          {isAdmin && !member.organization.isPlatform
            ? `Ve todos los eventos de ${member.organization.name}, también los que iPass le maneja (esos, sin cambiar nada). No necesita asignaciones.`
            : "Esta cuenta no necesita asignaciones: las usan los porteros, cajeros, barra y promotores."}
        </p>
      )}

      <AccountIdentityCard staff={staff} account={{ id: userId, name: member.user.name, email: member.user.email, role: member.role, platform: member.organization.isPlatform }} />

      {canMove && <AccountOwnerCard userId={userId} role={member.role} organization={member.organization} />}

      <section className="card p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="eyebrow">Teléfonos con sesión</h2>
          <ActionForm action={revokeUserSessionsAction} confirm="¿Cerrar TODAS las sesiones de esta cuenta (navegadores y teléfonos)? Tendrá que volver a iniciar sesión.">
            <input type="hidden" name="userId" value={userId} />
            <button type="submit" className="text-xs text-[var(--danger)] hover:underline">
              Cerrar todas las sesiones de la cuenta
            </button>
          </ActionForm>
        </div>
        {devices.length === 0 ? (
          <p className="text-sm text-[var(--ink-muted)]">Todavía no inició sesión en ningún teléfono.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="eyebrow border-b border-[var(--border)]">
                <tr>
                  <th className="py-2 pr-4 font-normal">Teléfono</th>
                  <th className="py-2 pr-4 font-normal">Desde</th>
                  <th className="py-2 pr-4 font-normal">Última actividad</th>
                  <th className="py-2 pr-4 font-normal">Estado</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {devices.map((d) => {
                  const active = sessionOpen(d);
                  return (
                    <tr key={d.id}>
                      <td className="py-2.5 pr-4 font-medium">{d.deviceName}</td>
                      <td className="py-2.5 pr-4 text-xs text-[var(--ink-muted)]">
                        {[d.ip, d.appVersion && `app ${d.appVersion}`, d.platform].filter(Boolean).join(" · ") || "—"}
                      </td>
                      <td className="py-2.5 pr-4 text-[var(--ink-muted)]">
                        {formatDateTime(d.lastSeenAt, "America/La_Paz")}
                      </td>
                      <td className="py-2.5 pr-4">
                        <span
                          className={`badge ${active ? "bg-[var(--success-soft)] text-[var(--success)]" : "bg-[var(--surface-2)] text-[var(--ink-dim)]"}`}
                        >
                          {active ? "Activo" : "Cerrado"}
                        </span>
                      </td>
                      <td className="py-2.5 text-right">
                        {active && (
                          <ActionForm action={revokeDeviceAction} confirm="¿Cerrar la sesión de este teléfono?">
                            <input type="hidden" name="deviceTokenId" value={d.id} />
                            <button type="submit" className="text-xs text-[var(--danger)] hover:underline">
                              Cerrar sesión
                            </button>
                          </ActionForm>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
