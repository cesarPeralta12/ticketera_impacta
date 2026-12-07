/**
 * Foto del evento subida desde el panel: el navegador la achica antes de mandarla (lado mayor EVENT_IMAGE_MAX_SIDE),
 * así siempre entra bajo el tope de lo que acepta el servidor.
 */
export const EVENT_IMAGE_MAX_SIDE = 1600;
export const EVENT_IMAGE_MAX_BYTES = 900_000;

/**
 * Dirección de una foto de evento subida, sin dominio: así queda en `Event.imageUrl`. La web la pide a su propio sitio y
 * sigue andando aunque cambie el dominio (con la dirección completa, las fotos se rompieron al pasar a otro).
 */
export const eventImagePath = (id: string) => `/imagenes/${id}`;

/** ¿Es la dirección de una foto subida desde el panel (`/imagenes/<id>`)? */
export const isUploadedEventImage = (value: string) => /^\/imagenes\/[a-z0-9]+$/.test(value);

/**
 * Dirección que un navegador puede abrir desde cualquier sitio: una foto subida se pide a la web (`base` = WEB_URL; el
 * panel vive en otro dominio); un enlace pegado queda igual.
 */
export function eventImageSrc(value: string | null | undefined, base: string): string | null {
  if (!value) return null;
  return isUploadedEventImage(value) ? `${base.replace(/\/+$/, "")}${value}` : value;
}

/** Tipo real de la foto por sus primeros bytes (no por la extensión): JPG, PNG o WebP; null si no es una de esas. */
export function eventImageType(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

/**
 * Al buscar una foto en Google o Bing es fácil copiar el enlace de la página de
 * resultados (google.com/imgres?…) en vez del de la imagen. Esa página no es una imagen,
 * pero trae la dirección real en un parámetro: la extraemos.
 */
export function normalizeImageUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return raw.trim();
  }
  const host = url.hostname.replace(/^www\./, "");
  const candidates: (string | null)[] = [];
  if (/^google\.[a-z.]+$/.test(host) && url.pathname === "/imgres") candidates.push(url.searchParams.get("imgurl"));
  if (host === "bing.com" && url.pathname.startsWith("/images")) candidates.push(url.searchParams.get("mediaurl"));

  for (const candidate of candidates) {
    if (candidate && /^https?:\/\//i.test(candidate)) return candidate;
  }
  return url.toString();
}
