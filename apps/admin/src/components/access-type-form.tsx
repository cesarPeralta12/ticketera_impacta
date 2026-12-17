import { isTablesLayout } from "@ticketera/core";
import { AccessMethodsField } from "@/components/access-methods-field";
import { ActionForm } from "@/components/action-form";
import { addAccessTypeAction } from "@/lib/actions/control";

type SectionOption = { id: string; name: string; seatingMode: string; capacity: number; layout: unknown; seats: unknown[] };

/**
 * Agregar un tipo de acceso a una función de un evento de control (Prensa, Staff, Artista, Invitado…): sin precio ni
 * cupo, que sale de lo que se importa. Se usa en la página de la función y en el paso «Tipos de acceso» del asistente.
 */
export function AccessTypeForm({ sessionId, sectionOptions }: { sessionId: string; sectionOptions: SectionOption[] }) {
  const options = sectionOptions.filter((s) => !isTablesLayout(s.layout));
  if (options.length === 0) {
    return <p className="text-sm text-[var(--warn)]">El recinto no tiene secciones generales ni numeradas: agrégale una en Recintos.</p>;
  }
  return (
    <ActionForm action={addAccessTypeAction} resetOnSuccess className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="sessionId" value={sessionId} />
      <label className="label">
        Nombre del tipo
        <input name="name" required maxLength={60} placeholder="Prensa, Staff, Artista…" className="field" />
        <span className="text-xs font-normal text-[var(--ink-dim)]">El mismo que va en la columna «Tipo de acceso» del archivo.</span>
      </label>
      <label className="label">
        Sección
        <select name="sectionId" required className="field">
          {options.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} — {s.seatingMode === "RESERVED" ? `${s.seats.length} butacas (cada fila del archivo lleva su butaca)` : "general"}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="label">
        <legend className="mb-1.5">Reingreso</legend>
        <div className="flex h-[38px] items-center gap-4 text-sm text-[var(--ink)]">
          <label className="flex items-center gap-1.5">
            <input type="radio" name="reentry" value="no" defaultChecked className="accent-[var(--accent)]" /> No
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name="reentry" value="yes" className="accent-[var(--accent)]" /> Sí
          </label>
        </div>
        <span className="text-xs font-normal text-[var(--ink-dim)]">Sí: sale y vuelve a entrar con el mismo código.</span>
      </fieldset>
      <div className="label basis-full">
        Cómo se lee en la puerta
        <AccessMethodsField />
        <span className="text-xs font-normal text-[var(--ink-dim)]">
          El código que trae cada persona: QR o código de barras impreso, o NFC. Si el archivo viene de otro sistema, marca el que usa.
        </span>
      </div>
      <button type="submit" className="btn btn-dark">
        Agregar tipo de acceso
      </button>
    </ActionForm>
  );
}
