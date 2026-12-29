"use client";

import { useState, useTransition } from "react";
import type { AccessListResult, AccessRow } from "@/lib/actions/users";
import { csvCell } from "@/lib/csv";
import { CopyButton } from "./copy-button";

export type PendingAccount = { userId: string; name: string; email: string; role: string; organizationId: string; organizationName: string };

const HEADER = ["Nombre", "Correo", "Contraseña temporal", "Rol", "Organización", "Dónde entra"];

/**
 * Lista de accesos para entregar: se eligen cuentas que todavía no entraron, se les genera una contraseña temporal nueva
 * y se descarga la lista. Las contraseñas se guardan cifradas: solo se pueden ver aquí, en el momento de generarlas.
 */
export function AccessList({
  accounts,
  ownPassword,
  max,
  action,
}: {
  accounts: PendingAccount[];
  /** Cuántas cuentas ya tienen la contraseña que eligió la persona (no pueden ir en la lista). */
  ownPassword: number;
  max: number;
  action: (userIds: string[]) => Promise<AccessListResult>;
}) {
  const [organizationId, setOrganizationId] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<AccessRow[] | null>(null);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  const organizations = [...new Map(accounts.map((a) => [a.organizationId, a.organizationName]))];
  const shown = organizationId ? accounts.filter((a) => a.organizationId === organizationId) : accounts;
  // Solo cuentan las que se ven: lo que queda fuera del filtro no se cambia sin querer.
  const chosen = shown.filter((a) => picked.has(a.userId));
  const allChosen = shown.length > 0 && chosen.length === shown.length;

  function toggle(userId: string) {
    const next = new Set(picked);
    if (!next.delete(userId)) next.add(userId);
    setPicked(next);
  }

  function generate() {
    if (!window.confirm(`Se generará una contraseña temporal nueva para ${chosen.length} cuenta(s). Si ya les habías entregado otra, deja de servir. ¿Continuar?`)) return;
    setError("");
    startTransition(async () => {
      try {
        const answer = await action(chosen.map((a) => a.userId));
        if (answer.ok) setResult(answer.rows);
        else setError(answer.error);
      } catch {
        setError("No se pudo generar la lista. Revisa tu conexión y vuelve a intentarlo.");
      }
    });
  }

  const cells = (rows: AccessRow[]) => rows.map((r) => [r.name, r.email, r.password, r.role, r.organizationName, r.panel ? window.location.origin : "App del celular"]);

  function download(rows: AccessRow[]) {
    const text = [HEADER, ...cells(rows)].map((row) => row.map(csvCell).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${text}\r\n`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "accesos-ipass.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  if (result) {
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-md bg-[var(--warn-soft)] px-3 py-2 text-sm text-[var(--warn)]">
          Descarga la lista ahora: al salir de esta página las contraseñas ya no se pueden volver a ver. Entrega a cada persona solo la suya; al
          entrar por primera vez tiene que cambiarla.
        </p>
        <div className="max-h-80 overflow-auto rounded-lg border border-[var(--border)]">
          <table className="w-full text-left text-sm">
            <thead className="eyebrow border-b border-[var(--border)]">
              <tr>
                <th className="px-3 py-2 font-normal">Cuenta</th>
                <th className="px-3 py-2 font-normal">Contraseña temporal</th>
                <th className="px-3 py-2 font-normal">Rol</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {result.map((r) => (
                <tr key={r.userId}>
                  <td className="px-3 py-2">
                    <span className="block font-medium">{r.name}</span>
                    <span className="font-mono text-xs text-[var(--ink-dim)]">{r.email}</span>
                  </td>
                  <td className="px-3 py-2 font-mono">{r.password}</td>
                  <td className="px-3 py-2 text-[var(--ink-muted)]">{r.role}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => download(result)} className="btn btn-primary">
            Descargar para Excel
          </button>
          <CopyButton text={result.map((r) => `${r.name}\t${r.email}\t${r.password}\t${r.role}`).join("\n")} label="Copiar lista" className="btn" />
          <button
            type="button"
            onClick={() => {
              setResult(null);
              setPicked(new Set());
            }}
            className="text-sm text-[var(--accent)] hover:underline"
          >
            Hacer otra lista
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {accounts.length === 0 ? (
        <p className="text-sm text-[var(--ink-muted)]">No hay cuentas de portero, cajero, barra o promotor con contraseña temporal.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            {organizations.length > 1 && (
              <label className="label">
                Organización
                <select value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} className="field min-w-52">
                  <option value="">Todas</option>
                  {organizations.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button type="button" onClick={() => setPicked(allChosen ? new Set() : new Set(shown.map((a) => a.userId)))} className="btn text-xs">
              {allChosen ? "Quitar todas" : `Marcar todas (${shown.length})`}
            </button>
          </div>
          <ul className="max-h-72 divide-y divide-[var(--border)] overflow-y-auto rounded-lg border border-[var(--border)] text-sm">
            {shown.map((a) => (
              <li key={a.userId}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-[var(--surface-2)]">
                  <input type="checkbox" checked={picked.has(a.userId)} onChange={() => toggle(a.userId)} className="accent-[var(--accent)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{a.name}</span>
                    <span className="font-mono text-xs text-[var(--ink-dim)]">{a.email}</span>
                  </span>
                  <span className="text-right text-xs text-[var(--ink-muted)]">
                    {a.role}
                    {organizations.length > 1 && <span className="block text-[var(--ink-dim)]">{a.organizationName}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {ownPassword > 0 && (
        <p className="text-xs text-[var(--ink-dim)]">
          {ownPassword} cuenta(s) no aparecen porque la persona ya eligió su contraseña: esa no la puede ver nadie. Si la olvidó, usa «Olvidé mi
          contraseña» al entrar.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      {accounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={generate} disabled={pending || chosen.length === 0 || chosen.length > max} className="btn btn-primary">
            {pending ? "Generando…" : chosen.length > 0 ? `Generar lista (${chosen.length})` : "Generar lista"}
          </button>
          {pending && <span className="text-sm text-[var(--ink-muted)]">Con muchas cuentas tarda unos segundos.</span>}
          {chosen.length > max && <span className="text-sm text-[var(--warn)]">Hasta {max} cuentas por lista: haz varias.</span>}
        </div>
      )}
    </div>
  );
}
