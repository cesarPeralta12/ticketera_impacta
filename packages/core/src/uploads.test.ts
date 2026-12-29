import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { UPLOAD_MAX_BYTES, fileSizeLabel } from "./uploads";

describe("topes de los archivos del panel", () => {
  it("el servidor acepta el archivo más grande que prometen los formularios, con margen para los demás campos", () => {
    const config = readFileSync(new URL("../../../apps/admin/next.config.ts", import.meta.url), "utf8");
    const limit = /bodySizeLimit:\s*"(\d+)mb"/.exec(config);
    expect(limit, "bodySizeLimit en apps/admin/next.config.ts").not.toBeNull();
    expect(Number(limit![1]) * 1024 * 1024).toBeGreaterThanOrEqual(Math.max(...Object.values(UPLOAD_MAX_BYTES)) + 500_000);
  });

  it("muestra el peso como se lee", () => {
    expect(fileSizeLabel(3_000_000)).toBe("3 MB");
    expect(fileSizeLabel(2_216_000)).toBe("2,2 MB");
    expect(fileSizeLabel(640_400)).toBe("640 KB");
    expect(fileSizeLabel(12)).toBe("1 KB");
  });
});
