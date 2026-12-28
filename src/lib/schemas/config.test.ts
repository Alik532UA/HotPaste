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

  it("validates launcher tab type with service and script entries", () => {
    const config = {
      tab: {
        type: "launcher" as const,
        launchers: [
          {
            id: "slovko",
            name: "Slovko",
            group: "games",
            kind: "service" as const,
            mode: "dev" as const,
            executable: "npm",
            args: ["run", "dev", "--", "--port", "5197"],
            port: 5197,
            url: "http://localhost:5197",
            altMode: {
              label: "preview",
              mode: "preview" as const,
              executable: "npm",
              args: ["run", "preview", "--", "--port", "5188"],
              port: 5188,
              url: "http://localhost:5188",
            },
          },
          {
            id: "dashboard",
            name: "Дашборд",
            kind: "script" as const,
            scriptPath: "C:/Videos/Imas/Дашборд.cmd",
          },
          {
            id: "sho-godot",
            name: "SHO",
            group: "games",
            kind: "godot" as const,
            mode: "tool" as const,
            cwd: "C:/GitHub/games/sho/sho-godot",
            scriptPath: "C:/GitHub/games/sho/sho-godot/project.godot",
          },
        ],
      },
    };
    const result = HotPasteConfigSchema.safeParse(config);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.tab.type).toBe("launcher");
    expect(result.data.tab.launchers).toHaveLength(3);
    expect(result.data.tab.launchers?.[0]?.altMode?.port).toBe(5188);
    expect(result.data.tab.launchers?.[2]?.kind).toBe("godot");
  });
});
