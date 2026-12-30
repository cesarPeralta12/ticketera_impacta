import type { ReactNode } from "react";
import { TICKET_BACKGROUND_INK as INK, isWideBackground, ticketBackgroundLayers } from "@ticketera/core";

/** El fondo de una entrada ya con su dirección completa (o un archivo todavía sin subir). */
export type TicketPicture = { src: string; width: number; height: number };

/** Color de los textos secundarios, que quien va adentro toma con `text-[var(--t-muted)]`. */
const mutedInk = (muted: string) => ({ "--t-muted": muted }) as Record<string, string>;

/**
 * La entrada con el diseño del evento, como la ve el comprador (mismas medidas que TicketFace en la web): la usan la
 * muestra de «Diseño» y la entrada a todo color de boletería. Sin imagen, el boleto claro de iPass.
 */
export function TicketArt({ picture, children, className = "" }: { picture: TicketPicture | null; children: ReactNode; className?: string }) {
  if (!picture) {
    return (
      <div className={`overflow-hidden rounded-2xl bg-[#F5F6F8] p-5 text-center text-[#192438] ${className}`} style={{ printColorAdjust: "exact", ...mutedInk("#60718B") }}>
        {children}
      </div>
    );
  }
  const wide = isWideBackground(picture);
  const layers = ticketBackgroundLayers(picture.src);
  return (
    <div
      className={`relative isolate overflow-hidden rounded-2xl text-center ${className}`}
      // Sin esto el navegador no imprime las imágenes ni los colores de fondo.
      style={{ backgroundColor: INK.base, color: INK.ink, printColorAdjust: "exact", ...mutedInk(INK.muted) }}
    >
      {wide ? (
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element -- puede ser un archivo aún sin subir */}
          <img src={picture.src} alt="" className="block h-auto w-full" />
          <div className="absolute inset-x-0 bottom-0 h-1/3" style={{ background: `linear-gradient(to bottom, transparent, ${INK.base})` }} />
        </div>
      ) : (
        <>
          <div style={layers.back} />
          <div style={layers.top} />
          <div style={layers.foot} />
        </>
      )}
      <div style={wide ? undefined : layers.data}>
        <div className="px-5 pb-5 pt-2">{children}</div>
      </div>
    </div>
  );
}
