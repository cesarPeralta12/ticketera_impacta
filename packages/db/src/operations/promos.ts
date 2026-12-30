/**
 * Códigos promocionales: crear y administrar (panel) y aplicar a una compra (checkout y boletería).
 *
 * - Un código pertenece a una organización y puede limitarse a un evento.
 * - Los usos se cuentan por órdenes pagadas o con la reserva vigente: una orden que vence libera el uso.
 * - Al crear la orden, el código se vuelve a validar con su fila bloqueada: dos compras a la vez no pueden
 *   gastar el último uso dos veces.
 * - El descuento queda guardado en la orden (discountAmount) y en un registro de uso (PromoRedemption),
 *   que es lo que mide cuánto vendió y descontó cada código o promotor.
 */
import {
  currentPrice,
  isValidPromoCode,
  normalizePromoCode,
  orderTotals,
  promoDiscount,
  type PromoLine,
} from "@ticketera/core";
import { prisma } from "../client";
import type { Prisma, PromoCode, PromoDiscountType } from "../generated/prisma/client";
import { DomainError, audit, isUniqueViolation, type Db, type Tx } from "./shared";
import { teamEventWhere } from "./team";

const COUNTED = (now: Date) => ({
  OR: [
    { status: { in: ["PAID", "PARTIALLY_REFUNDED"] as ("PAID" | "PARTIALLY_REFUNDED")[] } },
    { status: "PENDING_PAYMENT" as const, expiresAt: { gt: now } },
  ],
});

/** Línea de la compra que se usa para calcular el descuento. */
export type PromoOrderLine = PromoLine & { ticketTypeId: string };

/**
 * El código personal de un promotor del equipo del cliente (el evento es de iPass; la cuenta, de su organizador). Solo el
 * que no descuenta nada: los descuentos de un evento los pone quien lo maneja.
 */
function teamPromoterCode(db: Db | Tx, eventId: string, code: string) {
  return db.promoCode.findFirst({
    where: { code, eventId: null, discountValue: 0, promoterId: { not: null }, organization: { teamOf: { some: { events: { some: { id: eventId } } } } } },
  });
}

/**
 * Valida el código para esta compra y calcula su descuento. Lanza DomainError("PROMO_INVALID") con el
 * motivo que se le muestra a la persona. Con `lock` (dentro de la transacción de la orden) bloquea la
 * fila del código mientras se cuentan los usos.
 */
export async function resolvePromo(
  db: Db | Tx,
  input: {
    code: string;
    organizationId: string;
    eventId: string;
    customerId?: string | null;
    lines: PromoOrderLine[];
    now: Date;
    lock?: boolean;
  },
): Promise<{ promo: PromoCode; discount: number }> {
  const code = normalizePromoCode(input.code);
  const invalid = (message: string) => new DomainError("PROMO_INVALID", message);
  if (!isValidPromoCode(code)) throw invalid("Ese código no es válido.");

  const promo = (await db.promoCode.findFirst({ where: { organizationId: input.organizationId, code } })) ?? (await teamPromoterCode(db, input.eventId, code));
  if (!promo || (promo.eventId && promo.eventId !== input.eventId)) throw invalid("Ese código no existe o no aplica a este evento.");
  if (input.lock) await (db as Tx).$queryRaw`SELECT id FROM "PromoCode" WHERE id = ${promo.id} FOR UPDATE`;

  if (!promo.active) throw invalid("Ese código ya no está activo.");
  if (promo.startsAt && promo.startsAt > input.now) throw invalid("Ese código todavía no empieza.");
  if (promo.endsAt && promo.endsAt <= input.now) throw invalid("Ese código venció.");

  if (promo.maxUses !== null) {
    const used = await db.promoRedemption.count({ where: { promoCodeId: promo.id, order: COUNTED(input.now) } });
    if (used >= promo.maxUses) throw invalid("Ese código ya se usó todas las veces posibles.");
  }
  if (promo.maxUsesPerCustomer !== null && input.customerId) {
    const mine = await db.promoRedemption.count({
      where: { promoCodeId: promo.id, customerId: input.customerId, order: COUNTED(input.now) },
    });
    if (mine >= promo.maxUsesPerCustomer) {
      throw invalid(promo.maxUsesPerCustomer === 1 ? "Ya usaste este código." : `Ya usaste este código ${promo.maxUsesPerCustomer} veces.`);
    }
  }

  const discount = promoDiscount(input.lines, {
    discountType: promo.discountType,
    discountValue: promo.discountValue,
    combinableWithPresale: promo.combinableWithPresale,
  });
  // El código de un promotor puede no tener descuento: sirve para que la venta sume a su comisión.
  if (discount <= 0 && !promo.promoterId) throw invalid("Ese código no aplica a las entradas que elegiste (por ejemplo, ya tienen precio de preventa).");
  return { promo, discount };
}

/**
 * Vista previa del descuento para el checkout, sin reservar nada: valida el código con lo que la persona
 * eligió y devuelve cuánto se descuenta. Al reservar se valida otra vez (puede haber cambiado).
 */
export async function previewPromo(input: {
  sessionId: string;
  items: { ticketTypeId: string; quantity: number; extraConsumption?: number }[];
  code: string;
  customerId?: string | null;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const types = await prisma.ticketType.findMany({
    where: { id: { in: input.items.map((i) => i.ticketTypeId) }, sessionId: input.sessionId },
    include: { session: { include: { event: { select: { id: true, organizationId: true } } } } },
  });
  if (types.length === 0 || input.items.length === 0) throw new DomainError("PROMO_INVALID", "Elige tus entradas y vuelve a aplicar el código.");
  const byId = new Map(types.map((t) => [t.id, t]));
  const lines: PromoOrderLine[] = input.items.flatMap((i) => {
    const t = byId.get(i.ticketTypeId);
    if (!t || i.quantity < 1) return [];
    const price = currentPrice(t, now);
    return [{ ticketTypeId: t.id, unitAmount: price.unitAmount, quantity: i.quantity, presaleDiscountActive: price.discountPercent !== null }];
  });
  const event = types[0]!.session.event;
  const { promo, discount } = await resolvePromo(prisma, {
    code: input.code,
    organizationId: event.organizationId,
    eventId: event.id,
    customerId: input.customerId,
    lines,
    now,
  });
  // El total de la vista previa incluye el consumo extra elegido (el descuento no lo toca).
  const extras = new Map(input.items.map((i) => [i.ticketTypeId, byId.get(i.ticketTypeId)?.extraConsumptionOptions.includes(i.extraConsumption ?? 0) ? (i.extraConsumption ?? 0) : 0]));
  const totals = orderTotals(lines.map((l) => ({ ...l, extraConsumption: extras.get(l.ticketTypeId) ?? 0 })), discount);
  return { code: promo.code, description: promo.description, discountType: promo.discountType, discountValue: promo.discountValue, ...totals };
}

// ───────────────────────── Administración (panel) ─────────────────────────

export type PromoInput = {
  code: string;
  description?: string;
  eventId?: string | null;
  discountType: PromoDiscountType;
  discountValue: number;
  combinableWithPresale?: boolean;
  maxUses?: number | null;
  maxUsesPerCustomer?: number | null;
  startsAt?: Date | null;
  endsAt?: Date | null;
  /** Cuenta de promotor dueña del código (la forma normal desde el panel). Su nombre se copia de la cuenta. */
  promoterId?: string | null;
  /** Solo para códigos antiguos sin cuenta: el panel ya no los crea. */
  promoterName?: string | null;
  commissionPercent?: number | null;
};

/**
 * Resuelve el promotor de un código: tiene que ser una cuenta de promotor activa de la organización o, si el código es de
 * un solo evento, del equipo del cliente y con ese evento asignado. Con cuenta, la comisión sale de su asignación por
 * evento (no del código), así que no se guarda un porcentaje aparte.
 */
async function resolvePromoter(organizationId: string, promoterId: string, eventId: string | null) {
  // (Misma consulta que findPromoter; no se importa de promoters.ts porque ese módulo ya depende de este.)
  const promoter = await prisma.staffUser.findFirst({
    where: {
      id: promoterId,
      active: true,
      OR: [
        { memberships: { some: { organizationId, role: "PROMOTER" } } },
        ...(eventId ? [{ memberships: { some: { role: "PROMOTER" as const } }, promoterEvents: { some: { eventId, event: { organizationId } } } }] : []),
      ],
    },
    select: { id: true, name: true },
  });
  if (!promoter) throw new DomainError("PROMO_INVALID", "Ese promotor no existe o no tiene cuenta activa: elige una cuenta de la lista.");
  return promoter;
}

function checkInput(input: PromoInput) {
  const fail = (message: string) => new DomainError("PROMO_INVALID", message);
  if (!isValidPromoCode(normalizePromoCode(input.code))) throw fail("El código debe tener de 3 a 24 letras, números, guiones o guion bajo.");
  if (input.discountType === "PERCENT" && !(Number.isInteger(input.discountValue) && input.discountValue >= 1 && input.discountValue <= 100)) {
    throw fail("El porcentaje debe ser un número entero de 1 a 100.");
  }
  if (input.discountType === "FIXED" && !(Number.isInteger(input.discountValue) && input.discountValue >= 1)) throw fail("El monto del descuento debe ser mayor que cero.");
  if (input.maxUses != null && input.maxUses < 1) throw fail("El máximo de usos debe ser al menos 1.");
  if (input.maxUsesPerCustomer != null && input.maxUsesPerCustomer < 1) throw fail("El máximo por persona debe ser al menos 1.");
  if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) throw fail("El código tiene que terminar después de empezar.");
  if (input.commissionPercent != null && (input.commissionPercent < 0 || input.commissionPercent > 100)) throw fail("La comisión debe estar entre 0 y 100%.");
}

/** Cuentas de promotor activas de la organización: la lista para elegir el promotor de un código. */
export function listPromoterAccounts(organizationId: string) {
  return prisma.staffUser.findMany({
    where: { active: true, memberships: { some: { organizationId, role: "PROMOTER" } } },
    orderBy: { name: "asc" },
    select: { id: true, name: true, email: true },
  });
}

export async function createPromoCode(organizationId: string, input: PromoInput, actorId: string) {
  checkInput(input);
  if (input.eventId) {
    const event = await prisma.event.findFirst({ where: { id: input.eventId, organizationId }, select: { id: true } });
    if (!event) throw new DomainError("NOT_FOUND", "Evento no encontrado.");
  }
  const promoter = input.promoterId ? await resolvePromoter(organizationId, input.promoterId, input.eventId ?? null) : null;
  try {
    const promo = await prisma.promoCode.create({
      data: {
        organizationId,
        eventId: input.eventId ?? null,
        code: normalizePromoCode(input.code),
        description: input.description?.trim() || null,
        discountType: input.discountType,
        discountValue: input.discountValue,
        combinableWithPresale: input.combinableWithPresale ?? false,
        maxUses: input.maxUses ?? null,
        maxUsesPerCustomer: input.maxUsesPerCustomer ?? null,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        promoterId: promoter?.id ?? null,
        promoterName: promoter ? promoter.name : input.promoterName?.trim() || null,
        commissionPercent: promoter ? null : (input.commissionPercent ?? null),
        createdById: actorId,
      },
    });
    await audit(prisma, { actorType: "staff", actorId, action: "promo.create", entity: "PromoCode", entityId: promo.id, data: { code: promo.code } });
    return promo;
  } catch (error) {
    if (isUniqueViolation(error)) throw new DomainError("DUPLICATE", "Ya existe un código igual en esta organización.");
    throw error;
  }
}

/**
 * Cambia límites, vigencia y promotor de un código. El código y el descuento ya no se editan si tiene usos:
 * cambiar el descuento a mitad de campaña haría inconsistentes los reportes.
 */
export async function updatePromoCode(
  organizationId: string,
  promoId: string,
  input: Pick<PromoInput, "description" | "maxUses" | "maxUsesPerCustomer" | "startsAt" | "endsAt" | "promoterId" | "promoterName" | "commissionPercent" | "combinableWithPresale">,
  actorId: string,
) {
  const promo = await prisma.promoCode.findFirst({ where: { id: promoId, organizationId } });
  if (!promo) throw new DomainError("NOT_FOUND", "Código no encontrado.");
  checkInput({ ...input, code: promo.code, discountType: promo.discountType, discountValue: promo.discountValue });
  // promoterId: una cuenta la liga; null la quita (el código queda sin promotor). Un código antiguo con solo nombre
  // y sin cuenta conserva su nombre hasta que se le elija una cuenta.
  const promoter = input.promoterId ? await resolvePromoter(organizationId, input.promoterId, promo.eventId) : null;
  const legacyName = !promo.promoterId && !promoter;
  const updated = await prisma.promoCode.update({
    where: { id: promo.id },
    data: {
      description: input.description?.trim() || null,
      maxUses: input.maxUses ?? null,
      maxUsesPerCustomer: input.maxUsesPerCustomer ?? null,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      ...(legacyName
        ? { promoterName: input.promoterName === undefined ? promo.promoterName : input.promoterName?.trim() || null, commissionPercent: input.commissionPercent ?? promo.commissionPercent }
        : { promoterId: promoter?.id ?? null, promoterName: promoter?.name ?? null, commissionPercent: null }),
      combinableWithPresale: input.combinableWithPresale ?? promo.combinableWithPresale,
    },
  });
  await audit(prisma, { actorType: "staff", actorId, action: "promo.update", entity: "PromoCode", entityId: promo.id });
  return updated;
}

export async function setPromoActive(organizationId: string, promoId: string, active: boolean, actorId: string) {
  const { count } = await prisma.promoCode.updateMany({ where: { id: promoId, organizationId }, data: { active } });
  if (count !== 1) throw new DomainError("NOT_FOUND", "Código no encontrado.");
  await audit(prisma, { actorType: "staff", actorId, action: active ? "promo.activate" : "promo.deactivate", entity: "PromoCode", entityId: promoId });
}

/** Cuánto vendió y descontó un código (solo órdenes pagadas) y cuántos usos tiene vigentes. */
async function promoStats(promoIds: string[], now: Date) {
  const redemptions = await prisma.promoRedemption.findMany({
    where: { promoCodeId: { in: promoIds }, order: COUNTED(now) },
    select: { promoCodeId: true, discountAmount: true, order: { select: { status: true, totalAmount: true, commissionAmount: true, _count: { select: { tickets: true } } } } },
  });
  const stats = new Map<string, { uses: number; paidUses: number; tickets: number; sales: number; discount: number; commissionAmount: number }>();
  for (const r of redemptions) {
    const s = stats.get(r.promoCodeId) ?? { uses: 0, paidUses: 0, tickets: 0, sales: 0, discount: 0, commissionAmount: 0 };
    s.uses += 1;
    if (r.order.status === "PAID" || r.order.status === "PARTIALLY_REFUNDED") {
      s.paidUses += 1;
      s.tickets += r.order._count.tickets;
      s.sales += r.order.totalAmount;
      s.discount += r.discountAmount;
      s.commissionAmount += r.order.commissionAmount;
    }
    stats.set(r.promoCodeId, s);
  }
  return stats;
}

export type PromoRow = Awaited<ReturnType<typeof listPromoCodes>>[number];

/** Códigos de una organización con sus números. `commission` = comisión del promotor sobre lo vendido (pagado). */
export const listPromoCodes = (organizationId: string, now = new Date()) => promoRows({ organizationId }, now);

/** Los códigos de un promotor: los de su organización y los que le dieron para un evento que iPass le opera. */
export const listPromoterCodes = (organizationId: string, promoterId: string, now = new Date()) =>
  promoRows({ promoterId, OR: [{ organizationId }, { event: teamEventWhere(organizationId) }] }, now);

async function promoRows(where: Prisma.PromoCodeWhereInput, now: Date) {
  const promos = await prisma.promoCode.findMany({
    where,
    orderBy: [{ active: "desc" }, { createdAt: "desc" }],
    include: { event: { select: { title: true } } },
  });
  const stats = await promoStats(promos.map((p) => p.id), now);
  return promos.map((p) => {
    const s = stats.get(p.id) ?? { uses: 0, paidUses: 0, tickets: 0, sales: 0, discount: 0, commissionAmount: 0 };
    // Con cuenta de promotor, la comisión es la que quedó guardada en cada orden (regla de su evento); los códigos
    // antiguos sin cuenta usan su porcentaje informativo.
    const commission = p.promoterId ? s.commissionAmount : p.commissionPercent ? Math.round((s.sales * p.commissionPercent) / 100) : 0;
    return { ...p, ...s, commission };
  });
}

/** Resumen por promotor (RRPP): usos, entradas, ventas, descuentos y comisión de todos sus códigos. */
export function summarizeByPromoter(rows: PromoRow[]) {
  const byPromoter = new Map<string, { promoter: string; promoterId: string | null; codes: number; paidUses: number; tickets: number; sales: number; discount: number; commission: number }>();
  for (const r of rows) {
    if (!r.promoterName) continue;
    const key = r.promoterId ?? `nombre:${r.promoterName}`;
    const s = byPromoter.get(key) ?? { promoter: r.promoterName, promoterId: r.promoterId, codes: 0, paidUses: 0, tickets: 0, sales: 0, discount: 0, commission: 0 };
    s.codes += 1;
    s.paidUses += r.paidUses;
    s.tickets += r.tickets;
    s.sales += r.sales;
    s.discount += r.discount;
    s.commission += r.commission;
    byPromoter.set(key, s);
  }
  return [...byPromoter.values()].toSorted((a, b) => b.sales - a.sales);
}

/** Un código con sus usos (quién, cuándo, cuánto descontó) para su pantalla de detalle. */
export async function getPromoDetail(organizationId: string, promoId: string, now = new Date()) {
  const promo = await prisma.promoCode.findFirst({
    where: { id: promoId, organizationId },
    include: { event: { select: { id: true, title: true } } },
  });
  if (!promo) return null;
  const [rows, redemptions] = await Promise.all([
    listPromoCodes(organizationId, now).then((all) => all.find((r) => r.id === promoId)!),
    prisma.promoRedemption.findMany({
      where: { promoCodeId: promoId },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: { order: { select: { code: true, status: true, buyerName: true, buyerEmail: true, totalAmount: true, currency: true, _count: { select: { tickets: true } } } } },
    }),
  ]);
  return { promo, stats: rows, redemptions };
}
