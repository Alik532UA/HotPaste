/**
 * UI State — Manages modals, toasts, zoom, and view settings.
 */

import { logService } from "../services/logService.svelte";
import { configState } from "./configState.svelte";
import { storage } from "../services/storage";
import { TAB_CODES, isTabHotkey } from "../utils/keyboardLayout";
import type {
  Card,
  ContextMenuTarget,
  ShortcutInfo,
  Tab,
  TabType,
} from "../types";

type CardView = "short" | "full";
type CardDensity = "expanded" | "normal" | "compact";

/** Помилка не сміє виглядати як «готово». */
export type ToastKind = "success" | "error" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

// --- State ---

let toastId = $state(0);
let toastMessage = $state("");
let toastKind = $state<ToastKind>("success");
let toastVisible = $state(false);
let toastAction = $state<ToastAction | null>(null);
let toastDuration = $state(2200);
let toastPaused = $state(false);
let toastTimeout: ReturnType<typeof setTimeout> | null = null;
let toastStartTime = 0;
let toastElapsed = 0;
let toastHolds = 0;
let launchingKeyCode = $state<string | null>(null);
let launchingTimer: ReturnType<typeof setTimeout> | null = null;
let flashTimeout: ReturnType<typeof setTimeout> | null = null;

const savedScale = configState.config.scale;
let scale = $state(
  typeof savedScale === "number" && Number.isFinite(savedScale)
    ? Math.max(0.5, Math.min(2.0, savedScale))
    : 1.0,
);
let searchQuery = $state("");
let editingCardPath = $state("");
let flashingCardPath = $state("");
let selectedCardIds = $state<Set<string>>(new Set());
let isSelectionMode = $state(false);
let isMinimalMode = $state(false);
let activeSubfolderFilter = $state<string | "all" | "root">("all");

let cardView = $state<CardView>(
  storage.get("hp_card_view") === "full" ? "full" : "short",
);
const savedDensity = storage.get("hp_card_density");
let cardDensity = $state<CardDensity>(
  savedDensity === "expanded" || savedDensity === "compact"
    ? savedDensity
    : "normal",
);

let activeTabIndex = $state(0);
let hasAppliedInitialTabMode = false;

/**
 * Centralized modal state container.
 * Each property is null when the modal is closed.
 */
const modals = $state({
  contextMenu: null as {
    x: number;
    y: number;
    target: ContextMenuTarget;
  } | null,
  settingsCard: null as Card | null,
  settingsTab: null as Tab | null,
  globalSettings: false,
  hotkeyPicker: null as {
    card: Card;
    onSelect?: (code: string) => void;
  } | null,
  hotkeyConflict: null as { code: string; cards: Card[] } | null,
  programPicker: null as { key: string; tab: Tab } | null,
  iconPicker: null as {
    current: string;
    onSelect: (icon: string) => void;
    title?: string;
  } | null,
  actionConfirmation: null as {
    card?: Card;
    assignment?: ShortcutInfo;
    key?: string;
    title?: string;
    message?: string;
    total: number;
    remaining: number;
    onConfirm: () => void;
  } | null,
  prompt: null as {
    title: string;
    placeholder?: string;
    onConfirm: (val: string) => void;
  } | null,
});

// --- Getters ---

export const uiState = {
  get toastId() {
    return toastId;
  },
  get toastMessage() {
    return toastMessage;
  },
  get toastKind() {
    return toastKind;
  },
  get toastVisible() {
    return toastVisible;
  },
  get toastAction() {
    return toastAction;
  },
  get toastDuration() {
    return toastDuration;
  },
  get toastPaused() {
    return toastPaused;
  },
  get launchingKeyCode() {
    return launchingKeyCode;
  },
  get scale() {
    return scale;
  },
  get searchQuery() {
    return searchQuery;
  },
  get editingCardPath() {
    return editingCardPath;
  },
  get flashingCardPath() {
    return flashingCardPath;
  },
  get selectedCardIds() {
    return selectedCardIds;
  },
  get isSelectionMode() {
    return isSelectionMode;
  },
  get isMinimalMode() {
    return isMinimalMode;
  },
  get activeSubfolderFilter() {
    return activeSubfolderFilter;
  },
  get cardView() {
    return cardView;
  },
  get cardDensity() {
    return cardDensity;
  },
  get activeTabIndex() {
    return activeTabIndex;
  },

  // Modals getters
  get activeContextMenu() {
    return modals.contextMenu;
  },
  get activeSettingsCard() {
    return modals.settingsCard;
  },
  get activeSettingsTab() {
    return modals.settingsTab;
  },
  get isGlobalSettingsOpen() {
    return modals.globalSettings;
  },
  get activeHotkeyPicker() {
    return modals.hotkeyPicker;
  },
  get activeHotkeyConflict() {
    return modals.hotkeyConflict;
  },
  get activeProgramPicker() {
    return modals.programPicker;
  },
  get activeIconPicker() {
    return modals.iconPicker;
  },
  get activeActionConfirmation() {
    return modals.actionConfirmation;
  },
  get activePrompt() {
    return modals.prompt;
  },

  // Actions
  showToast,
  pauseToast,
  resumeToast,
  dismissToast,
  setLaunchingKey,
  showFlash,
  setScale,
  adjustScale,
  setSearchQuery,
  setCardView,
  setCardDensity,
  toggleCardView,
  toggleCardDensity,
  setSelectionMode,
  toggleSelectionMode,
  toggleMinimalMode,
  setMinimalMode,
  setActiveSubfolderFilter,
  selectTab,
  selectTabByHotkey,
  toggleCardSelection,
  clearSelection,
  selectAll,
  openContextMenu,
  closeContextMenu,
  openSettings,
  closeSettings,
  openTabSettings,
  closeTabSettings,
  openGlobalSettings,
  closeGlobalSettings,
  openHotkeyPicker,
  closeHotkeyPicker,
  closeHotkeyConflict,
  setHotkeyConflict,
  openProgramPicker,
  closeProgramPicker,
  openIconPicker,
  closeIconPicker,
  openActionConfirmation,
  confirmActionStep,
  closeActionConfirmation,
  openPrompt,
  closePrompt,
  startEditingCard,
  stopEditingCard,
};

// --- Action Implementations ---

function openPrompt(
  title: string,
  placeholder: string | undefined,
  onConfirm: (val: string) => void,
): void {
  modals.prompt = { title, placeholder, onConfirm };
}

function closePrompt(): void {
  modals.prompt = null;
}

function openActionConfirmation(params: {
  card?: Card;
  assignment?: ShortcutInfo;
  key?: string;
  title?: string;
  message?: string;
  total: number;
  onConfirm: () => void;
}): void {
  logService.info(
    "ui",
    `Opening action confirmation for key: ${params.key}, total steps: ${params.total}`,
  );
  modals.actionConfirmation = {
    ...params,
    remaining: params.total - 1, // First press already happened
  };
}

function confirmActionStep(): void {
  if (modals.actionConfirmation) {
    modals.actionConfirmation.remaining--;
    logService.info(
      "ui",
      `Confirmation step confirmed. Remaining: ${modals.actionConfirmation.remaining}`,
    );

    if (modals.actionConfirmation.remaining <= 0) {
      logService.info("ui", "Confirmation complete. Executing final action.");
      const done = modals.actionConfirmation;
      done.onConfirm();

      // Delay clearing the state slightly so that the current keydown event
      // finishes propagation while the "blocker" is still active.
      setTimeout(() => {
        // Дія могла поставити наступне питання — його не закриваємо.
        if (modals.actionConfirmation === done)
          modals.actionConfirmation = null;
      }, 100);
    }
  } else {
    logService.warn(
      "ui",
      "confirmActionStep called but no activeActionConfirmation found",
    );
  }
}

function closeActionConfirmation(): void {
  modals.actionConfirmation = null;
}

function setActiveSubfolderFilter(filter: string | "all" | "root"): void {
  activeSubfolderFilter = filter;
}

function openIconPicker(
  current: string,
  onSelect: (icon: string) => void,
  title?: string,
): void {
  modals.iconPicker = { current, onSelect, title };
}

function closeIconPicker(): void {
  modals.iconPicker = null;
}

function openProgramPicker(key: string, tab: Tab): void {
  modals.programPicker = { key, tab };
}

function closeProgramPicker(): void {
  modals.programPicker = null;
}

function armToastTimer(): void {
  if (toastTimeout) clearTimeout(toastTimeout);
  const remaining = Math.max(0, toastDuration - toastElapsed);
  toastStartTime = Date.now();
  toastTimeout = setTimeout(() => {
    toastVisible = false;
    toastAction = null;
    toastPaused = false;
    toastHolds = 0;
    toastTimeout = null;
  }, remaining);
}

function showToast(
  message: string,
  kind: ToastKind = "success",
  action: ToastAction | null = null,
  durationMs?: number,
): void {
  if (toastTimeout) clearTimeout(toastTimeout);
  toastId += 1;
  toastMessage = message;
  toastKind = kind;
  toastAction = action;
  toastDuration =
    durationMs ??
    (action ? 5000 : kind === "error" ? 4500 : kind === "info" ? 2600 : 2000);
  toastElapsed = 0;
  toastHolds = 0;
  toastPaused = false;
  toastVisible = true;
  armToastTimer();
}

/** Pause auto-dismiss on hover or focus (reference-counted, WCAG 2.2.1). */
function pauseToast(): void {
  if (!toastVisible) return;
  toastHolds += 1;
  if (toastHolds > 1 || toastTimeout === null) return;
  clearTimeout(toastTimeout);
  toastElapsed = Math.min(
    toastElapsed + (Date.now() - toastStartTime),
    toastDuration,
  );
  toastTimeout = null;
  toastPaused = true;
}

/** Resume auto-dismiss from the remaining time once all holds are released. */
function resumeToast(): void {
  if (!toastVisible) return;
  if (toastHolds > 0) toastHolds -= 1;
  if (toastHolds > 0 || toastTimeout !== null) return;
  toastPaused = false;
  armToastTimer();
}

function dismissToast(): void {
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = null;
  toastVisible = false;
  toastAction = null;
  toastPaused = false;
  toastElapsed = 0;
  toastHolds = 0;
}

function setLaunchingKey(keyCode: string | null): void {
  if (launchingTimer) {
    clearTimeout(launchingTimer);
    launchingTimer = null;
  }
  launchingKeyCode = keyCode;
  if (keyCode) {
    launchingTimer = setTimeout(() => {
      launchingKeyCode = null;
      launchingTimer = null;
    }, 1800);
  }
}

function showFlash(cardPath: string): void {
  if (flashTimeout) clearTimeout(flashTimeout);
  flashingCardPath = cardPath;
  flashTimeout = setTimeout(() => {
    flashingCardPath = "";
    flashTimeout = null;
  }, 400);
}

function setScale(newScale: number): void {
  scale = Math.max(0.5, Math.min(2.0, newScale));
}

function adjustScale(delta: number): void {
  setScale(scale + delta);
}

function setSearchQuery(query: string): void {
  searchQuery = query;
}

function setCardView(view: "short" | "full"): void {
  cardView = view;
  storage.set("hp_card_view", view);
}

function setCardDensity(density: "expanded" | "normal" | "compact"): void {
  cardDensity = density;
  storage.set("hp_card_density", density);
}

function toggleCardView(): void {
  setCardView(cardView === "short" ? "full" : "short");
}

function toggleCardDensity(): void {
  const densities: Array<"expanded" | "normal" | "compact"> = [
    "expanded",
    "normal",
    "compact",
  ];
  const currentIndex = densities.indexOf(cardDensity);
  const nextIndex = (currentIndex + 1) % densities.length;
  setCardDensity(densities[nextIndex]);
}

function toggleMinimalMode(): void {
  isMinimalMode = !isMinimalMode;
  logService.info("ui", `toggleMinimalMode: isMinimalMode=${isMinimalMode}`);
}

function setMinimalMode(value: boolean): void {
  logService.info(
    "ui",
    `setMinimalMode: value=${value}, current=${isMinimalMode}`,
  );
  isMinimalMode = value;
}

function selectTab(
  index: number,
  max: number,
  tabType?: TabType,
  isExplicitClick: boolean = false,
  applyDefaultMode: boolean = false,
): void {
  logService.info(
    "ui",
    `selectTab: index=${index}, tabType=${tabType}, currentActive=${activeTabIndex}, isExplicit=${isExplicitClick}, applyDefaultMode=${applyDefaultMode}`,
  );
  if (index >= 0 && index < max) {
    const changed = index !== activeTabIndex;
    const shouldApplyMode =
      changed || applyDefaultMode || (!hasAppliedInitialTabMode && !!tabType);

    if (changed) {
      activeTabIndex = index;
      activeSubfolderFilter = "all";
    }

    if (shouldApplyMode && tabType) {
      hasAppliedInitialTabMode = true;
      // Use defaults from config
      if (tabType === "keyboard") {
        isMinimalMode = configState.config.defaultModeKeyboard === "minimal";
      } else if (tabType === "snippets") {
        isMinimalMode = configState.config.defaultModeSnippets === "minimal";
      } else if (tabType === "launcher") {
        isMinimalMode = false;
      }
      logService.info(
        "ui",
        `selectTab (mode): isMinimalMode=${isMinimalMode} (type=${tabType})`,
      );
    }
  }
}

function selectTabByHotkey(
  code: string,
  max: number,
  tabType: TabType = "snippets",
  isExplicitClick: boolean = false,
): boolean {
  if (!isTabHotkey(code)) return false;
  const index = TAB_CODES.indexOf(code);
  if (index >= 0 && index < max) {
    selectTab(index, max, tabType, isExplicitClick);
    return true;
  }
  return false;
}

function toggleCardSelection(id: string): void {
  const next = new Set(selectedCardIds);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  selectedCardIds = next;
}

function setSelectionMode(value: boolean): void {
  isSelectionMode = value;
  if (!value) {
    selectedCardIds.clear();
  }
}

function toggleSelectionMode(): void {
  setSelectionMode(!isSelectionMode);
}

function clearSelection(): void {
  selectedCardIds.clear();
  isSelectionMode = false;
}

function selectAll(ids: string[]): void {
  selectedCardIds = new Set(ids);
}

function openContextMenu(
  x: number,
  y: number,
  target: ContextMenuTarget,
): void {
  modals.contextMenu = { x, y, target };
}

function closeContextMenu(): void {
  modals.contextMenu = null;
}

function openSettings(card: Card): void {
  modals.settingsCard = card;
}

function closeSettings(): void {
  modals.settingsCard = null;
}

function openTabSettings(tab: Tab): void {
  modals.settingsTab = tab;
}

function closeTabSettings(): void {
  modals.settingsTab = null;
}

function openGlobalSettings(): void {
  modals.globalSettings = true;
}

function closeGlobalSettings(): void {
  modals.globalSettings = false;
}

function openHotkeyPicker(card: Card, onSelect?: (code: string) => void): void {
  modals.hotkeyPicker = { card, onSelect };
}

function closeHotkeyPicker(): void {
  modals.hotkeyPicker = null;
}

function closeHotkeyConflict(): void {
  modals.hotkeyConflict = null;
}

function setHotkeyConflict(code: string, cards: Card[]): void {
  modals.hotkeyConflict = { code, cards };
}

function startEditingCard(card: Card): void {
  editingCardPath = card.filePath;
}

function stopEditingCard(): void {
  editingCardPath = "";
}
