import { sessionNoun } from "@ticketera/core";

export type EventCheck = { done: boolean; required: boolean; text: string; href: string; action: string };

type ChecklistEvent = {
  id: string;
  mode: string;
  category: string;
  imageUrl: string | null;
  description: string | null;
  minAge: number | null;
  /** Evento de control: a quién le llega el reporte de accesos. */
  accessReportEmails?: string[];
  /** Evento de control encargado por un cliente: hasta cuándo lo puede mirar. */
  clientId?: string | null;
  clientAccessEnabled?: boolean;
  clientAccessUntil?: Date | null;
  /** El cliente es un organizador con administradores: lo ve con sus cuentas desde que se activa. */
  clientTeam?: boolean;
  sessions: {
    id: string;
    startsAt: Date;
    endsAt: Date | null;
    ticketTypes: unknown[];
    venue: { id: string; name: string; directions: string | null; mapUrl: string | null };
    /** Evento de control: accesos cargados y porteros asignados de la función. */
    _count?: { tickets?: number; doorAssignments?: number };
  }[];
};

/** Evento de control: no se publica en la web; se activa cuando tiene sus funciones con tipos de acceso. */
function controlChecks(event: ChecklistEvent, venueCount: number): EventCheck[] {
  const noun = sessionNoun(event.category);
  const tab = (name: string) => `/eventos/${event.id}?tab=${name}`;
  const sessionHref = (id: string) => `/eventos/${event.id}/funciones/${id}`;
  const missingTypes = event.sessions.find((s) => s.ticketTypes.length === 0);
  const missingEnd = event.sessions.find((s) => !s.endsAt);
  const missingAccesses = event.sessions.find((s) => (s._count?.tickets ?? 0) === 0);
  const missingPorters = event.sessions.find((s) => (s._count?.doorAssignments ?? 0) === 0);
  const some = event.sessions.length > 0;
  // El acceso del cliente tiene que llegar al menos hasta la última función.
  const last = Math.max(0, ...event.sessions.map((s) => s.startsAt.getTime()));
  const clientSees = Boolean(event.clientTeam || (event.clientAccessEnabled && event.clientAccessUntil && event.clientAccessUntil.getTime() > last));
  return [
    { done: venueCount > 0 || some, required: true, text: "Un recinto", href: `/eventos/${event.id}/asistente/lugar`, action: "Elegir o crear" },
    { done: some, required: true, text: `${noun.One} con día y hora`, href: `/eventos/${event.id}/asistente/lugar`, action: `Agregar ${noun.one}` },
    {
      done: some && !missingTypes,
      required: true,
      text: `Tipos de acceso en cada ${noun.one}`,
      href: missingTypes ? sessionHref(missingTypes.id) : tab("funciones"),
      action: "Crearlos",
    },
    {
      done: some && !missingAccesses,
      required: false,
      text: `Accesos importados en cada ${noun.one}`,
      href: `/eventos/${event.id}/importar`,
      action: "Importar",
    },
    {
      done: some && !missingPorters,
      required: false,
      text: `Porteros asignados en cada ${noun.one} (sin ellos nadie lo ve en la app)`,
      href: missingPorters ? `${sessionHref(missingPorters.id)}#porteros` : tab("funciones"),
      action: "Asignar",
    },
    {
      done: some && !missingEnd,
      required: false,
      text: `Hora de fin de cada ${noun.one} (el reporte sale al terminar)`,
      href: missingEnd ? `${sessionHref(missingEnd.id)}?tab=horarios` : tab("funciones"),
      action: "Ponerla",
    },
    {
      done: (event.accessReportEmails?.length ?? 0) > 0,
      required: false,
      text: "Correos que reciben el reporte de accesos",
      href: `/eventos/${event.id}/accesos#correos`,
      action: "Agregar",
    },
    ...(event.clientId
      ? [{ done: clientSees, required: false, text: "El cliente puede mirar el evento (ingresos y rechazos en vivo)", href: `${tab("configuracion")}#cliente`, action: "Abrir su acceso" }]
      : []),
  ];
}

/**
 * Lo que falta para publicar un evento: lo obligatorio frena el botón de publicar; lo recomendado solo avisa. Cada
 * punto lleva a donde se completa. Lo usan la página del evento y el paso "Revisar" del asistente.
 */
export function eventChecks(event: ChecklistEvent, venueCount: number): EventCheck[] {
  if (event.mode === "CONTROL") return controlChecks(event, venueCount);
  const guestList = event.mode === "GUEST_LIST";
  const noun = sessionNoun(event.category);
  const tab = (name: string) => `/eventos/${event.id}?tab=${name}`;
  const sessionHref = (id: string) => `/eventos/${event.id}/funciones/${id}`;
  const missingPrices = event.sessions.find((s) => s.ticketTypes.length === 0);
  const missingEnd = event.sessions.find((s) => !s.endsAt);
  const missingDirections = event.sessions.map((s) => s.venue).find((v) => !v.directions && !v.mapUrl);
  return [
    { done: venueCount > 0 || event.sessions.length > 0, required: true, text: "Un recinto", href: `/eventos/${event.id}/asistente/lugar`, action: "Elegir o crear" },
    { done: event.sessions.length > 0, required: true, text: `${noun.One} con día y hora`, href: `/eventos/${event.id}/asistente/lugar`, action: `Agregar ${noun.one}` },
    {
      done: event.sessions.length > 0 && !missingPrices,
      required: true,
      text: guestList ? `Invitados en cada ${noun.one}` : `Precios en cada ${noun.one}`,
      href: missingPrices ? `${sessionHref(missingPrices.id)}${guestList ? "/invitados" : ""}` : tab("funciones"),
      action: guestList ? "Cargar invitados" : "Cargar precios",
    },
    ...(guestList
      ? []
      : [
          { done: Boolean(event.imageUrl), required: false, text: "Imagen del evento", href: `${tab("configuracion")}#datos`, action: "Agregar" },
          { done: Boolean(event.description?.trim()), required: false, text: "Descripción", href: `${tab("configuracion")}#datos`, action: "Escribir" },
        ]),
    {
      done: event.sessions.length > 0 && !missingEnd,
      required: false,
      text: `Hora de fin de cada ${noun.one}`,
      href: missingEnd ? `${sessionHref(missingEnd.id)}?tab=horarios` : tab("funciones"),
      action: "Ponerla",
    },
    ...(event.category === "BOLICHE"
      ? [{ done: Boolean(event.minAge), required: false, text: "Edad mínima", href: `${tab("configuracion")}#datos`, action: "Ponerla" }]
      : []),
    ...(missingDirections
      ? [{ done: false, required: false, text: `Cómo llegar a ${missingDirections.name}`, href: `/recintos/${missingDirections.id}`, action: "Completar" }]
      : event.sessions.length > 0
        ? [{ done: true, required: false, text: "Cómo llegar al recinto", href: "#", action: "" }]
        : []),
  ];
}
