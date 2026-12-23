import type { getZoneOccupancy } from "@ticketera/db";

type Occupancy = NonNullable<Awaited<ReturnType<typeof getZoneOccupancy>>>;

/** «Adentro ahora»: cuánta gente hay en cada zona. Solo si el recinto tiene zonas o hubo salidas: si no, el tablero ya lo dice todo. */
export function ZoneOccupancy({ occupancy }: { occupancy: Occupancy }) {
  if (occupancy.zones.length === 0 && occupancy.exited === 0 && occupancy.reentries === 0) return null;
  return (
    <section className="card space-y-4 p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="eyebrow">Adentro ahora</h2>
        <p className="font-mono text-sm text-[var(--ink-muted)]">
          <strong className="text-[var(--ink)]">{occupancy.inside}</strong> adentro · {occupancy.entered} entraron · {occupancy.exited} salieron
          {occupancy.reentries > 0 && ` · ${occupancy.reentries} reingresos`}
        </p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[...occupancy.zones, ...(occupancy.general > 0 || occupancy.zones.length === 0 ? [{ id: "general", name: "Ingreso general (sin zona)", color: "#8a8f98", capacity: null, inside: occupancy.general }] : [])].map((z) => {
          const pct = z.capacity ? Math.min(100, Math.round((z.inside / z.capacity) * 100)) : null;
          const full = z.capacity !== null && z.inside >= z.capacity;
          return (
            <li key={z.id} className="rounded-md border border-[var(--border)] p-4">
              <p className="flex items-center gap-2 font-medium">
                <span className="h-3 w-3 rounded-full" style={{ background: z.color }} />
                {z.name}
              </p>
              <p className="mt-1 font-mono text-2xl">
                {z.inside}
                {z.capacity !== null && <span className="text-sm text-[var(--ink-dim)]"> / {z.capacity}</span>}
              </p>
              {pct !== null && (
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                  <div className="h-full rounded-full" style={{ width: `${pct}%`, background: full ? "var(--danger)" : z.color }} />
                </div>
              )}
              {full && <p className="mt-1 text-xs font-semibold text-[var(--danger)]">Zona llena</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
