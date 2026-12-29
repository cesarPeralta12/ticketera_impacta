"use client";

import { useRef, useState } from "react";
import { EVENT_IMAGE_MAX_BYTES, EVENT_IMAGE_MAX_SIDE, eventImageSrc, normalizeImageUrl } from "@ticketera/core";
import { useReadOnly } from "@/components/read-only";
import { uploadEventImageAction } from "@/lib/actions/event-images";
import { shrinkImage } from "@/lib/shrink-image";

/**
 * Campo de imagen con vista previa: se pega el enlace de una foto o se sube un archivo (queda guardado en iPass y el
 * campo toma su ruta en la web, `/imagenes/<id>`, sin dominio). Así se nota al instante si la URL no es una foto.
 * `webBase` es la dirección de la web (WEB_URL): el panel vive en otro dominio y la vista previa de una foto subida se
 * pide allá.
 */
export function ImageUrlField({
  defaultValue,
  webBase,
  label = "Imagen",
  placeholder = "https://… (clic derecho sobre la foto → Copiar dirección de imagen)",
}: {
  defaultValue?: string | null;
  webBase: string;
  label?: string;
  placeholder?: string;
}) {
  const [value, setValue] = useState(defaultValue ?? "");
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const readOnly = useReadOnly();
  const normalized = value.trim() ? normalizeImageUrl(value) : "";
  const fixed = normalized && normalized !== value.trim();
  const src = eventImageSrc(normalized, webBase) ?? "";

  async function upload(file: File) {
    setUploadError(null);
    setUploaded(false);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("image", await shrinkImage(file, { maxSide: EVENT_IMAGE_MAX_SIDE, maxBytes: EVENT_IMAGE_MAX_BYTES }), "foto.jpg");
      const result = await uploadEventImageAction(fd);
      if ("error" in result) setUploadError(result.error);
      else {
        setValue(result.url);
        setUploaded(true);
      }
    } catch {
      setUploadError("No se pudo leer esa foto: prueba con un JPG o PNG.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <div className="label">
      <label htmlFor="imageUrl">{label}</label>
      <div className="flex gap-2">
        <input
          id="imageUrl"
          name="imageUrl"
          // Texto y no `url`: una foto subida queda como /imagenes/<id> y el navegador no dejaría guardar el formulario.
          type="text"
          inputMode="url"
          autoComplete="off"
          placeholder={placeholder}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setUploaded(false);
          }}
          className="field min-w-0 flex-1"
        />
        {/* Sin `name`: el archivo no viaja con el formulario del evento, se sube aparte y queda su dirección arriba. */}
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={uploading || readOnly}
          className="btn shrink-0 whitespace-nowrap text-sm disabled:opacity-50"
        >
          {uploading ? "Subiendo…" : "Subir archivo"}
        </button>
      </div>
      <p className="text-xs text-[var(--ink-dim)]">Pega el enlace de una foto o sube una desde tu computadora o celular (JPG, PNG o WebP).</p>
      {uploadError && <p className="text-xs text-[var(--danger)]">{uploadError}</p>}
      {uploaded && (
        <p className="text-xs text-[var(--accent)]">Foto subida. Se verá en la web cuando guardes el formulario.</p>
      )}
      {src && (
        <div className="mt-1 flex items-start gap-3">
          {failedSrc === src ? (
            <p className="text-xs text-[var(--danger)]">
              Esta dirección no muestra una imagen. En Google, abre la foto, haz clic derecho sobre ella y elige
              «Copiar dirección de imagen».
            </p>
          ) : (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- vista previa de una URL arbitraria */}
              <img
                src={src}
                alt="Vista previa"
                onError={() => setFailedSrc(src)}
                className="h-20 w-32 rounded-md border border-[var(--border)] object-cover"
              />
              {fixed && (
                <p className="text-xs text-[var(--accent)]">
                  Pegaste el enlace de una página de búsqueda: se guardará la imagen real.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
