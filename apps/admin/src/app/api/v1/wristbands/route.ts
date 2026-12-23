import { z } from "zod";
import { linkWristband } from "@ticketera/db";
import { json, mobileContext, mobileStaff, passwordChangeRequired, readJson } from "@/lib/mobile-auth";
import { WRISTBAND_ERRORS } from "@/lib/redeem-messages";

const bodySchema = z.object({
  sessionId: z.string().min(1).max(64),
  /** Código de la entrada (con o sin guion). */
  code: z.string().min(4).max(40),
  /** El QR de la manilla tal como lo leyó la cámara, o el código impreso escrito a mano. */
  wristband: z.string().trim().min(1).max(600),
  /** La entrada ya tenía una manilla (perdida o dañada): se reemplaza y la anterior deja de abrir. */
  replace: z.boolean().optional(),
});

const STATUS = { FORBIDDEN: 403, NOT_ENABLED: 409, INVALID_CODE: 400, IS_TICKET: 409, TICKET_NOT_FOUND: 404, TICKET_INACTIVE: 409, ALREADY_LINKED: 409, IN_USE: 409 } as const;

/** App de canje, segundo paso: vincula el QR de una manilla a la entrada (eventos con «Manillas con QR»). */
export async function POST(req: Request) {
  const staff = await mobileStaff(req);
  if (!staff) return json({ error: "Sesión vencida." }, 401);
  if (staff.mustChangePassword) return passwordChangeRequired();
  const raw = await readJson(req);
  if (!raw.ok) return raw.response;
  const parsed = bodySchema.safeParse(raw.data);
  if (!parsed.success) return json({ error: "Datos inválidos." }, 400);

  const result = await linkWristband(staff, parsed.data, { ...mobileContext(req), deviceId: staff.deviceId, deviceName: staff.deviceName });
  if (!result.ok) return json({ error: `${WRISTBAND_ERRORS[result.reason].replace(/\.$/, "")}.`, code: result.reason, ...(result.detail ? { detail: result.detail } : {}) }, STATUS[result.reason]);
  return json({ ok: true, code: result.code, wristband: result.wristband, replaced: result.replaced });
}
