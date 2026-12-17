import { getAccessReport, prisma } from "@ticketera/db";
import { accessReportFilename, accessReportWorkbook, maskAccessReport } from "@/lib/access-report";
import { ROLES, can, currentStaff } from "@/lib/session";

type Props = { params: Promise<{ id: string }> };

/** El Excel del reporte de accesos de una función (?funcion=<id>): resumen, personas y lecturas. */
export async function GET(req: Request, { params }: Props) {
  const staff = await currentStaff();
  if (!staff || !can(staff, ROLES.manage)) return Response.json({ error: "Sin permiso." }, { status: 403 });
  const sessionId = new URL(req.url).searchParams.get("funcion") ?? "";
  const session = await prisma.eventSession.findFirst({
    where: { id: sessionId, eventId: (await params).id, event: { organizationId: staff.organization.id } },
    select: { id: true },
  });
  if (!session) return Response.json({ error: "Función no encontrada." }, { status: 404 });
  const full = await getAccessReport(session.id);
  if (!full) return Response.json({ error: "Función no encontrada." }, { status: 404 });
  // Nombres y carnets completos, solo para iPass (como en «Entradas vendidas»).
  const report = staff.platform ? full : maskAccessReport(full);
  return new Response(new Uint8Array(accessReportWorkbook(report)), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${accessReportFilename(report)}"`,
      "Cache-Control": "no-store",
    },
  });
}
