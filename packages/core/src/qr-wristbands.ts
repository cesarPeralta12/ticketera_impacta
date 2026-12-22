/**
 * Manillas con QR impreso. En un evento con «Manillas con QR» hay dos credenciales por persona:
 *
 * - la ENTRADA (su QR, código de barras o código escrito) abre la puerta principal;
 * - la MANILLA vinculada a esa entrada (su QR o su chip NFC) abre las zonas internas que incluye el tipo de entrada.
 *
 * El código de la manilla lo trae impreso de fábrica: iPass no lo genera, solo lo vincula. Se limpia con la regla de los
 * códigos de terceros (external-codes.ts), la misma que conoce la app de puerta, así que la app lo reconoce sin cambios.
 */
import { DEFAULT_CODE_RULE, normalizeExternalCode, type ExternalCodeRule } from "./external-codes";

/** Con qué regla se limpia el QR de una manilla (en el mostrador, en la puerta y en la app). */
export const WRISTBAND_CODE_RULE: ExternalCodeRule = DEFAULT_CODE_RULE;

/** Un código más corto que esto se adivina fácil (y suele ser una lectura cortada). */
export const MIN_WRISTBAND_CODE_LENGTH = 4;

/** La app de puerta lee el chip NFC de una entrada y manda este texto, para distinguirlo del QR de la entrada. */
const CHIP_MARK = "NFC-";
const CHIP_CODE = /^NFC-?([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10})$/;

/** El código que representa «el chip NFC vinculado a la entrada X» en la app de puerta. */
export const chipCredentialCode = (ticketCode: string) => `${CHIP_MARK}${ticketCode}`;

/** La entrada a la que apunta una lectura de chip, o null si lo leído no es eso. */
export function parseChipCredential(raw: string): string | null {
  return CHIP_CODE.exec(raw.trim().toUpperCase())?.[1] ?? null;
}

/**
 * La clave de una manilla a partir de lo que se leyó en su QR, o null si no sirve como manilla: vacío, demasiado corto o
 * es el QR de una entrada de iPass (se leyó otra vez la entrada en vez de la manilla).
 */
export function normalizeWristbandCode(raw: string): string | null {
  const text = raw.trim();
  if (/^TK[12]\./i.test(text) || parseChipCredential(text)) return null;
  const key = normalizeExternalCode(text, WRISTBAND_CODE_RULE);
  return key && key.length >= MIN_WRISTBAND_CODE_LENGTH ? key : null;
}

/** Qué controla una puerta: el ingreso principal o una zona interna. Una puerta sin zona es siempre principal. */
export type GateAccess = "MAIN" | "INTERNAL";

export const gateAccess = (gate: { zone?: { internal: boolean } | null } | null | undefined): GateAccess => (gate?.zone?.internal ? "INTERNAL" : "MAIN");

/** Con qué se leyó: la entrada o su manilla. */
export type AccessCredentialName = "TICKET" | "WRISTBAND";

/**
 * ¿Esta credencial se lee en esta puerta? Solo separa en los eventos con «Manillas con QR»; en los demás la entrada abre
 * todas las puertas que le corresponden, como siempre.
 */
export function credentialOpensGate(input: { separate: boolean; credential: AccessCredentialName; gate: GateAccess }): boolean {
  if (!input.separate) return input.credential === "TICKET";
  return input.credential === (input.gate === "INTERNAL" ? "WRISTBAND" : "TICKET");
}
