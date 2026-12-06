import { cashlessKeyMatches, checkCashlessTicket } from "@ticketera/db";

const NO_STORE = { "Cache-Control": "no-store" };

type Props = { params: Promise<{ codigo: string[] }> };

/**
 * Lo leído del QR, entero. Cashless lo manda con `encodeURIComponent`; si en el camino una barra codificada (%2F) se
 * volvió barra, la ruta lo recibe en varios pedazos y aquí se vuelve a unir. Lo que siga codificado se decodifica.
 */
function readCode(parts: string[]): string {
  const joined = parts.join("/");
  if (!/%[0-9A-Fa-f]{2}/.test(joined)) return joined;
  try {
    return decodeURIComponent(joined);
  } catch {
    return joined;
  }
}

/**
 * Cashless → iPass: ¿la entrada leída en el canje es válida para este evento? Solo consulta: no marca la entrada ni
 * cuenta un ingreso (contrato v1, docs/integracion-cashless.md). Entra con `Authorization: Bearer <CASHLESS_SECRET>`.
 */
export async function GET(req: Request, { params }: Props) {
  if (!cashlessKeyMatches(req.headers.get("authorization"), process.env.CASHLESS_SECRET)) {
    return Response.json({ error: "No autorizado." }, { status: 401, headers: NO_STORE });
  }
  const eventId = new URL(req.url).searchParams.get("evento")?.trim() ?? "";
  const answer = await checkCashlessTicket(eventId, readCode((await params).codigo));
  return Response.json(answer.body, { status: answer.status, headers: NO_STORE });
}
