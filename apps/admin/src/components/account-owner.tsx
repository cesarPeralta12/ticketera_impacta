import { canMoveAccount, prisma, type StaffRole } from "@ticketera/db";
import { ActionForm } from "@/components/action-form";
import { moveAccountAction } from "@/lib/actions/users";

type Owner = { id: string; name: string; isPlatform: boolean };

/** Organizadores cuyos eventos (los que iPass les opera) tiene asignados esta cuenta de iPass. */
function teamsWorkedBy(userId: string) {
  return prisma.organization.findMany({
    where: {
      isPlatform: false,
      status: "ACTIVE",
      teamOf: {
        some: {
          events: {
            some: {
              OR: [{ sessions: { some: { doorAssignments: { some: { userId } } } } }, { salesAssignments: { some: { userId } } }, { promoters: { some: { userId } } }],
            },
          },
        },
      },
    },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
}

/**
 * Aviso en la ficha de una cuenta de iPass que trabaja los eventos de un cliente con equipo propio: si la persona es de
 * ese equipo, se la pasa con un botón y conserva lo asignado.
 */
export async function AccountMoveNotice({ userId, organization }: { userId: string; organization: Owner }) {
  if (!organization.isPlatform) return null;
  const teams = await teamsWorkedBy(userId);
  if (teams.length === 0) return null;
  return (
    <div role="note" className="space-y-3 rounded-md bg-[var(--warn-soft)] px-4 py-3 text-sm text-[var(--warn)]">
      <p>
        Esta cuenta es de iPass y trabaja eventos de <strong>{teams.map((t) => t.name).join(", ")}</strong>. Si la persona es de su equipo, pásala: queda
        en su grupo de Usuarios y conserva los eventos de ese organizador que ya tiene asignados.
      </p>
      <div className="flex flex-wrap gap-2">
        {teams.map((t) => (
          <ActionForm key={t.id} action={moveAccountAction} confirm={`¿Pasar esta cuenta a ${t.name}? Conserva sus eventos asignados de ${t.name} y tendrá que volver a iniciar sesión.`}>
            <input type="hidden" name="userId" value={userId} />
            <input type="hidden" name="organizationId" value={t.id} />
            <button type="submit" className="btn">
              Pasar a {t.name}
            </button>
          </ActionForm>
        ))}
      </div>
    </div>
  );
}

/** De qué organización es la cuenta, y pasarla a otra si se creó en el lugar equivocado. Solo para iPass. */
export async function AccountOwnerCard({ userId, role, organization }: { userId: string; role: StaffRole; organization: Owner }) {
  const all = await prisma.organization.findMany({
    where: { id: { not: organization.id }, OR: [{ isPlatform: true }, { status: "ACTIVE" }] },
    orderBy: [{ isPlatform: "desc" }, { name: "asc" }],
    select: { id: true, name: true, isPlatform: true },
  });
  const organizations = all.filter((o) => canMoveAccount(role, organization, o));
  if (organizations.length === 0) return null;
  const admin = role === "ADMIN";
  return (
    <section className="card p-6">
      <h2 className="eyebrow mb-1">De quién es esta cuenta</h2>
      <p className="mb-4 text-sm text-[var(--ink-muted)]">
        Ahora es de <strong>{organization.isPlatform ? "iPass" : organization.name}</strong>
        {admin
          ? ", y ve y cambia todo. Si es el administrador de un organizador, pásalo al suyo: conserva su correo y su contraseña, y desde ahí ve solo sus eventos."
          : ". Si se creó en el lugar equivocado, pásala: conserva su correo y su contraseña, y los eventos asignados que también trabaja la otra organización. Lo demás que tenía asignado se quita."}{" "}
        Tendrá que volver a iniciar sesión.
      </p>
      <ActionForm
        action={moveAccountAction}
        confirm={
          admin
            ? "¿Pasar este administrador a ese organizador? Deja de ver y manejar iPass, y tendrá que volver a iniciar sesión."
            : "¿Pasar la cuenta a esa organización? Pierde lo asignado que esa organización no trabaja y tendrá que volver a iniciar sesión."
        }
        className="flex flex-wrap items-end gap-3"
      >
        <input type="hidden" name="userId" value={userId} />
        <label className="label">
          Pasar a
          <select key={organization.id} name="organizationId" required defaultValue="" className="field min-w-52">
            <option value="" disabled>
              Elige
            </option>
            {organizations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.isPlatform ? "iPass (cuentas propias)" : o.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn">
          Pasar la cuenta
        </button>
      </ActionForm>
    </section>
  );
}
