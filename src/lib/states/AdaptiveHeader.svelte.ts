import { tick } from "svelte";
import { logService } from "../services/logService.svelte";

/**
 * AdaptiveHeader Controller — Deterministic Stateless Adaptive Logic
 */
class AdaptiveHeader {
  // Sequence of collapsing (from first to last)
  private readonly COLLAPSE_ORDER = [
    "bg-type",
    "lang",
    "theme",
    "density",
    "view",
  ] as const;

  // Minimum width for left side to prevent logo/divider overlap
  private readonly MIN_LEFT_WIDTH = 200;
  private readonly CONTAINER_GAP = 24;
  private readonly ITEM_GAP = 12; // Gap between items in header-right (from CSS)
  // Extra space required before expanding a collapsed control back (prevents flicker)
  private readonly EXPAND_HYSTERESIS_PX = 16;

  // State
  private _collapsedStates = $state<Record<string, boolean>>({
    "bg-type": false,
    lang: false,
    theme: false,
    density: false,
    view: false,
  });

  private _isProcessing = false;
  private _needsRecompute = false;
  private _container: HTMLElement | null = null;
  private _left: HTMLElement | null = null;
  private _right: HTMLElement | null = null;
  private _lastWidth = 0;
  private _generation = 0;

  constructor() {}

  init(container: HTMLElement, left: HTMLElement, right: HTMLElement) {
    // Bump generation so stale callbacks (rAF / fonts.ready) from prior mounts no-op
    const gen = ++this._generation;
    this._isProcessing = false;
    this._needsRecompute = false;

    this._container = container;
    this._left = left;
    this._right = right;
    this._lastWidth = 0;

    logService.info("header", "AdaptiveHeader.init()", {
      containerWidth: container.clientWidth,
      rightChildren: right.children.length,
    });

    let rafId: number | null = null;
    const scheduleUpdate = () => {
      if (gen !== this._generation || rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (gen === this._generation) void this.update();
      });
    };

    // 1. ResizeObserver on the header container (single source of width changes)
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.floor(entry.contentRect.width);
      if (Math.abs(this._lastWidth - width) > 1) {
        this._lastWidth = width;
        scheduleUpdate();
      }
    });

    resizeObserver.observe(container);

    // 2. Measure once immediately and once fonts finish loading (no self-looping
    //    MutationObserver on `right` and no 5-step setTimeout storm)
    scheduleUpdate();
    if (typeof document !== "undefined" && document.fonts) {
      void document.fonts.ready.then(() => {
        if (gen === this._generation) scheduleUpdate();
      });
    }

    return () => {
      if (gen === this._generation) this._generation++;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      resizeObserver.disconnect();
    };
  }

  get collapsed() {
    return this._collapsedStates;
  }

  /**
   * Deterministic update logic — measures natural unwrapped widths and applies
   * hysteresis when expanding so the header never oscillates near a breakpoint.
   */
  public async update() {
    if (!this._container || !this._right) return;
    if (this._isProcessing) {
      this._needsRecompute = true;
      return;
    }

    const containerWidth = Math.floor(this._container.clientWidth);
    if (containerWidth === 0) return;

    this._isProcessing = true;

    try {
      // How much space we have for the right side
      const availableSpace =
        containerWidth - this.MIN_LEFT_WIDTH - this.CONTAINER_GAP;

      // 1. Map children to natural dimensions
      const children = Array.from(this._right.children) as HTMLElement[];
      const measurements: Record<string, { full: number; compact: number }> =
        {};
      let fixedWidth = 0;
      const collapsibleKeys: string[] = [];

      children.forEach((child) => {
        const testId = child.getAttribute("data-testid") || "";
        const key = this.COLLAPSE_ORDER.find((k) => testId.includes(k));

        if (key) {
          const fullEl = child.querySelector(
            ".view-full",
          ) as HTMLElement | null;
          const compactEl = child.querySelector(
            ".view-compact",
          ) as HTMLElement | null;

          const measureWidth = (el: HTMLElement | null): number => {
            if (!el) return Math.ceil(child.getBoundingClientRect().width);
            const rect = el.getBoundingClientRect().width;
            return Math.ceil(Math.max(rect, el.scrollWidth));
          };

          measurements[key] = {
            full: measureWidth(fullEl),
            compact: measureWidth(compactEl),
          };
          collapsibleKeys.push(key);
        } else {
          fixedWidth += Math.ceil(child.getBoundingClientRect().width);
        }
      });

      // 2. Simulate optimal state (all expanded first)
      const nextStates: Record<string, boolean> = {};
      this.COLLAPSE_ORDER.forEach((k) => (nextStates[k] = false));

      const calculateTotalWidth = (states: Record<string, boolean>) => {
        let total = fixedWidth;
        const visibleCount = children.length;

        collapsibleKeys.forEach((k) => {
          total += states[k] ? measurements[k].compact : measurements[k].full;
        });

        if (visibleCount > 1) {
          total += (visibleCount - 1) * this.ITEM_GAP;
        }
        return Math.ceil(total);
      };

      // Collapse progressively with hysteresis so items don't rapidly flap
      // between collapsed and expanded around the exact pixel boundary.
      for (const key of this.COLLAPSE_ORDER) {
        const wasCollapsed = this._collapsedStates[key];
        const limit = wasCollapsed
          ? availableSpace - this.EXPAND_HYSTERESIS_PX
          : availableSpace;
        if (calculateTotalWidth(nextStates) <= limit) break;
        nextStates[key] = true;
      }

      // 3. Apply state only if changed
      let hasChanged = false;
      for (const key of this.COLLAPSE_ORDER) {
        if (this._collapsedStates[key] !== nextStates[key]) {
          this._collapsedStates[key] = nextStates[key];
          hasChanged = true;
        }
      }

      if (hasChanged) {
        const currentWidth = calculateTotalWidth(nextStates);
        logService.info(
          "header",
          `Layout adjusted: ${currentWidth}px / ${availableSpace}px`,
          nextStates,
        );
        await tick(); // Let Svelte update DOM
      }
    } finally {
      if (this._container) {
        this._lastWidth = Math.floor(this._container.clientWidth);
      }
      this._isProcessing = false;
      if (this._needsRecompute) {
        this._needsRecompute = false;
        void this.update();
      }
    }
  }
}

export const adaptiveHeader = new AdaptiveHeader();
//
