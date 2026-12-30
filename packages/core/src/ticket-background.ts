/**
 * Fondo de la entrada digital: la imagen que el organizador pone detrás de la entrada que el comprador ve en la web,
 * descarga a su celular y recibe por correo. Es de un evento: una para todas sus entradas y, si quiere, otra por sección.
 * (El diseño de las impresas es otra cosa: TicketArt.)
 */

/** Lado mayor (px) y peso al que el navegador achica el fondo antes de mandarlo: lo carga cada comprador en su celular. */
export const TICKET_BACKGROUND_MAX_SIDE = 1920;

export type TicketBackground = {
  id: string;
  sectionId: string | null;
  width: number;
  height: number;
  /** Desde cuándo vale: solo para las entradas emitidas a partir de ahí. Null: para todas, también las ya vendidas. */
  validFrom: Date | null;
};

/** Dirección del fondo en la web, sin dominio. Cada subida es una imagen nueva, así que nunca cambia de contenido. */
export const ticketBackgroundPath = (id: string) => `/imagenes/entrada/${id}`;

/**
 * El fondo de una entrada: el de su sección o, si no tiene, el de todo el evento. Si se cambió «solo para las nuevas»,
 * cada entrada conserva el que valía cuando se vendió. Null: la entrada de siempre.
 */
export function pickTicketBackground<T extends { sectionId: string | null; validFrom: Date | null }>(
  backgrounds: T[],
  ticket: { sectionId: string | null | undefined; issuedAt: Date },
): T | null {
  const since = (b: T) => b.validFrom?.getTime() ?? 0;
  const current = (sectionId: string | null) =>
    backgrounds.filter((b) => b.sectionId === sectionId && since(b) <= ticket.issuedAt.getTime()).sort((a, b) => since(b) - since(a))[0];
  return (ticket.sectionId && current(ticket.sectionId)) || current(null) || null;
}

/**
 * Una imagen vertical cubre toda la entrada y los datos van encima, oscurecida ahí para que se lean. Una apaisada (como
 * el arte de las impresas) cubriendo una entrada vertical quedaría recortada: se ve entera arriba y se funde con el azul.
 */
export const isWideBackground = ({ width, height }: { width: number; height: number }) => width >= height * 0.95;

/** Cuánto del ancho de la entrada queda arriba con la imagen vertical a la vista, sin datos encima. */
export const TICKET_BACKGROUND_WINDOW = 0.58;
/** Y cuánto queda al pie. Con las medidas de la plantilla (1080 × 1920): 626 px arriba y 302 px abajo. */
export const TICKET_BACKGROUND_FOOT = 0.28;
/** Desde qué parte de cada franja la imagen se funde con el centro oscurecido (hasta ahí se ve limpia). */
export const TICKET_BACKGROUND_FADE = 0.7;
/** Capa oscura detrás de los datos: con una imagen blanca, el texto blanco todavía se lee (contraste de 4,5 o más). */
export const TICKET_BACKGROUND_SCRIM = "rgba(16, 23, 38, 0.74)";
/** Colores del texto sobre el fondo oscurecido. */
export const TICKET_BACKGROUND_INK = { base: "#192438", ink: "#FFFFFF", muted: "#DFE5EF", green: "#8CE8CE", amber: "#FFD466" } as const;

/**
 * Las capas de una imagen vertical, como estilos: la imagen oscurecida detrás de todo y, encima, su parte de arriba y la
 * de abajo tal cual, siempre enteras aunque la entrada sea más larga o más corta que la imagen. Lo usan la web, la muestra
 * del panel y la entrada a color de boletería, así las tres se ven igual.
 */
export function ticketBackgroundLayers(src: string) {
  const image = `url("${src}")`;
  const strip = (ratio: number, toCenter: "to bottom" | "to top") => {
    const mask = `linear-gradient(${toCenter}, #000 ${TICKET_BACKGROUND_FADE * 100}%, transparent)`;
    return {
      position: "absolute",
      left: 0,
      right: 0,
      zIndex: -1,
      aspectRatio: `1 / ${ratio}`,
      backgroundImage: image,
      backgroundSize: "100% auto",
      backgroundRepeat: "no-repeat",
      backgroundPosition: toCenter === "to bottom" ? "top" : "bottom",
      maskImage: mask,
      WebkitMaskImage: mask,
    } as const;
  };
  return {
    back: {
      position: "absolute",
      inset: 0,
      zIndex: -1,
      backgroundImage: `linear-gradient(${TICKET_BACKGROUND_SCRIM}, ${TICKET_BACKGROUND_SCRIM}), ${image}`,
      backgroundSize: "cover",
      backgroundPosition: "top",
    },
    top: { ...strip(TICKET_BACKGROUND_WINDOW, "to bottom"), top: 0 },
    foot: { ...strip(TICKET_BACKGROUND_FOOT, "to top"), bottom: 0 },
    /** Espacio de los datos: deja libres las dos franjas. */
    data: { paddingTop: `${TICKET_BACKGROUND_WINDOW * 100}%`, paddingBottom: `${TICKET_BACKGROUND_FOOT * 100}%` },
  } as const;
}

/** Medidas de un JPG leídas del archivo; null si no es un JPG entero (el panel siempre manda JPG: ver shrinkImage). */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Relleno entre bloques.
    if (marker === 0xff) {
      at++;
      continue;
    }
    // SOF0…SOF15 traen alto y ancho (C4, C8 y CC son otras tablas).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (bytes[at + 5]! << 8) | bytes[at + 6]!;
      const width = (bytes[at + 7]! << 8) | bytes[at + 8]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    at += 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
  }
  return null;
}
