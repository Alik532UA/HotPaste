/**
 * focusTrap — Svelte action to keep focus within an element.
 */
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusTrap(node: HTMLElement) {
  const previouslyFocused =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  function getFocusable(): HTMLElement[] {
    return Array.from(
      node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter(
      (el) =>
        !el.closest("[hidden], [aria-hidden='true']") &&
        (el.offsetParent !== null || el.getClientRects().length > 0),
    );
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key !== "Tab") return;

    const focusableElements = getFocusable();
    if (focusableElements.length === 0) {
      e.preventDefault();
      node.focus();
      return;
    }

    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];
    if (!firstElement || !lastElement) return;

    if (e.shiftKey) {
      if (
        document.activeElement === firstElement ||
        !node.contains(document.activeElement)
      ) {
        lastElement.focus();
        e.preventDefault();
      }
    } else {
      if (
        document.activeElement === lastElement ||
        !node.contains(document.activeElement)
      ) {
        firstElement.focus();
        e.preventDefault();
      }
    }
  }

  node.addEventListener("keydown", handleKeydown);

  // Auto focus first element
  const focusTimer = setTimeout(() => {
    const firstElement = getFocusable()[0];
    if (firstElement && node.isConnected) firstElement.focus();
  }, 50);

  return {
    destroy() {
      clearTimeout(focusTimer);
      node.removeEventListener("keydown", handleKeydown);
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    },
  };
}
