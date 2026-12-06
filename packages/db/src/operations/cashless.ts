/**
 * Integración con el sistema cashless (cashless.proshop.lat), contrato v1. El contrato vive en el repositorio de cashless
 * (docs/integracion-ipass.md) y es la fuente de verdad; aquí está el lado de iPass:
 *
 *  - el evento con «Usa cashless» en el formato del contrato (aviso firmado y lista para sincronizar), con sus
 *    funciones y sus tipos de entrada;
 *  - la firma del aviso (HMAC-SHA256 de `fecha.cuerpo`) y su envío, que dice si conviene reintentar;
 *  - la clave de cashless en los pedidos que llegan (comparación de tiempo constante);
 *  - la consulta de una entrada para el canje por manilla: solo mira, no marca la entrada ni cuenta un ingreso.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  deriveTicketKey,
  formatCode,
  parseDynamicPayload,
  parseManualWithOtp,
  parseTicketPayload,
  printedOpensDoor,
  verifyDynamicOtp,
  verifyDynamicPayload,
  type PrintStateName,
} from "@ticketera/core";
import type { EventStatus, Prisma } from "../generated/prisma/client";
import { prisma } from "../client";
import { findExternalTicket } from "./access";
import { BOX_OFFICE_BUYER } from "./sales";
import { requireEnv } from "./shared";

/** Una función (fecha) del evento, como la recibe cashless. */
export type CashlessFunction = {
  id: string;
  inicio: string;
  fin: string | null;
  recinto: string;
  ciudad: string | null;
  cancelada: boolean;
};

/** Un tipo de entrada del evento: cashless arma con él un tipo de cliente y lo reconoce por el id aunque cambie el nombre. */
export type CashlessTicketType = { id: string; nombre: string };

/** El evento completo, igual en el aviso y en la lista. */
export type CashlessEvent = {
  id: string;
  titulo: string;
  estado: EventStatus;
  cashless: boolean;
  moneda: string;
  organizador: { id: string; nombre: string };
  funciones: CashlessFunction[];
  /** Todos los tipos de entrada de todas sus funciones (también agotados, ocultos o sin venta); [] si no tiene. */
  tiposEntrada: CashlessTicketType[];
};

/** Como en la página del evento; a igual orden, el que se creó primero. */
const TICKET_TYPE_ORDER: Prisma.TicketTypeOrderByWithRelationInput[] = [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }];

const eventSelect = {
  id: true,
  title: true,
  status: true,
  cashless: true,
  organization: { select: { id: true, name: true, currency: true } },
  sessions: {
    orderBy: { startsAt: "asc" },
    select: {
      id: true,
      startsAt: true,
      endsAt: true,
      cancelledAt: true,
      venue: { select: { name: true, city: true } },
      ticketTypes: { orderBy: TICKET_TYPE_ORDER, select: { id: true, name: true } },
    },
  },
} as const;

type EventRow = {
  id: string;
  title: string;
  status: EventStatus;
  cashless: boolean;
  organization: { id: string; name: string; currency: string };
  sessions: {
    id: string;
    startsAt: Date;
    endsAt: Date | null;
    cancelledAt: Date | null;
    venue: { name: string; city: string | null };
    ticketTypes: { id: string; name: string }[];
  }[];
};

function toCashlessEvent(e: EventRow): CashlessEvent {
  return {
    id: e.id,
    titulo: e.title,
    estado: e.status,
    cashless: e.cashless,
    moneda: e.organization.currency,
    organizador: { id: e.organization.id, nombre: e.organization.name },
    funciones: e.sessions.map((s) => ({
      id: s.id,
      inicio: s.startsAt.toISOString(),
      fin: s.endsAt?.toISOString() ?? null,
      recinto: s.venue.name,
      ciudad: s.venue.city?.trim() || null,
      cancelada: s.cancelledAt !== null,
    })),
    // En el orden de las funciones y, dentro de cada una, en el de la página del evento.
    tiposEntrada: e.sessions.flatMap((s) => s.ticketTypes.map((t) => ({ id: t.id, nombre: t.name }))),
  };
}

/** El evento en el formato del contrato (tenga o no «Usa cashless»), o null si ya no existe. */
export async function cashlessEvent(eventId: string): Promise<CashlessEvent | null> {
  const e = await prisma.event.findUnique({ where: { id: eventId }, select: eventSelect });
  return e ? toCashlessEvent(e) : null;
}

/** Cuánto tiempo sigue en la lista un evento cancelado. */
const CANCELLED_LISTED_MS = 90 * 86_400_000;

/** Todos los eventos con «Usa cashless», incluidos los cancelados de los últimos 90 días (botón «Sincronizar con iPass»). */
export async function listCashlessEvents(now = new Date()): Promise<CashlessEvent[]> {
  const rows = await prisma.event.findMany({
    where: {
      cashless: true,
      OR: [{ status: { not: "CANCELLED" } }, { updatedAt: { gte: new Date(now.getTime() - CANCELLED_LISTED_MS) } }],
    },
    orderBy: { createdAt: "asc" },
    select: eventSelect,
  });
  return rows.map(toCashlessEvent);
}

// ── Aviso firmado ──

/** Firma del aviso: `sha256=` + HMAC-SHA256 en hex, con la clave compartida, de `X-Ipass-Fecha` + "." + el cuerpo exacto. */
export function cashlessSignature(secret: string, fecha: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${fecha}.${body}`).digest("hex")}`;
}

/** Esperas entre intentos cuando cashless no responde o responde 5xx: 1, 5 y 30 minutos. */
export const CASHLESS_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;

export type CashlessDelivery = { status: number | null; retry: boolean };

/**
 * Manda el aviso de un evento una vez. `retry`: true si cashless no respondió o respondió 5xx (vale la pena volver a
 * intentar: el aviso es idempotente); un 401 (clave u hora) o un 400 (cuerpo) no se arreglan reintentando.
 */
export async function deliverCashlessNotice(input: {
  url: string;
  secret: string;
  event: CashlessEvent;
  fetch?: typeof fetch;
  now?: number;
  timeoutMs?: number;
}): Promise<CashlessDelivery> {
  const body = JSON.stringify(input.event);
  const fecha = String(input.now ?? Date.now());
  try {
    const res = await (input.fetch ?? fetch)(`${input.url.replace(/\/+$/, "")}/api/integracion/ipass/eventos`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ipass-Fecha": fecha, "X-Ipass-Firma": cashlessSignature(input.secret, fecha, body) },
      body,
      signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
    });
    return { status: res.status, retry: res.status >= 500 };
  } catch {
    return { status: null, retry: true };
  }
}

// ── Pedidos de cashless ──

/** ¿`Authorization: Bearer <clave>` trae la clave compartida? Sin clave configurada, nunca. Tiempo constante. */
export function cashlessKeyMatches(authorization: string | null | undefined, secret: string | null | undefined): boolean {
  if (!secret) return false;
  const given = /^Bearer\s+(.+)$/i.exec(authorization?.trim() ?? "")?.[1] ?? "";
  if (!given) return false;
  // Se comparan los resúmenes (mismo largo siempre): ni el largo de la clave se filtra por el tiempo de respuesta.
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(secret));
}

export type CashlessTicketAnswer =
  | {
      status: 200;
      body: {
        valida: boolean;
        codigo: string | null;
        motivo: string | null;
        titular: { nombre: string; doc: string | null; email: string | null } | null;
        tipoEntrada: string | null;
        funcion: { id: string; inicio: string } | null;
      };
    }
  | { status: 404; body: { valida: false; motivo: "No existe" } };

const NOT_FOUND: CashlessTicketAnswer = { status: 404, body: { valida: false, motivo: "No existe" } };
const rejected = (motivo: string, codigo: string | null): CashlessTicketAnswer => ({
  status: 200,
  body: { valida: false, codigo, motivo, titular: null, tipoEntrada: null, funcion: null },
});

/**
 * Canje en cashless: ¿lo leído es una entrada válida de este evento? Se lee igual que en la puerta (QR firmado, QR
 * dinámico vigente, código escrito, con o sin guiones, o el código de un tercero importado). Solo consulta: no marca la
 * entrada ni cuenta un ingreso; «una entrada, una manilla» lo controla cashless.
 */
export async function checkCashlessTicket(eventId: string, raw: string, now = new Date()): Promise<CashlessTicketAnswer> {
  const input = raw.trim();
  if (!input || input.length > 500) return NOT_FOUND;
  const secret = requireEnv("TICKET_QR_SECRET");
  const dynamic = input.startsWith("TK2.") ? parseDynamicPayload(input) : null;
  const otp = dynamic ? null : parseManualWithOtp(input);
  const statik = dynamic || otp ? null : await parseTicketPayload(input, secret);
  const code = dynamic?.code ?? otp?.code ?? (statik?.ok ? statik.code : null);

  const include = {
    session: { select: { id: true, eventId: true, startsAt: true, cancelledAt: true } },
    ticketType: { select: { name: true, qrMode: true, entryUntil: true } },
    order: { select: { status: true, buyerName: true, buyerDocument: true, buyerEmail: true } },
    customer: { select: { email: true } },
    printBatch: { select: { mode: true } },
  } as const;
  let ticket = code ? await prisma.ticket.findUnique({ where: { code }, include }) : null;
  if (!ticket && !dynamic && eventId) {
    // Un código de otro proveedor importado al evento (sus reglas de limpieza son por evento).
    const session = await prisma.eventSession.findFirst({ where: { eventId }, orderBy: { startsAt: "asc" }, select: { id: true } });
    const external = session ? await findExternalTicket(session.id, input) : null;
    ticket = external ? await prisma.ticket.findUnique({ where: { id: external.id }, include }) : null;
  }
  if (!ticket) return NOT_FOUND;

  const codigo = formatCode(ticket.code);
  if (ticket.session.eventId !== eventId) return rejected("Otro evento", codigo);

  // Una entrada de QR dinámico se canjea con su QR vigente (o su código con la clave del momento), como en la puerta:
  // una captura vieja no sirve. Un QR dinámico de una entrada que no lo es, tampoco.
  if (ticket.ticketType.qrMode === "DYNAMIC") {
    const key = await deriveTicketKey(secret, ticket.code);
    const fresh = dynamic
      ? (await verifyDynamicPayload(key, dynamic, now.getTime())) === "OK"
      : otp
        ? await verifyDynamicOtp(key, ticket.code, otp.otp, now.getTime())
        : false;
    if (!fresh) return rejected("QR vencido: muestra el QR en vivo", codigo);
  } else if (dynamic) {
    return rejected("QR no válido", codigo);
  }

  if (ticket.status === "CANCELLED" || ticket.printState === "VOID") return rejected(ticket.expiredAt ? "Vencida" : "Anulada", codigo);
  if (ticket.order.status === "PENDING_PAYMENT") return rejected("No pagada", codigo);
  if (ticket.printBatch && !printedOpensDoor(ticket.printBatch.mode, (ticket.printState ?? "STOCK") as PrintStateName)) {
    return rejected("No pagada", codigo);
  }
  if (ticket.session.cancelledAt) return rejected("Función cancelada", codigo);
  if (ticket.ticketType.entryUntil && ticket.ticketType.entryUntil <= now) return rejected("Vencida", codigo);

  const email = ticket.customer?.email ?? ticket.order.buyerEmail;
  return {
    status: 200,
    body: {
      valida: true,
      codigo,
      motivo: null,
      titular: {
        nombre: ticket.holderName ?? ticket.order.buyerName,
        doc: ticket.holderDocument ?? ticket.order.buyerDocument ?? null,
        // La boletería sin correo guarda uno de relleno: no es de la persona.
        email: email && email !== BOX_OFFICE_BUYER.email ? email : null,
      },
      tipoEntrada: ticket.ticketType.name,
      funcion: { id: ticket.session.id, inicio: ticket.session.startsAt.toISOString() },
    },
  };
}
