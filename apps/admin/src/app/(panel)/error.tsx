"use client";

import { ErrorScreen } from "@/components/error-screen";

/** Errores de una pantalla del panel: el menú sigue a la vista. */
export default function PanelError({ error }: { error: Error & { digest?: string } }) {
  return <ErrorScreen digest={error.digest} />;
}
