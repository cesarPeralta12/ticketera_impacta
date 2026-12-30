import QRCode from "qrcode";
import { entranceText, formatMoney, gateInfo, pickTicketBackground, signTicketPayload, signVoucherPayload, tableLabel, ticketBackgroundPath, TRANSFER_OFFER_HOURS, whenWhere, zonesText, type TicketBackground, type WhenWhere } from "@ticketera/core";
import {
  RESET_PASSWORD_MINUTES,
  VERIFY_EMAIL_HOURS,
  getOrderByCode,
  requestCustomerEmailVerification,
  requestCustomerPasswordReset,
  requireEnv,
} from "@ticketera/db";
import {
  passwordChangedMessage,
  resetPasswordMessage,
  sendEmailSafely,
  ticketsMessage,
  transferAcceptedMessage,
  transferOfferedMessage,
  verifyEmailMessage,
} from "@ticketera/mail";

const baseUrl = () => requireEnv("WEB_URL").replace(/\/$/, "");
const backgroundUrl = (background: { id: string } | null) => (background ? `${baseUrl()}${ticketBackgroundPath(background.id)}` : null);

/**
 * Envía (o reenvía) el correo para confirmar el email. `next`: a dónde vuelve después de confirmar (por ejemplo, la
 * compra que estaba haciendo); solo rutas del sitio.
 */
export async function sendVerificationEmail(customerId: string, next?: string): Promise<"sent" | "wait" | "verified" | "failed"> {
  const issued = await requestCustomerEmailVerification(customerId);
  if (issued.status === "ALREADY_VERIFIED") return "verified";
  if (issued.status !== "SENT") return "wait";
  const ok = await sendEmailSafely(
    verifyEmailMessage({
      to: issued.email,
      name: issued.name,
      link: `${baseUrl()}/cuenta/verificar?token=${issued.token}${next && next !== "/" && next.startsWith("/") && !next.startsWith("//") ? `&next=${encodeURIComponent(next)}` : ""}`,
      hours: VERIFY_EMAIL_HOURS,
    }),
  );
  return ok ? "sent" : "failed";
}

/** "Olvidé mi contraseña": envía el enlace si la cuenta existe. Quien lo pide nunca sabe si existía. */
export async function sendPasswordResetEmail(email: string) {
  const issued = await requestCustomerPasswordReset(email);
  if (issued.status !== "SENT") return;
  await sendEmailSafely(
    resetPasswordMessage({
      to: issued.email,
      name: issued.name,
      link: `${baseUrl()}/restablecer?token=${issued.token}`,
      minutes: RESET_PASSWORD_MINUTES,
    }),
  );
}

export async function sendPasswordChangedEmail(to: string, name: string) {
  await sendEmailSafely(passwordChangedMessage({ to, name }));
}

/**
 * Envía las entradas de una orden pagada al correo de la cuenta: el QR de cada entrada va como imagen
 * dentro del mensaje y un botón abre la versión actualizada en el sitio.
 */
export async function sendTicketsEmail(orderCode: string): Promise<boolean> {
  const order = await getOrderByCode(orderCode);
  if (!order || order.status !== "PAID" || order.tickets.length === 0) return false;
  const session = order.items[0]?.ticketType.session;
  if (!session) return false;
  const secret = requireEnv("TICKET_QR_SECRET");
  const gates = session.venue.accessPoints.map(gateInfo);

  const tickets = await Promise.all(
    order.tickets
      .filter((t) => t.status !== "CANCELLED")
      .map(async (t) => ({
        code: t.code,
        typeName: t.ticketType.name,
        entrance: entranceText(gates, t.ticketType.sectionId, t.ticketType.zones.map((z) => z.id)),
        includes: zonesText(t.ticketType.zones.map((z) => z.name)),
        seat: t.seat ? `${t.seat.section.name} · ${t.seat.label}` : null,
        // Solo si el tipo de entrada se lee por QR fijo: una entrada solo NFC o solo código de barras no lleva QR,
        // y una de QR dinámico se abre en el sitio (una imagen en el correo sería una foto fija).
        dynamicUrl: t.ticketType.qrMode === "DYNAMIC" ? `${baseUrl()}/entrada/${t.code}` : null,
        maxEntries: t.ticketType.maxEntries,
        backgroundUrl: backgroundUrl(pickTicketBackground(session.event.ticketBackgrounds, { sectionId: t.ticketType.sectionId, issuedAt: t.issuedAt })),
        qrPng: t.ticketType.qrMode !== "DYNAMIC" && t.ticketType.accessMethods.includes("QR")
          ? await QRCode.toBuffer(await signTicketPayload(t.code, secret), { type: "png", margin: 1, width: 400, errorCorrectionLevel: "M" })
          : null,
      })),
  );
  // QR de consumo (boliche): uno por mesa o entrada con trago, sin repetir por persona.
  const credits = new Map<string, NonNullable<(typeof order.tickets)[number]["credit"]> & { typeName: string }>();
  for (const t of order.tickets) {
    if (t.status !== "CANCELLED" && t.creditId && t.credit && t.credit.amount > 0 && !credits.has(t.creditId)) credits.set(t.creditId, { ...t.credit, typeName: t.ticketType.name });
  }
  const vouchers = await Promise.all(
    [...credits.values()].map(async (c) => ({
      code: c.code,
      label: tableLabel(c.typeName, c.tableNumber, c.seat?.label) ?? c.typeName,
      amount: formatMoney(c.amount, c.currency),
      extra: c.extraAmount > 0 ? formatMoney(c.extraAmount, c.currency) : null,
      qrPng: await QRCode.toBuffer(await signVoucherPayload(c.code, secret), { type: "png", margin: 1, width: 400, errorCorrectionLevel: "M" }),
    })),
  );
  return sendEmailSafely(
    ticketsMessage({
      to: order.buyerEmail,
      buyerName: order.buyerName,
      vouchers,
      eventTitle: session.event.title,
      startsAt: session.startsAt,
      timezone: session.venue.timezone,
      venueName: session.venue.name,
      orderCode: order.code,
      orderUrl: `${baseUrl()}/orden/${order.code}`,
      tickets,
      whenWhere: whenWhere({ session, venue: session.venue, event: session.event }),
    }),
  );
}

type TransferTicket = {
  code: string;
  typeName: string;
  accessMethods: ("QR" | "BARCODE" | "NFC")[];
  qrMode: "STATIC" | "DYNAMIC";
  seat: string | null;
  eventTitle: string;
  startsAt: Date;
  venueName: string;
  timezone: string;
  entrance?: string | null;
  whenWhere?: WhenWhere;
  /** Ingresos que permite (1 = sin reingreso, 0 = sin límite). */
  maxEntries?: number;
  /** Fondo que el organizador puso a esta entrada. */
  background: TicketBackground | null;
};

/** Avisa a la persona a quien le ofrecieron una entrada. */
export async function sendTransferOfferedEmail(offer: { ticket: TransferTicket; from: { name: string }; to: { name: string; email: string } }) {
  await sendEmailSafely(
    transferOfferedMessage({
      to: offer.to.email,
      name: offer.to.name,
      fromName: offer.from.name,
      eventTitle: offer.ticket.eventTitle,
      startsAt: offer.ticket.startsAt,
      timezone: offer.ticket.timezone,
      venueName: offer.ticket.venueName,
      typeName: offer.ticket.typeName,
      seat: offer.ticket.seat,
      link: `${baseUrl()}/mis-entradas`,
      hours: TRANSFER_OFFER_HOURS,
    }),
  );
}

/**
 * La transferencia se aceptó: quien la recibe obtiene su entrada con el QR NUEVO por correo y quien la
 * ofreció recibe la confirmación (su QR anterior ya no vale).
 */
export async function sendTransferAcceptedEmails(done: {
  ticket: TransferTicket;
  from: { name: string; email: string };
  to: { name: string; email: string };
}) {
  const secret = requireEnv("TICKET_QR_SECRET");
  const dynamic = done.ticket.qrMode === "DYNAMIC";
  const qrPng = !dynamic && done.ticket.accessMethods.includes("QR")
    ? await QRCode.toBuffer(await signTicketPayload(done.ticket.code, secret), { type: "png", margin: 1, width: 400, errorCorrectionLevel: "M" })
    : null;
  await sendEmailSafely(
    ticketsMessage({
      to: done.to.email,
      buyerName: done.to.name,
      eventTitle: done.ticket.eventTitle,
      startsAt: done.ticket.startsAt,
      timezone: done.ticket.timezone,
      venueName: done.ticket.venueName,
      orderUrl: `${baseUrl()}/mis-entradas`,
      whenWhere: done.ticket.whenWhere,
      tickets: [
        {
          code: done.ticket.code,
          typeName: done.ticket.typeName,
          seat: done.ticket.seat,
          entrance: done.ticket.entrance,
          qrPng,
          dynamicUrl: dynamic ? `${baseUrl()}/entrada/${done.ticket.code}` : null,
          maxEntries: done.ticket.maxEntries,
          backgroundUrl: backgroundUrl(done.ticket.background),
        },
      ],
    }),
  );
  await sendEmailSafely(
    transferAcceptedMessage({
      to: done.from.email,
      name: done.from.name,
      toName: done.to.name,
      eventTitle: done.ticket.eventTitle,
      typeName: done.ticket.typeName,
    }),
  );
}
