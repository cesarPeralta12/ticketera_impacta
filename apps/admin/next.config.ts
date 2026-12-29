import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

/** La vista previa del comprador se muestra en un iframe con la página de la web (WEB_URL): solo ese sitio. */
const webOrigin = (() => {
  try {
    return process.env.WEB_URL ? new URL(process.env.WEB_URL).origin : null;
  } catch {
    return null;
  }
})();

/**
 * Política de contenido: el navegador solo ejecuta scripts y estilos de este mismo sitio. Las imágenes
 * pueden venir de cualquier https (portadas de eventos). `'unsafe-inline'` es necesario porque Next
 * incrusta scripts de hidratación sin nonce; `'unsafe-eval'` solo en desarrollo (recarga en caliente).
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  // Más el sitio (fotos de eventos subidas, que sirve la web): en desarrollo es http://localhost, no https.
  `img-src 'self' data: blob: https:${webOrigin?.startsWith("http:") ? ` ${webOrigin}` : ""}`,
  "font-src 'self' data:",
  `connect-src 'self'${isProd ? "" : " ws: wss:"}`,
  ...(webOrigin ? [`frame-src ${webOrigin}`] : []),
  "frame-ancestors 'none'", // nadie puede meter este sitio en un iframe (clickjacking)
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

// Las variables de entorno se cargan desde el .env de la raíz vía dotenv-cli (ver package.json).
const nextConfig: NextConfig = {
  transpilePackages: ["@ticketera/core", "@ticketera/db", "@ticketera/mail"],
  poweredByHeader: false,
  // El proxy guarda en memoria el cuerpo de cada petición hasta este tope (por defecto 10 MB; lo demás se corta):
  // el material promocional pesa hasta 25 MB, así que se sube el tope para que no llegue incompleto.
  // Los formularios suben archivos de hasta 5 MB (UPLOAD_MAX_BYTES en @ticketera/core): con un tope menor, un archivo
  // permitido tumba la página.
  experimental: { serverActions: { bodySizeLimit: "6mb" }, proxyClientMaxBodySize: "30mb" },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // El canje por tarjeta NFC lee el QR de la entrada con la cámara del teléfono: solo esa pantalla puede pedirla.
      // La segunda regla pisa la primera en esa ruta (por eso se entra con una carga completa, no con navegación interna).
      { source: "/boleteria/canje/:sessionId", headers: [{ key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()" }] },
      // El plano de fondo puede ser un SVG subido: aislado (sandbox, sin scripts) aunque se abra directo.
      // La segunda regla pisa la CSP de la primera en esa ruta.
      {
        source: "/recintos/:id/fondo",
        headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" }],
      },
    ];
  },
};

export default nextConfig;
