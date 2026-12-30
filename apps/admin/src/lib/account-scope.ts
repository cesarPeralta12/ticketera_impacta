import { prisma, teamEventWhere, type StaffRole } from "@ticketera/db";
import type { Staff } from "./session";

/** Cuentas de personal: las que un organizador con administración propia puede crear y manejar (no otros administradores). */
export const STAFF_ROLES: StaffRole[] = ["OPERATOR", "CASHIER", "PROMOTER", "BAR"];

/**
 * ¿Esta cuenta puede manejar a alguien con ese rol? iPass, cualquiera; un organizador con administración propia, solo su
 * personal (portero, cajero, barra, promotor): no a su dueño, a otro administrador ni a las cuentas de iPass.
 */
export function canManageRole(staff: Staff, role: StaffRole): boolean {
  return staff.platform || STAFF_ROLES.includes(role);
}

/**
 * ¿Puede cambiarle el nombre y el correo? Quien maneja el correo de una cuenta puede entrar en ella, así que los de otro
 * dueño o administrador de iPass solo los cambia un dueño. Los propios, cada uno.
 */
export function canEditIdentity(staff: Staff, account: { id: string; role: StaffRole; platform: boolean }): boolean {
  if (account.id === staff.id) return true;
  if (!canManageRole(staff, account.role)) return false;
  return staff.role === "OWNER" || !account.platform || STAFF_ROLES.includes(account.role) || account.role === "CLIENT";
}

/**
 * La organización de la cuenta `userId` que `staff` puede administrar, o null si no puede. iPass administra las
 * cuentas de todos los organizadores sin "entrar" en ellos (usa la organización a la que pertenece la cuenta); un
 * organizador, solo las de la suya.
 */
export async function accountOrganizationId(staff: Staff, userId: string): Promise<string | null> {
  if (!staff.platform) {
    const own = await prisma.membership.findFirst({ where: { userId, organizationId: staff.organization.id }, select: { organizationId: true } });
    return own?.organizationId ?? null;
  }
  const memberships = await prisma.membership.findMany({ where: { userId }, select: { organizationId: true }, orderBy: { createdAt: "asc" } });
  if (memberships.length === 0) return null;
  return memberships.find((m) => m.organizationId === staff.organization.id)?.organizationId ?? memberships[0]!.organizationId;
}

/** Filtro de organización para buscar por id algo que `staff` puede administrar (iPass: de cualquier organizador). */
export const organizationScope = (staff: Staff) => (staff.platform ? {} : { organizationId: staff.organization.id });

/** Las asignaciones (puerta, venta) que puede cambiar: iPass, todas; un organizador, las de su personal en los eventos que trabaja. */
export const assignmentScope = (staff: Staff) =>
  staff.platform ? null : { event: teamEventWhere(staff.organization.id), user: { memberships: { some: { organizationId: staff.organization.id } } } };
