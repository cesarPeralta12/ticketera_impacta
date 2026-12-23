/** Por qué no se pudo canjear, con las palabras que ve quien atiende: las mismas en el panel y en la app de canje. */
export const LOOKUP_ERRORS = {
  FORBIDDEN: "Tu cuenta no puede canjear en esta función.",
  NOT_FOUND: "No encontramos una entrada con ese código.",
  IS_WRISTBAND: "Eso es una manilla que ya está vinculada. Lee primero el QR de la entrada.",
  WRONG_SESSION: "Esa entrada es de otra función.",
  CANCELLED: "Esa entrada está anulada.",
  USED: "Esa entrada ya se usó para ingresar.",
  NFC_NOT_ENABLED: "Este tipo de entrada no tiene NFC activado: la puerta no aceptaría la tarjeta.",
  QR_NOT_VALID: "Esta entrada usa un QR que cambia: pide al cliente que lo abra en su celular y léelo en ese momento.",
} as const;

export const LINK_ERRORS = {
  FORBIDDEN: LOOKUP_ERRORS.FORBIDDEN,
  INVALID_UID: "No se pudo leer el número de serie de la tarjeta. Acércala de nuevo; los teléfonos y las tarjetas virtuales no sirven.",
  TICKET_NOT_FOUND: "Esa entrada no existe en esta función.",
  TICKET_INACTIVE: "La entrada está anulada o ya se usó.",
  NFC_NOT_ENABLED: LOOKUP_ERRORS.NFC_NOT_ENABLED,
  ALREADY_LINKED: "Esta entrada ya tiene una tarjeta vinculada.",
  UID_IN_USE: "Esta tarjeta ya está vinculada a otra entrada de la función",
} as const;

export const WRISTBAND_ERRORS = {
  FORBIDDEN: LOOKUP_ERRORS.FORBIDDEN,
  NOT_ENABLED: "Este evento no usa manillas con QR. Se activa en el evento → Configuración.",
  INVALID_CODE: "Ese código no sirve como manilla: está cortado o es el QR de una entrada. Lee el QR impreso en la manilla.",
  IS_TICKET: "Ese es el código de una entrada, no el de una manilla. Lee el QR impreso en la manilla.",
  TICKET_NOT_FOUND: LINK_ERRORS.TICKET_NOT_FOUND,
  TICKET_INACTIVE: "La entrada está anulada.",
  ALREADY_LINKED: "Esta entrada ya tiene una manilla vinculada.",
  IN_USE: "Esta manilla ya está vinculada a otra entrada de la función",
} as const;
