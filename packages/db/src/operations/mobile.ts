import { createHash, randomBytes } from "node:crypto";
import {
  WRISTBAND_CODE_RULE,
  chipCredentialCode,
  deriveTicketKey,
  gateAccess,
  normalizeExternalCode,
  printedOpensDoor,
  tableLabel,
  toBase64Url,
  type PrintStateName,
} from "@ticketera/core";
import { prisma } from "../client";
import type { AccessMethod, StaffRole } from "../generated/prisma/client";
import { externalCodeRules } from "./access";
import { verifyStaffCredentials } from "./accounts";
import { expireTimedTickets } from "./nightlife";
import { requireEnv } from "./shared";
import { workEventWhere } from "./team";
import { zoneChecksExit } from "./wristband-reading";

/** Roles que pueden entrar a la app: puerta (portero) y barra. */
export const DOOR_APP_ROLES: StaffRole[] = ["OWNER", "ADMIN", "OPERATOR", "BAR"];
/** Roles que usan el modo Barra de la app (QR de consumo). El rol Barra solo ve esto; los demás ven también la puerta. */
export const BAR_APP_ROLES: StaffRole[] = ["OWNER", "ADMIN", "BAR"];

/** El token de acceso es corto; la app lo renueva con su token de renovación (que rota en cada uso). */
export const ACCESS_TOKEN_MINUTES = 60;
/** Cuánto dura la sesión de un teléfono sin renovarse antes de pedir login de nuevo. */
const REFRESH_TOKEN_DAYS = 30;
/** Si el teléfono repite una renovación (la respuesta se perdió) dentro de este margen, no es un robo. */
const REFRESH_GRACE_MS = 60_000;

export const ALL_ACCESS_METHODS: AccessMethod[] = ["QR", "BARCODE", "NFC"];

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Datos de la petición de un teléfono, para la lista de dispositivos y el registro de seguridad. */
export type DeviceContext = { ip?: string; appVersion?: string; platform?: string };

export type DoorStaff = {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  organizationId: string;
  /** Cuenta con contraseña temporal: tiene que cambiarla antes de usar la app. */
  mustChangePassword?: boolean;
};

/**
 * Login de la app móvil: verifica la cuenta y emite un token propio del teléfono.
 * Del token solo se guarda su hash; se puede revocar desde el panel (Usuarios).
 */
export async function startDeviceSession(input: {
  email: string;
  password: string;
  deviceId: string;
  deviceName: string;
  context?: DeviceContext;
}): Promise<{ token: string; refreshToken: string; expiresAt: Date; staff: DoorStaff; deviceTokenId: string } | { error: "CREDENTIALS" | "ROLE"; userId?: string }> {
  // verifyStaffCredentials ya rechaza cuentas desactivadas y organizadores suspendidos.
  const staff = await verifyStaffCredentials(input.email, input.password);
  if (!staff) return { error: "CREDENTIALS" };
  if (!DOOR_APP_ROLES.includes(staff.role)) return { error: "ROLE", userId: staff.id };

  const token = randomBytes(32).toString("base64url");
  const refreshToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ACCESS_TOKEN_MINUTES * 60_000);
  const deviceId = input.deviceId.slice(0, 64);
  // Un teléfono tiene una sola sesión por cuenta: iniciar de nuevo reemplaza la anterior.
  await prisma.deviceToken.updateMany({
    where: { userId: staff.id, deviceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const created = await prisma.deviceToken.create({
    data: {
      userId: staff.id,
      tokenHash: hashToken(token),
      refreshHash: hashToken(refreshToken),
      deviceId,
      deviceName: input.deviceName.slice(0, 80) || "Teléfono",
      expiresAt,
      refreshExpiresAt: new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60_000),
      ip: input.context?.ip,
      appVersion: input.context?.appVersion,
      platform: input.context?.platform,
    },
  });
  const user = await prisma.staffUser.findUniqueOrThrow({ where: { id: staff.id }, select: { mustChangePassword: true } });
  return {
    token,
    refreshToken,
    expiresAt,
    deviceTokenId: created.id,
    staff: {
      id: staff.id,
      name: staff.name,
      email: staff.email,
      role: staff.role,
      organizationId: staff.organizationId,
      mustChangePassword: user.mustChangePassword,
    },
  };
}

/** Usuario dueño de un token de la app, o null si no existe, venció, se revocó o la cuenta se desactivó. */
export async function authenticateDevice(
  token: string,
): Promise<(DoorStaff & { deviceId: string; deviceTokenId: string; deviceName: string }) | null> {
  if (!token) return null;
  const row = await prisma.deviceToken.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      user: {
        include: { memberships: { orderBy: { createdAt: "asc" }, take: 1, include: { organization: { select: { status: true } } } } },
      },
    },
  });
  const membership = row?.user.memberships[0];
  if (!row || !membership || row.revokedAt || row.expiresAt < new Date() || !row.user.active) return null;
  // Un organizador suspendido pierde el acceso de sus teléfonos al instante, aunque el token siga vigente.
  if (membership.organization.status !== "ACTIVE") return null;
  if (!DOOR_APP_ROLES.includes(membership.role)) return null;
  // Evita escribir en cada lectura: basta con saber que estuvo activo en el último minuto.
  if (Date.now() - row.lastSeenAt.getTime() > 60_000) {
    await prisma.deviceToken.update({ where: { id: row.id }, data: { lastSeenAt: new Date() } });
  }
  return {
    id: row.user.id,
    name: row.user.name,
    email: row.user.email,
    role: membership.role,
    organizationId: membership.organizationId,
    mustChangePassword: row.user.mustChangePassword,
    deviceId: row.deviceId,
    deviceTokenId: row.id,
    deviceName: row.deviceName,
  };
}

export type RefreshResult =
  | { ok: true; token: string; refreshToken: string; expiresAt: Date; userId: string; deviceName: string; deviceTokenId: string }
  /** REUSED: alguien presentó un token de renovación ya usado (posible robo): la sesión del teléfono se cerró. */
  | { ok: false; reason: "INVALID" | "REUSED" | "BUSY"; userId?: string; deviceName?: string; deviceTokenId?: string };

/**
 * Renueva la sesión de un teléfono con su token de renovación y entrega un par nuevo (el anterior deja de valer).
 * Si se presenta un token de renovación que ya se había cambiado, se asume robo: se revoca esa sesión y el
 * teléfono legítimo tiene que volver a iniciar sesión.
 */
export async function refreshDeviceSession(refreshToken: string, context: DeviceContext = {}, now = new Date()): Promise<RefreshResult> {
  if (!refreshToken) return { ok: false, reason: "INVALID" };
  const hash = hashToken(refreshToken);
  const include = {
    user: {
      include: { memberships: { orderBy: { createdAt: "asc" as const }, take: 1, include: { organization: { select: { status: true } } } } },
    },
  };

  let row = await prisma.deviceToken.findUnique({ where: { refreshHash: hash }, include });
  if (!row) {
    const old = await prisma.deviceToken.findUnique({ where: { prevRefreshHash: hash }, include });
    if (!old || old.revokedAt) return { ok: false, reason: "INVALID" };
    const retry = old.rotatedAt !== null && now.getTime() - old.rotatedAt.getTime() <= REFRESH_GRACE_MS;
    if (!retry) {
      await prisma.deviceToken.update({ where: { id: old.id }, data: { revokedAt: now } });
      return { ok: false, reason: "REUSED", userId: old.userId, deviceName: old.deviceName, deviceTokenId: old.id };
    }
    row = old; // reintento legítimo: se rota otra vez a partir del vigente
  }

  const membership = row.user.memberships[0];
  const valid =
    !row.revokedAt &&
    row.refreshExpiresAt !== null &&
    row.refreshExpiresAt > now &&
    row.user.active &&
    membership !== undefined &&
    membership.organization.status === "ACTIVE" &&
    DOOR_APP_ROLES.includes(membership.role);
  if (!valid) return { ok: false, reason: "INVALID", userId: row.userId, deviceName: row.deviceName, deviceTokenId: row.id };

  const token = randomBytes(32).toString("base64url");
  const next = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + ACCESS_TOKEN_MINUTES * 60_000);
  // Condicional sobre el hash vigente: si dos renovaciones llegan a la vez, solo una gana.
  const { count } = await prisma.deviceToken.updateMany({
    where: { id: row.id, refreshHash: row.refreshHash },
    data: {
      tokenHash: hashToken(token),
      refreshHash: hashToken(next),
      prevRefreshHash: hash,
      rotatedAt: now,
      expiresAt,
      refreshExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_DAYS * 24 * 60 * 60_000),
      lastSeenAt: now,
      ip: context.ip ?? row.ip,
      appVersion: context.appVersion ?? row.appVersion,
      platform: context.platform ?? row.platform,
    },
  });
  if (count === 0) return { ok: false, reason: "BUSY", userId: row.userId, deviceName: row.deviceName, deviceTokenId: row.id };
  return { ok: true, token, refreshToken: next, expiresAt, userId: row.userId, deviceName: row.deviceName, deviceTokenId: row.id };
}

export async function endDeviceSession(token: string) {
  await prisma.deviceToken.updateMany({
    where: { tokenHash: hashToken(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Revoca un teléfono (solo de la organización indicada): pierde el acceso en su próxima llamada. */
export async function revokeDevice(deviceTokenId: string, organizationId: string) {
  await prisma.deviceToken.updateMany({
    where: {
      id: deviceTokenId,
      revokedAt: null,
      user: { memberships: { some: { organizationId } } },
    },
    data: { revokedAt: new Date() },
  });
}

/** Métodos de lectura que admiten las entradas de una función (y de una puerta, si tiene secciones). */
async function sessionMethods(sessionId: string, gateSectionIds?: string[], wristbands = false): Promise<AccessMethod[]> {
  const types = await prisma.ticketType.findMany({
    where: {
      sessionId,
      ...(gateSectionIds?.length ? { OR: [{ sectionId: { in: gateSectionIds } }, { sectionId: null }] } : {}),
    },
    select: { accessMethods: true },
  });
  const found = new Set(types.flatMap((t) => t.accessMethods));
  // Las manillas se leen por su QR aunque las entradas solo admitan otro método.
  if (wristbands) found.add("QR");
  return ALL_ACCESS_METHODS.filter((m) => found.has(m));
}

/**
 * Funciones que este usuario puede controlar con la app.
 * - Portero (OPERATOR): solo las que le asignaron en el panel.
 * - Dueño/administrador: todas las próximas de la organización (para pruebas y supervisión), menos las de un evento de
 *   control: esas, como en el portero, solo si se las asignaron.
 * - Un evento de control aparece recién cuando iPass lo activa (en borrador no lo ve nadie).
 */
/** Evento de control que todavía no se activó: no se controla en la puerta ni se canjea. */
export const INACTIVE_CONTROL = { mode: "CONTROL" as const, status: { not: "PUBLISHED" as const } };

export async function getDoorAssignments(staff: DoorStaff) {
  // La cuenta de barra no controla puertas: no recibe ninguna función (ni datos de entradas).
  if (staff.role === "BAR") return [];
  const where = {
    cancelledAt: null,
    startsAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
    event: { ...workEventWhere(staff), status: { not: "CANCELLED" as const } },
    NOT: { event: INACTIVE_CONTROL },
  };
  const supervised = { ...where, OR: [{ event: { mode: { not: "CONTROL" as const } } }, { doorAssignments: { some: { userId: staff.id } } }] };
  const include = {
    event: { select: { title: true, mode: true, wristbandAccess: true } },
    venue: {
      select: {
        name: true,
        timezone: true,
        accessPoints: { orderBy: { name: "asc" as const }, select: { id: true, name: true, sections: { select: { id: true } } } },
      },
    },
  };

  const rows =
    staff.role === "OPERATOR"
      ? (
          await prisma.doorAssignment.findMany({
            where: { userId: staff.id, session: where },
            include: { session: { include } },
            orderBy: { session: { startsAt: "asc" } },
          })
        ).map((a) => ({ session: a.session, assignedGateId: a.accessPointId }))
      : (
          await prisma.eventSession.findMany({
            where: supervised,
            include: { ...include, doorAssignments: { where: { userId: staff.id }, select: { accessPointId: true } } },
            orderBy: { startsAt: "asc" },
            take: 50,
          })
        ).map(({ doorAssignments, ...session }) => ({
          session,
          // En un evento de control vale su asignación (su puerta); en los demás, cualquier puerta.
          assignedGateId: session.event.mode === "CONTROL" ? (doorAssignments[0]?.accessPointId ?? null) : (null as string | null),
        }));

  return Promise.all(
    rows.map(async ({ session, assignedGateId }) => {
      const assigned = assignedGateId ? session.venue.accessPoints.find((g) => g.id === assignedGateId) : undefined;
      return {
        sessionId: session.id,
        title: session.event.title,
        startsAt: session.startsAt.toISOString(),
        venue: session.venue.name,
        timezone: session.venue.timezone,
        /** Si el portero tiene una puerta asignada, solo esa; si no, puede elegir cualquiera. */
        gates: (assigned ? [assigned] : session.venue.accessPoints).map((g) => ({ id: g.id, name: g.name })),
        methods: await sessionMethods(session.id, assigned?.sections.map((s) => s.id), session.event.wristbandAccess),
        // Manillas con QR (nuevo; solo si el evento las usa): la app de canje ofrece vincular el QR de una manilla.
        ...(session.event.wristbandAccess ? { wristbands: true } : {}),
      };
    }),
  );
}

/** ¿Puede este usuario controlar esta función con la app? */
export async function canControlSession(staff: DoorStaff, sessionId: string) {
  if (staff.role === "BAR") return null;
  const found = await prisma.eventSession.findFirst({
    where: { id: sessionId, cancelledAt: null, event: { ...workEventWhere(staff), status: { not: "CANCELLED" } }, NOT: { event: INACTIVE_CONTROL } },
    select: { id: true, venueId: true, event: { select: { mode: true } } },
  });
  if (!found) return null;
  const { event, ...session } = found;
  // Un evento de control lo controlan solo las cuentas asignadas a esa función, sea cual sea su rol.
  if (staff.role !== "OPERATOR" && event.mode !== "CONTROL") return { ...session, assignedGateId: null as string | null };
  const assignment = await prisma.doorAssignment.findUnique({
    where: { userId_sessionId: { userId: staff.id, sessionId } },
    select: { accessPointId: true },
  });
  return assignment ? { ...session, assignedGateId: assignment.accessPointId } : null;
}

const STATUS_CODE = { VALID: "V", USED: "U", CANCELLED: "C" } as const;

/**
 * Datos que descarga la app para validar sin internet.
 *
 * - Las entradas de la puerta elegida van completas (titular, tipo, butaca, métodos).
 * - Las de otras puertas van compactas (solo código, sección y estado): sirven para decir
 *   "puerta equivocada, esta entrada entra por X" en vez de "no existe".
 * - Con `since`, devuelve solo lo que cambió desde esa hora (ventas nuevas, usadas, anuladas, salidas).
 * - Presencia: una entrada que salió y todavía puede reingresar baja como válida, así la app (que solo conoce
 *   "usada / no usada") la deja pasar también sin conexión; al sincronizar, el servidor la cuenta como reingreso.
 * - No incluye el secreto del QR: el teléfono valida que el código exista en la lista. Las entradas de QR
 *   dinámico (solo las de las secciones de esta puerta) llevan además su LLAVE, para recalcular la prueba sin
 *   internet; `syncedAt` es la hora del servidor con la que el teléfono calibra su reloj.
 * - Con «Manillas con QR», cada persona baja como dos filas: su entrada y su manilla (`WristbandRows`). En la puerta principal
 *   solo la entrada figura como de esa puerta y en una zona interna, solo la manilla: así la app, que decide sin internet
 *   con esta lista, separa las dos credenciales sin necesitar una versión nueva.
 */
export async function getDoorDownload(input: { sessionId: string; accessPointId?: string; since?: Date }) {
  const session = await prisma.eventSession.findUnique({
    where: { id: input.sessionId },
    include: {
      event: { select: { title: true, wristbandAccess: true } },
      venue: {
        select: {
          name: true,
          timezone: true,
          accessPoints: { orderBy: { name: "asc" }, include: { sections: { select: { id: true, name: true } }, zone: { select: { internal: true } } } },
          sections: { select: { id: true, name: true } },
          zones: { orderBy: { level: "asc" }, select: { id: true, name: true, internal: true } },
        },
      },
    },
  });
  if (!session) return null;

  // Las "free hasta la 01:00" que no se usaron a tiempo bajan anuladas: el teléfono valida contra esta lista.
  await expireTimedTickets(input.sessionId);

  const gate = input.accessPointId ? session.venue.accessPoints.find((g) => g.id === input.accessPointId) : undefined;
  const gateSections = new Set(gate?.sections.map((s) => s.id) ?? []);
  const restricted = gateSections.size > 0;
  const since = input.since;
  const syncedAt = new Date();
  // Manillas con QR: qué lee esta puerta (sin puerta elegida cuenta como la principal).
  const separate = session.event.wristbandAccess;
  const internalGate = separate && gateAccess(gate) === "INTERNAL";
  const internalZones = new Set(session.venue.zones.filter((z) => z.internal).map((z) => z.id));
  const zoneHasExit = internalGate && gate?.zoneId ? await zoneChecksExit(gate.zoneId) : false;

  const tickets = await prisma.ticket.findMany({
    where: {
      sessionId: input.sessionId,
      ...(since
        ? {
            OR: [
              { issuedAt: { gte: since } },
              { usedAt: { gte: since } },
              { cancelledAt: { gte: since } },
              // Transferida: lleva código y titular nuevos.
              { transferredAt: { gte: since } },
              // Entrada impresa recién vendida (o entregada/devuelta): cambia si abre la puerta.
              { soldAt: { gte: since } },
              // Salió, reingresó o cambió de zona.
              { lastMovementAt: { gte: since } },
              // Se le vinculó (o cambió) la tarjeta NFC.
              { nfcLinkedAt: { gte: since } },
              // Se le vinculó, cambió o dio de baja la manilla con QR.
              ...(separate ? [{ wristbands: { some: { OR: [{ linkedAt: { gte: since } }, { revokedAt: { gte: since } }] } } }] : []),
            ],
          }
        : {}),
    },
    select: {
      id: true,
      code: true,
      status: true,
      holderName: true,
      holderDocument: true,
      ticketType: { select: { name: true, sectionId: true, accessMethods: true, qrMode: true, maxEntries: true, zones: { select: { id: true } } } },
      seat: { select: { label: true } },
      order: { select: { buyerName: true, buyerDocument: true } },
      credit: { select: { tableNumber: true, seat: { select: { label: true } } } },
      printState: true,
      printBatch: { select: { mode: true } },
      inside: true,
      zoneId: true,
      entries: true,
      externalCode: true,
      externalKey: true,
      nfcUid: true,
      wristbands: { orderBy: { linkedAt: "desc" }, take: 20, select: { code: true, key: true, activeKey: true } },
    },
  });
  const secret = tickets.some((t) => t.ticketType.qrMode === "DYNAMIC") ? requireEnv("TICKET_QR_SECRET") : "";
  // Entradas importadas con el código de un tercero: la app las reconoce limpiando la lectura con estas reglas.
  const codeRules = await externalCodeRules(session.eventId);
  // Con manillas, la app también las reconoce por esta vía: su QR se limpia con la regla de siempre.
  if (separate && !codeRules.some((rule) => JSON.stringify(rule) === JSON.stringify(WRISTBAND_CODE_RULE))) codeRules.push(WRISTBAND_CODE_RULE);

  // Última lectura aceptada de las entradas que ya se usaron: cuándo, quién (operador) y por qué puerta, para decirlo en «Ya
  // utilizada» y en la consulta.
  const reads = await lastAcceptedReads(
    input.sessionId,
    tickets.filter((t) => t.status === "USED" || t.entries > 0).map((t) => t.id),
    !since,
  );

  // Códigos que dejaron de valer por una transferencia: el teléfono los saca de su lista.
  const revoked = since
    ? (
        await prisma.ticketTransfer.findMany({
          where: { status: "ACCEPTED", resolvedAt: { gte: since }, oldCode: { not: null }, ticket: { sessionId: input.sessionId } },
          select: { oldCode: true },
        })
      ).flatMap((t) => (t.oldCode ? [t.oldCode] : []))
    : [];

  /**
   * Con «Manillas con QR»: las filas de la manilla (y del chip NFC) de una entrada. Van aparte de la entrada, con el código
   * «QR-…» o «NFC-…», y en una zona interna describen dónde está la persona respecto de ESA zona:
   * - puede pasar (también la primera vez, aunque la puerta principal todavía no haya subido su ingreso);
   * - si la zona controla la salida, quien ya está adentro tiene que salir antes de volver a entrar.
   */
  type Row = (typeof tickets)[number];
  const linkedElsewhere = separate ? await activeKeysOf(input.sessionId, tickets) : new Map<string, string>();
  const wristbandRows = (t: Row, person: { holder: string; document: string | null; lastRead?: LastRead }, valid: boolean, sectionOk: boolean) => {
    const active = t.wristbands.find((w) => w.activeKey !== null);
    // La última dada de baja sigue en la lista como anulada (para decirlo), salvo que ya sea de otra persona.
    const shown = active ?? t.wristbands.find((w) => !linkedElsewhere.has(w.key));
    if (!active && !shown && t.wristbands.length > 0) revoked.push(wristbandRowCode(t.code));
    const cards = [
      ...(shown ? [{ code: wristbandRowCode(t.code), externalKey: shown.key, externalCode: shown.code, methods: ["QR", "BARCODE"], active: Boolean(active) }] : []),
      ...(t.nfcUid && internalGate
        ? [{ code: chipCredentialCode(t.code), externalKey: normalizeExternalCode(chipCredentialCode(t.code), WRISTBAND_CODE_RULE)!, nfcUid: t.nfcUid, methods: ["NFC"], active: true }]
        : []),
    ];
    return cards.map(({ active: works, methods, ...card }) => {
      if (!internalGate) {
        const about = sectionOk ? { holder: person.holder, type: `${t.ticketType.name} · la manilla es para las zonas internas` } : {};
        return { ...card, status: valid && works ? STATUS_CODE.VALID : STATUS_CODE.CANCELLED, sectionId: null, mine: false, ...about };
      }
      const entered = t.status === "USED";
      const inZone = entered && t.inside && t.zoneId === gate!.zoneId;
      // En la salida de una zona la app exige que figure adentro; si no se sabe (no pasó por la puerta principal), se acepta.
      const inside = gate!.direction === "OUT" ? inZone || !entered : gate!.direction === "BOTH" ? inZone : entered && t.inside;
      const zoneIds = t.ticketType.zones.map((z) => z.id);
      return {
        ...card,
        status: !valid || !works ? STATUS_CODE.CANCELLED : inside ? STATUS_CODE.USED : STATUS_CODE.VALID,
        sectionId: t.ticketType.sectionId,
        mine: sectionOk,
        ...person,
        type: `${t.ticketType.name} · manilla`,
        seat: null,
        methods,
        dynamic: false,
        inside,
        // Sin control de salida, estar en la zona no impide volver a pasar: para la app siempre viene de otra parte.
        zoneId: inZone && gate!.direction === "IN" && !zoneHasExit ? null : inside ? t.zoneId : null,
        entries: inside ? 1 : 0,
        maxEntries: 1,
        // Solo las zonas internas que abre. Si no abre ninguna, una que no existe: con la lista vacía la app abriría todas.
        zoneIds: zoneIds.length === 0 ? [] : zoneIds.some((z) => internalZones.has(z)) ? zoneIds.filter((z) => internalZones.has(z)) : ["-"],
      };
    });
  };
  // Una manilla que era de otra entrada y ahora es de una de estas: el teléfono saca la fila vieja.
  if (separate && since) revoked.push(...(await previousOwners(input.sessionId, tickets)));

  const rows = await Promise.all(
    tickets.map(async (t) => {
      const sectionId = t.ticketType.sectionId;
      const mine = !restricted || (sectionId !== null && gateSections.has(sectionId));
      // Entrada impresa que todavía no se vendió (lote "activada al vender"): en el teléfono figura anulada.
      const inactive = t.status === "VALID" && t.printBatch !== null && !printedOpensDoor(t.printBatch.mode, (t.printState ?? "STOCK") as PrintStateName);
      // Salió y le quedan ingresos: para el teléfono vuelve a estar sin usar.
      const canReenter = t.status === "USED" && !t.inside && (t.ticketType.maxEntries === 0 || t.entries < t.ticketType.maxEntries);
      const read = reads.get(t.id);
      const person = {
        holder: t.holderName ?? t.order.buyerName,
        // Titular actual: si la entrada se transfirió, el carnet es el de quien la recibió.
        document: t.holderDocument ?? t.order.buyerDocument,
      };
      const extra = separate ? wristbandRows(t, { ...person, ...(read ? { lastRead: read } : {}) }, t.status !== "CANCELLED" && !inactive, mine) : [];
      const base = {
        code: t.code,
        status: inactive ? STATUS_CODE.CANCELLED : canReenter ? STATUS_CODE.VALID : STATUS_CODE[t.status],
        sectionId,
        mine,
        // Entrada importada: la clave de su código externo (nuevo; solo si la tiene), para reconocerla sin internet.
        ...(t.externalKey ? { externalKey: t.externalKey } : {}),
        // Tarjeta o manilla NFC vinculada (nuevo; solo si la tiene): su número de serie, para reconocerla sin internet.
        ...(t.nfcUid && !internalGate ? { nfcUid: t.nfcUid } : {}),
      };
      if (internalGate) {
        // La entrada no abre una zona interna: se reconoce y se dice qué hay que leer.
        const linked = t.nfcUid !== null || t.wristbands.some((w) => w.activeKey !== null);
        const about = mine ? { holder: person.holder, type: `${t.ticketType.name} · ${linked ? "aquí se lee la manilla" : "todavía no tiene manilla"}` } : {};
        return [{ ...base, sectionId: null, mine: false, ...about }, ...extra];
      }
      if (!mine) return [base, ...extra];
      const dynamic = t.ticketType.qrMode === "DYNAMIC";
      return [
        {
          ...base,
          // Última lectura aceptada (nuevo; solo si ya se usó): cuándo, quién y por qué puerta.
          ...(read ? { lastRead: read } : {}),
          ...person,
          type: t.ticketType.name,
          // El código del tercero tal como vino (nuevo; solo en importadas), para mostrarlo en la pantalla del resultado.
          ...(t.externalCode ? { externalCode: t.externalCode } : {}),
          // En un boliche, la mesa de la persona va donde iría la butaca.
          seat: tableLabel(t.ticketType.name, t.credit?.tableNumber, t.credit?.seat?.label) ?? t.seat?.label ?? null,
          methods: t.ticketType.accessMethods,
          // QR dinámico: el teléfono recalcula la prueba con esta llave (solo de las entradas de su puerta).
          dynamic,
          // Presencia y reglas (para puertas de salida, reingreso y zonas): si está adentro, cuántas veces entró, cuántas
          // puede (0 = sin límite) y qué zonas abre (vacío = las de siempre).
          inside: t.inside,
          // Zona en la que está ahora (lecturas de cualquier teléfono): así otra puerta sabe si ya está en esa zona. Con
          // manillas, para la puerta principal estar en una zona interna es estar adentro (la entrada no vuelve a pasar).
          zoneId: separate && t.zoneId && internalZones.has(t.zoneId) ? (gate?.zoneId ?? null) : t.zoneId,
          entries: t.entries,
          maxEntries: t.ticketType.maxEntries,
          zoneIds: t.ticketType.zones.map((z) => z.id),
          ...(dynamic ? { key: toBase64Url(await deriveTicketKey(secret, t.code)) } : {}),
        },
        ...extra,
      ];
    }),
  );

  return {
    syncedAt: syncedAt.toISOString(),
    full: !since,
    revoked,
    session: {
      id: session.id,
      title: session.event.title,
      startsAt: session.startsAt.toISOString(),
      venue: session.venue.name,
      timezone: session.venue.timezone,
      // Nuevo (se agrega sin quitar nada): reglas para leer códigos de terceros importados (packages/core/src/external-codes.ts)
      // y la versión de la app que los entiende. Una app anterior los ignora y rechaza esos códigos.
      ...(codeRules.length > 0 ? { codeRules, requiresApp: "1.8.0" } : {}),
    },
    gateId: gate?.id ?? null,
    // direction (IN, OUT, BOTH) y zoneId: para que la app sepa si la puerta es de salida y a qué zona da.
    // zoneName (nuevo, se agrega sin quitar nada): el nombre de la zona a la que da, para que el portero vea "Zona VIP".
    gates: session.venue.accessPoints.map((g) => ({
      id: g.id,
      name: g.name,
      sectionIds: g.sections.map((s) => s.id),
      direction: g.direction,
      zoneId: g.zoneId,
      zoneName: session.venue.zones.find((z) => z.id === g.zoneId)?.name ?? null,
    })),
    sections: Object.fromEntries(session.venue.sections.map((s) => [s.id, s.name])),
    // Nombre de cada zona por id (nuevo): para mostrar qué zonas abre cada entrada (zoneIds).
    zones: Object.fromEntries(session.venue.zones.map((z) => [z.id, z.name])),
    tickets: rows.flat(),
  };
}

/** La fila de la manilla con QR de una entrada en el teléfono: una por entrada, así una manilla nueva pisa a la anterior. */
const wristbandRowCode = (ticketCode: string) => `QR-${ticketCode}`;

type WithWristbands = { id: string; wristbands: { key: string; activeKey: string | null }[] };

/** De las manillas dadas de baja en estas entradas, cuáles ya están vinculadas a otra (clave → entrada). */
async function activeKeysOf(sessionId: string, tickets: WithWristbands[]): Promise<Map<string, string>> {
  const keys = tickets.filter((t) => !t.wristbands.some((w) => w.activeKey !== null)).flatMap((t) => t.wristbands.map((w) => w.key));
  if (keys.length === 0) return new Map();
  const rows = await prisma.ticketWristband.findMany({ where: { sessionId, activeKey: { in: keys } }, select: { activeKey: true, ticketId: true } });
  return new Map(rows.map((r) => [r.activeKey!, r.ticketId]));
}

/** Filas de manilla que sobran en el teléfono: la de una entrada que tuvo una de estas manillas y se quedó sin ninguna. */
async function previousOwners(sessionId: string, tickets: WithWristbands[]): Promise<string[]> {
  const keys = tickets.flatMap((t) => t.wristbands.flatMap((w) => (w.activeKey ? [w.activeKey] : [])));
  if (keys.length === 0) return [];
  const rows = await prisma.ticketWristband.findMany({
    where: { sessionId, key: { in: keys }, activeKey: null, ticketId: { notIn: tickets.map((t) => t.id) }, ticket: { wristbands: { none: { activeKey: { not: null } } } } },
    select: { ticket: { select: { code: true } } },
  });
  return [...new Set(rows.map((r) => wristbandRowCode(r.ticket.code)))];
}

/** Última lectura aceptada de cada entrada: cuándo, el operador que la hizo y la puerta. */
export type LastRead = { at: string; by: string | null; gate: string | null; movement: string | null };

/**
 * Última lectura aceptada de cada entrada de la lista. En una descarga completa se piden todas las de la función; en
 * una de cambios, solo las de las entradas que cambiaron (`ticketIds`).
 */
async function lastAcceptedReads(sessionId: string, ticketIds: string[], all: boolean): Promise<Map<string, LastRead>> {
  const reads = new Map<string, LastRead>();
  if (!all && ticketIds.length === 0) return reads;
  const scans = await prisma.accessScan.findMany({
    where: { sessionId, result: "ACCEPTED", ticketId: all ? { not: null } : { in: ticketIds } },
    orderBy: [{ ticketId: "asc" }, { scannedAt: "desc" }],
    distinct: ["ticketId"],
    select: { ticketId: true, scannedAt: true, movement: true, operator: { select: { name: true } }, accessPoint: { select: { name: true } } },
  });
  for (const scan of scans) {
    if (!scan.ticketId) continue;
    reads.set(scan.ticketId, {
      at: scan.scannedAt.toISOString(),
      by: scan.operator?.name ?? null,
      gate: scan.accessPoint?.name ?? null,
      movement: scan.movement ?? null,
    });
  }
  return reads;
}

export type DoorDownload = NonNullable<Awaited<ReturnType<typeof getDoorDownload>>>;
