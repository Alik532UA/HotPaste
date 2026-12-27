import type { KeyboardLayoutSettings } from "../types";

export const DEFAULT_KEYBOARD_LAYOUT: Required<KeyboardLayoutSettings> = {
  f1_f12: true,
  f13_f24: false,
  num_lock: false,
  navigation_pane: false,
};

/** Equal outer gap (logical CSS px) between the keyboard body and every window edge in minimal mode. */
export const MINIMAL_KEYBOARD_MARGIN_PX = 12;

export const KEYBOARD_PADDING_CQI = 2.5;
export const KEYBOARD_GAP_CQI = 1.2;
export const KEYBOARD_BLOCK_GAP_CQI = 1.5;
export const KEYBOARD_F_ROW_MARGIN_CQI = 0.5;
export const KEYBOARD_NAV_MARGIN_TOP_CQI = 1.5;
export const KEYBOARD_NAV_PADDING_TOP_CQI = 1.0;

export interface KeyboardLayoutMetrics {
  /** Total keyboard width / height ratio (matches CSS aspect-ratio). */
  aspect: number;
  /** Height of one standard key row in cqi units of the keyboard body. */
  keyHeightCqi: number;
  /** Total keyboard width expressed in standard key units (u). */
  widthInU: number;
  /** Width of the main QWERTY block in cqi units. */
  qwertyWidth: number;
  /** Width of the numpad block in cqi units. */
  numpadWidth: number;
  gap: number;
  blockGap: number;
  fRowMargin: number;
  padding: number;
  totalMainRows: number;
}

export interface MinimalKeyboardWindowSize {
  /** Outer window width (logical px). */
  width: number;
  /** Outer window height (logical px). */
  height: number;
  /** Inner keyboard body width (logical px). */
  kbWidth: number;
  /** Inner keyboard body height (logical px). */
  kbHeight: number;
  /** Exact margin on all four sides (logical px). */
  margin: number;
}

/**
 * Computes exact layout geometry so keys remain perfectly square across every
 * combination of F-rows, numpad, and navigation pane.
 */
export function computeKeyboardLayoutMetrics(
  rawLayout?: KeyboardLayoutSettings,
): KeyboardLayoutMetrics {
  const layout = {
    f1_f12: rawLayout?.f1_f12 ?? DEFAULT_KEYBOARD_LAYOUT.f1_f12,
    f13_f24: rawLayout?.f13_f24 ?? DEFAULT_KEYBOARD_LAYOUT.f13_f24,
    num_lock: rawLayout?.num_lock ?? DEFAULT_KEYBOARD_LAYOUT.num_lock,
    navigation_pane:
      rawLayout?.navigation_pane ?? DEFAULT_KEYBOARD_LAYOUT.navigation_pane,
  };

  const fRowsCount = (layout.f1_f12 ? 1 : 0) + (layout.f13_f24 ? 1 : 0);
  const totalMainRows = 5 + fRowsCount;
  const contentWidth = 100 - 2 * KEYBOARD_PADDING_CQI; // 95

  const uRatio = layout.num_lock
    ? (contentWidth - KEYBOARD_BLOCK_GAP_CQI - 17 * KEYBOARD_GAP_CQI) / 19
    : (contentWidth - 14 * KEYBOARD_GAP_CQI) / 15;

  const qwertyWidth = 15 * uRatio + 14 * KEYBOARD_GAP_CQI;
  const numpadWidth = 4 * uRatio + 3 * KEYBOARD_GAP_CQI;

  let hRatio = totalMainRows * uRatio;
  hRatio += (totalMainRows - 1) * KEYBOARD_GAP_CQI;
  hRatio += fRowsCount * KEYBOARD_F_ROW_MARGIN_CQI;

  if (layout.navigation_pane) {
    hRatio += KEYBOARD_NAV_MARGIN_TOP_CQI;
    hRatio += KEYBOARD_NAV_PADDING_TOP_CQI;
    hRatio += uRatio * 0.5;
  }

  hRatio += 2 * KEYBOARD_PADDING_CQI;

  return {
    aspect: 100 / hRatio,
    keyHeightCqi: uRatio,
    widthInU: 100 / uRatio,
    qwertyWidth,
    numpadWidth,
    gap: KEYBOARD_GAP_CQI,
    blockGap: KEYBOARD_BLOCK_GAP_CQI,
    fRowMargin: KEYBOARD_F_ROW_MARGIN_CQI,
    padding: KEYBOARD_PADDING_CQI,
    totalMainRows,
  };
}

/**
 * Computes the tight minimal-mode window dimensions for a given keyboard layout
 * so all four margins match exactly while keeping key sizes consistent across
 * configurations (with or without NumPad / F-rows / Navigation Pane).
 */
export function computeMinimalKeyboardWindowSize(params: {
  aspect: number;
  widthInU: number;
  workAreaWidth: number;
  workAreaHeight: number;
  margin?: number;
  scale?: number;
}): MinimalKeyboardWindowSize {
  const margin = Math.max(
    0,
    Math.round(params.margin ?? MINIMAL_KEYBOARD_MARGIN_PX),
  );
  const scale = Math.max(0.5, Math.min(2.0, params.scale || 1));
  const aspect = Math.max(0.5, Math.min(6.0, params.aspect || 2.34));
  const widthInU = Math.max(10, Math.min(40, params.widthInU || 19.18));

  const maxWinW = Math.max(360, params.workAreaWidth * 0.92);
  const maxWinH = Math.max(200, params.workAreaHeight * 0.88);
  const availW = Math.max(100, maxWinW - 2 * margin);
  const availH = Math.max(100, maxWinH - 2 * margin);

  // Reference key unit size scaled gently with monitor size so switching
  // NumPad off shrinks the window width instead of inflating keycaps.
  const refSpan = Math.min(params.workAreaWidth, params.workAreaHeight * 1.85);
  const baseKeyPx = Math.max(40, Math.min(72, refSpan * 0.033));

  let kbW = baseKeyPx * widthInU * scale;
  let kbH = kbW / aspect;

  if (kbW > availW) {
    kbW = availW;
    kbH = kbW / aspect;
  }
  if (kbH > availH) {
    kbH = availH;
    kbW = kbH * aspect;
  }

  const finalKbW = Math.round(kbW);
  const finalKbH = Math.round(kbH);

  return {
    width: finalKbW + 2 * margin,
    height: finalKbH + 2 * margin,
    kbWidth: finalKbW,
    kbHeight: finalKbH,
    margin,
  };
}
