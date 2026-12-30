"use server";

import { revalidatePath } from "next/cache";
import { UPLOAD_MAX_BYTES, jpegSize } from "@ticketera/core";
import { DomainError, prisma, removeTicketBackground, setTicketBackground } from "@ticketera/db";
import { logAudit } from "@/lib/audit";
import { requireEditor, type Staff } from "@/lib/session";

type Result = { ok: true } | { error: string };

/** El evento, si es de la organización (el de control no tiene entrada digital). */
async function ownEvent(staff: Staff, formData: FormData) {
  return prisma.event.findFirst({
    where: { id: String(formData.get("eventId") ?? ""), organizationId: staff.organization.id, mode: { not: "CONTROL" } },
    select: { id: true },
  });
}

const sectionOf = (formData: FormData) => String(formData.get("sectionId") ?? "") || null;

/** Pone el fondo de la entrada digital de una sección o, sin sección, el de todas las entradas del evento. */
export async function saveTicketBackgroundAction(formData: FormData): Promise<Result> {
  const staff = await requireEditor();
  const event = await ownEvent(staff, formData);
  if (!event) return { error: "Evento no encontrado." };
  const file = formData.get("image");
  if (!(file instanceof File) || file.size === 0) return { error: "Elige una imagen." };
  if (file.size > UPLOAD_MAX_BYTES.ticketBackground) return { error: "La imagen es muy pesada: prueba con otra." };
  const data = new Uint8Array(await file.arrayBuffer());
  // El navegador siempre la manda en JPG, ya achicada (shrinkImage): cualquier otra cosa no salió de este formulario.
  const size = jpegSize(data);
  if (!size) return { error: "Sube una imagen JPG, PNG o WebP." };
  const sectionId = sectionOf(formData);
  const onlyNew = formData.get("onlyNew") === "on";
  try {
    const background = await setTicketBackground({ eventId: event.id, sectionId, mimeType: "image/jpeg", ...size, data }, { onlyNew });
    await logAudit({ actorType: "staff", actorId: staff.id, action: "ticket.background.set", entity: "Event", entityId: event.id, data: { sectionId, backgroundId: background.id, onlyNew } });
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath(`/eventos/${event.id}`, "layout");
  return { ok: true };
}

/** Quita ese fondo: la sección vuelve al de todas las entradas; si era el de todas, vuelven al diseño de iPass. */
export async function removeTicketBackgroundAction(formData: FormData): Promise<Result> {
  const staff = await requireEditor();
  const event = await ownEvent(staff, formData);
  if (!event) return { error: "Evento no encontrado." };
  const sectionId = sectionOf(formData);
  if (await removeTicketBackground(event.id, sectionId)) {
    await logAudit({ actorType: "staff", actorId: staff.id, action: "ticket.background.remove", entity: "Event", entityId: event.id, data: { sectionId } });
  }
  revalidatePath(`/eventos/${event.id}`, "layout");
  return { ok: true };
}
