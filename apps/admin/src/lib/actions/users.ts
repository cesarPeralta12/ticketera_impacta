"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { slugify } from "@ticketera/core";
import { DomainError, MIN_PASSWORD_LENGTH, StaffRole, createStaffUser, moveStaffAccount, pendingAccessWhere, prisma, renewTemporaryPasswords, revokeAllSessions, updateStaffIdentity } from "@ticketera/db";
import { formObject, zodErrors, type FormState } from "@/lib/forms";
import { STAFF_ROLES, accountOrganizationId, canEditIdentity, canManageRole } from "@/lib/account-scope";
import { ROLE_LABEL } from "@/lib/labels";
import { ROLES, isGlobalView, requireAccountAdmin, requireEditor, requirePlatform } from "@/lib/session";
import { logAudit } from "@/lib/audit";
import { xlsx } from "@/lib/xlsx";

const staffSchema = z.object({
  name: z.string({ error: "Ingresa el nombre." }).min(3).max(120),
  email: z.string({ error: "Ingresa el email." }).toLowerCase().pipe(z.email("Email inválido.")),
  role: z.enum(Object.values(StaffRole) as [StaffRole, ...StaffRole[]]),
  password: z
    .string({ error: "Ingresa una contraseña temporal." })
    .min(MIN_PASSWORD_LENGTH, `Mínimo ${MIN_PASSWORD_LENGTH} caracteres.`),
  clientId: z.string().optional(),
  /** Organización de la cuenta: solo iPass elige; un organizador crea siempre en la suya. */
  organizationId: z.string().optional(),
});

/** Roles que se pueden dar en la cuenta de un organizador: ahí no hay dueños ni clientes. */
const ORGANIZER_ROLES: StaffRole[] = ["ADMIN", "OPERATOR", "CASHIER", "PROMOTER", "BAR"];

/**
 * iPass crea cuentas para sí o para cualquier organizador (sin "entrar" en él); un organizador con administración
 * propia crea las de su personal. La contraseña es temporal: la persona la cambia al entrar por primera vez.
 */
export async function createStaffAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireAccountAdmin();
  const parsed = staffSchema.safeParse(formObject(formData));
  if (!parsed.success) return zodErrors(parsed.error);
  const requested = parsed.data.organizationId;
  const organization = staff.platform && requested && requested !== staff.organization.id ? await prisma.organization.findUnique({ where: { id: requested } }) : staff.organization;
  if (!organization) return { fieldErrors: { organizationId: "Organizador no encontrado." } };
  if (!organization.isPlatform && organization.status !== "ACTIVE") return { fieldErrors: { organizationId: "Ese organizador está suspendido." } };

  if (!organization.isPlatform && !ORGANIZER_ROLES.includes(parsed.data.role)) {
    return { fieldErrors: { role: "Para un organizador: administrador, operador de puerta, cajero, barra o promotor." } };
  }
  // Un organizador con administración propia solo crea a su personal: los administradores de su cuenta los da iPass.
  if (!staff.platform && !STAFF_ROLES.includes(parsed.data.role)) {
    return { fieldErrors: { role: "Puedes crear portero, cajero, barra o promotor. Los administradores los crea iPass." } };
  }
  if (parsed.data.role === "OWNER" && staff.role !== "OWNER") {
    return { fieldErrors: { role: "Solo un dueño puede crear otro dueño." } };
  }
  // Solo la cuenta de un cliente queda atada a un cliente: es lo que limita qué eventos ve.
  let clientId: string | undefined;
  if (parsed.data.role === "CLIENT") {
    const client = parsed.data.clientId
      ? await prisma.client.findFirst({ where: { id: parsed.data.clientId, organizationId: organization.id } })
      : null;
    if (!client) return { fieldErrors: { clientId: "Elige el cliente al que pertenece esta cuenta." } };
    clientId = client.id;
  }

  // Los cajeros nuevos y los promotores venden solo lo que se les asigne; los cajeros que ya existían siguen con todo.
  const assignedOnly = parsed.data.role === "CASHIER" || parsed.data.role === "PROMOTER" || parsed.data.role === "BAR";
  const created = await createStaffUser({
    organizationId: organization.id,
    ...parsed.data,
    clientId,
    mustChangePassword: true,
    salesScope: assignedOnly ? "ASSIGNED" : "ALL",
  });
  if (!created) return { fieldErrors: { email: "Ya existe una cuenta con ese email." } };
  await logAudit({
      actorType: "staff",
      actorId: staff.id,
      action: "staff.create",
      entity: "StaffUser",
      entityId: created.id,
      data: { role: parsed.data.role, organizationId: organization.id },
    });
  revalidatePath("/usuarios", "layout");
  if (parsed.data.role === "CASHIER") return { ok: true, message: "Cuenta creada. Ahora toca «Qué puede vender» en su fila para asignarle eventos y funciones." };
  if (parsed.data.role === "BAR") return { ok: true, message: "Cuenta creada. Ahora toca «Noches que atiende» en su fila para asignarle las noches." };
  if (parsed.data.role === "PROMOTER") return { ok: true, message: "Cuenta creada. Asígnale eventos y comisión en Promotores." };
  return { ok: true };
}

const identitySchema = staffSchema.pick({ name: true, email: true }).extend({ userId: z.string().min(1), password: z.string().max(200).optional() });

/** Cambia el nombre y el correo de una cuenta (la propia o una que administra). */
export async function updateAccountIdentityAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireAccountAdmin();
  const parsed = identitySchema.safeParse(formObject(formData));
  if (!parsed.success) return zodErrors(parsed.error);
  const { userId, name, email, password } = parsed.data;
  const organizationId = await accountOrganizationId(staff, userId);
  const target = organizationId
    ? await prisma.membership.findFirst({ where: { userId, organizationId }, select: { role: true, organization: { select: { isPlatform: true } } } })
    : null;
  if (!target) return { error: "Usuario no encontrado." };
  if (!canEditIdentity(staff, { id: userId, role: target.role, platform: target.organization.isPlatform })) {
    return { error: "Solo un dueño de iPass puede cambiar el nombre o el correo de esa cuenta." };
  }
  const result = await updateStaffIdentity({ userId, name, email, ...(userId === staff.id ? { password: password ?? "" } : {}) });
  if (!result.ok) {
    if (result.reason === "EMAIL_TAKEN") return { fieldErrors: { email: "Ya existe una cuenta con ese correo." } };
    if (result.reason === "WRONG_PASSWORD") return { fieldErrors: { password: password ? "Esa no es tu contraseña." : "Para cambiar tu correo, escribe tu contraseña." } };
    return { error: "Usuario no encontrado." };
  }
  if (result.nameChanged || result.emailChanged) {
    await logAudit({
      actorType: "staff",
      actorId: staff.id,
      action: "staff.identity",
      entity: "StaffUser",
      entityId: userId,
      data: { name: result.nameChanged, email: result.emailChanged },
      severity: result.emailChanged ? "warn" : "info",
    });
  }
  // El nombre sale en el menú de todo el panel.
  revalidatePath("/", "layout");
  return { ok: true, message: result.emailChanged ? `Guardado. Desde ahora entra con ${email}.` : "Guardado." };
}

/** Desactivar corta el acceso de inmediato: requireStaff() lo verifica en cada request. */
export async function toggleStaffActiveAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireAccountAdmin();
  const userId = String(formData.get("userId"));
  if (userId === staff.id) return { error: "No puedes desactivar tu propia cuenta." };

  const organizationId = await accountOrganizationId(staff, userId);
  const target = organizationId
    ? await prisma.staffUser.findFirst({ where: { id: userId, memberships: { some: { organizationId } } }, include: { memberships: { where: { organizationId } } } })
    : null;
  if (!target) return { error: "Usuario no encontrado." };
  const role = target.memberships[0]?.role;
  if (role && !canManageRole(staff, role)) return { error: "Esa cuenta la maneja iPass." };
  if (role === "OWNER" && staff.role !== "OWNER") {
    return { error: "Solo un dueño puede desactivar a otro dueño." };
  }

  await prisma.staffUser.update({ where: { id: target.id }, data: { active: !target.active } });
  await logAudit({
      actorType: "staff",
      actorId: staff.id,
      action: target.active ? "staff.deactivate" : "staff.activate",
      entity: "StaffUser",
      entityId: target.id,
    });
  revalidatePath("/usuarios", "layout");
  return { ok: true };
}

/**
 * Cierra TODAS las sesiones de una cuenta (navegadores y teléfonos): para cuando se perdió un aparato o se
 * sospecha de la cuenta. La persona tiene que volver a iniciar sesión.
 */
export async function revokeUserSessionsAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requireEditor(ROLES.users);
  const userId = String(formData.get("userId"));
  const organizationId = await accountOrganizationId(staff, userId);
  const target = organizationId
    ? await prisma.staffUser.findFirst({ where: { id: userId, memberships: { some: { organizationId } } }, include: { memberships: { where: { organizationId } } } })
    : null;
  if (!target) return { error: "Usuario no encontrado." };
  const targetRole = target.memberships[0]?.role;
  if (targetRole && !canManageRole(staff, targetRole)) return { error: "Esa cuenta la maneja iPass." };
  if (targetRole === "OWNER" && staff.role !== "OWNER") return { error: "Solo un dueño puede cerrar las sesiones de otro dueño." };
  const { devices } = await revokeAllSessions("staff", target.id);
  await logAudit({ actorType: "staff", actorId: staff.id, action: "auth.sessions_revoked", entity: "StaffUser", entityId: target.id, data: { by: "admin", devices } });
  revalidatePath("/usuarios", "layout");
  return { ok: true };
}

/** Una fila de la lista de accesos. `panel`: entra por el navegador (cajero, promotor); si no, por la app del celular. */
export type AccessRow = { userId: string; name: string; email: string; password: string; role: string; organizationName: string; panel: boolean };
export type AccessListResult = { ok: true; rows: AccessRow[] } | { ok: false; error: string };

/**
 * Lista de accesos para entregar al personal: genera una contraseña temporal nueva para cada cuenta elegida y la
 * devuelve esta única vez. Mismo permiso que crear cuentas, y solo con las que todavía no eligieron su contraseña.
 */
export async function accessListAction(userIds: string[]): Promise<AccessListResult> {
  const staff = await requireAccountAdmin();
  const parsed = z.array(z.string().min(1).max(64)).min(1).max(1000).safeParse(userIds);
  if (!parsed.success) return { ok: false, error: "Elige al menos una cuenta." };
  try {
    const renewed = await renewTemporaryPasswords({ userIds: parsed.data, organizationId: isGlobalView(staff) ? null : staff.organization.id });
    if (renewed.length === 0) return { ok: false, error: "Esas cuentas ya tienen su propia contraseña. Recarga la página para ver las que faltan." };
    // Queda anotado quién lo hizo y con qué cuentas; la contraseña, nunca.
    for (const r of renewed) {
      await logAudit({ actorType: "staff", actorId: staff.id, organizationId: r.organizationId, action: "staff.temp_password", entity: "StaffUser", entityId: r.userId });
    }
    return {
      ok: true,
      rows: renewed.map((r) => ({
        userId: r.userId,
        name: r.name,
        email: r.email,
        password: r.password,
        role: ROLE_LABEL[r.role],
        organizationName: r.organizationName,
        panel: r.role === "CASHIER" || r.role === "PROMOTER",
      })),
    };
  } catch (error) {
    if (error instanceof DomainError) return { ok: false, error: error.message };
    throw error;
  }
}

/** El Excel de un grupo de Usuarios (en base64) y cuántas contraseñas temporales nuevas lleva. */
export type AccountSheetResult = { ok: true; name: string; file: string; renewed: number } | { ok: false; error: string };

/**
 * Excel con las cuentas de una organización. Con `withPasswords`, a las que todavía entran con una contraseña temporal se
 * les genera otra y sale en el archivo; la que cada persona eligió está cifrada y no la puede ver nadie.
 */
export async function accountSheetAction(organizationId: string, withPasswords: boolean): Promise<AccountSheetResult> {
  const staff = await requireAccountAdmin();
  const id = isGlobalView(staff) ? String(organizationId) : staff.organization.id;
  const organization = await prisma.organization.findUnique({ where: { id }, select: { id: true, name: true, isPlatform: true } });
  if (!organization) return { ok: false, error: "Organización no encontrada." };
  const passwords = new Map<string, string>();
  if (withPasswords) {
    const pending = await prisma.membership.findMany({ where: { organizationId: id, ...pendingAccessWhere }, select: { userId: true } });
    try {
      const renewed = pending.length > 0 ? await renewTemporaryPasswords({ userIds: pending.map((p) => p.userId), organizationId: id }) : [];
      for (const r of renewed) {
        passwords.set(r.userId, r.password);
        // Queda anotado quién lo hizo y con qué cuentas; la contraseña, nunca.
        await logAudit({ actorType: "staff", actorId: staff.id, organizationId: id, action: "staff.temp_password", entity: "StaffUser", entityId: r.userId });
      }
    } catch (error) {
      if (error instanceof DomainError) return { ok: false, error: error.message };
      throw error;
    }
  }
  const members = await prisma.membership.findMany({
    where: { organizationId: id, ...(staff.platform ? {} : { role: { in: STAFF_ROLES } }) },
    orderBy: [{ role: "asc" }, { user: { name: "asc" } }],
    select: { userId: true, role: true, client: { select: { name: true } }, user: { select: { name: true, email: true, active: true, mustChangePassword: true } } },
  });
  const panel = (process.env.ADMIN_URL ?? "").replace(/\/$/, "") || "Panel de iPass";
  const rows = members.map((m) => [
    m.user.name,
    m.user.email,
    passwords.get(m.userId) ?? (m.user.mustChangePassword ? "Temporal: la que se le entregó" : "La eligió la persona"),
    m.client ? `${ROLE_LABEL[m.role]} · ${m.client.name}` : ROLE_LABEL[m.role],
    m.user.active ? "Activa" : "Desactivada",
    m.role === "OPERATOR" || m.role === "BAR" ? "App del celular" : panel,
  ]);
  const name = organization.isPlatform ? "iPass" : organization.name;
  const file = xlsx([{ name: "Cuentas", header: true, widths: [28, 34, 32, 30, 14, 36], textColumns: [2], rows: [["Nombre", "Correo", "Contraseña", "Rol", "Estado", "Dónde entra"], ...rows] }]);
  return { ok: true, name: `cuentas-${slugify(name) || "ipass"}.xlsx`, file: Buffer.from(file).toString("base64"), renewed: passwords.size };
}

/**
 * Pasa una cuenta creada en el lugar equivocado a otra organización (solo iPass): el personal, a cualquiera; un
 * administrador de iPass, a un organizador. Conserva lo asignado que también trabaja la nueva.
 */
export async function moveAccountAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const staff = await requirePlatform();
  const userId = String(formData.get("userId") ?? "");
  const toOrganizationId = String(formData.get("organizationId") ?? "");
  if (userId === staff.id) return { error: "No puedes pasar tu propia cuenta." };
  const fromOrganizationId = await accountOrganizationId(staff, userId);
  if (!fromOrganizationId) return { error: "Cuenta no encontrada." };
  try {
    const moved = await moveStaffAccount({ userId, fromOrganizationId, toOrganizationId });
    await logAudit({ actorType: "staff", actorId: staff.id, action: "staff.move", entity: "StaffUser", entityId: userId, data: { from: fromOrganizationId, to: toOrganizationId } });
    revalidatePath("/usuarios", "layout");
    revalidatePath("/promotores", "layout");
    return { ok: true, message: `Listo: la cuenta ahora es de ${moved.organizationName}. Revisa abajo lo que tiene asignado.` };
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
}
