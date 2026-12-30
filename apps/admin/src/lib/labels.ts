import { isSeatedTablesLayout, isTablesLayout, isWholeTablesLayout, sessionNoun } from "@ticketera/core";

/** Etiquetas de estado del panel. */
export const EVENT_STATUS = {
  PUBLISHED: { text: "Publicado", className: "bg-[var(--success-soft)] text-[var(--success)]" },
  PENDING_REVIEW: { text: "En revisión", className: "bg-[var(--info-soft)] text-[var(--info)]" },
  DRAFT: { text: "Borrador", className: "bg-[var(--warn-soft)] text-[var(--warn)]" },
  CANCELLED: { text: "Cancelado", className: "bg-[var(--surface-2)] text-[var(--ink-dim)]" },
} as const;

export const SEATING_LABEL = { GENERAL_ADMISSION: "Entrada general", RESERVED: "Butacas numeradas" } as const;

/** Tipo de sección para mostrar: los lounges, las mesas completas y las mesas con sillas son numerados pero no son butacas. */
export function seatingLabel(section: { seatingMode: keyof typeof SEATING_LABEL; layout: unknown }): string {
  if (isWholeTablesLayout(section.layout)) return `Mesas completas · ${section.layout.people} personas por mesa`;
  if (isTablesLayout(section.layout)) return "Lounges en el plano";
  if (isSeatedTablesLayout(section.layout)) return `Mesas con sillas · ${section.layout.tables.length} mesas`;
  return SEATING_LABEL[section.seatingMode];
}

export const ROLE_LABEL = {
  OWNER: "Dueño",
  ADMIN: "Administrador",
  OPERATOR: "Operador de puerta",
  CASHIER: "Cajero (boletería y barra)",
  CLIENT: "Cliente (solo lectura)",
  PROMOTER: "Promotor (vende con QR)",
  BAR: "Barra (lee QR de consumo)",
} as const;

export const MODE_LABEL = { TICKETING: "Venta de entradas", GUEST_LIST: "Lista de invitados", CONTROL: "Evento de control" } as const;

/** Distintivo de un evento de control (privado, solo iPass): se ve en la lista y en la página del evento. */
export const CONTROL_BADGE = "bg-[var(--ink)] text-[var(--surface)]";
/** Distintivo de un evento conectado con el sistema cashless. */
export const CASHLESS_BADGE = "bg-[var(--info-soft)] text-[var(--info)]";

/**
 * Por qué un evento publicado no se ve en la web, o null si se ve. El evento no vence: vencen sus funciones. La web
 * lista un evento mientras le quede al menos una función a la venta (`onlineOnSaleWhere`), así que `sessionsOnSale`
 * se cuenta con esa misma regla. Los de lista de invitados nunca se muestran: se entra solo con invitación.
 */
export function offWebLabel(event: { status: string; mode: string; category: string }, sessionsOnSale: number): string | null {
  if (event.status !== "PUBLISHED") return null;
  // Un evento de control nunca está en la web: ya lo dice su distintivo.
  if (event.mode === "CONTROL") return null;
  if (event.mode === "GUEST_LIST") return "Solo con invitación (no se muestra en la web)";
  return sessionsOnSale === 0 ? `Sin ${sessionNoun(event.category).many} (retirado de la web)` : null;
}

export const OFF_WEB_BADGE = "bg-[var(--surface-2)] text-[var(--ink-muted)]";

export const CHANNEL_LABEL = { ONLINE: "Online", POS: "Boletería", GUEST: "Invitaciones", PRINTED: "Impresas", IMPORT: "Importadas", PROMOTER: "Promotores" } as const;

export const SCAN_LABEL = {
  ACCEPTED: "Aceptada",
  ALREADY_USED: "Ya usada",
  NOT_FOUND: "No existe",
  CANCELLED: "Anulada",
  WRONG_SESSION: "Otra función",
  WRONG_GATE: "Puerta equivocada",
  INVALID: "Código inválido",
  METHOD_NOT_ALLOWED: "Método no permitido",
  QR_EXPIRED: "QR vencido (captura)",
  STATIC_NOT_ALLOWED: "Exige QR dinámico",
  OUT_OF_HOURS: "Fuera de horario",
  NOT_ACTIVATED: "Impresa sin vender (no activada)",
  NOT_INSIDE: "Salida sin haber entrado",
  ZONE_FULL: "Zona llena",
} as const;

/** Qué hizo una lectura aceptada (ver PresenceMovement). Vacío en las lecturas de antes de las zonas: ingreso. */
export const MOVEMENT_LABEL = {
  ENTRY: "Ingreso",
  REENTRY: "Reingreso",
  EXIT: "Salida",
  ZONE_CHANGE: "Cambio de zona",
  MANUAL: "Corrección manual",
} as const;

/** Con qué se leyó en la puerta, en un evento con «Manillas con QR». */
export const CREDENTIAL_LABEL = { TICKET: "Entrada", WRISTBAND: "Manilla" } as const;

export const DIRECTION_LABEL = { IN: "Entrada", OUT: "Salida", BOTH: "Entrada y salida" } as const;

export const ACCESS_METHOD_LABEL = { QR: "QR", BARCODE: "Código de barras", NFC: "NFC" } as const;

export const TICKET_STATUS = {
  VALID: { text: "Válida", className: "bg-[var(--success-soft)] text-[var(--success)]" },
  USED: { text: "Ingresó", className: "bg-[var(--surface-2)] text-[var(--ink)]" },
  CANCELLED: { text: "Anulada", className: "bg-[var(--danger-soft)] text-[var(--danger)]" },
} as const;

/** Lo mismo con las palabras de un evento de control (un acceso, no una entrada), como en el reporte de accesos. */
export const ACCESS_STATUS = {
  VALID: { ...TICKET_STATUS.VALID, text: "Sin usar" },
  USED: TICKET_STATUS.USED,
  CANCELLED: { ...TICKET_STATUS.CANCELLED, text: "Anulado" },
} as const;

/** El estado de una entrada, o de un acceso si el evento es de control. */
export const ticketStatusLabel = (status: keyof typeof TICKET_STATUS, control: boolean) => (control ? ACCESS_STATUS : TICKET_STATUS)[status];

export const IMPORT_STATUS = {
  DRAFT: { text: "Por confirmar", className: "bg-[var(--warn-soft)] text-[var(--warn)]" },
  CONFIRMED: { text: "Importada", className: "bg-[var(--success-soft)] text-[var(--success)]" },
  UNDONE: { text: "Deshecha", className: "bg-[var(--danger-soft)] text-[var(--danger)]" },
  DISCARDED: { text: "Descartada", className: "bg-[var(--surface-2)] text-[var(--ink-dim)]" },
} as const;
