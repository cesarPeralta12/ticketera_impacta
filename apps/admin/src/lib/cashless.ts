import { after } from "next/server";
import { CASHLESS_RETRY_DELAYS_MS, cashlessEvent, deliverCashlessNotice, type CashlessEvent } from "@ticketera/db";

/**
 * Aviso al sistema cashless cuando cambia un evento con «Usa cashless» (contrato v1, docs/integracion-cashless.md).
 * Se manda después de responder (`after`): un aviso que falla nunca frena ni deshace lo que se guardó en iPass.
 * Si cashless no responde o responde 5xx, se reintenta a los 1, 5 y 30 minutos con el evento como esté en ese momento
 * (el aviso es idempotente). Lo que no se pueda avisar lo trae el botón «Sincronizar con iPass» de cashless.
 */
export function notifyCashless(
  eventId: string,
  options: {
    /** También si el evento ya no usa cashless (se lo quitaron): así cashless lo marca. */
    force?: boolean;
    /** El evento tal como hay que avisarlo, para uno que se va a borrar (después ya no se puede leer). */
    snapshot?: CashlessEvent;
  } = {},
) {
  const url = process.env.CASHLESS_URL?.trim();
  const secret = process.env.CASHLESS_SECRET?.trim();
  if (!url || !secret) return; // sin conexión con cashless configurada
  after(() => attempt({ url, secret, eventId, ...options }, 0));
}

async function attempt(job: { url: string; secret: string; eventId: string; force?: boolean; snapshot?: CashlessEvent }, tries: number): Promise<void> {
  try {
    const event = job.snapshot ?? (await cashlessEvent(job.eventId));
    if (!event || (!event.cashless && !job.force)) return;
    const result = await deliverCashlessNotice({ url: job.url, secret: job.secret, event });
    if (result.status !== null && result.status < 300) return;
    const delay = result.retry ? CASHLESS_RETRY_DELAYS_MS[tries] : undefined;
    console.error(
      `[cashless] aviso del evento ${job.eventId} sin éxito (${result.status ?? "sin respuesta"})${delay ? `: se reintenta en ${delay / 60_000} min` : ": no se reintenta"}`,
    );
    if (delay) setTimeout(() => void attempt(job, tries + 1), delay).unref();
  } catch (error) {
    // Nunca sube: el aviso es un efecto aparte de lo que se guardó.
    console.error(`[cashless] no se pudo preparar el aviso del evento ${job.eventId}`, error);
  }
}
