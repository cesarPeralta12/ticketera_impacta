import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { code128Svg, entranceText, formatCode, formatClock, formatDateTime, formatMoney, gateInfo, pickTicketBackground, reentryText, tableLabel, ticketBackgroundPath, whenWhere, zonesText } from "@ticketera/core";
import { BOX_OFFICE_BUYER, getOrderByCode, prisma, requireEnv } from "@ticketera/db";
import { IpassLogo } from "@/components/ipass-logo";
import { PrintButton } from "@/components/print-button";
import { TicketArt } from "@/components/ticket-art";
import { ticketQrSvg, voucherQrSvg } from "@/lib/qr";
import { ROLES, requireStaff, workEvents } from "@/lib/session";

export const metadata: Metadata = { title: "Ticket" };

type Props = { params: Promise<{ code: string }>; searchParams: Promise<{ formato?: string }> };

type PaperFormat = "termico" | "a4" | "carta" | "color";

const FORMAT_LABEL: Record<PaperFormat, string> = { termico: "Térmico 80 mm", a4: "A4", carta: "Carta", color: "A todo color" };

/**
 * Tamaño de hoja al imprimir o "Guardar como PDF". Chrome ignora `size: 80mm auto` (el alto no puede ser
 * "auto") y cae en Carta, así que el ticket térmico lleva un alto fijo: una entrada por hoja de 80 × 150 mm.
 */
const PAGE_CSS: Record<PaperFormat, string> = {
  termico: "@page { size: 80mm 150mm; margin: 3mm; }",
  a4: "@page { size: A4; margin: 12mm; }",
  carta: "@page { size: letter; margin: 12mm; }",
  // Sin tamaño: en la hoja que tenga la impresora a color.
  color: "@page { margin: 10mm; }",
};

const METHOD_LABEL: Record<string, string> = { pos_efectivo: "Efectivo", pos_qr: "QR", pos_tarjeta: "Tarjeta" };

/** Ticket de boletería: uno por entrada, con su QR, para impresora térmica de 80 mm, A4 o carta, o a todo color con el diseño del evento. */
export default async function PosTicketPage({ params, searchParams }: Props) {
  await connection();
  const staff = await requireStaff(ROLES.pos);
  const order = await getOrderByCode((await params).code.toUpperCase());
  const session = order?.items[0]?.ticketType.session;
  if (!order || !session || order.channel !== "POS") notFound();
  // De un evento en el que trabaja esta cuenta (de su organización, o de iPass si se lo opera a la suya).
  if ((await prisma.event.count({ where: { id: session.event.id, ...workEvents(staff) } })) === 0) notFound();
  const requested = (await searchParams).formato;
  const format: PaperFormat = requested === "a4" || requested === "carta" || requested === "color" ? requested : "termico";
  // Térmico = un ticket por hoja de 80 mm; los demás = varios tickets por hoja.
  const sheet = format !== "termico";
  const color = format === "color";
  const webBase = requireEnv("WEB_URL").replace(/\/+$/, "");
  const cashier = order.issuedById
    ? await prisma.staffUser.findUnique({ where: { id: order.issuedById }, select: { name: true } })
    : null;
  const payment = order.payments.find((p) => p.status === "APPROVED");
  const tz = session.venue.timezone;
  const ww = whenWhere({ session, venue: session.venue, event: session.event });
  // QR de consumo: uno por mesa o entrada con trago (no uno por persona), en su propio ticket.
  const vouchers = await Promise.all(
    [...new Map(order.tickets.filter((t) => t.creditId && t.credit && t.credit.amount > 0).map((t) => [t.creditId, t])).values()].map(async (t) => ({
      id: t.creditId!,
      code: t.credit!.code,
      amount: t.credit!.amount,
      currency: t.credit!.currency,
      label: tableLabel(t.ticketType.name, t.credit!.tableNumber, t.credit!.seat?.label) ?? t.ticketType.name,
      qr: await voucherQrSvg(t.credit!.code),
    })),
  );
  const tickets = await Promise.all(
    order.tickets.map(async (t) => {
      const background = color ? pickTicketBackground(session.event.ticketBackgrounds, { sectionId: t.ticketType.sectionId, issuedAt: t.issuedAt }) : null;
      return {
        ...t,
        picture: background && { src: `${webBase}${ticketBackgroundPath(background.id)}`, width: background.width, height: background.height },
        qr: t.ticketType.accessMethods.includes("QR") ? await ticketQrSvg(t.code) : null,
        // Código de barras: lo lee cualquier lector láser, ideal para el ticket térmico.
        barcode: t.ticketType.accessMethods.includes("BARCODE") ? code128Svg(t.code, { height: 48 }) : null,
        price: order.items.find((i) => i.id === t.orderItemId)?.unitAmount ?? 0,
        entrance: entranceText(
          session.venue.accessPoints.map(gateInfo),
          t.ticketType.sectionId,
          t.ticketType.zones.map((z) => z.id),
        ),
        includes: zonesText(t.ticketType.zones.map((z) => z.name)),
      };
    }),
  );
  const buyer = order.buyerName === BOX_OFFICE_BUYER.name ? null : order.buyerName;
  const paper = sheet
    ? "break-inside-avoid rounded-lg border border-dashed border-[#9a9c92] p-5"
    : "w-[74mm] rounded-md border border-[var(--border)] p-3 shadow-sm print:break-after-page print:last:break-after-auto print:rounded-none print:border-0 print:p-0 print:shadow-none";
  /** Encabezado: el logo de iPass (en negro para la térmica) y, si vende otro organizador, su nombre. */
  const brand = (tone: "negro" | "color" | "blanco") => (
    <>
      <IpassLogo tone={tone} className="mx-auto h-[7mm] w-auto" />
      {!staff.organization.isPlatform && <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.2em]">{staff.organization.name}</p>}
    </>
  );
  /** Línea de corte. El color va en el estilo: la regla general de bordes del panel la dejaría en gris claro, que la térmica casi no imprime. */
  const line = <div className="my-2 border-t border-dashed" style={{ borderColor: "currentColor" }} />;
  /** Sobre una imagen, el QR y el código de barras van en un recuadro blanco: así el lector los separa del fondo. */
  const onWhite = (picture: unknown) => (picture ? "overflow-hidden rounded-xl bg-white p-2" : "");

  return (
    <div className="space-y-6">
      {/* Papel del ticket: rollo térmico de 80 mm (un ticket por corte) o A4. */}
      <style>{PAGE_CSS[format]}</style>

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <p className="eyebrow">Venta {formatCode(order.code)}</p>
          <h1 className="text-2xl font-semibold tracking-tight">Venta registrada</h1>
          <p className="text-sm text-[var(--ink-muted)]">
            {tickets.length} entrada(s) · {formatMoney(order.totalAmount, order.currency)} ·{" "}
            {METHOD_LABEL[payment?.provider ?? ""] ?? "—"}
          </p>
          {color && tickets.some((t) => !t.picture) && (
            <p className="mt-1 text-sm text-[var(--warn)]">Estas entradas salen sin imagen: el diseño del evento se sube en su función, pestaña «Diseño».</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex overflow-hidden rounded-md border border-[var(--border)] text-xs" role="group" aria-label="Formato de papel">
            {(Object.keys(FORMAT_LABEL) as PaperFormat[]).map((f) => (
              <Link
                key={f}
                href={f === "termico" ? "?" : `?formato=${f}`}
                className={`px-3 py-2 ${f === format ? "bg-[var(--ink)] text-white" : "bg-[var(--surface)] hover:bg-[var(--surface-2)]"}`}
              >
                {FORMAT_LABEL[f]}
              </Link>
            ))}
          </div>
          <Link href={`/boleteria/${session.id}`} className="btn">
            Nueva venta
          </Link>
          <PrintButton label="Imprimir ticket" />
        </div>
      </div>

      <ul className={sheet ? "grid grid-cols-2 gap-4 print:gap-3" : "flex flex-col items-center gap-4 print:block"}>
        {tickets.map((t, i) => {
          const body = (
            <>
              {brand(t.picture ? "blanco" : color ? "color" : "negro")}
              <p className="mt-1 text-base font-bold leading-tight">{session.event.title}</p>
              <p className="text-xs">{formatDateTime(session.startsAt, tz)}</p>
              {(ww.when.doors || ww.when.lastEntry) && <p className="text-[10px]">{[ww.when.doors, ww.when.lastEntry].filter(Boolean).join(" · ")}</p>}
              <p className="text-xs">{session.venue.name}</p>
              {ww.place.address && <p className="text-[10px]">{ww.place.address}</p>}
              {ww.conditions.length > 0 && <p className="text-[10px] font-semibold">{ww.conditions.slice(0, 2).join(" · ")}</p>}
              {line}
              <p className="text-sm font-semibold">{t.ticketType.name}</p>
              {t.seat && (
                <p className="text-sm font-bold">
                  {t.seat.section.name} · {t.seat.label}
                </p>
              )}
              {t.ticketType.kind === "TABLE" && t.credit && (
                <p className="text-sm font-bold">
                  {tableLabel(t.ticketType.name, t.credit.tableNumber, t.credit.seat?.label)} · {t.ticketType.peoplePerUnit} personas
                </p>
              )}
              {t.credit && t.credit.amount > 0 && (
                <p className="text-xs font-semibold">
                  Consumo incluido{t.ticketType.kind === "TABLE" ? " de la mesa" : ""}: {formatMoney(t.credit.amount, t.credit.currency)} · ver su QR de consumo
                </p>
              )}
              {t.ticketType.entryUntil && <p className="text-xs font-semibold">Válida para entrar hasta las {formatClock(t.ticketType.entryUntil, tz)}</p>}
              {t.entrance && <p className="mt-1 text-sm font-bold">{t.entrance}</p>}
              {t.includes && <p className="text-sm font-bold">{t.includes}</p>}
              {t.qr && <div className={`mx-auto my-2 w-[46mm] ${onWhite(t.picture)}`} dangerouslySetInnerHTML={{ __html: t.qr }} />}
              {t.barcode && (
                <div className={`mx-auto my-2 w-[60mm] [&>svg]:h-auto [&>svg]:w-full ${onWhite(t.picture)}`} dangerouslySetInnerHTML={{ __html: t.barcode }} />
              )}
              {t.ticketType.accessMethods.includes("NFC") && !t.qr && !t.barcode && (
                <p className="my-2 text-xs font-semibold">Se lee por NFC</p>
              )}
              <p className="font-mono text-sm tracking-wider">{formatCode(t.code)}</p>
              <p className="text-[10px]">
                Entrada {i + 1} de {tickets.length} · {formatMoney(t.price, order.currency)}
              </p>
              {buyer && <p className="text-[10px]">{buyer}</p>}
              {line}
              <p className="text-[10px] leading-snug">
                Venta {formatCode(order.code)} · {METHOD_LABEL[payment?.provider ?? ""] ?? "—"}
                <br />
                {order.paidAt && formatDateTime(order.paidAt, tz)} · Cajero: {cashier?.name ?? "—"}
                <br />
                {reentryText(t.ticketType.maxEntries)
                  ? `${reentryText(t.ticketType.maxEntries)}: al salir y al volver, haz leer tu QR en la puerta. No la compartas.`
                  : "Válida para un ingreso. No la compartas: el QR se anula al entrar."}
              </p>
            </>
          );
          return color ? (
            <li key={t.id} className="break-inside-avoid">
              <TicketArt picture={t.picture}>{body}</TicketArt>
            </li>
          ) : (
            <li key={t.id} className={`bg-white text-center text-[#14181b] ${paper}`}>
              {body}
            </li>
          );
        })}
        {vouchers.map((v) => (
          <li key={`consumo-${v.id}`} className={`bg-white text-center text-[#14181b] ${paper}`}>
            {brand("negro")}
            <p className="mt-1 text-base font-bold leading-tight">QR DE CONSUMO</p>
            <p className="text-xs">{session.event.title}</p>
            <p className="text-xs">{formatDateTime(session.startsAt, tz)}</p>
            {line}
            <p className="text-sm font-bold">{v.label}</p>
            <p className="text-lg font-bold">{formatMoney(v.amount, v.currency)}</p>
            <div className="mx-auto my-2 w-[46mm]" dangerouslySetInnerHTML={{ __html: v.qr }} />
            <p className="font-mono text-sm tracking-wider">{formatCode(v.code)}</p>
            <p className="text-[10px] leading-snug">Entrégalo en la barra. Se lee una sola vez: no lo compartas ni lo fotografíes.</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
