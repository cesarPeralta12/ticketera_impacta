import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatDateTime } from "@ticketera/core";
import { canRedeemSession, prisma } from "@ticketera/db";
import { ROLES, requireStaff } from "@/lib/session";
import { RedeemTerminal } from "./redeem-terminal";

export const metadata: Metadata = { title: "Vincular tarjetas y manillas" };

type Props = { params: Promise<{ sessionId: string }> };

export default async function RedeemPage({ params }: Props) {
  await connection();
  const staff = await requireStaff(ROLES.pos);
  const session = await prisma.eventSession.findFirst({
    where: { id: (await params).sessionId, cancelledAt: null, event: { organizationId: staff.organization.id } },
    include: { event: { select: { title: true, mode: true, status: true, wristbandAccess: true } }, venue: { select: { name: true, timezone: true } } },
  });
  if (!session) notFound();
  const allowed = !staff.readOnly && (await canRedeemSession({ id: staff.id, role: staff.role, organizationId: staff.organization.id, panel: true }, session.id));
  const wristbands = session.event.wristbandAccess;
  const inactive = session.event.mode === "CONTROL" && session.event.status !== "PUBLISHED";

  return (
    <div className="space-y-6">
      <div>
        {/* Carga completa: el permiso de cámara es solo de esta pantalla (ver next.config.ts). */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/boleteria" className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
          ← Boletería
        </a>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{wristbands ? "Vincular manillas" : "Canjea tu entrada por un NFC"}</h1>
        <p className="text-sm text-[var(--ink-muted)]">
          {session.event.title} · {formatDateTime(session.startsAt, session.venue.timezone)} · {session.venue.name}
        </p>
        {wristbands && (
          <p className="mt-2 max-w-2xl text-sm text-[var(--ink-muted)]">
            Primero el QR de la entrada y después el QR de la manilla. Desde ese momento la entrada abre la puerta principal y la manilla,
            las zonas internas de su tipo.
          </p>
        )}
      </div>

      {allowed ? (
        <RedeemTerminal sessionId={session.id} />
      ) : (
        <p className="card p-5 text-sm text-[var(--ink-muted)]">
          {inactive
            ? "El evento de control todavía no está activo: actívalo para empezar a vincular."
            : "Tu cuenta no puede canjear en esta función. Un administrador puede habilitarlo en Usuarios → tu cuenta → «Tarjetas y manillas (NFC o QR)»."}
        </p>
      )}
    </div>
  );
}
