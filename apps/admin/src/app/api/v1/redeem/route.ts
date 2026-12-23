import { z } from "zod";
import { findTicketForRedeem } from "@ticketera/db";
import { json, mobileStaff, passwordChangeRequired, readJson } from "@/lib/mobile-auth";
import { LOOKUP_ERRORS } from "@/lib/redeem-messages";

const bodySchema = z.object({
  sessionId: z.string().min(1).max(64),
  /** Lo que se leyó de la entrada, tal cual: el QR, el código de barras o el código escrito. */
  read: z.string().trim().min(1).max(600),
});

const STATUS = { FORBIDDEN: 403, NOT_FOUND: 404, IS_WRISTBAND: 409, WRONG_SESSION: 409, CANCELLED: 409, USED: 409, NFC_NOT_ENABLED: 409, QR_NOT_VALID: 409 } as const;

/**
 * App de canje, primer paso en un evento con manillas con QR: qué entrada es la que se leyó y qué se le puede vincular. No
 * cambia nada. Decide el servidor (la app no usa su lista), así vale para cualquier puerta y para una recién vendida.
 */
export async function POST(req: Request) {
  const staff = await mobileStaff(req);
  if (!staff) return json({ error: "Sesión vencida." }, 401);
  if (staff.mustChangePassword) return passwordChangeRequired();
  const raw = await readJson(req);
  if (!raw.ok) return raw.response;
  const parsed = bodySchema.safeParse(raw.data);
  if (!parsed.success) return json({ error: "Datos inválidos." }, 400);

  const result = await findTicketForRedeem(staff, parsed.data.sessionId, parsed.data.read);
  if (!result.ok) return json({ error: LOOKUP_ERRORS[result.reason], code: result.reason }, STATUS[result.reason]);
  return json({ ticket: result.ticket });
}
