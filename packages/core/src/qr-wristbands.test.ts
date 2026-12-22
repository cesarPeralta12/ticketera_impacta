import { describe, expect, it } from "vitest";
import { chipCredentialCode, credentialOpensGate, gateAccess, normalizeWristbandCode, parseChipCredential } from "./qr-wristbands";

describe("código de la manilla", () => {
  it("se limpia igual que un código de tercero: guiones, espacios, mayúsculas y enlaces", () => {
    expect(normalizeWristbandCode(" mn-00 123 ")).toBe("MN00123");
    expect(normalizeWristbandCode("https://manillas.bo/w/mn-00123")).toBe("MN00123");
    expect(normalizeWristbandCode("https://manillas.bo/?code=MN00123")).toBe("MN00123");
  });

  it("no acepta vacíos, códigos cortados ni el QR de una entrada de iPass", () => {
    expect(normalizeWristbandCode("  ")).toBeNull();
    expect(normalizeWristbandCode("A-1")).toBeNull();
    expect(normalizeWristbandCode("TK1.K7Q3MXPA2B.firma")).toBeNull();
    expect(normalizeWristbandCode("tk2.K7Q3MXPA2B.123.prueba")).toBeNull();
    expect(normalizeWristbandCode(chipCredentialCode("K7Q3MXPA2B"))).toBeNull();
  });
});

describe("chip NFC de la entrada", () => {
  it("ida y vuelta, también con el guion quitado por la limpieza", () => {
    expect(parseChipCredential(chipCredentialCode("K7Q3MXPA2B"))).toBe("K7Q3MXPA2B");
    expect(parseChipCredential("NFCK7Q3MXPA2B")).toBe("K7Q3MXPA2B");
    expect(parseChipCredential("K7Q3MXPA2B")).toBeNull();
    expect(parseChipCredential("NFC-123")).toBeNull();
  });
});

describe("qué credencial abre cada puerta", () => {
  it("una puerta es interna solo si da a una zona interna", () => {
    expect(gateAccess(null)).toBe("MAIN");
    expect(gateAccess({ zone: null })).toBe("MAIN");
    expect(gateAccess({ zone: { internal: false } })).toBe("MAIN");
    expect(gateAccess({ zone: { internal: true } })).toBe("INTERNAL");
  });

  it("con manillas: la entrada abre la principal y la manilla, las zonas internas", () => {
    const opens = (credential: "TICKET" | "WRISTBAND", gate: "MAIN" | "INTERNAL") => credentialOpensGate({ separate: true, credential, gate });
    expect([opens("TICKET", "MAIN"), opens("TICKET", "INTERNAL"), opens("WRISTBAND", "MAIN"), opens("WRISTBAND", "INTERNAL")]).toEqual([true, false, false, true]);
  });

  it("sin manillas, la entrada sigue abriendo todo", () => {
    expect(credentialOpensGate({ separate: false, credential: "TICKET", gate: "INTERNAL" })).toBe(true);
    expect(credentialOpensGate({ separate: false, credential: "WRISTBAND", gate: "INTERNAL" })).toBe(false);
  });
});
