import { describe, expect, it } from "vitest";
import {
  computeKeyboardLayoutMetrics,
  computeMinimalKeyboardWindowSize,
  MINIMAL_KEYBOARD_MARGIN_PX,
} from "./keyboardMetrics";

describe("keyboardMetrics", () => {
  it("keeps equal margins on all four sides across all 16 layout combinations", () => {
    const bools = [false, true];
    for (const f1_f12 of bools) {
      for (const f13_f24 of bools) {
        for (const num_lock of bools) {
          for (const navigation_pane of bools) {
            const metrics = computeKeyboardLayoutMetrics({
              f1_f12,
              f13_f24,
              num_lock,
              navigation_pane,
            });
            const win = computeMinimalKeyboardWindowSize({
              aspect: metrics.aspect,
              widthInU: metrics.widthInU,
              workAreaWidth: 1920,
              workAreaHeight: 1040,
            });

            expect(win.margin).toBe(MINIMAL_KEYBOARD_MARGIN_PX);
            expect(win.width - win.kbWidth).toBe(2 * win.margin);
            expect(win.height - win.kbHeight).toBe(2 * win.margin);
            expect(
              Math.abs(win.kbWidth / win.kbHeight - metrics.aspect),
            ).toBeLessThan(0.02);
            expect(win.width).toBeLessThanOrEqual(Math.round(1920 * 0.92) + 1);
            expect(win.height).toBeLessThanOrEqual(Math.round(1040 * 0.88) + 1);
          }
        }
      }
    }
  });

  it("shrinks the window horizontally when NumPad is removed while preserving key size", () => {
    const noNumpadMetrics = computeKeyboardLayoutMetrics({
      f1_f12: true,
      f13_f24: false,
      num_lock: false,
      navigation_pane: false,
    });
    const withNumpadMetrics = computeKeyboardLayoutMetrics({
      f1_f12: true,
      f13_f24: false,
      num_lock: true,
      navigation_pane: false,
    });

    const noNumpad = computeMinimalKeyboardWindowSize({
      aspect: noNumpadMetrics.aspect,
      widthInU: noNumpadMetrics.widthInU,
      workAreaWidth: 1920,
      workAreaHeight: 1040,
    });
    const withNumpad = computeMinimalKeyboardWindowSize({
      aspect: withNumpadMetrics.aspect,
      widthInU: withNumpadMetrics.widthInU,
      workAreaWidth: 1920,
      workAreaHeight: 1040,
    });

    expect(noNumpad.width).toBeLessThan(withNumpad.width);

    const keyPxNoNumpad = noNumpad.kbWidth / noNumpadMetrics.widthInU;
    const keyPxWithNumpad = withNumpad.kbWidth / withNumpadMetrics.widthInU;
    expect(Math.abs(keyPxNoNumpad - keyPxWithNumpad)).toBeLessThan(0.5);
  });

  it("clamps zoomed keyboard to monitor work area without breaking aspect ratio", () => {
    const metrics = computeKeyboardLayoutMetrics({
      f1_f12: true,
      f13_f24: true,
      num_lock: true,
      navigation_pane: true,
    });
    const win = computeMinimalKeyboardWindowSize({
      aspect: metrics.aspect,
      widthInU: metrics.widthInU,
      workAreaWidth: 1366,
      workAreaHeight: 728,
      scale: 2.0,
    });

    expect(win.width).toBeLessThanOrEqual(Math.ceil(1366 * 0.92));
    expect(win.height).toBeLessThanOrEqual(Math.ceil(728 * 0.88));
    expect(Math.abs(win.kbWidth / win.kbHeight - metrics.aspect)).toBeLessThan(
      0.02,
    );
  });
});
