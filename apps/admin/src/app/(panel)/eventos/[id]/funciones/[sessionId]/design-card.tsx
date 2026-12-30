import { formatDateTime } from "@ticketera/core";
import { prisma, requireEnv, ticketBackgroundSelect } from "@ticketera/db";
import { Help } from "@/components/help";
import { TicketDesignEditor, type DesignRow } from "@/components/ticket-design-editor";

/**
 * Diseño de la entrada digital: la imagen de fondo que ve el comprador en la web, al descargarla y en su correo, y la que
 * boletería imprime a todo color. Una para todo el evento y otra por sección si hace falta. Las impresas tienen el suyo en la pestaña Impresas.
 */
export async function DesignCard({
  session,
}: {
  session: {
    eventId: string;
    startsAt: Date;
    event: { title: string };
    venue: { name: string; timezone: string };
    ticketTypes: { name: string; section: { id: string; name: string; color: string } | null }[];
  };
}) {
  const backgrounds = await prisma.ticketBackground.findMany({ where: { eventId: session.eventId }, orderBy: { createdAt: "desc" }, select: ticketBackgroundSelect });
  // El último que se puso (si se cambió «solo para las nuevas», los anteriores siguen en las ya vendidas).
  const own = (sectionId: string | null) => backgrounds.find((b) => b.sectionId === sectionId) ?? null;
  const since = (sectionId: string | null) => {
    const from = own(sectionId)?.validFrom;
    return from ? formatDateTime(from, session.venue.timezone) : null;
  };
  // Vendidas en todas las funciones: el diseño es del evento.
  const sold = await prisma.ticketType.findMany({
    where: { session: { eventId: session.eventId } },
    select: { sectionId: true, _count: { select: { tickets: { where: { status: { in: ["VALID", "USED"] } } } } } },
  });
  const soldIn = (sectionId: string | null) => sold.filter((t) => sectionId === null || t.sectionId === sectionId).reduce((sum, t) => sum + t._count.tickets, 0);
  const sections = [...new Map(session.ticketTypes.flatMap((t) => (t.section ? [[t.section.id, t.section] as const] : []))).values()];
  const typesOf = (sectionId: string) => session.ticketTypes.filter((t) => t.section?.id === sectionId).map((t) => t.name);
  const rows: DesignRow[] = [
    { sectionId: null, name: "Todas las entradas", color: null, typeName: session.ticketTypes[0]?.name ?? "General", types: null, background: own(null), since: since(null), sold: soldIn(null) },
    // Con una sola sección, «todas» y «esa» serían lo mismo (se muestra igual si ya tiene uno propio, para poder quitarlo).
    ...sections
      .filter((s) => sections.length > 1 || own(s.id))
      .map((s) => ({ sectionId: s.id, name: s.name, color: s.color, typeName: typesOf(s.id)[0]!, types: typesOf(s.id).join(", "), background: own(s.id), since: since(s.id), sold: soldIn(s.id) })),
  ];

  return (
    <section className="card space-y-5 p-6" id="diseno">
      <div>
        <h2 className="eyebrow mb-1 flex items-center gap-2">
          Diseño de la entrada digital
          <Help title="Diseño de la entrada digital">
            Es la entrada que el comprador ve en «Mis entradas», descarga a su celular y recibe por correo, la compre en la web o a un
            promotor. En boletería se imprime así con «A todo color». Si ya hay vendidas, al cambiar la imagen eliges si ellas también
            cambian. Los talonarios tienen su propio diseño en «Impresas».
          </Help>
        </h2>
        <p className="text-sm text-[var(--ink-muted)]">
          Sube una imagen para todas las entradas del evento o una distinta para cada sección. Vale para todas las funciones de este evento.
        </p>
      </div>
      <TicketDesignEditor
        eventId={session.eventId}
        webBase={requireEnv("WEB_URL").replace(/\/+$/, "")}
        sample={{ title: session.event.title, when: formatDateTime(session.startsAt, session.venue.timezone), venue: session.venue.name }}
        rows={rows}
      />
    </section>
  );
}
