import { IPASS_LOGO } from "@ticketera/core";

/** Colores del logo: `negro` para la térmica (una sola tinta), `color` sobre claro y `blanco` sobre una imagen o fondo oscuro. */
const TONES = { negro: ["#000", "#000"], color: ["#AD468D", "#60718B"], blanco: ["#AD468D", "#fff"] } as const;

/** Logo de iPass en trazos (se imprime nítido a cualquier tamaño, sin depender de cargar una imagen). */
export function IpassLogo({ tone, className = "" }: { tone: keyof typeof TONES; className?: string }) {
  const [i, pass] = TONES[tone];
  return (
    <svg viewBox={`0 0 ${IPASS_LOGO.width} ${IPASS_LOGO.height}`} role="img" aria-label="iPass" className={className} style={{ printColorAdjust: "exact" }}>
      <path d={IPASS_LOGO.i} fill={i} />
      <path d={IPASS_LOGO.pass} fill={pass} />
    </svg>
  );
}
