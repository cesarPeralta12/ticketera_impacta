import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { canAdministerOrganization, isReadOnlyAccount } from "@ticketera/core";
import { EventCategory, clientAccessOpen, operatedEventWhere, prisma, visibleEventWhere, workEventWhere, type Prisma, type StaffRole } from "@ticketera/db";
import { auth } from "./auth";

/** Quién puede hacer qué en el panel (dentro de su organización). */
export const ROLES = {
  /** Configurar eventos, recintos y precios; ver ventas y reportes de la organización. */
  manage: ["OWNER", "ADMIN"],
  /** Crear y desactivar cuentas del panel. */
  users: ["OWNER", "ADMIN"],
  /** Vender en boletería. */
  pos: ["OWNER", "ADMIN", "CASHIER"],
  /** Barra: leer los QR de consumo de las noches asignadas (además de quienes administran y los cajeros). */
  bar: ["OWNER", "ADMIN", "CASHIER", "BAR"],
  /** Espacio temporal del cliente (eventos que IMPACTA opera para él). */
  client: ["CLIENT"],
  /** Mirar un evento que opera iPass: el cliente, y el dueño o administradores del organizador que es ese cliente. */
  watch: ["CLIENT", "OWNER", "ADMIN"],
  /** Promotor: vende con cobro por QR los eventos que tiene asignados y ve su comisión. */
  promoter: ["PROMOTER"],
  /** Cualquier cuenta del panel (cambiar su contraseña). */
  any: ["OWNER", "ADMIN", "OPERATOR", "CASHIER", "CLIENT", "PROMOTER", "BAR"],
} satisfies Record<string, StaffRole[]>;

/** Pantalla de inicio de cada rol: cada uno ve solo lo que necesita para su trabajo. */
export const HOME_BY_ROLE: Record<StaffRole, string> = {
  OWNER: "/",
  ADMIN: "/",
  /** El portero trabaja solo con la app móvil: el panel web no es para su rol. */
  OPERATOR: "/login",
  CASHIER: "/boleteria",
  CLIENT: "/cliente",
  PROMOTER: "/promotor",
  BAR: "/barra",
};

/** Organizador en el que está trabajando un administrador de IMPACTA ("Entrar como"). */
export const VIEW_AS_COOKIE = "impacta-ver-como";

/** Vista previa dentro de un organizador: el panel como lo ve una de sus cuentas, sin poder cambiar nada. */
export const PREVIEW_ROLE_COOKIE = "impacta-ver-como-rol";
export const PREVIEW_ROLES = ["ADMIN", "CASHIER"] as const satisfies StaffRole[];
export type PreviewRole = (typeof PREVIEW_ROLES)[number];
export const PREVIEW_LABEL: Record<PreviewRole, string> = { ADMIN: "el organizador", CASHIER: "un cajero" };

/**
 * Usuario actual verificado contra la base, o null (para route handlers que responden JSON).
 *
 * - organization: la organización en la que trabaja. Para un organizador, siempre la suya.
 *   Para IMPACTA, la suya o la del organizador en el que "entró".
 * - platform: es administrador de IMPACTA (ve y gestiona a todos los organizadores).
 */
export async function currentStaff() {
  const session = await auth();
  if (!session?.user?.id) return null;
  const membership = await prisma.membership.findFirst({
    where: { userId: session.user.id, organizationId: session.user.organizationId, user: { active: true } },
    include: {
      user: { select: { name: true, email: true, mustChangePassword: true, sessionVersion: true } },
      organization: true,
      client: true,
    },
  });
  if (!membership) return null;
  // Sesión cerrada desde la cuenta (cambió la contraseña o "cerrar todas las sesiones").
  if (membership.user.sessionVersion !== session.user.sessionVersion) return null;
  const home = membership.organization;
  const platform = home.isPlatform && (membership.role === "OWNER" || membership.role === "ADMIN");
  // Un organizador suspendido pierde el acceso en la siguiente acción, aunque tenga sesión.
  if (!platform && home.status !== "ACTIVE") return null;

  let organization = home;
  let viewingAs: typeof home | null = null;
  let preview: PreviewRole | null = null;
  if (platform) {
    const jar = await cookies();
    const viewId = jar.get(VIEW_AS_COOKIE)?.value;
    if (viewId && viewId !== home.id) {
      const target = await prisma.organization.findUnique({ where: { id: viewId } });
      if (target && !target.isPlatform) {
        organization = target;
        viewingAs = target;
        preview = PREVIEW_ROLES.find((r) => r === jar.get(PREVIEW_ROLE_COOKIE)?.value) ?? null;
      }
    }
  }

  const access = { platform: platform && !preview, preview: preview !== null, role: membership.role, selfManaged: home.selfManaged };

  return {
    id: session.user.id,
    name: membership.user.name,
    email: membership.user.email,
    // En la vista previa, el rol de la cuenta que se está mirando (el menú y los permisos son los suyos).
    role: preview ?? membership.role,
    mustChangePassword: membership.user.mustChangePassword,
    organization,
    /** Su propia organización (para IMPACTA, aunque esté viendo un organizador). */
    home,
    platform: platform && !preview,
    /** El organizador en el que entró un administrador de IMPACTA, o null. */
    viewingAs,
    /** IMPACTA mirando el panel como lo ve una cuenta del organizador (siempre de solo lectura), o null. */
    preview,
    /** Solo para el rol CLIENT. */
    client: viewingAs ? null : membership.client,
    /**
     * Solo lectura: las cuentas de los organizadores y de los clientes ven todo lo suyo (eventos, ventas,
     * ingresos, reportes) pero no cambian nada; crear y modificar es de IMPACTA (también cuando entra en un
     * organizador) o del organizador al que IMPACTA le dio «administración propia». El personal de operación
     * (cajero, portero, barra) sigue vendiendo, cobrando y leyendo QR.
     */
    readOnly: isReadOnlyAccount(access),
    /**
     * Administra: IMPACTA, o el dueño/administrador de un organizador con administración propia. Puede crear las cuentas
     * de su personal y las dadas de alta (promotores, códigos). Lo que publica un organizador pasa por aprobación.
     */
    canAdminister: canAdministerOrganization(access),
    /**
     * Vista reducida: el dueño o administrador de un organizador sin administración propia ve solo lo esencial (resumen,
     * eventos o noches, ventas, ingresos en puerta): no el detalle de compradores, recintos, promotores ni la caja.
     */
    limitedView: isReadOnlyAccount(access) && (membership.role === "OWNER" || membership.role === "ADMIN" || preview !== null) && preview !== "CASHIER",
  };
}

export type Staff = NonNullable<Awaited<ReturnType<typeof currentStaff>>>;

/**
 * Usuario del panel que hace la request, verificado contra la base en cada llamada.
 * La sesión es un JWT que no se puede revocar; esta consulta sí: una cuenta desactivada
 * o con el rol cambiado pierde el acceso en la siguiente acción, sin esperar a que expire.
 *
 * Toda página y server action del panel debe pasar por aquí: el proxy solo redirige,
 * no protege las server actions, que se pueden invocar directamente.
 */
export async function requireStaff(allowed: StaffRole[] = ROLES.manage): Promise<Staff> {
  const staff = await currentStaff();
  if (!staff) redirect("/login");
  if (!allowed.includes(staff.role)) redirect(HOME_BY_ROLE[staff.role]);
  return staff;
}

export const READ_ONLY_MESSAGE = "Tu cuenta es de solo lectura: los cambios los hace iPass.";

/** Una cuenta de solo lectura intentó cambiar algo (la interfaz no lo ofrece: llegó por otro lado). */
export class ReadOnlyError extends Error {
  constructor() {
    super(READ_ONLY_MESSAGE);
  }
}

/**
 * Para toda server action que crea o cambia algo: además del rol, exige que la cuenta pueda editar
 * (IMPACTA). Una cuenta de solo lectura no pasa aunque invoque la acción directamente.
 */
export async function requireEditor(allowed: StaffRole[] = ROLES.manage): Promise<Staff> {
  const staff = await requireStaff(allowed);
  if (staff.readOnly) throw new ReadOnlyError();
  return staff;
}

/** El organizador en el que se trabaja es un boliche (noches, mesas, barra). */
export const isNightlife = (staff: Staff) => staff.organization.kind === "NIGHTLIFE";

/** Categorías de evento según el organizador: un boliche solo hace noches; uno de eventos, todo menos boliche. */
export function allowedCategories(staff: Staff): EventCategory[] {
  const all = Object.values(EventCategory);
  if (staff.organization.isPlatform) return all;
  return isNightlife(staff) ? ["BOLICHE"] : all.filter((c) => c !== "BOLICHE");
}

/**
 * Quien administra las cuentas del personal: IMPACTA (las de cualquier organizador, sin "entrar" en él) o el dueño /
 * administrador de un organizador con administración propia (las de su personal).
 */
export async function requireAccountAdmin(): Promise<Staff> {
  const staff = await requireStaff(ROLES.users);
  if (!staff.canAdminister) redirect("/");
  return staff;
}

/** Pantallas de detalle (compradores, recintos, promotores, caja…): no son de la vista reducida del dueño de solo lectura. */
export async function requireFullView(): Promise<Staff> {
  const staff = await requireStaff([...ROLES.manage, ...ROLES.pos, ...ROLES.bar]);
  if (staff.limitedView) redirect("/");
  return staff;
}

/** Solo administradores de IMPACTA: organizadores, aprobaciones, clientes. */
export async function requirePlatform(): Promise<Staff> {
  const staff = await requireStaff(ROLES.manage);
  if (!staff.platform) redirect("/");
  return staff;
}

export const can = (staff: Staff, allowed: StaffRole[]) => allowed.includes(staff.role);

/** IMPACTA en su propia organización: las vistas generales muestran a todos los organizadores. */
export const isGlobalView = (staff: Staff) => staff.platform && !staff.viewingAs;

/**
 * Filtro de eventos según quién mira: todos (vista general de IMPACTA), o los de la organización. El dueño y los
 * administradores de un organizador miran también los que iPass le opera. Es para ver: cambiar algo exige que el evento
 * sea de la organización (lo verifica cada acción).
 */
export function eventScope(staff: Staff): Prisma.EventWhereInput {
  if (isGlobalView(staff)) return {};
  return can(staff, ROLES.manage) ? visibleEventWhere(staff.organization.id) : { organizationId: staff.organization.id };
}

/** Eventos en los que la cuenta puede vender, cobrar o canjear: los de su organización y, para el personal, los que iPass le opera. */
export const workEvents = (staff: Staff) => workEventWhere({ role: staff.role, organizationId: staff.organization.id });

/** ¿Es de control un evento que este usuario puede ver? Para el título de la pestaña (accesos en vez de entradas). */
export async function isControlEventFor(eventId: string) {
  const staff = await currentStaff();
  if (!staff) return false;
  const event = await prisma.event.findFirst({ where: { id: eventId, ...eventScope(staff) }, select: { mode: true } });
  return event?.mode === "CONTROL";
}

/**
 * Evento que este usuario puede ver: cualquiera de la organización para IMPACTA; para un
 * cliente, solo los suyos y solo mientras su espacio temporal esté abierto. También los de control que
 * le encargó a iPass: el rol cliente no tiene ninguna acción sobre ellos, solo los mira.
 */
export async function visibleEvent(staff: Staff, eventId: string) {
  const event = await prisma.event.findFirst({ where: { id: eventId, organizationId: staff.organization.id } });
  if (!event) return null;
  if (can(staff, ROLES.manage)) return event;
  if (staff.role === "CLIENT" && staff.client && event.clientId === staff.client.id && clientAccessOpen(event)) {
    return event;
  }
  return null;
}

/**
 * Evento de iPass que esta cuenta mira sin poder cambiarlo: el cliente, los suyos mientras su espacio esté abierto; el dueño y
 * los administradores de un organizador, los que iPass le opera (no los propios: esos se abren en Eventos).
 */
export async function watchedEvent(staff: Staff, eventId: string) {
  if (!can(staff, ROLES.manage)) return visibleEvent(staff, eventId);
  return prisma.event.findFirst({ where: { id: eventId, ...operatedEventWhere(staff.organization.id) } });
}
