"use client";

import { useState, useTransition } from "react";
import type { AccountSheetResult } from "@/lib/actions/users";

/**
 * Descarga el Excel con las cuentas de un grupo. Las contraseñas se guardan cifradas: solo salen las temporales, y para
 * eso se genera una nueva a cada cuenta que todavía no entró.
 */
export function AccountSheet({
  organizationId,
  pending,
  max,
  action,
}: {
  organizationId: string;
  /** Cuentas del grupo que todavía entran con contraseña temporal. */
  pending: number;
  max: number;
  action: (organizationId: string, withPasswords: boolean) => Promise<AccountSheetResult>;
}) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, startTransition] = useTransition();

  function download(withPasswords: boolean) {
    if (withPasswords && !window.confirm(`Se generará una contraseña temporal nueva para ${pending} cuenta(s). Si ya les habías entregado otra, deja de servir. ¿Continuar?`)) return;
    setMessage(null);
    startTransition(async () => {
      try {
        const answer = await action(organizationId, withPasswords);
        if (!answer.ok) return setMessage({ ok: false, text: answer.error });
        const bytes = Uint8Array.from(atob(answer.file), (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = answer.name;
        link.click();
        URL.revokeObjectURL(url);
        setMessage({ ok: true, text: answer.renewed > 0 ? `Descargado, con ${answer.renewed} contraseña(s) nueva(s). Guárdalo: no se pueden volver a ver.` : "Descargado." });
      } catch {
        setMessage({ ok: false, text: "No se pudo generar el archivo. Revisa tu conexión y vuelve a intentarlo." });
      }
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => download(true)} disabled={busy || pending === 0 || pending > max} className="btn btn-primary">
          Con contraseñas temporales ({pending})
        </button>
        <button type="button" onClick={() => download(false)} disabled={busy} className="btn">
          Sin contraseñas
        </button>
      </div>
      {pending === 0 && <p className="text-sm text-[var(--ink-muted)]">Todas las personas de este grupo ya eligieron su contraseña: esa no la puede ver nadie.</p>}
      {pending > max && <p className="text-sm text-[var(--warn)]">Son más de {max}: con contraseñas, hazlo por partes en «Lista de accesos».</p>}
      {busy && <p className="text-sm text-[var(--ink-muted)]">Generando… con muchas cuentas tarda unos segundos.</p>}
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-[var(--success)]" : "text-[var(--danger)]"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
