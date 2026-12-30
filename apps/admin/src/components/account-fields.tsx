"use client";

import { useState } from "react";

export type AccountOrg = { id: string; name: string; platform: boolean; nightlife: boolean };
export type AccountClient = { id: string; name: string; teamOrganizationId: string | null };

const LABEL = {
  OPERATOR: "Operador de puerta",
  CASHIER: "Cajero (boletería y barra)",
  PROMOTER: "Promotor (vende con QR)",
  BAR: "Barra (lee QR de consumo)",
  CLIENT: "Cliente (solo lectura)",
  ADMIN: "Administrador",
  OWNER: "Dueño",
} as const;

type Role = keyof typeof LABEL;

/** Personal de operación: trabaja los eventos de su organización y, si es cliente de iPass, los que iPass le opera. */
const OPERATION_ROLES: Role[] = ["OPERATOR", "CASHIER", "BAR", "PROMOTER"];

/**
 * Organización y rol de una cuenta nueva. iPass elige a qué organizador (o a iPass) pertenece; los roles que se pueden
 * dar dependen de ahí: en un organizador hay administrador, personal y promotores; en iPass, además, dueños y clientes.
 * Un organizador con administración propia crea siempre en el suyo y solo a su personal.
 */
export function AccountFields({
  orgs,
  defaultOrgId,
  chooseOrg,
  canMakeAdmins,
  canMakeOwners,
  clients,
}: {
  orgs: AccountOrg[];
  defaultOrgId: string;
  /** Solo iPass elige la organización. */
  chooseOrg: boolean;
  /** iPass puede dar administradores; un organizador, no. */
  canMakeAdmins: boolean;
  canMakeOwners: boolean;
  clients: AccountClient[];
}) {
  const [orgId, setOrgId] = useState(defaultOrgId);
  const org = orgs.find((o) => o.id === orgId) ?? orgs[0]!;
  const roles: Role[] = [
    "OPERATOR",
    "CASHIER",
    "BAR",
    "PROMOTER",
    ...(org.platform ? (["CLIENT"] as Role[]) : []),
    ...(canMakeAdmins ? (["ADMIN"] as Role[]) : []),
    ...(org.platform && canMakeOwners ? (["OWNER"] as Role[]) : []),
  ];
  const [role, setRole] = useState<Role>("OPERATOR");
  const effectiveRole = roles.includes(role) ? role : "OPERATOR";
  // El organizador también es cliente de iPass: su equipo trabaja los eventos que iPass le opera.
  const isClient = !org.platform && clients.some((c) => c.teamOrganizationId === org.id);

  return (
    <>
      {chooseOrg && (
        <label className="label">
          Para
          <select name="organizationId" value={orgId} onChange={(e) => setOrgId(e.target.value)} className="field min-w-52">
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.platform ? "iPass (cuentas propias)" : `${o.name}${o.nightlife ? " · boliche" : ""}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="label">
        Rol
        <select name="role" value={effectiveRole} onChange={(e) => setRole(e.target.value as Role)} className="field">
          {roles.map((r) => (
            <option key={r} value={r}>
              {r === "ADMIN" && !org.platform ? "Administrador del organizador" : LABEL[r]}
            </option>
          ))}
        </select>
      </label>
      {chooseOrg && org.platform && OPERATION_ROLES.includes(effectiveRole) && (
        <p role="note" className="basis-full rounded-md bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--ink-muted)]">
          Será personal de <strong>iPass</strong>. Si la persona es de un organizador o boliche, elígelo en <strong>«Para»</strong>: queda en su
          grupo y también puede trabajar los eventos que iPass le maneja.
        </p>
      )}
      {chooseOrg && org.platform && (effectiveRole === "ADMIN" || effectiveRole === "OWNER") && (
        <p role="note" className="basis-full rounded-md bg-[var(--warn-soft)] px-3 py-2 text-sm text-[var(--warn)]">
          Ojo: en iPass, esta cuenta <strong>ve y cambia todo</strong>: eventos, ventas y cuentas de todos los organizadores. Para que alguien vea
          solo lo de su empresa, elige su organizador en <strong>«Para»</strong>.
        </p>
      )}
      {chooseOrg && !org.platform && OPERATION_ROLES.includes(effectiveRole) && (
        <p role="note" className="basis-full rounded-md bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--ink-muted)]">
          Podrás asignarle los eventos de <strong>{org.name}</strong>
          {isClient ? " y los que iPass le maneja como cliente." : ". Cuando iPass le maneje un evento (en el evento, «Cliente»), también ese."}
        </p>
      )}
      {chooseOrg && !org.platform && effectiveRole === "ADMIN" && (
        <p role="note" className="basis-full rounded-md bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--ink-muted)]">
          Verá solo lo de <strong>{org.name}</strong>: sus eventos, ventas e ingresos{isClient && ", también los que iPass le maneja"}. No ve nada de otros
          organizadores.
        </p>
      )}
      {org.platform && effectiveRole === "CLIENT" && (
        <label className="label">
          Cliente
          <select name="clientId" defaultValue="" className="field">
            <option value="">—</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
