/**
 * Al arrancar el servidor del panel: el envío automático de los reportes de accesos (eventos de control). Solo en el
 * runtime de Node y nunca durante la compilación.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { startAccessReportTimer } = await import("./lib/access-report-timer");
  startAccessReportTimer();
}
