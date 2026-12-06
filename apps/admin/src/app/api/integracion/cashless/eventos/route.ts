import { cashlessKeyMatches, listCashlessEvents } from "@ticketera/db";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Cashless → iPass: todos los eventos con «Usa cashless», en el formato del aviso (contrato v1, docs/integracion-cashless.md).
 * Lo usa el botón «Sincronizar con iPass» de cashless. Entra con `Authorization: Bearer <CASHLESS_SECRET>`.
 */
export async function GET(req: Request) {
  if (!cashlessKeyMatches(req.headers.get("authorization"), process.env.CASHLESS_SECRET)) {
    return Response.json({ error: "No autorizado." }, { status: 401, headers: NO_STORE });
  }
  return Response.json({ eventos: await listCashlessEvents() }, { headers: NO_STORE });
}
