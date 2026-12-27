const browser = typeof window !== "undefined";

export abstract class CanvasEngine {
  protected canvas: HTMLCanvasElement | null = null;
  protected ctx: CanvasRenderingContext2D | null = null;
  protected width = 0;
  protected height = 0;
  protected scrollY = 0;
  protected theme: string = "dark";

  private animationId: number = 0;
  private lastWidth = 0;

  constructor(initialTheme: string) {
    this.theme = initialTheme;
  }

  public mount(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");

    if (browser) {
      // Initial setup
      this.width = this.canvas.clientWidth;
      this.height = this.canvas.clientHeight;
      if (this.width > 0 && this.height > 0) {
        this.canvas.width = this.width;
        this.canvas.height = this.height;
        this.lastWidth = this.width;
        this.init();
      }
      this.startLoop();

      window.addEventListener("resize", this.handleResizeBound);
      window.addEventListener("scroll", this.handleScrollBound);
    }
  }

  public unmount() {
    this.stopLoop();
    if (browser) {
      window.removeEventListener("resize", this.handleResizeBound);
      window.removeEventListener("scroll", this.handleScrollBound);
    }
    this.canvas = null;
    this.ctx = null;
  }

  public setTheme(theme: string) {
    this.theme = theme;
  }

  private startLoop() {
    const loop = () => {
      if (!this.canvas || !this.ctx) return;
      // If canvas mounted at 0x0 during transition, initialize as soon as laid out
      if (
        (this.canvas.width === 0 || this.canvas.height === 0) &&
        this.canvas.clientWidth > 0 &&
        this.canvas.clientHeight > 0
      ) {
        this.handleResize();
      }
      if (this.width > 0 && this.height > 0) {
        this.draw();
      }
      this.animationId = requestAnimationFrame(loop);
    };
    loop();
  }

  private stopLoop() {
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
      this.animationId = 0;
    }
  }

  private handleResizeBound = () => this.handleResize();
  private handleScrollBound = () => this.handleScroll();

  private handleResize() {
    if (!this.canvas) return;

    const newWidth = this.canvas.clientWidth;
    const newHeight = this.canvas.clientHeight;
    if (newWidth === 0 || newHeight === 0) return;

    // Ignore tiny vertical-only resizes (mobile address bar), but update on
    // width changes or substantial height changes (e.g. minimal mode toggle).
    if (
      this.canvas.width > 0 &&
      newWidth === this.lastWidth &&
      Math.abs(newHeight - this.height) < 120
    )
      return;

    this.lastWidth = newWidth;
    this.width = newWidth;
    this.height = newHeight;

    this.canvas.width = this.width;
    this.canvas.height = this.height;

    this.init();
  }

  private handleScroll() {
    if (browser) {
      this.scrollY = window.scrollY;
    }
  }

  protected abstract init(): void;
  protected abstract draw(): void;

  protected getColors() {
    if (!browser)
      return {
        primary: "rgba(123, 97, 255, ",
        secondary: "rgba(0, 210, 255, ",
      };

    const style = getComputedStyle(document.documentElement);
    const accent = style.getPropertyValue("--color-accent").trim() || "#7b61ff";
    const cyan =
      style.getPropertyValue("--color-accent-cyan").trim() || "#00d2ff";

    // Helper to convert hex to rgb for rgba usage
    const hexToRgb = (hex: string, fallback: string) => {
      hex = hex.replace("#", "").trim();
      if (hex.length === 3)
        hex = hex
          .split("")
          .map((s) => s + s)
          .join("");
      if (!/^[0-9a-fA-F]{6}$/.test(hex)) return fallback;
      const num = parseInt(hex, 16);
      if (Number.isNaN(num)) return fallback;
      return `${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}`;
    };

    const primaryRgb = accent.startsWith("rgb")
      ? accent
          .replace(/[rgba()]/g, "")
          .split(",")
          .slice(0, 3)
          .join(",")
      : hexToRgb(accent, "123, 97, 255");
    const secondaryRgb = cyan.startsWith("rgb")
      ? cyan
          .replace(/[rgba()]/g, "")
          .split(",")
          .slice(0, 3)
          .join(",")
      : hexToRgb(cyan, "0, 210, 255");

    return {
      primary: `rgba(${primaryRgb}, `,
      secondary: `rgba(${secondaryRgb}, `,
    };
  }
}
