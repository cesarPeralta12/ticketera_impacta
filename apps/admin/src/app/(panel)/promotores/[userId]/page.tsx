import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DEFAULT_TIMEZONE, commissionLabel, formatCode, formatDateTime, formatMoney, promoLabel } from "@ticketera/core";
import { listPromoterCodes, prisma, promoterEvents, promoterSales } from "@ticketera/db";
import { AccountIdentityCard } from "@/components/account-identity";
import { AccountMoveNotice, AccountOwnerCard } from "@/components/account-owner";
import { ActionForm } from "@/components/action-form";
import { CopyButton } from "@/components/copy-button";
import { PromoterAssignmentFields } from "@/components/promoter-assignment-fields";
import { accountOrganizationId } from "@/lib/account-scope";
import { assignPromoterAction, createPromoterOfferAction, settlePromoterAction, unassignPromoterAction, updatePromoterCodeAction, updatePromoterPhoneAction } from "@/lib/actions/promoters";
import { pickerEvents } from "@/lib/picker-events";
import { ROLES, requireStaff } from "@/lib/session";

export const metadata: Metadata = { title: "Promotor" };

/**
 * Un promotor: sus eventos (funciones, comisión, cupo y vigencia: asignar, cambiar, quitar), lo que vendió, su
 * comisión por pagar con la liquidación, y su enlace. iPass abre el de cualquier organizador desde Usuarios, sin
 * "entrar" en él: se trabaja con la organización de la cuenta.
 */
export default async function PromoterPage({ params }: { params: Promise<{ userId: string }> }) {
  await connection();
  const staff = await requireStaff(ROLES.manage);
  const { userId } = await params;
  const organizationId = await accountOrganizationId(staff, userId);
  if (!organizationId) notFound();
  const member = await prisma.membership.findFirst({
    where: { userId, organizationId, role: "PROMOTER" },
    select: {
      user: { select: { id: true, name: true, email: true, phone: true, active: true } },
      organization: { select: { id: true, name: true, isPlatform: true, currency: true } },
    },
  });
  if (!member) notFound();
  const { user: promoter, organization } = member;
  /** De otro organizador: su lista de promotores se ve entrando en él. */
  const foreign = organization.id !== staff.organization.id;

  const now = new Date();
  const [assignments, sales, code, events, codes] = await Promise.all([
    promoterEvents(promoter.id, organization.id, now),
    promoterSales(promoter.id, { organizationId: organization.id, take: 30 }, now),
    prisma.promoCode.findFirst({ where: { organizationId: organization.id, promoterId: promoter.id, eventId: null, discountValue: 0 }, select: { code: true } }),
    pickerEvents(organization.id, now),
    listPromoterCodes(organization.id, promoter.id, now),
  ]);
  const money = (c: number) => formatMoney(c, organization.currency);
  const assigned = new Set(assignments.map((a) => a.eventId));
  const available = events.filter((e) => !assigned.has(e.id));
  const editable = !staff.readOnly;
  // A una cuenta desactivada no se le asigna nada, pero se le puede pagar la comisión que quedó pendiente.
  const assignable = editable && promoter.active;
  /** Eventos en los que quien mira puede ponerle un descuento: los que maneja (iPass, todos). */
  const offerEvents = staff.platform ? assignments : assignments.filter((a) => a.event.organizationId === staff.organization.id);

  return (
    <div className="space-y-6">
      <div>
        <Link href={foreign ? "/usuarios" : "/promotores"} className="text-sm text-[var(--ink-dim)] hover:text-[var(--ink)]">
          ← {foreign ? "Usuarios" : "Promotores"}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{promoter.name}</h1>
        <p className="text-sm text-[var(--ink-muted)]">
          {promoter.email}
          {promoter.phone && ` · ${promoter.phone}`}
          {foreign && ` · ${organization.isPlatform ? "iPass" : organization.name}`}
          {code && (
            <>
              {" "}
              · código <strong className="font-mono">{code.code}</strong>
            </>
          )}
        </p>
      </div>

      {!promoter.active && (
        <p role="note" className="rounded-md bg-[var(--surface-2)] px-4 py-3 text-sm text-[var(--ink-muted)]">
          Esta cuenta está <strong>desactivada</strong>: no puede entrar ni vender. Para asignarle eventos, actívala en Usuarios.
        </p>
      )}

      {staff.platform && <AccountMoveNotice userId={promoter.id} organization={organization} />}

      <dl className="stats grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          { label: "Comisión ganada", value: money(sales.totals.commission), tone: "magenta" },
          { label: "Por pagarle", value: money(sales.totals.toSettle), tone: "amber" },
          { label: "Entradas vendidas", value: String(sales.totals.tickets), tone: "blue" },
          { label: "Cobrado", value: money(sales.totals.amount), tone: "blue" },
          { label: "Hoy", value: `${sales.today.tickets} entr. · ${money(sales.today.amount)}`, tone: "blue" },
        ].map((s) => (
          <div key={s.label} className={`card tone-${s.tone} p-4`}>
            <dt className="eyebrow">{s.label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">{s.value}</dd>
          </div>
        ))}
      </dl>

      <section className="card p-6">
        <h2 className="eyebrow mb-1">Eventos que vende</h2>
        <p className="mb-4 text-sm text-[var(--ink-muted)]">
          Solo estos le aparecen para vender, y solo las funciones marcadas. La comisión: un % de lo que paga el cliente o un monto por entrada. El cupo
          es cuántas entradas puede vender él en ese evento (vacío: hasta agotar).
        </p>
        {assignments.length === 0 ? (
          <p className="mb-4 rounded-md bg-[var(--warn-soft)] px-3 py-2 text-sm text-[var(--warn)]">Sin eventos: al entrar no tiene nada para vender.</p>
        ) : (
          <ul className="mb-5 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {assignments.map(({ event, scope, ...rule }) => {
              const sold = sales.byEvent.find((e) => e.eventId === event.id);
              const functions = scope.whole ? "todas las funciones" : `${scope.sessionIds.length} función(es)`;
              const window = [scope.startsAt && `desde ${formatDateTime(scope.startsAt, DEFAULT_TIMEZONE)}`, scope.endsAt && `hasta ${formatDateTime(scope.endsAt, DEFAULT_TIMEZONE)}`]
                .filter(Boolean)
                .join(" ");
              const pickable = events.find((e) => e.id === event.id);
              return (
                <li key={event.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>
                      <span className="block font-medium">{event.title}</span>
                      <span className="text-sm text-[var(--ink-muted)]">
                        {commissionLabel(rule, money)} · {functions}
                        {rule.quota ? ` · cupo ${rule.quota}` : ""}
                        {window ? ` · ${window}` : ""}
                      </span>
                      <span className="block text-xs text-[var(--ink-dim)]">
                        {sold ? `${sold.tickets} entrada(s), ${money(sold.amount)} cobrado, ${money(sold.commission)} de comisión` : "Sin ventas todavía"}
                      </span>
                    </span>
                    <span className="flex items-center gap-3">
                      {code && <CopyButton text={code.code} label="Copiar su código" />}
                      {assignable && (
                        <ActionForm action={unassignPromoterAction} confirm={`¿Quitar "${event.title}" a ${promoter.name}? Lo que ya vendió sigue sumando.`}>
                          <input type="hidden" name="userId" value={promoter.id} />
                          <input type="hidden" name="eventId" value={event.id} />
                          <button type="submit" className="text-xs text-[var(--danger)] hover:underline">
                            Quitar
                          </button>
                        </ActionForm>
                      )}
                    </span>
                  </div>
                  {assignable && pickable && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs text-[var(--accent)]">Cambiar funciones, comisión, cupo o vigencia</summary>
                      <ActionForm action={assignPromoterAction} className="mt-3 space-y-3">
                        <input type="hidden" name="userId" value={promoter.id} />
                        <PromoterAssignmentFields
                          events={[pickable]}
                          current={{
                            eventId: event.id,
                            sessionIds: scope.whole ? [] : scope.sessionIds,
                            commissionType: rule.commissionType,
                            commissionValue: rule.commissionValue,
                            quota: rule.quota,
                            startsAt: scope.startsAt,
                            endsAt: scope.endsAt,
                          }}
                        />
                        <button type="submit" className="btn btn-primary">
                          Guardar cambios
                        </button>
                      </ActionForm>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {assignable &&
          (available.length === 0 ? (
            <p className="text-sm text-[var(--ink-muted)]">{events.length === 0 ? "No hay eventos con venta y funciones por delante para asignar." : "Ya tiene todos los eventos con venta."}</p>
          ) : (
            <ActionForm action={assignPromoterAction} resetOnSuccess className="space-y-3 rounded-lg border border-dashed border-[var(--border)] p-4">
              <input type="hidden" name="userId" value={promoter.id} />
              <p className="text-sm font-semibold">Asignar otro evento</p>
              <PromoterAssignmentFields events={available} />
              <button type="submit" className="btn btn-primary">
                Asignar
              </button>
            </ActionForm>
          ))}
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className="card space-y-3 p-6">
          <h2 className="eyebrow">Liquidación de comisiones</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Por pagarle: <strong className="text-[var(--ink)]">{money(sales.totals.toSettle)}</strong> ({sales.totals.toSettleOrders} venta(s) pagada(s) sin liquidar).
            Al liquidar se marcan como pagadas y lo que venda después queda para la próxima.
          </p>
          {editable && sales.totals.toSettle > 0 && (
            <ActionForm action={settlePromoterAction} confirm={`¿Registrar que se le pagaron ${money(sales.totals.toSettle)} a ${promoter.name}?`} className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="userId" value={promoter.id} />
              <label className="label min-w-48 flex-1">
                Nota (opcional)
                <input name="note" maxLength={200} placeholder="ej. transferencia BNB 28/10" className="field" />
              </label>
              <button type="submit" className="btn btn-primary">
                Liquidar {money(sales.totals.toSettle)}
              </button>
            </ActionForm>
          )}
          {sales.payouts.length > 0 && (
            <ul className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] text-sm">
              {sales.payouts.map((p) => (
                <li key={p.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                  <span>
                    <span className="font-mono font-semibold">{formatMoney(p.amount, p.currency)}</span> · {p.orders} venta(s)
                    {p.note && <span className="block text-xs text-[var(--ink-dim)]">{p.note}</span>}
                  </span>
                  <span className="text-xs text-[var(--ink-dim)]">
                    {formatDateTime(p.createdAt, DEFAULT_TIMEZONE)} · {p.createdBy.name}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card space-y-3 p-6">
          <h2 className="eyebrow">Contacto</h2>
          {editable ? (
            <ActionForm action={updatePromoterPhoneAction} className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="userId" value={promoter.id} />
              <label className="label">
                Teléfono o WhatsApp
                <input name="phone" type="tel" defaultValue={promoter.phone ?? ""} placeholder="77123456" className="field" />
              </label>
              <button type="submit" className="btn">
                Guardar
              </button>
            </ActionForm>
          ) : (
            <p className="text-sm">{promoter.phone ?? "Sin teléfono."}</p>
          )}
          <p className="text-xs text-[var(--ink-dim)]">
            Para desactivar la cuenta o cerrar sus sesiones: <Link href="/usuarios" className="underline">Usuarios</Link>. Sus ventas y su historial se conservan.
          </p>
        </section>
      </div>

      <section className="card space-y-4 p-6" id="codigos">
        <div>
          <h2 className="eyebrow mb-1">Códigos de este promotor</h2>
          <p className="text-sm text-[var(--ink-muted)]">
            Todo lo que se compra con ellos suma a su comisión. Su código personal no descuenta nada; los de descuento son para un evento.
          </p>
        </div>
        {codes.length === 0 ? (
          <p className="text-sm text-[var(--ink-muted)]">Todavía no tiene códigos: el personal se crea al asignarle un evento.</p>
        ) : (
          <ul className="divide-y divide-[var(--border)] text-sm">
            {codes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="flex flex-wrap items-center gap-2">
                  {/* El detalle (límites, activar o desactivar) lo abre quien maneja el código. */}
                  {c.organizationId === staff.organization.id ? (
                    <Link href={`/promociones/${c.id}`} className="font-mono font-semibold text-[var(--accent)] hover:underline">
                      {c.code}
                    </Link>
                  ) : (
                    <span className="font-mono font-semibold">{c.code}</span>
                  )}
                  <span className="badge bg-[var(--surface-2)] text-[var(--ink-muted)]">{c.discountValue > 0 ? promoLabel(c, money) : "Personal"}</span>
                  {!c.active && <span className="badge bg-[var(--surface-2)] text-[var(--ink-dim)]">Desactivado</span>}
                </span>
                <span className="text-[var(--ink-muted)]">
                  {c.event?.title ?? "Todos sus eventos"} · {c.paidUses} uso(s) pagado(s) · comisión {money(c.commission)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {assignable && (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <ActionForm action={updatePromoterCodeAction} className="grid justify-items-start gap-3 rounded-lg border border-[var(--border)] p-4">
              <input type="hidden" name="userId" value={promoter.id} />
              <p className="text-sm font-semibold">Cambiar su código personal</p>
              <label className="label w-full">
                Código
                <input key={code?.code} name="code" required maxLength={24} defaultValue={code?.code ?? ""} placeholder="PEPITO" autoComplete="off" className="field font-mono uppercase" />
              </label>
              <p className="text-xs text-[var(--ink-dim)]">El anterior deja de funcionar. Lo que ya vendió con él sigue sumando.</p>
              <button type="submit" className="btn">
                Guardar código
              </button>
            </ActionForm>
            {offerEvents.length > 0 ? (
              <ActionForm action={createPromoterOfferAction} resetOnSuccess className="grid justify-items-start gap-3 rounded-lg border border-dashed border-[var(--border)] p-4">
                <input type="hidden" name="userId" value={promoter.id} />
                <p className="text-sm font-semibold">Crear un código con descuento</p>
                <div className="grid w-full gap-3 sm:grid-cols-2">
                  <label className="label">
                    Evento
                    <select name="eventId" required className="field">
                      {offerEvents.map((a) => (
                        <option key={a.eventId} value={a.eventId}>
                          {a.event.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="label">
                    Código (vacío: se arma con su nombre)
                    <input name="code" maxLength={24} placeholder="PEPITO5" autoComplete="off" className="field font-mono uppercase" />
                  </label>
                  <label className="label">
                    Descuento
                    <select name="discountType" defaultValue="PERCENT" className="field">
                      <option value="PERCENT">Porcentaje (%)</option>
                      <option value="FIXED">Monto fijo por entrada (Bs)</option>
                    </select>
                  </label>
                  <label className="label">
                    Valor (% o Bs)
                    <input name="discountValue" required inputMode="decimal" placeholder="5" className="field" />
                  </label>
                  <label className="label">
                    Máximo de compras (vacío: sin límite)
                    <input name="maxUses" inputMode="numeric" className="field" />
                  </label>
                  <label className="label">
                    Vale hasta (opcional)
                    <input name="endsAt" type="datetime-local" className="field" />
                  </label>
                </div>
                <button type="submit" className="btn btn-primary">
                  Crear código
                </button>
              </ActionForm>
            ) : (
              <p className="rounded-lg border border-dashed border-[var(--border)] p-4 text-sm text-[var(--ink-muted)]">
                {assignments.length === 0 ? "Para darle un código con descuento, primero asígnale un evento." : "Los descuentos de sus eventos los pone iPass."}
              </p>
            )}
          </div>
        )}
      </section>

      <section className="card overflow-x-auto">
        <h2 className="eyebrow border-b border-[var(--border)] px-5 py-3">Últimas ventas</h2>
        {sales.recent.length === 0 ? (
          <p className="px-5 py-4 text-sm text-[var(--ink-muted)]">Todavía no vendió.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <tbody className="divide-y divide-[var(--border)]">
              {sales.recent.map((o) => {
                const paid = o.status === "PAID" || o.status === "PARTIALLY_REFUNDED";
                const waiting = o.status === "PENDING_PAYMENT" && o.expiresAt > now;
                return (
                  <tr key={o.id}>
                    <td className="px-5 py-2.5">
                      <Link href={`/ordenes/${o.code}`} className="block font-medium hover:underline">
                        {o.buyerName}
                      </Link>
                      <span className="text-xs text-[var(--ink-dim)]">
                        {o.channel === "PROMOTER" ? "Vendida por él" : "Web con su código"} · {formatCode(o.code)} · {formatDateTime(o.createdAt, DEFAULT_TIMEZONE)}
                      </span>
                    </td>
                    <td className="px-5 py-2.5">{o.event?.title}</td>
                    <td className="px-5 py-2.5 text-right font-mono">{formatMoney(o.totalAmount, o.currency)}</td>
                    <td className={`px-5 py-2.5 text-right font-mono ${paid ? "text-[var(--success)]" : "text-[var(--ink-dim)]"}`}>
                      {formatMoney(o.commissionAmount, o.currency)}
                      {paid && <span className="block text-xs font-sans text-[var(--ink-dim)]">{o.commissionPayoutId ? "liquidada" : "por pagar"}</span>}
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <span
                        className={`badge ${paid ? "bg-[var(--success-soft)] text-[var(--success)]" : waiting ? "bg-[var(--warn-soft)] text-[var(--warn)]" : "bg-[var(--surface-2)] text-[var(--ink-dim)]"}`}
                      >
                        {paid ? "Pagada" : waiting ? "Esperando pago" : o.status === "CANCELLED" ? "Anulada" : o.status === "REFUNDED" ? "Devuelta" : "Venció"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <AccountIdentityCard staff={staff} account={{ id: promoter.id, name: promoter.name, email: promoter.email, role: "PROMOTER", platform: organization.isPlatform }} />

      {staff.platform && <AccountOwnerCard userId={promoter.id} role="PROMOTER" organization={organization} />}
    </div>
  );
}
