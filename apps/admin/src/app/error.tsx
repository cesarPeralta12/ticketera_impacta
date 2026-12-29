"use client";

import { ErrorScreen } from "@/components/error-screen";

/** Errores fuera del panel (ingreso, contraseña) o del propio marco del panel. */
export default function AppError({ error }: { error: Error & { digest?: string } }) {
  return (
    <main className="px-4">
      <ErrorScreen digest={error.digest} />
    </main>
  );
}
