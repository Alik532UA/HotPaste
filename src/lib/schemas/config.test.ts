import { describe, it, expect } from "vitest";
import { FileNameSchema, HotPasteConfigSchema } from "./config";
import { resolveKeyDisplayMode } from "../utils/keyboardLayout";

describe("FileNameSchema", () => {
  it("should validate correct filenames", () => {
    expect(FileNameSchema.safeParse("my_file.txt").success).toBe(true);
    expect(FileNameSchema.safeParse("Сніпет 123.md").success).toBe(true);
    expect(FileNameSchema.safeParse("config-backup").success).toBe(true);
  });

  it("should fail on invalid characters", () => {
    expect(FileNameSchema.safeParse("file/path.txt").success).toBe(false);
    expect(FileNameSchema.safeParse("name:invalid").success).toBe(false);
    expect(FileNameSchema.safeParse("test?*").success).toBe(false);
    expect(FileNameSchema.safeParse("   ").success).toBe(false); // Min length 1
  });
});

describe("HotPasteConfigSchema", () => {
  it("should validate minimal valid config", () => {
    const config = { tab: {}, cards: {}, tabs: {} };
    expect(HotPasteConfigSchema.safeParse(config).success).toBe(true);
  });

  it("should validate complex card metadata", () => {
    const config = {
      cards: {
        "test.txt": {
          displayName: "My Test",
          hotkey: "KeyA",
          strikethrough: [1, 2, 3],
        },
      },
    };
    const result = HotPasteConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.cards?.["test.txt"]?.strikethrough).toEqual([1, 2, 3]);
    }
  });

  it("should handle partial metadata", () => {
    const config = {
      cards: {
        "minimal.txt": {},
      },
    };
    expect(HotPasteConfigSchema.safeParse(config).success).toBe(true);
  });

  it("preserves omitted displayMode for inheritance and parses defaultDisplayMode", () => {
    const config = {
      tab: {
        type: "keyboard" as const,
        defaultDisplayMode: "both" as const,
        assignments: {
          KeyA: { name: "App A", path: "C:/a.exe" },
          KeyB: {
            name: "App B",
            path: "C:/b.exe",
            displayMode: "default" as const,
          },
          KeyC: {
            name: "App C",
            path: "C:/c.exe",
            displayMode: "icon" as const,
          },
        },
      },
    };
    const result = HotPasteConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.tab.defaultDisplayMode).toBe("both");
    expect(result.data.tab.assignments?.KeyA?.displayMode).toBeUndefined();
    expect(result.data.tab.assignments?.KeyB?.displayMode).toBe("default");
    expect(result.data.tab.assignments?.KeyC?.displayMode).toBe("icon");

    expect(
      resolveKeyDisplayMode(
        result.data.tab.assignments?.KeyA?.displayMode,
        result.data.tab.defaultDisplayMode,
      ),
    ).toBe("both");
    expect(
      resolveKeyDisplayMode(
        result.data.tab.assignments?.KeyB?.displayMode,
        result.data.tab.defaultDisplayMode,
      ),
    ).toBe("both");
    expect(
      resolveKeyDisplayMode(
        result.data.tab.assignments?.KeyC?.displayMode,
        result.data.tab.defaultDisplayMode,
      ),
    ).toBe("icon");
    expect(resolveKeyDisplayMode(undefined, undefined)).toBe("icon");
    expect(
      resolveKeyDisplayMode(undefined, "both", {
        isNavKey: true,
        navDefaultMode: "icon",
      }),
    ).toBe("icon");
    expect(
      resolveKeyDisplayMode("text", "both", {
        isNavKey: true,
        navDefaultMode: "icon",
      }),
    ).toBe("text");
    expect(
      resolveKeyDisplayMode(undefined, "both", {
        isNavKey: false,
        navDefaultMode: "icon",
      }),
    ).toBe("both");
  });
});
