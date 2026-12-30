"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { TICKET_BACKGROUND_MAX_SIDE, UPLOAD_MAX_BYTES, ticketBackgroundPath, type TicketBackground } from "@ticketera/core";
import { useReadOnly } from "@/components/read-only";
import { TicketArt, type TicketPicture } from "@/components/ticket-art";
import { removeTicketBackgroundAction, saveTicketBackgroundAction } from "@/lib/actions/ticket-backgrounds";
import { shrinkImage } from "@/lib/shrink-image";

export type DesignRow = {
  /** Null: todas las entradas del evento. */
  sectionId: string | null;
  name: string;
  color: string | null;
  /** Nombre de entrada para la muestra. */
  typeName: string;
  /** Precios que se venden en la sección («Preventa, General»). */
  types: string | null;
  background: TicketBackground | null;
  /** Desde cuándo vale su imagen, si las vendidas antes conservan otra («30/12 10:15»). */
  since: string | null;
  /** Entradas ya vendidas: al cambiar la imagen se elige si también cambian. */
  sold: number;
};

/**
 * Elegir el fondo de la entrada digital, con la muestra al lado: la imagen se ve puesta antes de guardarla. El navegador
 * la achica y la pasa a JPG, así cualquier foto del celular sirve.
 */
export function TicketDesignEditor({ eventId, webBase, sample, rows }: { eventId: string; webBase: string; sample: { title: string; when: string; venue: string }; rows: DesignRow[] }) {
  const readOnly = useReadOnly();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<(TicketPicture & { sectionId: string | null; blob: Blob }) | null>(null);
  /** Si la imagen nueva vale solo para lo que se venda desde ahora. */
  const [onlyNew, setOnlyNew] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const busy = preparing || pending;

  const draftSrc = draft?.src;
  useEffect(() => {
    if (draftSrc) return () => URL.revokeObjectURL(draftSrc);
  }, [draftSrc]);

  const row = rows.find((r) => r.sectionId === selected) ?? rows[0]!;
  const all = rows[0]!.background;
  /** Para quién es la imagen elegida y todavía sin guardar. */
  const target = rows.find((r) => r.sectionId === draft?.sectionId) ?? row;
  const saved = (b: TicketBackground | null): TicketPicture | null => (b ? { src: `${webBase}${ticketBackgroundPath(b.id)}`, width: b.width, height: b.height } : null);
  const shown = draft?.sectionId === row.sectionId ? draft : saved(row.background ?? all);

  function pick(sectionId: string | null) {
    setSelected(sectionId);
    setNote(null);
    fileRef.current?.click();
  }

  async function prepare(file: File) {
    setPreparing(true);
    setNote(null);
    try {
      const blob = await shrinkImage(file, { maxSide: TICKET_BACKGROUND_MAX_SIDE, maxBytes: UPLOAD_MAX_BYTES.ticketBackground });
      const bitmap = await createImageBitmap(blob);
      setDraft({ sectionId: row.sectionId, blob, src: URL.createObjectURL(blob), width: bitmap.width, height: bitmap.height });
      bitmap.close();
      // Si las vendidas ya tienen un diseño, lo normal es que lo conserven; si no tenían, que lo reciban.
      setOnlyNew(row.sold > 0 && Boolean(row.background ?? all));
    } catch {
      setNote({ ok: false, text: "No se pudo leer esa imagen: prueba con un JPG o PNG." });
    } finally {
      setPreparing(false);
    }
  }

  function send(action: typeof saveTicketBackgroundAction, sectionId: string | null, done: string, blob?: Blob) {
    const fd = new FormData();
    fd.set("eventId", eventId);
    fd.set("sectionId", sectionId ?? "");
    if (blob) {
      fd.set("image", blob, "fondo.jpg");
      if (onlyNew) fd.set("onlyNew", "on");
    }
    startTransition(async () => {
      const result = await action(fd).catch(() => ({ error: "No se pudo guardar. Revisa tu conexión y vuelve a probar." }));
      if ("error" in result) setNote({ ok: false, text: result.error });
      else {
        setDraft(null);
        setNote({ ok: true, text: done });
      }
    });
  }

  function remove(r: DesignRow) {
    const after = r.sectionId === null ? "Las entradas sin diseño propio vuelven al de iPass." : all ? "Esa sección pasa a usar el de todas las entradas." : "Esa sección vuelve al diseño de iPass.";
    const sold = r.sold > 0 ? " También cambia en las que ya se vendieron." : "";
    if (!window.confirm(`¿Quitar el diseño de «${r.name}»? ${after}${sold}`)) return;
    setSelected(r.sectionId);
    send(removeTicketBackgroundAction, r.sectionId, "Diseño quitado.");
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="space-y-4">
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/*"
          aria-label={`Imagen para ${row.name}`}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void prepare(file);
          }}
        />
        <ul className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
          {rows.map((r) => {
            const current = r.sectionId === row.sectionId;
            const picture = draft?.sectionId === r.sectionId ? draft : saved(r.background);
            return (
              <li key={r.sectionId ?? "todas"} className={`flex flex-wrap items-center gap-3 px-3 py-3 ${current ? "bg-[var(--accent-soft)]/50" : ""}`}>
                <button type="button" onClick={() => setSelected(r.sectionId)} aria-pressed={current} title="Ver cómo queda" className="flex min-w-48 flex-1 items-center gap-3 text-left">
                  <span
                    className="h-14 w-10 shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-2)] bg-cover bg-top"
                    style={picture ? { backgroundImage: `url("${picture.src}")` } : undefined}
                    aria-hidden
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 font-medium">
                      {r.color && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} aria-hidden />}
                      {r.name}
                    </span>
                    <span className="block text-xs text-[var(--ink-muted)]">
                      {draft?.sectionId === r.sectionId
                        ? "Imagen sin guardar"
                        : r.background
                          ? `Con diseño propio${r.since ? ` desde el ${r.since}` : ""}`
                          : r.sectionId === null
                            ? "Sin imagen: sale con el diseño de iPass"
                            : all
                              ? "Usa el de todas las entradas"
                              : "Sin imagen: sale con el diseño de iPass"}
                      {r.types && r.types !== r.name ? ` · ${r.types}` : ""}
                    </span>
                  </span>
                </button>
                <span className="flex items-center gap-3">
                  <button type="button" onClick={() => pick(r.sectionId)} disabled={busy || readOnly} className="btn text-sm disabled:opacity-50">
                    {r.background ? "Cambiar imagen" : "Subir imagen"}
                  </button>
                  {r.background && (
                    <button type="button" onClick={() => remove(r)} disabled={busy || readOnly} className="text-sm text-[var(--danger)] hover:underline disabled:opacity-50">
                      Quitar
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>

        {preparing && <p className="text-sm text-[var(--ink-muted)]">Preparando la imagen…</p>}
        {draft && (
          <div className="flex flex-wrap items-center gap-3 rounded-md bg-[var(--warn-soft)] px-3 py-2.5 text-sm">
            <span className="flex-1">
              Mira la muestra: así va a quedar «{target.name}». Todavía no se guardó.
            </span>
            {target.sold > 0 && (
              <fieldset className="basis-full space-y-1.5" disabled={busy}>
                <legend className="mb-1 font-medium">Ya hay {target.sold} vendida(s). ¿Cuáles llevan esta imagen?</legend>
                <label className="flex items-start gap-2">
                  <input type="radio" name="alcance" checked={onlyNew} onChange={() => setOnlyNew(true)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
                  Solo las que se vendan desde ahora. Las ya vendidas quedan como están.
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" name="alcance" checked={!onlyNew} onChange={() => setOnlyNew(false)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
                  Todas, también las ya vendidas. Su QR sigue siendo el mismo.
                </label>
              </fieldset>
            )}
            <button type="button" onClick={() => setDraft(null)} disabled={busy} className="btn text-sm">
              Descartar
            </button>
            <button
              type="button"
              onClick={() => send(saveTicketBackgroundAction, draft.sectionId, onlyNew ? "Diseño guardado: lo llevan las entradas que se vendan desde ahora." : "Diseño guardado: los compradores ya ven sus entradas así.", draft.blob)}
              disabled={busy}
              className="btn btn-dark text-sm"
            >
              {pending ? "Guardando…" : "Guardar diseño"}
            </button>
          </div>
        )}
        {note && (
          <p role={note.ok ? "status" : "alert"} className={`text-sm ${note.ok ? "text-[var(--success)]" : "text-[var(--danger)]"}`}>
            {note.text}
          </p>
        )}
        <div className="space-y-2 rounded-md bg-[var(--surface-2)] px-3 py-3 text-sm">
          <p>
            <strong>Para el diseñador:</strong> una sola imagen vertical de 1080 × 1920 px. El diseño se ve arriba (626 px) y al pie (302 px); el centro
            queda oscurecido, porque ahí van los datos y el QR.
          </p>
          <p>
            <a href="/plantilla-entrada.png" download="plantilla-entrada-ipass.png" className="font-medium text-[var(--accent)] underline">
              Descargar la plantilla con las medidas
            </a>
          </p>
          <p className="text-xs text-[var(--ink-dim)]">
            Una imagen apaisada también sirve: se ve entera en la parte de arriba. Si pesa mucho, se achica sola.
          </p>
        </div>
      </div>

      <figure className="mx-auto w-full max-w-[300px]">
        <figcaption className="mb-2 text-xs text-[var(--ink-muted)]">Muestra: {row.sectionId === null ? "una entrada cualquiera" : `una entrada de ${row.name}`}</figcaption>
        <SampleTicket picture={shown} sample={sample} typeName={row.typeName} />
      </figure>
    </div>
  );
}

/** Muestra de la entrada como la ve el comprador (el QR es de adorno). */
function SampleTicket({ picture, sample, typeName }: { picture: TicketPicture | null; sample: { title: string; when: string; venue: string }; typeName: string }) {
  return (
    <TicketArt picture={picture} className="shadow-md">
      <p className="text-xs uppercase tracking-wide text-[var(--t-muted)]">Entrada</p>
      <p className="text-xl font-semibold leading-tight">{sample.title}</p>
      <p className="text-xs text-[var(--t-muted)]">
        {sample.when} · {sample.venue}
      </p>
      <p className="mt-1 font-semibold">{typeName}</p>
      <div className="mx-auto my-3 w-36 rounded-xl bg-white p-2" aria-hidden>
        <SampleQr />
      </div>
      <p className="font-mono text-sm tracking-wider">ABCDE-12345</p>
    </TicketArt>
  );
}

/** Dibujo con forma de QR (no se puede leer): tres esquinas y puntos. */
function SampleQr() {
  const cells: [number, number][] = [];
  const corner = (x: number, y: number) => (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
  for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) if (!corner(x, y) && (x * 7 + y * 11 + x * y * 3) % 5 < 2) cells.push([x, y]);
  return (
    <svg viewBox="0 0 21 21" className="block w-full" shapeRendering="crispEdges" fill="#192438">
      {[[0, 0], [14, 0], [0, 14]].map(([x, y]) => (
        <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
          <path d="M0 0h7v7H0zM1 1v5h5V1z" fillRule="evenodd" />
          <path d="M2 2h3v3H2z" />
        </g>
      ))}
      <path d={cells.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join("")} />
    </svg>
  );
}
