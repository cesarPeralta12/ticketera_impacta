"use client";

import { useState } from "react";
import { IPASS_LOGO, TICKET_BACKGROUND_FADE, TICKET_BACKGROUND_FOOT, TICKET_BACKGROUND_INK, TICKET_BACKGROUND_SCRIM, TICKET_BACKGROUND_WINDOW, isWideBackground, ticketBackgroundPath, type TicketBackground } from "@ticketera/core";

/** Lo que va en la imagen: una entrada o un QR de consumo (el QR es el mismo que se ve en pantalla). */
export type TicketImageData = {
  /** «entrada» (por defecto) o «consumo»: cada imagen lleva un solo QR para no confundir la puerta con la barra. */
  kind?: "entrada" | "consumo";
  /** Código con formato (XXXXX-XXXXX). */
  code: string;
  eventTitle: string;
  when: string;
  venue: string;
  holder?: string | null;
  /** Entrada: el tipo. Consumo: la mesa o el nombre de la entrada. */
  typeName: string;
  /** Butaca o mesa, puerta, zonas, reingreso…: una línea cada una. */
  lines: string[];
  /** Imagen de fondo que el organizador puso a esta entrada. */
  background?: TicketBackground | null;
  qrSvg?: string | null;
  barcodeSvg?: string | null;
  /** Entrada con consumo incluido: franja «Consumo incluido Bs 20,00 · tu QR de consumo va aparte». */
  consumptionNote?: string | null;
  /** Consumo: el monto en grande («Bs 1.200,00»). */
  amount?: string;
};

const W = 1080;
const PAD = 80;
const NAVY = "#192438";
const MUTED = "#60718B";
const CARD = "#F5F6F8";
const AMBER = "#F5B700";
const GREEN = "#16846C";
const MAGENTA = "#AD468D";

/** El SVG como imagen, con ancho y alto explícitos (sin tamaño, algunos navegadores no lo dibujan). */
function svgImage(svg: string, width: number, height: number) {
  const sized = svg.replace(/<svg\b([^>]*)>/, (_, attrs: string) => `<svg${attrs.replace(/\s(width|height)="[^"]*"/g, "")} width="${width}" height="${height}">`);
  const img = new Image(width, height);
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}`;
  return img.decode().then(() => img);
}

/** El fondo de la entrada ya cargado; null si no tiene o no se pudo bajar (sale con el diseño de siempre). */
async function loadBackground(t: TicketImageData) {
  if (t.kind === "consumo" || !t.background) return null;
  const image = new Image();
  image.src = ticketBackgroundPath(t.background.id);
  try {
    await image.decode();
  } catch {
    return null;
  }
  const wide = isWideBackground(t.background);
  return { image, wide, window: Math.round(wide ? (W * image.naturalHeight) / image.naturalWidth : W * TICKET_BACKGROUND_WINDOW) };
}

type Art = NonNullable<Awaited<ReturnType<typeof loadBackground>>>;

/** Pinta el fondo en toda la imagen, igual que en la pantalla: a la vista arriba y al pie, oscurecido detrás de los datos. */
function paintBackground(ctx: CanvasRenderingContext2D, { image, wide, window }: Art, height: number) {
  ctx.fillStyle = TICKET_BACKGROUND_INK.base;
  ctx.fillRect(0, 0, W, height);
  if (wide) {
    ctx.drawImage(image, 0, 0, W, window);
    const from = window * (2 / 3);
    const shade = ctx.createLinearGradient(0, from, 0, window);
    shade.addColorStop(0, "rgba(16, 23, 38, 0)");
    shade.addColorStop(1, TICKET_BACKGROUND_INK.base);
    ctx.fillStyle = shade;
    ctx.fillRect(0, from, W, window - from);
    return;
  }
  const scale = Math.max(W / image.naturalWidth, height / image.naturalHeight);
  ctx.drawImage(image, (W - image.naturalWidth * scale) / 2, 0, image.naturalWidth * scale, image.naturalHeight * scale);
  ctx.fillStyle = TICKET_BACKGROUND_SCRIM;
  ctx.fillRect(0, 0, W, height);
  paintStrip(ctx, image, "top", height);
  paintStrip(ctx, image, "foot", height);
}

/** Una franja de la imagen (la de arriba o la del pie) tal cual, que se funde hacia el centro: como ticketBackgroundLayers. */
function paintStrip(ctx: CanvasRenderingContext2D, image: HTMLImageElement, side: "top" | "foot", height: number) {
  const tall = Math.round(W * (side === "top" ? TICKET_BACKGROUND_WINDOW : TICKET_BACKGROUND_FOOT));
  const full = (W * image.naturalHeight) / image.naturalWidth;
  const strip = document.createElement("canvas");
  strip.width = W;
  strip.height = tall;
  const pen = strip.getContext("2d")!;
  pen.drawImage(image, 0, side === "top" ? 0 : tall - full, W, full);
  const fade = side === "top" ? pen.createLinearGradient(0, 0, 0, tall) : pen.createLinearGradient(0, tall, 0, 0);
  fade.addColorStop(TICKET_BACKGROUND_FADE, "#000");
  fade.addColorStop(1, "transparent");
  pen.globalCompositeOperation = "destination-in";
  pen.fillStyle = fade;
  pen.fillRect(0, 0, W, tall);
  ctx.drawImage(strip, 0, side === "top" ? 0 : height - tall);
}

/** Corta el texto en renglones que entran en `max` píxeles (como mucho `limit`; el último termina en "…"). */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number, limit = 3) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= max || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > limit) {
    lines.length = limit;
    lines[limit - 1] = `${lines[limit - 1]!.replace(/\s+\S*$/, "")}…`;
  }
  return lines;
}

/** El logo de iPass (vectorial) centrado en `cx`, de `width` px de ancho: la «i» en magenta y «Pass» en blanco. */
function drawLogo(ctx: CanvasRenderingContext2D, cx: number, top: number, width: number) {
  const scale = width / IPASS_LOGO.width;
  ctx.save();
  ctx.translate(cx - width / 2, top);
  ctx.scale(scale, scale);
  ctx.fillStyle = MAGENTA;
  ctx.fill(new Path2D(IPASS_LOGO.i));
  ctx.fillStyle = "#FFFFFF";
  ctx.fill(new Path2D(IPASS_LOGO.pass));
  ctx.restore();
  return IPASS_LOGO.height * scale;
}

/**
 * Dibuja la imagen en un PNG (1080 px de ancho): arriba el logo de iPass y el evento; después a nombre de quién, el
 * tipo o la mesa, el QR grande sobre blanco y el código. El consumo lleva además el monto en grande y un acento ámbar
 * para distinguirlo a simple vista de la entrada. Con fondo del organizador, la imagen va detrás de todo y el logo baja
 * al pie.
 */
async function drawTicket(t: TicketImageData): Promise<Blob> {
  await document.fonts.ready;
  const consumo = t.kind === "consumo";
  const art = await loadBackground(t);
  const ink = art ? TICKET_BACKGROUND_INK.ink : NAVY;
  const muted = art ? TICKET_BACKGROUND_INK.muted : MUTED;
  const green = art ? TICKET_BACKGROUND_INK.green : GREEN;
  const font = getComputedStyle(document.body).fontFamily;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = 3000; // se recorta al final, según lo que ocupó
  const ctx = canvas.getContext("2d")!;
  const center = W / 2;
  const text = (s: string, y: number, size: number, color: string, weight = 400, family = font) => {
    ctx.font = `${weight} ${size}px ${family}`;
    ctx.fillStyle = color;
    ctx.fillText(s, center, y);
  };
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";

  // Encabezado: logo, evento, cuándo y dónde.
  const logoWidth = 380;
  const logoHeight = (IPASS_LOGO.height * logoWidth) / IPASS_LOGO.width;
  ctx.font = `700 64px ${font}`;
  const title = wrap(ctx, t.eventTitle, W - 2 * PAD);
  ctx.font = `400 34px ${font}`;
  const place = wrap(ctx, `${t.when} · ${t.venue}`, W - 2 * PAD, 2);
  const logoTop = 70;
  const headerHeight = logoTop + logoHeight + 70 + title.length * 76 + place.length * 46 + 60;
  // Con fondo, el lienzo queda transparente: la imagen se pinta al final, cuando ya se sabe el alto.
  if (!art) {
    ctx.fillStyle = CARD;
    ctx.fillRect(0, 0, W, canvas.height);
    ctx.fillStyle = NAVY;
    ctx.fillRect(0, 0, W, headerHeight);
    ctx.fillStyle = consumo ? AMBER : MAGENTA;
    ctx.fillRect(0, headerHeight, W, 12); // filete de color: ámbar para el consumo, magenta para la entrada
    drawLogo(ctx, center, logoTop, logoWidth);
  }
  let y = art ? art.window + 70 : logoTop + logoHeight + 100;
  /** Escribe un renglón centrado y baja `step` píxeles. */
  const put = (s: string, size: number, color: string, weight: number, step: number) => {
    text(s, y, size, color, weight);
    y += step;
  };
  for (const l of title) put(l, 64, "#FFFFFF", 700, 76);
  y += 6;
  for (const l of place) put(l, 34, art ? muted : "#C3CCDD", 400, 46);

  // Datos de la entrada o del consumo.
  y = art ? y + 40 : headerHeight + 100;
  if (consumo) {
    // Etiqueta ámbar «QR DE CONSUMO».
    ctx.font = `800 34px ${font}`;
    const label = "QR DE CONSUMO";
    const pill = ctx.measureText(label).width + 70;
    ctx.fillStyle = AMBER;
    ctx.beginPath();
    ctx.roundRect(center - pill / 2, y - 44, pill, 66, 33);
    ctx.fill();
    text(label, y, 34, NAVY, 800);
    y += 96;
  }
  if (t.holder) put(t.holder, 40, ink, 600, 70);
  ctx.font = `700 60px ${font}`;
  for (const l of wrap(ctx, t.typeName, W - 2 * PAD, 2)) put(l, 60, ink, 700, 72);
  if (consumo && t.amount) {
    y += 8;
    put(t.amount, 96, GREEN, 800, 110);
  }
  ctx.font = `600 34px ${font}`;
  for (const [i, line] of t.lines.entries()) {
    for (const l of wrap(ctx, line, W - 2 * PAD, 2)) put(l, 34, i === 0 && !consumo ? green : muted, 600, 46);
  }
  if (!consumo && t.consumptionNote) {
    y += 14;
    ctx.font = `700 32px ${font}`;
    const note = wrap(ctx, t.consumptionNote, W - 2 * PAD - 80, 2);
    const boxHeight = note.length * 44 + 36;
    ctx.fillStyle = NAVY;
    ctx.beginPath();
    ctx.roundRect(PAD, y - 6, W - 2 * PAD, boxHeight, 30);
    ctx.fill();
    let ny = y + 40;
    for (const l of note) {
      text(l, ny, 32, AMBER, 700);
      ny += 44;
    }
    y += boxHeight + 16;
  }

  // El QR (o el código de barras) sobre blanco, grande.
  y += 30;
  if (t.qrSvg) {
    const box = 760;
    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.roundRect(center - box / 2, y, box, box, 36);
    ctx.fill();
    const qr = await svgImage(t.qrSvg, 680, 680);
    ctx.drawImage(qr, center - 340, y + 40, 680, 680);
    y += box + 40;
  }
  if (t.barcodeSvg) {
    const view = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(t.barcodeSvg);
    const width = W - 2 * PAD;
    const height = view ? Math.round((width * Number(view[2])) / Number(view[1])) : 200;
    const barcode = await svgImage(t.barcodeSvg, width, height);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(PAD - 20, y - 20, width + 40, height + 40);
    ctx.drawImage(barcode, PAD, y, width, height);
    y += height + 60;
  }

  y += 40;
  text(t.code, y, 56, ink, 600, "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace");
  y += 70;
  ctx.font = `400 28px ${font}`;
  const footer = consumo
    ? "Preséntalo en la barra. Se lee una sola vez: no lo compartas."
    : `Presenta este ${t.qrSvg ? "QR" : "código de barras"} en la puerta. Es tu entrada: no la compartas.`;
  for (const l of wrap(ctx, footer, W - 2 * PAD, 2)) put(l, 28, muted, 400, 40);
  if (art) y += drawLogo(ctx, center, y + 10, 210) + 10;

  const out = document.createElement("canvas");
  out.width = W;
  // Con imagen vertical, el pie queda libre para que se vea su parte de abajo.
  out.height = y + (art && !art.wide ? Math.round(W * TICKET_BACKGROUND_FOOT) + 20 : PAD - 20);
  const paper = out.getContext("2d")!;
  if (art) paintBackground(paper, art, out.height);
  paper.drawImage(canvas, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("No se pudo crear la imagen.");
  return blob;
}

/** Botón "Descargar como imagen": en el celular abre "Compartir" (para guardarla en Fotos); en la computadora la descarga. */
export function DownloadTicketButton({ ticket, label }: { ticket: TicketImageData; label?: string }) {
  const [state, setState] = useState<"idle" | "working" | "error">("idle");
  const consumo = ticket.kind === "consumo";

  async function download() {
    setState("working");
    try {
      const blob = await drawTicket(ticket);
      const name = `${consumo ? "consumo" : "entrada"}-${ticket.code}.png`;
      const file = new File([blob], name, { type: "image/png" });
      if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: ticket.eventTitle });
        } catch (error) {
          // Cerró el menú de compartir sin elegir: no es un error.
          if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
        }
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      setState("idle");
    } catch {
      setState("error");
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={download}
        disabled={state === "working"}
        className="inline-flex items-center gap-1.5 rounded-full border border-[#192438]/25 px-4 py-1.5 text-xs font-semibold text-[#192438] transition-colors hover:bg-white disabled:opacity-60"
      >
        <svg aria-hidden viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 3v10m0 0 4-4m-4 4-4-4M4 16h12" />
        </svg>
        {state === "working" ? "Preparando…" : (label ?? (consumo ? "Descargar QR de consumo" : "Descargar como imagen"))}
      </button>
      {state === "error" && <p className="mt-1 text-xs text-[#C62842]">No se pudo crear la imagen: haz una captura de pantalla.</p>}
    </div>
  );
}
