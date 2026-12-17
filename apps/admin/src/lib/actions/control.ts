"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isTablesLayout } from "@ticketera/core";
import { prisma } from "@ticketera/db";
import { sendAccessReport } from "@/lib/access-report";
import { logAudit } from "@/lib/audit";
import { formObject, zodErrors, type FormState } from "@/lib/forms";
import { requireEditor, type Staff } from "@/lib/session";

/**
 * Eventos de control (privados, solo iPass): sus tipos de acceso, los correos que reciben el reporte de accesos y el
 * envío del reporte a pedido. Los accesos se cargan con el importador (códigos externos) y los porteros con la asignación
 * de puertas de siempre.
 */

const audit = (staff: Staff, action: string, entity: string, entityId: string, data?: object) =>
  logAudit({ actorType: "staff", actorId: staff.id, action, entity, entityId, data: data ? JSON.parse(JSON.stringify(data)) : undefined });

/** Función de un evento de control de la organización, o null. */
async function controlSession(staff: Staff, sessionId: string) {
  return prisma.eventSession.findFirst({
    where: { id: sessionId, event: { organizationId: staff.organization.id, mode: "CONTROL" } },
    include: { event: { select: { id: true } } },
  });
}

const METHODS = ["QR", "BARCODE", "NFC"] as const;

const accessTypeSchema = z.object({
  sessionId: z.string(),
  sectionId: z.string({ error: "Elige una sección." }),
  name: z.string({ error: "Ingresa un nombre." }).min(2, "Ingresa un nombre (ej. Prensa, Staff, Artista).").max(60),
  reentry: z.enum(["yes", "no"]).optional(),
});

/**
 * Tipo de acceso de un evento de control: sin precio. Su cupo es lo que se importa (empieza en 0 y lo ajusta cada
 * importación); en una sección numerada, las butacas del mapa. El nombre es el que va en la columna «Tipo de acceso»
 * del archivo, así que no se repite en la misma función.
 */
export async function addAccessTypeAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireEditor();
  const parsed = accessTypeSchema.safeParse(formObject(formData));
  if (!parsed.success) return zodErrors(parsed.error);
  const data = parsed.data;
  const session = await controlSession(staff, data.sessionId);
  if (!session) return { error: "Función no encontrada." };
  const section = await prisma.section.findFirst({
    where: { id: data.sectionId, venueId: session.venueId, archivedAt: null },
    include: { _count: { select: { seats: true } } },
  });
  if (!section) return { fieldErrors: { sectionId: "Elige una sección del recinto." } };
  if (isTablesLayout(section.layout)) {
    return { fieldErrors: { sectionId: "En un evento de control elige una sección general o de butacas numeradas (las mesas son para la venta)." } };
  }
  const taken = await prisma.ticketType.findFirst({ where: { sessionId: session.id, name: { equals: data.name, mode: "insensitive" } } });
  if (taken) return { fieldErrors: { name: `Ya hay un tipo «${taken.name}» en esta función: el nombre tiene que ser único (es el que va en el archivo).` } };
  const picked = formData.getAll("methods").filter((m): m is (typeof METHODS)[number] => METHODS.includes(m as (typeof METHODS)[number]));
  const methods = picked.length > 0 ? [...new Set(picked)] : (["QR"] as const);
  const seated = section.seatingMode === "RESERVED";

  const type = await prisma.ticketType.create({
    data: {
      sessionId: session.id,
      sectionId: section.id,
      name: data.name,
      unitAmount: 0,
      currency: staff.organization.currency,
      capacity: seated ? section._count.seats : 0,
      maxPerOrder: 1,
      kind: "ENTRY",
      peoplePerUnit: 1,
      accessMethods: [...methods],
      qrMode: "STATIC",
      maxEntries: data.reentry === "yes" ? 0 : 1,
      sortOrder: await prisma.ticketType.count({ where: { sessionId: session.id } }),
    },
  });
  await audit(staff, "ticket_type.create", "TicketType", type.id, { control: true, methods, reentry: data.reentry === "yes" });
  revalidatePath(`/eventos/${session.event.id}/funciones/${session.id}`);
  revalidatePath(`/eventos/${session.event.id}/asistente/entradas`);
  revalidatePath(`/eventos/${session.event.id}`);
  return { ok: true, message: `Tipo «${data.name}» creado. Ahora importa sus accesos con el archivo.` };
}

const MAX_RECIPIENTS = 10;

/** Separa los correos escritos (comas, punto y coma, espacios o renglones) y los valida. */
function parseEmails(raw: string): { ok: true; emails: string[] } | { ok: false; error: string } {
  const parts = [...new Set(raw.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
  const wrong = parts.find((e) => !z.email().safeParse(e).success);
  if (wrong) return { ok: false, error: `«${wrong}» no es un correo válido.` };
  if (parts.length > MAX_RECIPIENTS) return { ok: false, error: `Hasta ${MAX_RECIPIENTS} correos.` };
  return { ok: true, emails: parts };
}

/** Correos que reciben el reporte de accesos de un evento de control (al terminar cada función). */
export async function saveAccessReportEmailsAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireEditor();
  // El reporte lleva nombres y carnets completos: a quién le llega lo decide solo iPass.
  if (!staff.platform) return { error: "Los correos del reporte los define iPass." };
  const event = await prisma.event.findFirst({ where: { id: String(formData.get("eventId") ?? ""), organizationId: staff.organization.id, mode: "CONTROL" } });
  if (!event) return { error: "Evento no encontrado." };
  const parsed = parseEmails(String(formData.get("emails") ?? ""));
  if (!parsed.ok) return { fieldErrors: { emails: parsed.error } };
  if (parsed.emails.length === 0) return { fieldErrors: { emails: "Escribe al menos un correo: si no, el reporte no le llega a nadie." } };
  await prisma.event.update({ where: { id: event.id }, data: { accessReportEmails: parsed.emails } });
  await audit(staff, "event.access_report_emails", "Event", event.id, { count: parsed.emails.length });
  revalidatePath(`/eventos/${event.id}/accesos`);
  revalidatePath(`/eventos/${event.id}`);
  return { ok: true, message: `Guardado: el reporte le llega a ${parsed.emails.length} correo(s).` };
}

/**
 * «Enviar ahora»: el reporte de una función como está en este momento, a los correos del evento (o a uno solo, si se
 * escribe). No cuenta como el envío automático: ese igual sale al terminar la función, con los números finales.
 */
export async function sendAccessReportNowAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireEditor();
  if (!staff.platform) return { error: "El reporte por correo lo envía iPass." };
  const session = await prisma.eventSession.findFirst({
    where: { id: String(formData.get("sessionId") ?? ""), event: { organizationId: staff.organization.id } },
    select: { id: true, eventId: true, accessReportSentAt: true, startsAt: true },
  });
  if (!session) return { error: "Función no encontrada." };
  const only = String(formData.get("to") ?? "").trim();
  let to: string[] | undefined;
  if (only) {
    const parsed = parseEmails(only);
    if (!parsed.ok) return { fieldErrors: { to: parsed.error } };
    to = parsed.emails;
  }
  // Después de que terminó (ya salió el automático), un reenvío también es el reporte final.
  const result = await sendAccessReport(session.id, { final: session.accessReportSentAt !== null, to });
  if (!result) return { error: "Función no encontrada." };
  if (result.recipients.length === 0) return { error: "No hay correos para el reporte: agrégalos en «Correos que reciben el reporte»." };
  await audit(staff, "session.access_report_sent", "EventSession", session.id, { sent: result.sent.length, failed: result.failed.length });
  if (result.sent.length === 0) return { error: "No se pudo enviar el correo. Revisa la configuración de correo del panel e inténtalo de nuevo." };
  return {
    ok: true,
    message: `Enviado a ${result.sent.join(", ")}.${result.failed.length ? ` No llegó a: ${result.failed.join(", ")}.` : ""}`,
  };
}
