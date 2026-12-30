import { describe, expect, it } from "vitest";
import { TICKET_BACKGROUND_INK, TICKET_BACKGROUND_SCRIM, isWideBackground, jpegSize, pickTicketBackground, ticketBackgroundLayers, ticketBackgroundPath } from "./ticket-background";

/** Luminancia y contraste según WCAG. */
const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

describe("fondo de la entrada digital", () => {
  const all = { id: "todas", sectionId: null, validFrom: null };
  const vip = { id: "vip", sectionId: "s-vip", validFrom: null };
  const at = (day: number) => new Date(Date.UTC(2026, 11, day));
  const of = (sectionId: string | null, day = 10) => ({ sectionId, issuedAt: at(day) });

  it("usa el de la sección; si no tiene, el de todo el evento; si no hay, la entrada queda como siempre", () => {
    expect(pickTicketBackground([all, vip], of("s-vip"))?.id).toBe("vip");
    expect(pickTicketBackground([all, vip], of("s-general"))?.id).toBe("todas");
    expect(pickTicketBackground([all, vip], of(null))?.id).toBe("todas");
    expect(pickTicketBackground([vip], of("s-general"))).toBeNull();
    expect(pickTicketBackground([], of("s-vip"))).toBeNull();
  });

  it("si se cambió solo para las nuevas, cada entrada conserva el que valía cuando se vendió", () => {
    const second = { id: "vip-2", sectionId: "s-vip", validFrom: at(12) };
    const third = { id: "vip-3", sectionId: "s-vip", validFrom: at(20) };
    const list = [third, all, vip, second];
    expect([10, 12, 19, 20, 28].map((day) => pickTicketBackground(list, of("s-vip", day))?.id)).toEqual(["vip", "vip-2", "vip-2", "vip-3", "vip-3"]);
    // Antes de tener uno propio, la sección usaba el de todo el evento; y sin ninguno, el de iPass.
    expect(pickTicketBackground([all, second], of("s-vip", 10))?.id).toBe("todas");
    expect(pickTicketBackground([second], of("s-vip", 10))).toBeNull();
  });

  it("las franjas de arriba y del pie muestran esas partes de la imagen a su ancho completo", () => {
    const layers = ticketBackgroundLayers("/imagenes/entrada/abc");
    expect(layers.top).toMatchObject({ top: 0, backgroundPosition: "top", backgroundSize: "100% auto", backgroundImage: 'url("/imagenes/entrada/abc")' });
    expect(layers.foot).toMatchObject({ bottom: 0, backgroundPosition: "bottom", backgroundSize: "100% auto" });
    // Lo que dice la plantilla para el diseñador (1080 px de ancho).
    expect([layers.data.paddingTop, layers.data.paddingBottom].map((p) => Math.round((parseFloat(p) * 1080) / 100))).toEqual([626, 302]);
  });

  it("distingue la imagen vertical de la apaisada", () => {
    expect(isWideBackground({ width: 1080, height: 1920 })).toBe(false);
    expect(isWideBackground({ width: 1600, height: 640 })).toBe(true);
    expect(isWideBackground({ width: 1000, height: 1000 })).toBe(true);
  });

  it("los textos se leen aunque la imagen sea toda blanca", () => {
    const [r, g, b, a] = TICKET_BACKGROUND_SCRIM.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
    const worst = [r, g, b].map((v) => v * a + 255 * (1 - a));
    for (const ink of [TICKET_BACKGROUND_INK.ink, TICKET_BACKGROUND_INK.muted, TICKET_BACKGROUND_INK.green, TICKET_BACKGROUND_INK.amber]) {
      expect(contrast(hex(ink), worst), ink).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("lee las medidas de un JPG y rechaza lo que no lo es", () => {
    // SOI, APP0 de 4 bytes, SOF0 con alto 1920 y ancho 1080.
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, 0x07, 0x80, 0x04, 0x38, 3, 1, 2, 3]);
    expect(jpegSize(jpg)).toEqual({ width: 1080, height: 1920 });
    expect(jpegSize(new TextEncoder().encode("<svg></svg>"))).toBeNull();
    expect(jpegSize(jpg.slice(0, 8))).toBeNull();
    expect(jpegSize(new Uint8Array())).toBeNull();
  });

  it("su dirección no lleva dominio", () => {
    expect(ticketBackgroundPath("abc")).toBe("/imagenes/entrada/abc");
  });
});
