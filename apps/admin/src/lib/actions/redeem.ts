"use server";

import { revalidatePath } from "next/cache";
import { formatCode, normalizeNfcUid } from "@ticketera/core";
import { DomainError, findTicketForRedeem, linkNfcCard, linkWristband, unlinkWristband, type RedeemTicket } from "@ticketera/db";
import { requestContext } from "@/lib/client-ip";
import type { FormState } from "@/lib/forms";
import { LINK_ERRORS, LOOKUP_ERRORS, WRISTBAND_ERRORS } from "@/lib/redeem-messages";
import { ROLES, requireEditor, type Staff } from "@/lib/session";

const redeemStaff = (staff: Staff) => ({ id: staff.id, role: staff.role, organizationId: staff.organization.id, panel: true });

export type LookupState = { ok: true; ticket: RedeemTicket } | { ok: false; error: string };

/** La entrada que corresponde al QR, código de barras o código escrito. */
export async function lookupRedeemAction(sessionId: string, raw: string): Promise<LookupState> {
  const staff = await requireEditor(ROLES.pos);
  const value = String(raw).trim();
  if (!value || value.length > 600) return { ok: false, error: LOOKUP_ERRORS.NOT_FOUND };
  const result = await findTicketForRedeem(redeemStaff(staff), String(sessionId), value);
  return result.ok ? result : { ok: false, error: LOOKUP_ERRORS[result.reason] };
}

export type LinkState = { ok: true; uid: string; replaced: boolean } | { ok: false; error: string };

/** Vincula la tarjeta leída (con el NFC del teléfono o un lector USB) a la entrada. El servidor vuelve a verificar todo. */
export async function linkRedeemAction(input: { sessionId: string; code: string; uid: string; source: "PHONE" | "USB"; replace: boolean }): Promise<LinkState> {
  const staff = await requireEditor(ROLES.pos);
  const uid = normalizeNfcUid(String(input.uid));
  if (!uid) return { ok: false, error: LINK_ERRORS.INVALID_UID };
  const result = await linkNfcCard(
    redeemStaff(staff),
    {
      sessionId: String(input.sessionId),
      code: String(input.code),
      uid,
      card: { tech: [input.source === "PHONE" ? "NFC del teléfono (web)" : "Lector USB (web)"] },
      replace: input.replace === true,
    },
    await requestContext(),
  );
  if (result.ok) return { ok: true, uid: result.uid, replaced: result.replaced };
  if (result.reason !== "UID_IN_USE") return { ok: false, error: LINK_ERRORS[result.reason] };
  const other = result.detail ? ` (${formatCode(result.detail)})` : "";
  return { ok: false, error: `${LINK_ERRORS.UID_IN_USE}${other}. Usa otra.` };
}

export type WristbandState = { ok: true; wristband: string; replaced: boolean } | { ok: false; error: string };

/** Vincula el QR de una manilla a la entrada (leído con la cámara, un lector USB o escrito). El servidor vuelve a verificar todo. */
export async function linkWristbandAction(input: { sessionId: string; code: string; wristband: string; replace: boolean }): Promise<WristbandState> {
  const staff = await requireEditor(ROLES.pos);
  const wristband = String(input.wristband).trim();
  if (!wristband || wristband.length > 600) return { ok: false, error: WRISTBAND_ERRORS.INVALID_CODE };
  const result = await linkWristband(
    redeemStaff(staff),
    { sessionId: String(input.sessionId), code: String(input.code), wristband, replace: input.replace === true },
    await requestContext(),
  );
  if (result.ok) return { ok: true, wristband: result.wristband, replaced: result.replaced };
  if (result.reason !== "IN_USE") return { ok: false, error: WRISTBAND_ERRORS[result.reason] };
  const other = result.detail ? ` (${formatCode(result.detail)})` : "";
  return { ok: false, error: `${WRISTBAND_ERRORS.IN_USE}${other}. Usa otra.` };
}

/** Da de baja la manilla de una entrada (ficha de la entrada): deja de abrir las zonas y su código queda libre. */
export async function unlinkWristbandAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireEditor(ROLES.manage);
  try {
    await unlinkWristband(redeemStaff(staff), { ticketId: String(formData.get("ticketId")), reason: String(formData.get("reason") ?? "") }, await requestContext());
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath("/entradas/[code]", "page");
  return { ok: true };
}
