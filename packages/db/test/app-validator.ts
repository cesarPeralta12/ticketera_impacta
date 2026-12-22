/**
 * Lo que decide la app de puerta con la lista descargada, sin internet: copia de `validateScan`
 * (apps/puerta_app/lib/validator.dart, versión 1.9.0) y de cómo guarda cada movimiento (`_applyMovement` en storage.dart).
 * Sirve para probar que el teléfono y el servidor deciden lo mismo sin tener que tocar ni compilar la app. No cubre el QR
 * dinámico (tiene sus propias pruebas).
 */
import { externalKeyCandidates, type ExternalCodeRule } from "@ticketera/core";
import type { DoorDownload } from "../src/operations/mobile";

type Row = {
  code: string;
  status: string;
  sectionId: string | null;
  mine: boolean;
  holder?: string;
  type?: string;
  methods?: string[];
  externalKey?: string;
  nfcUid?: string;
  inside?: boolean;
  zoneId?: string | null;
  entries?: number;
  maxEntries?: number;
  zoneIds?: string[];
};

const CODE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/;

/** `extractTicketCode` sin el QR dinámico. */
function ticketCode(raw: string): string | null {
  const input = raw.trim();
  if (input.startsWith("TK1.")) {
    const parts = input.split(".");
    return parts.length === 3 && CODE.test(parts[1]!) && parts[2] ? parts[1]! : null;
  }
  const manual = input.replaceAll("-", "").toUpperCase();
  return CODE.test(manual) ? manual : null;
}

export type PhoneOutcome = { verdict: string; movement?: string; askExit?: boolean; detail?: string; type?: string };

/** Un teléfono con la descarga de una puerta. */
export class Phone {
  private rows = new Map<string, Row>();
  private rules: ExternalCodeRule[] = [];
  private gates: DoorDownload["gates"] = [];
  private gateId: string | null = null;
  /** Lo que se lee sin conexión y queda por subir. */
  readonly pending: { raw: string; method: "QR" | "BARCODE" | "NFC" | "MANUAL"; verdict: string }[] = [];

  constructor(download: DoorDownload) {
    this.apply(download);
  }

  /** Descarga completa (reemplaza) o de cambios (pisa por código y saca los que dejaron de valer). */
  apply(download: DoorDownload) {
    if (download.full) this.rows.clear();
    for (const code of download.revoked) this.rows.delete(code);
    for (const row of download.tickets as Row[]) this.rows.set(row.code, { ...row });
    this.rules = (download.session as { codeRules?: ExternalCodeRule[] }).codeRules ?? [];
    this.gates = download.gates;
    this.gateId = download.gateId;
  }

  /** Cuántas entradas cuenta la pantalla de esta puerta. */
  get total() {
    return [...this.rows.values()].filter((r) => r.mine && r.status !== "C").length;
  }

  /** Acercar un chip: la app busca su número de serie y lee el código de esa fila. */
  chip(uid: string): PhoneOutcome {
    const row = [...this.rows.values()].find((r) => r.nfcUid === uid);
    return row ? this.read(row.code, "NFC") : { verdict: "INVALID" };
  }

  read(raw: string, method: "QR" | "BARCODE" | "NFC" | "MANUAL" = "QR"): PhoneOutcome {
    const { row, ...outcome } = this.decide(raw, method);
    this.pending.push({ raw, method, verdict: outcome.verdict });
    if (row && outcome.verdict === "ACCEPTED") {
      const gateZone = this.gate?.zoneId ?? null;
      if (outcome.movement === "EXIT") Object.assign(row, { status: "U", inside: false, zoneId: null });
      else if (outcome.movement === "ZONE_CHANGE") row.zoneId = gateZone;
      else Object.assign(row, { status: "U", inside: true, entries: this.entriesOf(row) + 1, zoneId: gateZone });
    }
    return { ...outcome, ...(row?.type ? { type: row.type } : {}) };
  }

  private get gate() {
    return this.gates.find((g) => g.id === this.gateId);
  }
  private entriesOf(row: Row) {
    return row.entries ?? (row.status === "U" ? 1 : 0);
  }

  private decide(raw: string, method: string): PhoneOutcome & { row?: Row } {
    const code = ticketCode(raw);
    let row = code ? this.rows.get(code) : undefined;
    if (!row && this.rules.length > 0) {
      const keys = externalKeyCandidates(raw, this.rules);
      row = [...this.rows.values()].find((r) => r.externalKey && keys.includes(r.externalKey));
    }
    if (!row && !code && this.rules.length === 0) return { verdict: "INVALID" };
    if (!row) return { verdict: "NOT_FOUND" };
    if (!row.mine) return { verdict: "WRONG_GATE", row, detail: "Esta entrada no entra por esta puerta." };
    if (method !== "MANUAL" && !(row.methods ?? []).includes(method)) return { verdict: "METHOD_NOT_ALLOWED", row };
    if (row.status === "C") return { verdict: "CANCELLED", row };

    const gate = this.gate;
    const direction = gate?.direction ?? "IN";
    const gateZone = gate?.zoneId ?? null;
    const zoneIds = row.zoneIds ?? [];
    const maxEntries = row.maxEntries ?? 1;
    const inside = row.inside ?? row.status === "U";
    const venueHasExitGate = this.gates.some((g) => g.direction !== "IN");
    const leadsToOtherZone = gateZone !== null && gateZone !== (row.zoneId ?? null) && (zoneIds.length === 0 || zoneIds.includes(gateZone));
    const sameDoorExit = direction === "IN" && inside && maxEntries !== 1 && !venueHasExitGate && !leadsToOtherZone;
    if (direction === "OUT" || (direction === "BOTH" && inside) || sameDoorExit) {
      return inside ? { verdict: "ACCEPTED", movement: "EXIT", askExit: direction !== "OUT", row } : { verdict: "NOT_INSIDE", row };
    }
    if (gateZone !== null && zoneIds.length > 0 && !zoneIds.includes(gateZone)) {
      const others = this.gates.filter((g) => g.direction !== "OUT" && g.zoneId && zoneIds.includes(g.zoneId)).map((g) => g.name);
      return { verdict: "WRONG_GATE", row, detail: others.length ? `No abre esta zona. Debe entrar por: ${others.join(", ")}` : "Esta entrada no abre esta zona." };
    }
    if (inside) {
      return gateZone !== null && (row.zoneId ?? null) !== gateZone ? { verdict: "ACCEPTED", movement: "ZONE_CHANGE", row } : { verdict: "ALREADY_USED", row };
    }
    if (this.entriesOf(row) > 0) {
      const canReenter = maxEntries === 0 || this.entriesOf(row) < maxEntries;
      return canReenter || row.status === "V" ? { verdict: "ACCEPTED", movement: "REENTRY", row } : { verdict: "ALREADY_USED", row };
    }
    return row.status === "U" ? { verdict: "ALREADY_USED", row } : { verdict: "ACCEPTED", movement: "ENTRY", row };
  }
}
