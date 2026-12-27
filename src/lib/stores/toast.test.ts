import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uiState } from "./uiState.svelte";

describe("Toast timer, pause/resume (WCAG 2.2.1), and dismiss", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    uiState.dismissToast();
  });

  afterEach(() => {
    uiState.dismissToast();
    vi.useRealTimers();
  });

  it("auto-dismisses after the configured duration", () => {
    uiState.showToast("готово", "success", null, 1000);
    expect(uiState.toastVisible).toBe(true);

    vi.advanceTimersByTime(999);
    expect(uiState.toastVisible).toBe(true);

    vi.advanceTimersByTime(1);
    expect(uiState.toastVisible).toBe(false);
  });

  it("pauses on hover and resumes from remaining time", () => {
    uiState.showToast("запуск...", "info", null, 1000);

    vi.advanceTimersByTime(600);
    uiState.pauseToast();
    expect(uiState.toastPaused).toBe(true);

    vi.advanceTimersByTime(10_000);
    expect(uiState.toastVisible).toBe(true);

    uiState.resumeToast();
    expect(uiState.toastPaused).toBe(false);

    vi.advanceTimersByTime(399);
    expect(uiState.toastVisible).toBe(true);

    vi.advanceTimersByTime(1);
    expect(uiState.toastVisible).toBe(false);
  });

  it("uses reference-counted holds for hover + focus together", () => {
    uiState.showToast("повідомлення", "info", null, 1000);

    uiState.pauseToast();
    uiState.pauseToast();
    uiState.resumeToast();

    vi.advanceTimersByTime(5000);
    expect(uiState.toastVisible).toBe(true);

    uiState.resumeToast();
    vi.advanceTimersByTime(1000);
    expect(uiState.toastVisible).toBe(false);
  });

  it("dismissToast cancels the timer and increments toastId on next show", () => {
    uiState.showToast("старе", "info", null, 1000);
    const firstId = uiState.toastId;
    uiState.dismissToast();
    expect(uiState.toastVisible).toBe(false);

    uiState.showToast("нове", "success", null, 5000);
    expect(uiState.toastId).toBeGreaterThan(firstId);
    vi.advanceTimersByTime(1500);
    expect(uiState.toastVisible).toBe(true);
    expect(uiState.toastMessage).toBe("нове");
  });
});
