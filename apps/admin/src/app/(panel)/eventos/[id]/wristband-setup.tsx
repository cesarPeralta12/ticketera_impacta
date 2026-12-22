import Link from "next/link";
import { formatDateTime } from "@ticketera/core";
import { getWristbandSetup, type WristbandSetup } from "@ticketera/db";
import { Help } from "@/components/help";

const list = (names: string[]) => (names.length > 0 ? names.join(", ") : "—");

/**
 * Evento con «Manillas con QR»: por función, qué puertas leen la entrada, qué zonas leen la manilla, qué tipos abren cada
 * zona, cuántas manillas ya se vincularon y qué falta configurar antes de abrir.
 */
export async function WristbandSetupCard({ eventId, readOnly }: { eventId: string; readOnly: boolean }) {
  const sessions = await getWristbandSetup(eventId);
  return (
    <section className="card space-y-4 p-6">
      <div>
        <h2 className="eyebrow flex items-center gap-2">
          Manillas con QR
          <Help title="Manillas con QR">
            La entrada abre solo la puerta principal. La manilla vinculada a esa entrada abre solo las zonas internas que incluye su tipo. Las
            puertas y las zonas internas se configuran en el recinto; las zonas que abre cada tipo, en su precio.
          </Help>
        </h2>
        <p className="text-sm text-[var(--ink-muted)]">
          La entrada pasa por la puerta principal y la manilla vinculada, por las zonas internas. Los teléfonos de puerta tienen que volver a
          descargar la función si cambias las zonas o las puertas.
        </p>
      </div>
      {sessions.length === 0 && <p className="text-sm text-[var(--ink-muted)]">Agrega una función para ver sus puertas y zonas.</p>}
      {sessions.map((s) => (
        <SessionSetup key={s.id} session={s} readOnly={readOnly} />
      ))}
    </section>
  );
}

function SessionSetup({ session: s, readOnly }: { session: WristbandSetup; readOnly: boolean }) {
  return (
    <div className="space-y-3 rounded-md border border-[var(--border)] p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          <span className="font-mono">{formatDateTime(s.startsAt, s.venue.timezone)}</span>
          <span className="text-[var(--ink-muted)]"> · {s.venue.name}</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`badge ${s.linked > 0 ? "bg-[var(--success-soft)] text-[var(--success)]" : "bg-[var(--surface-2)] text-[var(--ink-muted)]"}`}>
            {s.linked} de {s.people} con manilla
          </span>
          {!readOnly && s.people > 0 && (
            // Carga completa (no Link): la pantalla de vincular es la única con permiso de cámara.
            <a href={`/boleteria/canje/${s.id}`} className="btn text-xs">
              Vincular manillas
            </a>
          )}
        </div>
      </div>

      {s.problems.length > 0 && (
        <ul className="space-y-1 rounded-md bg-[var(--warn-soft)] px-3 py-2 text-[var(--warn)]">
          {s.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
          <li>
            <Link href={`/recintos/${s.venue.id}`} className="underline">
              Configurar {s.venue.name} →
            </Link>
          </li>
        </ul>
      )}

      <dl className="space-y-2">
        <div>
          <dt className="text-xs text-[var(--ink-dim)]">Puerta principal (lee la entrada)</dt>
          <dd>{s.mainGates.length > 0 ? list(s.mainGates) : "Ninguna"}</dd>
        </div>
        {s.zones.map((z) => (
          <div key={z.id}>
            <dt className="flex items-center gap-1.5 text-xs text-[var(--ink-dim)]">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: z.color }} />
              {z.name} (lee la manilla)
            </dt>
            <dd>
              {z.gates.length > 0 ? list(z.gates.map((g) => (g.direction === "IN" ? g.name : `${g.name} (${g.direction === "OUT" ? "salida" : "entrada y salida"})`))) : "Sin puertas"}
              <span className="text-[var(--ink-muted)]"> · la abren: {list(z.types)}</span>
            </dd>
          </div>
        ))}
      </dl>
      {s.openAll.length > 0 && (
        <p className="text-xs text-[var(--warn)]">
          {list(s.openAll)} no {s.openAll.length === 1 ? "tiene" : "tienen"} zonas elegidas y por eso {s.openAll.length === 1 ? "abre" : "abren"} todas. Si
          alguno no debe pasar a las internas, en{" "}
          <Link href={`/eventos/${s.eventId}/funciones/${s.id}`} className="underline">
            la función
          </Link>{" "}
          elige para ese tipo solo la zona general (si no existe, créala en el recinto sin marcarla como interna).
        </p>
      )}
    </div>
  );
}
