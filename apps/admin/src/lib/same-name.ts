/** Nombre sin acentos, mayúsculas ni espacios de más: «Impacta  Eventos» y «impacta eventos» son el mismo. */
const plainName = (name: string) => name.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * ¿Es el mismo nombre? Una empresa puede existir dos veces en iPass: como organizador (con sus propios eventos) y como
 * cliente (iPass le opera los eventos). El personal de los segundos es de iPass, y es fácil confundirlos.
 */
export const sameName = (a: string, b: string) => plainName(a) === plainName(b);
