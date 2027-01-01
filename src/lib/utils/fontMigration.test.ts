import { describe, expect, it } from "vitest";
import { restoreConfig } from "./fontMigration";

describe("restoreConfig", () => {
  it("moves the old default fonts to Zakon", () => {
    const config = restoreConfig({
      fontFamily: "e-Ukraine",
      fontMd: "Arsenal",
    });
    expect(config.fontFamily).toBe("Zakon");
    expect(config.fontMd).toBe("Zakon");
  });

  it("keeps a font picked by hand", () => {
    const config = restoreConfig({ fontFamily: "Inter", fontMd: "Namu Pro" });
    expect(config.fontFamily).toBe("Inter");
    expect(config.fontMd).toBe("Namu Pro");
  });

  it("does not undo a return to the old fonts made after the move", () => {
    const config = restoreConfig({
      fontFamily: "e-Ukraine",
      fontMd: "Arsenal",
      fontsVersion: 1,
    });
    expect(config.fontFamily).toBe("e-Ukraine");
    expect(config.fontMd).toBe("Arsenal");
  });
});
