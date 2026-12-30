/**
 * Topes de los archivos que se suben por un formulario del panel. Los usan el campo de archivo (avisa o achica antes de
 * mandar) y la acción que lo recibe.
 *
 * El servidor corta el envío entero en `serverActions.bodySizeLimit` (apps/admin/next.config.ts): si ese número queda
 * por debajo de uno de estos, un archivo permitido tumba la página en vez de mostrar el aviso. uploads.test.ts lo vigila.
 */
export const UPLOAD_MAX_BYTES = {
  /** Diseño de fondo de las entradas impresas. */
  ticketArt: 3_000_000,
  /** Fondo de la entrada digital: liviano, porque lo carga cada comprador en su celular. */
  ticketBackground: 900_000,
  /** Plano del recinto para calcar. */
  venuePlan: 4_000_000,
  /** Excel o CSV de entradas o accesos. */
  importFile: 5_000_000,
  /** Lista de invitados. */
  guestList: 2_000_000,
} as const;

/** Lado mayor (px) al achicar un diseño de entrada: 204 mm con sangrado a 300 puntos por pulgada son 2.410. */
export const TICKET_ART_MAX_SIDE = 2600;
/** Lado mayor (px) al achicar el plano de un recinto. */
export const VENUE_PLAN_MAX_SIDE = 3000;

/** Peso de un archivo para mostrar: «3 MB», «2,2 MB», «640 KB». */
export function fileSizeLabel(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  return `${(Math.round(bytes / 100_000) / 10).toString().replace(".", ",")} MB`;
}
