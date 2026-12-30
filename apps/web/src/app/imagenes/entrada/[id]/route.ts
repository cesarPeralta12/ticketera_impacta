import { prisma } from "@ticketera/db";

type Props = { params: Promise<{ id: string }> };

/**
 * Fondo de la entrada digital subido desde el panel. Cambiarlo crea otro, así que esta dirección siempre da la misma
 * imagen y el navegador la guarda (también para abrir sin internet la entrada de QR dinámico: ver sw.js).
 */
export async function GET(_req: Request, { params }: Props) {
  const image = await prisma.ticketBackground.findUnique({ where: { id: (await params).id }, select: { data: true, mimeType: true } });
  if (!image) return new Response("Imagen no encontrada.", { status: 404 });
  return new Response(new Uint8Array(image.data), {
    headers: {
      "Content-Type": image.mimeType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
