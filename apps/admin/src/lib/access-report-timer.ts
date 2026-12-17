import { runDueAccessReports } from "@/lib/access-report";

/** Cada cuánto se revisa si alguna función de un evento de control terminó y le toca su reporte. */
const EVERY_MS = 5 * 60_000;
/** La primera revisión, un rato después de arrancar (no compite con el arranque). */
const FIRST_AFTER_MS = 60_000;

const state = globalThis as typeof globalThis & { __ipassAccessReports?: NodeJS.Timeout };

/**
 * Revisa cada 5 minutos, dentro del mismo panel, los reportes de accesos pendientes y los envía. No hace falta una tarea
 * agendada en el hosting. Si corren dos paneles a la vez, cada función igual sale una sola vez (claimAccessReport).
 * ACCESS_REPORTS_DISABLED=1 lo apaga (queda el botón «Enviar ahora»).
 */
export function startAccessReportTimer() {
  if (process.env.ACCESS_REPORTS_DISABLED === "1" || state.__ipassAccessReports) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const sent = await runDueAccessReports();
      if (sent.length > 0) console.info(`[reporte de accesos] Enviados: ${sent.length}`);
    } catch (error) {
      console.error("[reporte de accesos] Falló la revisión:", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  state.__ipassAccessReports = setInterval(tick, EVERY_MS);
  state.__ipassAccessReports.unref?.();
  setTimeout(tick, FIRST_AFTER_MS).unref?.();
}
