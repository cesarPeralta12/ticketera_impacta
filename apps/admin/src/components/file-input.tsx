"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { fileSizeLabel } from "@ticketera/core";
import { shrinkImage } from "@/lib/shrink-image";

/**
 * Campo de archivo con tope de peso: lo revisa al elegirlo, antes de mandar nada. Con `shrink`, una imagen muy pesada (o
 * de un tipo que el servidor no recibe) se achica y se pasa a JPG sola. Mientras el archivo no sirva, el formulario no se
 * envía (setCustomValidity) y el motivo queda escrito debajo del campo.
 */
export function FileInput({
  maxBytes,
  shrink,
  onPick,
  className = "field",
  ...props
}: Omit<ComponentProps<"input">, "type" | "onChange" | "ref"> & {
  maxBytes: number;
  /** Imágenes: lado mayor al achicar y los tipos que el servidor recibe tal cual. */
  shrink?: { maxSide: number; types: string[] };
  /** Se eligió otro archivo (o ninguno). */
  onPick?: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  /** Cuenta las elecciones: si eligen otra imagen mientras una se achica, la primera ya no cuenta. */
  const turn = useRef(0);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  // El formulario se limpió (se guardó bien): el aviso del archivo anterior ya no va.
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const clear = () => {
      turn.current++;
      ref.current?.setCustomValidity("");
      setNote(null);
    };
    form.addEventListener("reset", clear);
    return () => form.removeEventListener("reset", clear);
  }, []);

  async function check(input: HTMLInputElement) {
    const mine = ++turn.current;
    const block = (text: string) => {
      input.setCustomValidity(text);
      setNote({ ok: false, text });
    };
    input.setCustomValidity("");
    setNote(null);
    const file = input.files?.[0];
    if (!file) return;
    if (file.size <= maxBytes && (!shrink || shrink.types.includes(file.type))) return;
    if (!shrink || file.type === "image/svg+xml") {
      block(`Este archivo pesa ${fileSizeLabel(file.size)} y el máximo es ${fileSizeLabel(maxBytes)}. Elige uno más liviano.`);
      return;
    }
    input.setCustomValidity("Espera un momento: se está preparando la imagen.");
    setNote({ ok: true, text: "Preparando la imagen…" });
    try {
      const small = await shrinkImage(file, { maxSide: shrink.maxSide, maxBytes });
      if (mine !== turn.current) return;
      const files = new DataTransfer();
      files.items.add(new File([small], `${file.name.replace(/\.[^.]+$/, "") || "imagen"}.jpg`, { type: "image/jpeg" }));
      input.files = files.files;
      input.setCustomValidity("");
      setNote({ ok: true, text: `Imagen lista: pesaba ${fileSizeLabel(file.size)} y quedó en ${fileSizeLabel(small.size)}.` });
    } catch {
      if (mine === turn.current) block("No se pudo leer esa imagen: prueba con un JPG o PNG.");
    }
  }

  return (
    <>
      <input
        {...props}
        ref={ref}
        type="file"
        className={className}
        onChange={(e) => {
          onPick?.();
          void check(e.currentTarget);
        }}
      />
      {note && (
        <span role={note.ok ? "status" : "alert"} className={`text-xs ${note.ok ? "text-[var(--ink-muted)]" : "text-[var(--danger)]"}`}>
          {note.text}
        </span>
      )}
    </>
  );
}
