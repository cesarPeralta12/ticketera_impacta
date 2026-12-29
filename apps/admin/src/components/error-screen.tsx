"use client";

import Link from "next/link";

/**
 * Lo que se ve cuando algo falla sin control (la acción o la pantalla lanzó un error): en español, con qué hacer y el
 * código que identifica el error en los registros del servidor. Sin esto sale la pantalla negra de Next, en inglés.
 */
export function ErrorScreen({ digest }: { digest?: string }) {
  return (
    <div role="alert" className="card mx-auto mt-10 max-w-lg space-y-3 p-6">
      <h1 className="text-xl font-semibold tracking-tight">No se pudo completar</h1>
      <p className="text-sm text-[var(--ink-muted)]">
        Algo falló de nuestro lado. Recarga la página y, antes de repetir el último cambio, revisa si ya quedó guardado.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => window.location.reload()} className="btn btn-primary">
          Recargar la página
        </button>
        <Link href="/" className="btn">
          Ir al inicio
        </Link>
      </div>
      {digest && (
        <p className="text-xs text-[var(--ink-dim)]">
          Si vuelve a pasar, envíale a iPass este código: <span className="font-mono">{digest}</span>
        </p>
      )}
    </div>
  );
}
