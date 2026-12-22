"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { focusForReader } from "@/components/nfc-reading";
import { CameraReader } from "./camera-reader";

/** Leer el QR impreso en la manilla: con un lector USB (escribe y manda Enter), con la cámara o escribiendo su código. */
export function WristbandStep({ pending, hasCamera, onRead }: { pending: boolean; hasCamera: boolean; onRead: (raw: string) => void }) {
  const [value, setValue] = useState("");
  const [camera, setCamera] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // El lector USB de la entrada escribe después en este campo.
  useEffect(() => {
    if (!camera && !pending) focusForReader(input.current);
  }, [camera, pending]);

  const read = useCallback(
    (raw: string) => {
      setCamera(false);
      setValue("");
      if (raw.trim()) onRead(raw);
    },
    [onRead],
  );

  return (
    <div className="space-y-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          read(value);
        }}
        className="flex flex-wrap items-end gap-3"
      >
        <label className="label grow">
          QR de la manilla
          <input
            ref={input}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            placeholder="Lector USB o código impreso en la manilla"
            className="field font-mono"
          />
        </label>
        <button type="submit" disabled={pending || !value.trim()} className="btn btn-primary">
          {pending ? "Vinculando…" : "Vincular"}
        </button>
      </form>
      {hasCamera &&
        (camera ? (
          <CameraReader onRead={read} onClose={() => setCamera(false)} label="Cámara leyendo la manilla" />
        ) : (
          <button type="button" className="btn" onClick={() => setCamera(true)}>
            Leer la manilla con la cámara
          </button>
        ))}
    </div>
  );
}
