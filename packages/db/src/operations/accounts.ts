/**
 * Cuentas de compradores (sitio público) y de staff (panel). Son tablas separadas:
 * una cuenta de comprador nunca puede entrar al panel, ni al revés.
 */
import bcrypt from "bcryptjs";
import { MIN_PASSWORD_LENGTH, isValidDocument, normalizeDocument, randomCode } from "@ticketera/core";
import type { StaffRole } from "../generated/prisma/client";
import { prisma } from "../client";
import { DomainError, isUniqueViolation } from "./shared";
import { teamEventWhere } from "./team";

const BCRYPT_COST = 11;
export { MIN_PASSWORD_LENGTH };

/** Hash de relleno para que "usuario inexistente" tarde lo mismo que "contraseña incorrecta". */
let dummyHash: Promise<string> | undefined;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

export async function passwordMatches(password: string, hash: string | undefined): Promise<boolean> {
  dummyHash ??= hashPassword("contraseña-de-relleno");
  const ok = await bcrypt.compare(password, hash ?? (await dummyHash));
  return ok && hash !== undefined;
}

export async function verifyCustomerCredentials(email: string, password: string) {
  const customer = await prisma.customer.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!(await passwordMatches(password, customer?.passwordHash))) return null;
  return customer;
}

/**
 * Crea la cuenta de un comprador. El carnet es obligatorio y único (una persona, una cuenta).
 * Devuelve la causa si no se pudo: el email o el carnet ya tienen cuenta.
 */
export async function registerCustomer(input: {
  name: string;
  email: string;
  password: string;
  document: string;
  phone?: string;
}): Promise<{ customer: Awaited<ReturnType<typeof prisma.customer.create>> } | { error: "EMAIL_TAKEN" | "DOCUMENT_TAKEN" | "DOCUMENT_INVALID" }> {
  const documentId = normalizeDocument(input.document);
  if (!isValidDocument(documentId)) return { error: "DOCUMENT_INVALID" };
  const email = input.email.trim().toLowerCase();
  if (await prisma.customer.findUnique({ where: { email }, select: { id: true } })) return { error: "EMAIL_TAKEN" };
  if (await prisma.customer.findUnique({ where: { documentId }, select: { id: true } })) return { error: "DOCUMENT_TAKEN" };
  try {
    const customer = await prisma.customer.create({
      data: {
        name: input.name.trim(),
        email,
        documentId,
        phone: input.phone?.trim() || null,
        passwordHash: await hashPassword(input.password),
      },
    });
    return { customer };
  } catch (error) {
    if (isUniqueViolation(error)) return { error: "DOCUMENT_TAKEN" }; // alguien lo creó justo ahora
    throw error;
  }
}

/** Completa o corrige los datos de una cuenta (las antiguas no tenían carnet). */
export async function updateCustomerProfile(
  customerId: string,
  input: { name: string; document: string; phone?: string },
): Promise<{ ok: true } | { error: "DOCUMENT_TAKEN" | "DOCUMENT_INVALID" }> {
  const documentId = normalizeDocument(input.document);
  if (!isValidDocument(documentId)) return { error: "DOCUMENT_INVALID" };
  const other = await prisma.customer.findUnique({ where: { documentId }, select: { id: true } });
  if (other && other.id !== customerId) return { error: "DOCUMENT_TAKEN" };
  try {
    await prisma.customer.update({
      where: { id: customerId },
      data: { name: input.name.trim(), documentId, phone: input.phone?.trim() || null },
    });
    return { ok: true };
  } catch (error) {
    if (isUniqueViolation(error)) return { error: "DOCUMENT_TAKEN" };
    throw error;
  }
}

/**
 * Devuelve el staff con su organización y rol, solo si la cuenta está activa y su
 * organización no está suspendida.
 */
export async function verifyStaffCredentials(email: string, password: string) {
  const staff = await prisma.staffUser.findUnique({
    where: { email: email.trim().toLowerCase() },
    include: {
      memberships: { orderBy: { createdAt: "asc" }, take: 1, include: { organization: { select: { status: true } } } },
    },
  });
  if (!(await passwordMatches(password, staff?.passwordHash))) return null;
  const membership = staff?.memberships[0];
  if (!staff || !staff.active || !membership || membership.organization.status !== "ACTIVE") return null;
  return {
    id: staff.id,
    name: staff.name,
    email: staff.email,
    role: membership.role,
    organizationId: membership.organizationId,
    clientId: membership.clientId,
    sessionVersion: staff.sessionVersion,
  };
}

export async function createStaffUser(input: {
  organizationId: string;
  name: string;
  email: string;
  password: string;
  role: StaffRole;
  /** Obligatorio para el rol CLIENT: el cliente cuyos eventos podrá ver. */
  clientId?: string;
  /** Contraseña temporal: la tiene que cambiar al entrar. */
  mustChangePassword?: boolean;
  /** Cajero: todo lo de la organización (ALL, por defecto) o solo lo asignado. */
  salesScope?: "ALL" | "ASSIGNED";
  phone?: string | null;
}) {
  try {
    return await prisma.staffUser.create({
      data: {
        name: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        passwordHash: await hashPassword(input.password),
        mustChangePassword: input.mustChangePassword ?? false,
        phone: input.phone?.trim() || null,
        memberships: {
          create: { organizationId: input.organizationId, role: input.role, clientId: input.clientId ?? null, salesScope: input.salesScope ?? "ALL" },
        },
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/**
 * Cambia la contraseña de una cuenta del panel verificando la actual. Devuelve false si
 * la actual no coincide. Al cambiarla deja de ser temporal.
 */
export async function changeStaffPassword(userId: string, current: string, next: string, options: { keepDeviceTokenId?: string } = {}) {
  const staff = await prisma.staffUser.findUnique({ where: { id: userId } });
  if (!staff || !(await passwordMatches(current, staff.passwordHash))) return false;
  await prisma.staffUser.update({
    where: { id: userId },
    // Subir la versión cierra todas las sesiones web abiertas con la contraseña anterior.
    data: { passwordHash: await hashPassword(next), mustChangePassword: false, sessionVersion: { increment: 1 } },
  });
  // Los teléfonos también: salvo el que está haciendo el cambio (la app lo hace al primer ingreso).
  await prisma.deviceToken.updateMany({
    where: { userId, revokedAt: null, ...(options.keepDeviceTokenId ? { id: { not: options.keepDeviceTokenId } } : {}) },
    data: { revokedAt: new Date() },
  });
  return true;
}

/**
 * Cambia el nombre y el correo de una cuenta del panel; su contraseña y sus sesiones siguen igual. Con otro correo, los
 * enlaces de recuperación ya enviados al anterior dejan de valer. `password`: la persona cambia el suyo y lo confirma.
 */
export async function updateStaffIdentity(input: { userId: string; name: string; email: string; password?: string }) {
  const [name, email] = [input.name.trim(), input.email.trim().toLowerCase()];
  const staff = await prisma.staffUser.findUnique({ where: { id: input.userId }, select: { name: true, email: true, passwordHash: true } });
  if (!staff) return { ok: false as const, reason: "NOT_FOUND" as const };
  const emailChanged = email !== staff.email;
  if (emailChanged && input.password !== undefined && !(await passwordMatches(input.password, staff.passwordHash))) {
    return { ok: false as const, reason: "WRONG_PASSWORD" as const };
  }
  try {
    await prisma.$transaction([
      prisma.staffUser.update({ where: { id: input.userId }, data: { name, email, ...(emailChanged ? { emailVerified: false } : {}) } }),
      ...(emailChanged ? [prisma.emailToken.deleteMany({ where: { staffUserId: input.userId, usedAt: null } })] : []),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false as const, reason: "EMAIL_TAKEN" as const };
    throw error;
  }
  return { ok: true as const, emailChanged, nameChanged: name !== staff.name };
}

/**
 * "Cerrar todas las sesiones" de una cuenta: las sesiones web dejan de valer (versión de sesión) y, si es
 * personal del panel, también los teléfonos con la app de puerta. `exceptDeviceTokenId` conserva uno.
 */
export async function revokeAllSessions(kind: "staff" | "customer", id: string, options: { exceptDeviceTokenId?: string } = {}) {
  if (kind === "customer") {
    await prisma.customer.update({ where: { id }, data: { sessionVersion: { increment: 1 } } });
    return { devices: 0 };
  }
  await prisma.staffUser.update({ where: { id }, data: { sessionVersion: { increment: 1 } } });
  const { count } = await prisma.deviceToken.updateMany({
    where: { userId: id, revokedAt: null, ...(options.exceptDeviceTokenId ? { id: { not: options.exceptDeviceTokenId } } : {}) },
    data: { revokedAt: new Date() },
  });
  return { devices: count };
}

/** Personal de operación: el único al que se le puede generar una contraseña temporal nueva para la lista de accesos. */
export const OPERATION_STAFF_ROLES: StaffRole[] = ["OPERATOR", "CASHIER", "BAR", "PROMOTER"];
/** Cuentas por lista: cifrar cada contraseña toma su tiempo y la petición no debe pasarse del límite del servidor. */
export const MAX_ACCESS_LIST = 100;

/**
 * Cuentas que todavía entran con su contraseña temporal: las únicas que pueden ir en la lista de accesos. La contraseña
 * que una persona ya eligió no se toca ni se puede ver (de todas se guarda solo el cifrado).
 */
export const pendingAccessWhere = {
  role: { in: OPERATION_STAFF_ROLES },
  user: { active: true, mustChangePassword: true },
};

/**
 * Genera una contraseña temporal nueva para cada cuenta elegida y la devuelve esta única vez, para entregarla. La
 * anterior deja de valer y se cierran sus sesiones. `organizationId` limita a esa organización (null = cualquiera,
 * solo para iPass). Se saltan las cuentas que ya tienen contraseña propia.
 */
export async function renewTemporaryPasswords(input: { userIds: string[]; organizationId: string | null }) {
  const userIds = [...new Set(input.userIds)];
  if (userIds.length > MAX_ACCESS_LIST) throw new DomainError("INVALID_ITEMS", `Elige hasta ${MAX_ACCESS_LIST} cuentas por lista.`);
  const members = await prisma.membership.findMany({
    where: { userId: { in: userIds }, ...(input.organizationId ? { organizationId: input.organizationId } : {}), ...pendingAccessWhere },
    orderBy: [{ organization: { name: "asc" } }, { createdAt: "asc" }],
    select: { userId: true, role: true, organizationId: true, organization: { select: { name: true, isPlatform: true } }, user: { select: { name: true, email: true } } },
  });
  const renewed: { userId: string; name: string; email: string; role: StaffRole; organizationId: string; organizationName: string; password: string }[] = [];
  for (const m of members) {
    const password = randomCode(10).toLowerCase();
    const passwordHash = await hashPassword(password);
    const done = await prisma.$transaction(async (tx) => {
      // Condicional: si justo ahora la persona eligió la suya, se respeta.
      const { count } = await tx.staffUser.updateMany({
        where: { id: m.userId, active: true, mustChangePassword: true },
        data: { passwordHash, sessionVersion: { increment: 1 } },
      });
      if (count > 0) await tx.deviceToken.updateMany({ where: { userId: m.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      return count > 0;
    });
    if (!done) continue;
    renewed.push({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
      organizationId: m.organizationId,
      organizationName: m.organization.isPlatform ? "iPass" : m.organization.name,
      password,
    });
  }
  return renewed;
}

/** Roles que se pueden pasar de una organización a otra: el personal de operación. */
export const MOVABLE_ROLES: StaffRole[] = ["OPERATOR", "CASHIER", "BAR", "PROMOTER"];

/**
 * ¿Se puede pasar la cuenta? El personal, de cualquiera a cualquiera. Un administrador, solo de iPass a un organizador (se
 * creó en iPass por error y ve todo): al revés, el de un organizador pasaría a manejar la plataforma entera.
 */
export const canMoveAccount = (role: StaffRole, from: { isPlatform: boolean }, to?: { isPlatform: boolean }) =>
  MOVABLE_ROLES.includes(role) || (role === "ADMIN" && from.isPlatform && !(to?.isPlatform ?? false));

/**
 * Pasa una cuenta a otra organización porque se creó en el lugar equivocado (por ejemplo, el portero de «Impacta
 * Eventos» quedó en iPass). Conserva lo asignado que también trabaja la nueva (los eventos que iPass le opera a ese
 * organizador), pierde lo demás y se cierran sus sesiones. Solo si todavía no trabajó: lecturas, ventas, comisiones y
 * manillas quedan en la historia de quien las hizo.
 */
export async function moveStaffAccount(input: { userId: string; fromOrganizationId: string; toOrganizationId: string }) {
  if (input.fromOrganizationId === input.toOrganizationId) throw new DomainError("INVALID_STATE", "La cuenta ya es de esa organización.");
  const target = await prisma.organization.findUnique({ where: { id: input.toOrganizationId }, select: { id: true, name: true, isPlatform: true, status: true } });
  if (!target || (!target.isPlatform && target.status !== "ACTIVE")) throw new DomainError("NOT_FOUND", "Elige una organización activa.");
  try {
    return await prisma.$transaction(async (tx) => {
      const membership = await tx.membership.findUnique({
        where: { organizationId_userId: { organizationId: input.fromOrganizationId, userId: input.userId } },
        select: {
          id: true,
          role: true,
          organization: { select: { isPlatform: true } },
          user: {
            select: {
              _count: {
                select: {
                  scans: true,
                  issuedOrders: true,
                  voidedOrders: true,
                  consumptions: true,
                  wristbandsLinked: true,
                  wristbandsRevoked: true,
                  printBatches: true,
                  printedSales: true,
                  settlements: true,
                  importBatches: true,
                  wristbandBatches: true,
                  seatHolds: true,
                  promoterOrders: true,
                  commissionPayouts: true,
                },
              },
            },
          },
        },
      });
      if (!membership) throw new DomainError("NOT_FOUND", "Cuenta no encontrada.");
      if (!canMoveAccount(membership.role, membership.organization, target)) {
        throw new DomainError("NOT_ALLOWED", "Solo se pueden pasar cuentas de portero, cajero, barra o promotor, y un administrador de iPass a un organizador.");
      }
      if (Object.values(membership.user._count).some((n) => n > 0)) {
        throw new DomainError("INVALID_STATE", "Esta cuenta ya tiene lecturas o ventas: para no mezclar su historial, crea una cuenta nueva.");
      }
      // Lo asignado que la nueva organización también trabaja se queda; lo demás se quita.
      const { userId } = input;
      const kept = await tx.event.findMany({
        where: {
          AND: [
            teamEventWhere(target.id),
            { OR: [{ sessions: { some: { doorAssignments: { some: { userId } } } } }, { salesAssignments: { some: { userId } } }, { promoters: { some: { userId } } }] },
          ],
        },
        select: { id: true },
      });
      const foreign = { id: { notIn: kept.map((e) => e.id) } };
      await tx.doorAssignment.deleteMany({ where: { userId: input.userId, session: { event: foreign } } });
      await tx.salesAssignment.deleteMany({ where: { userId: input.userId, event: foreign } });
      if (membership.role === "PROMOTER") {
        await tx.promoterAssignment.deleteMany({ where: { userId: input.userId, event: foreign } });
        // Su código personal es de la organización anterior y nadie lo usó: se borra, y la nueva le crea otro al asignarle un
        // evento. Los que tienen descuento siguen siendo del organizador, ya sin promotor que cobre comisión.
        await tx.promoCode.deleteMany({ where: { promoterId: input.userId, eventId: null, discountValue: 0, redemptions: { none: {} } } });
        await tx.promoCode.updateMany({ where: { promoterId: input.userId }, data: { promoterId: null } });
      }
      await tx.membership.update({
        where: { id: membership.id },
        // Como una cuenta nueva: vende solo lo que se le asigne. Sin esto, un cajero que vendía «todo» lo haría también allá.
        data: { organizationId: target.id, clientId: null, ...(membership.role === "OPERATOR" || membership.role === "ADMIN" ? {} : { salesScope: "ASSIGNED" as const }) },
      });
      await tx.staffUser.update({ where: { id: input.userId }, data: { sessionVersion: { increment: 1 } } });
      await tx.deviceToken.updateMany({ where: { userId: input.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      return { role: membership.role, organizationName: target.isPlatform ? "iPass" : target.name };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new DomainError("DUPLICATE", "La cuenta ya pertenece a esa organización.");
    throw error;
  }
}
