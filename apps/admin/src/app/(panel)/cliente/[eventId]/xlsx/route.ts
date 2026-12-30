import { getAccessReport, prisma } from "@ticketera/db";
import { accessReportFilename, accessReportWorkbook } from "@/lib/access-report";
import { currentStaff, watchedEvent } from "@/lib/session";

/** El Excel del reporte de accesos de una función (?funcion=<id>), para el cliente del evento de control mientras tenga el acceso abierto. */
export async function GET(req: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const staff = await currentStaff();
  if (!staff) return Response.json({ error: "Sin sesión." }, { status: 401 });
  const event = await watchedEvent(staff, (await params).eventId);
  if (!event || event.mode !== "CONTROL") return Response.json({ error: "Evento no disponible." }, { status: 404 });
  const sessionId = new URL(req.url).searchParams.get("funcion") ?? "";
  const owned = await prisma.eventSession.findFirst({ where: { id: sessionId, eventId: event.id }, select: { id: true } });
  const report = owned && (await getAccessReport(owned.id));
  if (!report) return Response.json({ error: "Función no encontrada." }, { status: 404 });
  return new Response(new Uint8Array(accessReportWorkbook(report)), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${accessReportFilename(report)}"`,
      "Cache-Control": "no-store",
    },
  });
}
