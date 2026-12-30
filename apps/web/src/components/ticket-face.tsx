import type { CSSProperties, ReactNode } from "react";
import { TICKET_BACKGROUND_INK as INK, isWideBackground, ticketBackgroundLayers, ticketBackgroundPath, type TicketBackground } from "@ticketera/core";

/** Colores de los textos de la entrada: los toma quien va adentro con `text-[var(--t-…)]`. */
const PLAIN = { "--t-ink": "#192438", "--t-muted": "#60718B", "--t-green": "#16846C", "--t-amber": "#B77900", "--t-red": "#C62842" } as CSSProperties;
const OVER_IMAGE = { "--t-ink": INK.ink, "--t-muted": INK.muted, "--t-green": INK.green, "--t-amber": INK.amber, "--t-red": "#FFC2CB", color: INK.ink, backgroundColor: INK.base } as CSSProperties;

/**
 * La cara de la entrada digital (los datos y el QR). Sin fondo es el boleto claro de siempre; con el fondo que puso el
 * organizador, la imagen va detrás y los datos encima, sobre una capa oscura: queda a la vista arriba y al pie. Una imagen
 * apaisada se ve entera arriba.
 */
export function TicketFace({ background, children, className = "px-5 pt-5" }: { background: TicketBackground | null; children: ReactNode; className?: string }) {
  if (!background) {
    return (
      <div className={className} style={PLAIN}>
        {children}
      </div>
    );
  }
  const src = ticketBackgroundPath(background.id);
  const wide = isWideBackground(background);
  const layers = ticketBackgroundLayers(src);
  return (
    <div className="relative isolate flex flex-1 flex-col overflow-hidden" style={OVER_IMAGE} data-ticket-background={wide ? "apaisado" : "vertical"}>
      {wide ? (
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element -- imagen propia, ya achicada al subirla */}
          <img src={src} alt="" width={background.width} height={background.height} className="block h-auto w-full" />
          <div className="absolute inset-x-0 bottom-0 h-1/3" style={{ background: `linear-gradient(to bottom, transparent, ${INK.base})` }} />
        </div>
      ) : (
        <>
          <div style={layers.back} />
          <div style={layers.top} />
          <div style={layers.foot} />
        </>
      )}
      {/* El espacio de las franjas va por fuera: los porcentajes se miden sobre el ancho de la entrada. */}
      <div className="flex-1" style={wide ? undefined : layers.data}>
        <div className="px-5 pb-5 pt-2">{children}</div>
      </div>
    </div>
  );
}

/** La tarjeta en la lista: con fondo, la cara llena el alto de la fila (sin una franja clara vacía al pie). */
export const ticketCardClass = (background: TicketBackground | null) => `overflow-hidden rounded-2xl bg-[#F5F6F8] text-center text-[#192438] ${background ? "flex flex-col" : ""}`;

/** El QR sobre blanco: con fondo lleva un margen blanco más ancho, para que el lector lo separe de la imagen. */
export const qrBoxClass = (background: TicketBackground | null) => (background ? "overflow-hidden rounded-xl bg-white p-2" : "");

/** Lo que va debajo de la cara (descargar, transferir): siempre sobre el boleto claro. */
export const ticketActionsClass = (background: TicketBackground | null) => `px-5 pb-5 ${background ? "pt-2 empty:hidden" : ""}`;
