import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { DEFAULT_TIMEZONE, formatDateTime } from "@ticketera/core";
import { clientAccessOpen, prisma, type Prisma } from "@ticketera/db";
import { ActionForm } from "@/components/action-form";
import { FilterForm } from "@/components/filter-form";
import { PAGE_SIZE, Pager, pageFrom } from "@/components/pager";
import { createClientAction, setClientTeamAction } from "@/lib/actions/clients";
import { redirect } from "next/navigation";
import { requirePlatform } from "@/lib/session";

export const metadata: Metadata = { title: "Clientes" };

export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ q?: string; pagina?: string }> }) {
  await connection();
  const staff = await requirePlatform();
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  // Los clientes son de Impacta (eventos que Impacta opera para otros), no de un organizador.
  if (staff.viewingAs) redirect("/");
  const clientsWhere: Prisma.ClientWhereInput = {
      organizationId: staff.organization.id,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { taxId: { contains: q, mode: "insensitive" } },
              { events: { some: { title: { contains: q, mode: "insensitive" } } } },
              { memberships: { some: { user: { email: { contains: q, mode: "insensitive" } } } } },
            ],
          }
        : {}),
  };
  const total = await prisma.client.count({ where: clientsWhere });
  const page = pageFrom(sp.pagina, Math.ceil(total / PAGE_SIZE));
  const clients = await prisma.client.findMany({
    where: clientsWhere,
    orderBy: { name: "asc" },
    take: PAGE_SIZE,
    skip: (page - 1) * PAGE_SIZE,
    include: {
      teamOrganization: {
        select: { id: true, name: true, members: { where: { user: { active: true } }, select: { role: true } } },
      },
      events: { orderBy: { createdAt: "desc" }, select: { id: true, title: true, status: true, clientAccessEnabled: true, clientAccessUntil: true } },
      memberships: { include: { user: { select: { name: true, email: true, active: true } } } },
    },
  });
  const organizers = await prisma.organization.findMany({ where: { isPlatform: false }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const now = new Date();

  return (
    <div className="space-y-6">
      <div>
        <p className="eyebrow">{total} cliente(s)</p>
        <h1 className="text-2xl font-semibold tracking-tight">Clientes</h1>
        <p className="text-sm text-[var(--ink-muted)]">
          Productoras u organizadores para los que iPass gestiona eventos. Si el cliente es un organizador, su equipo trabaja
          esos eventos con sus propias cuentas y su administrador los ve sin cambiar nada. Si no, crea una cuenta con el rol
          cliente (en Usuarios): ve solo sus eventos, mientras su espacio esté abierto en Configuración del evento.
        </p>
      </div>

      <FilterForm key={JSON.stringify(sp)}>
        <label className="label grow basis-64">
          Buscar
          <input type="search" name="q" defaultValue={q} placeholder="Cliente, NIT, evento o correo" className="field" autoComplete="off" />
        </label>
      </FilterForm>

      {clients.length === 0 && q && <p className="card p-6 text-center text-[var(--ink-muted)]">Ningún cliente coincide con la búsqueda.</p>}

      <ul className="grid gap-3 md:grid-cols-2">
        {clients.map((c) => {
          const team = c.teamOrganization;
          // Con un administrador activo, el organizador ve sus eventos con sus propias cuentas.
          const teamWatches = Boolean(team?.members.some((m) => m.role === "ADMIN" || m.role === "OWNER"));
          return (
          <li key={c.id} className="card p-5">
            <p className="font-medium">{c.name}</p>
            <p className="text-sm text-[var(--ink-muted)]">
              {[c.taxId && `NIT ${c.taxId}`, c.contactEmail].filter(Boolean).join(" · ") || "Sin datos de contacto"}
            </p>
            <p className="eyebrow mt-3">Eventos</p>
            {c.events.length === 0 ? (
              <p className="text-sm text-[var(--ink-dim)]">Ninguno todavía.</p>
            ) : (
              <ul className="mt-1 space-y-1 text-sm">
                {c.events.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <Link href={`/eventos/${e.id}`} className="hover:text-[var(--accent)]">
                      {e.title}
                    </Link>
                    {teamWatches ? (
                      <span className={`badge ${e.status === "DRAFT" ? "bg-[var(--surface-2)] text-[var(--ink-muted)]" : "bg-[var(--success-soft)] text-[var(--success)]"}`}>
                        {e.status === "DRAFT" ? "Borrador: lo verá al publicarlo" : "Lo ve"}
                      </span>
                    ) : clientAccessOpen(e, now) ? (
                      <span className="badge bg-[var(--success-soft)] text-[var(--success)]">
                        Espacio abierto hasta {formatDateTime(e.clientAccessUntil!, DEFAULT_TIMEZONE)}
                      </span>
                    ) : (
                      <Link
                        href={`/eventos/${e.id}?tab=configuracion#cliente`}
                        className="badge bg-[var(--surface-2)] text-[var(--ink-muted)] hover:underline"
                        title="El cliente no ve este evento hasta que le abras el acceso"
                      >
                        Espacio cerrado: no lo ve →
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <p className="eyebrow mt-3">Su equipo</p>
            <ActionForm key={c.teamOrganizationId ?? "-"} action={setClientTeamAction} className="mt-1 flex flex-wrap items-end gap-2">
              <input type="hidden" name="clientId" value={c.id} />
              <label className="label grow">
                Organizador que es esta misma empresa
                <select name="teamOrganizationId" defaultValue={c.teamOrganizationId ?? ""} className="field">
                  <option value="">Ninguno</option>
                  {organizers.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="btn text-xs">
                Guardar
              </button>
            </ActionForm>
            {team && (
              <p className="mt-1 text-sm text-[var(--ink-muted)]">
                <Link href={`/usuarios?org=${team.id}`} className="underline">
                  {team.members.length} cuenta(s) activa(s)
                </Link>
                {!teamWatches && " · sin administrador: nadie suyo ve los eventos todavía"}
              </p>
            )}
            <p className="eyebrow mt-3">Cuentas «Cliente (solo lectura)»</p>
            {c.memberships.length === 0 && team ? (
              <p className="text-sm text-[var(--ink-dim)]">No hacen falta: entra con las cuentas de su equipo.</p>
            ) : c.memberships.length === 0 ? (
              <p className="text-sm text-[var(--ink-dim)]">
                Sin cuentas. Créalas en <Link href="/usuarios" className="underline">Usuarios</Link> con el rol cliente.
              </p>
            ) : (
              <ul className="mt-1 space-y-0.5 text-sm">
                {c.memberships.map((m) => (
                  <li key={m.id} className={m.user.active ? "" : "text-[var(--ink-dim)] line-through"}>
                    {m.user.name} <span className="font-mono text-xs text-[var(--ink-dim)]">{m.user.email}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
          );
        })}
      </ul>

      <Pager path="/clientes" params={{ q }} page={page} total={total} />

      <section data-tour="nuevo-cliente" className="card p-6">
        <h2 className="eyebrow mb-4">Nuevo cliente</h2>
        <ActionForm action={createClientAction} resetOnSuccess className="flex flex-wrap items-end gap-3">
          <label className="label">
            Nombre o razón social
            <input name="name" required className="field" />
          </label>
          <label className="label">
            NIT (opcional)
            <input name="taxId" className="field" />
          </label>
          <label className="label">
            Email de contacto (opcional)
            <input name="contactEmail" type="email" className="field" />
          </label>
          <button type="submit" className="btn btn-primary">
            Crear cliente
          </button>
        </ActionForm>
      </section>
    </div>
  );
}
