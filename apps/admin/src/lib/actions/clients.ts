"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { zonedDateTimeToUtc } from "@ticketera/core";
import { DomainError, defaultClientAccessUntil, organizerNamed, prisma, setClientTeam } from "@ticketera/db";
import { formObject, zodErrors, type FormState } from "@/lib/forms";
import { requirePlatform } from "@/lib/session";
import { logAudit } from "@/lib/audit";

const clientSchema = z.object({
  name: z.string({ error: "Ingresa el nombre del cliente." }).min(2).max(120),
  taxId: z.string().max(30).optional(),
  contactEmail: z.string().toLowerCase().pipe(z.email("Email inválido.")).optional(),
});

export async function createClientAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requirePlatform();
  const parsed = clientSchema.safeParse(formObject(formData));
  if (!parsed.success) return zodErrors(parsed.error);
  const exists = await prisma.client.findFirst({
    where: { organizationId: staff.organization.id, name: parsed.data.name },
  });
  if (exists) return { fieldErrors: { name: "Ya existe un cliente con ese nombre." } };
  // Si hay un organizador con ese nombre, es la misma empresa: su equipo trabaja los eventos de este cliente.
  const team = staff.organization.isPlatform ? await organizerNamed(prisma, parsed.data.name) : null;
  const client = await prisma.client.create({ data: { organizationId: staff.organization.id, ...parsed.data, teamOrganizationId: team?.id ?? null } });
  await logAudit({ actorType: "staff", actorId: staff.id, action: "client.create", entity: "Client", entityId: client.id });
  revalidatePath("/clientes");
  return { ok: true, message: team ? `Cliente creado y unido al organizador ${team.name}: su equipo podrá trabajar sus eventos.` : "Cliente creado." };
}

/** Qué organizador es esta misma empresa: sus cuentas ven y trabajan los eventos que iPass le opera. Vacío: ninguno. */
export async function setClientTeamAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requirePlatform();
  const clientId = String(formData.get("clientId") ?? "");
  const organizationId = String(formData.get("teamOrganizationId") ?? "") || null;
  try {
    const client = await setClientTeam({ clientId, organizationId });
    await logAudit({ actorType: "staff", actorId: staff.id, action: "client.team", entity: "Client", entityId: client.id, data: { teamOrganizationId: organizationId } });
    revalidatePath("/clientes");
    revalidatePath("/eventos", "layout");
    return { ok: true, message: client.teamOrganization ? `Listo: el equipo de ${client.teamOrganization.name} trabaja sus eventos.` : "Listo: ya no tiene un equipo propio." };
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
}

/**
 * Habilita o cierra el espacio temporal del cliente para un evento. Si no se indica hasta
 * cuándo, queda abierto hasta 24 h después de la última función.
 */
export async function updateClientAccessAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requirePlatform();
  const event = await prisma.event.findFirst({
    where: { id: String(formData.get("eventId")), organizationId: staff.organization.id },
    include: { sessions: { take: 1, include: { venue: { select: { timezone: true } } } } },
  });
  if (!event) return { error: "Evento no encontrado." };
  if (!event.clientId) return { error: "Primero asigna un cliente al evento (en Datos del evento)." };

  const enabled = formData.get("enabled") === "on";
  const untilRaw = String(formData.get("until") ?? "").trim();
  let until: Date | null = null;
  if (enabled) {
    if (untilRaw) {
      try {
        until = zonedDateTimeToUtc(untilRaw, event.sessions[0]?.venue.timezone ?? "America/La_Paz");
      } catch {
        return { fieldErrors: { until: "Fecha inválida." } };
      }
      if (until <= new Date()) return { fieldErrors: { until: "Esa fecha ya pasó y el cliente seguiría sin ver el evento: elige una que todavía no llegó." } };
    } else {
      until = await defaultClientAccessUntil(event.id);
    }
  }

  await prisma.event.update({
    where: { id: event.id },
    data: { clientAccessEnabled: enabled, clientAccessUntil: until },
  });
  await logAudit({
      actorType: "staff",
      actorId: staff.id,
      action: enabled ? "client_access.enable" : "client_access.disable",
      entity: "Event",
      entityId: event.id,
      data: { until: until?.toISOString() ?? null },
    });
  revalidatePath(`/eventos/${event.id}`);
  return { ok: true };
}
