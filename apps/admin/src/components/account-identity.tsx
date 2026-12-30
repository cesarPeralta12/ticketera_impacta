import type { StaffRole } from "@ticketera/db";
import { ActionForm } from "@/components/action-form";
import { PasswordInput } from "@/components/password-input";
import { updateAccountIdentityAction } from "@/lib/actions/users";
import { canEditIdentity } from "@/lib/account-scope";
import type { Staff } from "@/lib/session";

/** Nombre y correo de una cuenta. Para cambiar el correo propio se pide la contraseña: con él se entra y se recupera. */
export function AccountIdentityCard({ staff, account }: { staff: Staff; account: { id: string; name: string; email: string; role: StaffRole; platform: boolean } }) {
  if (!canEditIdentity(staff, account)) return null;
  const own = account.id === staff.id;
  return (
    <section className="card p-6">
      <h2 className="eyebrow mb-1">Nombre y correo</h2>
      <p className="mb-4 text-sm text-[var(--ink-muted)]">
        {own ? "Con este correo entras al panel" : "Con este correo entra la persona"} y ahí llega el enlace si se olvida la contraseña. Revisa que esté bien escrito.
      </p>
      <ActionForm action={updateAccountIdentityAction} resetOnSuccess className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="userId" value={account.id} />
        <label className="label">
          Nombre
          <input name="name" required minLength={3} maxLength={120} defaultValue={account.name} autoComplete="off" className="field" />
        </label>
        <label className="label">
          Correo
          <input name="email" type="email" required maxLength={200} defaultValue={account.email} autoComplete="off" className="field" />
        </label>
        {own && (
          <label className="label">
            Tu contraseña (solo si cambias el correo)
            <PasswordInput name="password" autoComplete="current-password" className="field" />
          </label>
        )}
        <button type="submit" className="btn">
          Guardar
        </button>
      </ActionForm>
    </section>
  );
}
