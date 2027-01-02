/**
 * Hotkey State — Handles global keyboard shortcuts and card/assignment actions.
 */

import { uiState } from "./uiState.svelte";
import { fsState } from "./fileSystemState.svelte";
import { configState } from "./configState.svelte";
import { logService } from "../services/logService.svelte";
import { isTabHotkey, isCardHotkey, TAB_CODES } from "../utils/keyboardLayout";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { invoke } from "@tauri-apps/api/core";
import { hideAppWindow } from "../services/appWindow";
import type { Card } from "../types";
import { isTauri as isTauriRuntime } from "../utils/runtime";

/**
 * Centralized hotkey and global event state handler.
 */
export const hotkeyState = {
  quickPasteFromClipboard,
  copyCardByHotkey,
  handleGlobalKeydown,
  updateKeyMap: (_cards: Card[]) => {
    /* No-op in new dynamic hotkey resolution mode */
  },
};

/** Create a new card from clipboard content automatically */
async function quickPasteFromClipboard() {
  let text: string;
  try {
    // Determine if running in Tauri environment
    const isTauri = isTauriRuntime();

    if (isTauri) {
      text = await readText();
    } else {
      text = await navigator.clipboard.readText();
    }
  } catch (err) {
    logService.log("error", "Failed to read clipboard", err);
    uiState.showToast("Помилка доступу до буфера обміну", "error");
    return;
  }

  if (!text || text.trim() === "") {
    uiState.showToast("Буфер обміну порожній", "error");
    return;
  }

  // Create a mock card structure for saveCard
  const tempId = `quick-new-${Date.now()}`;
  const mockCard: Card = {
    id: tempId,
    name: "New Snippet",
    fileName: "",
    filePath: tempId,
    content: text,
    extension: ".txt",
    displayName: null,
    hotkey: "",
    icon: null,
    color: null,
    borderColor: null,
    strikethrough: [],
    subfolder: null,
    size: 0,
    lastModified: 0,
    isNewMock: true,
  };

  try {
    await fsState.saveCard(mockCard, text);
  } catch {
    // Причину вже записав у журнал і показав людині сам `saveCard`.
  }
}

/** Trigger a card or assignment action by hotkey, with confirmation support */
async function copyCardByHotkey(code: string): Promise<boolean> {
  const activeTab = fsState.tabs[uiState.activeTabIndex];
  if (!activeTab) return false;

  logService.debug(
    "app",
    `copyCardByHotkey: code=${code}, tabType=${activeTab.type}`,
  );

  // Handle Keyboard Tab
  if (activeTab.type === "keyboard") {
    const assignment = activeTab.assignments?.[code];
    if (assignment) {
      const confirmCount = assignment.confirmCount || 1;
      logService.info(
        "app",
        `Assignment found for ${code}: ${assignment.name}, confirmCount=${confirmCount}`,
      );

      const executeAction = async () => {
        const displayName = assignment.customLabel || assignment.name;
        logService.info(
          "app",
          `Executing assignment action: ${displayName} (${assignment.path})`,
        );
        // Миттєвий зворотний зв'язок у ту ж мілісекунду, поки ShellExecute запускає програму
        uiState.setLaunchingKey(code);
        uiState.showToast(`Запускається: ${displayName}`, "info", null, 2500);
        try {
          if (assignment.type === "local") {
            await invoke("launch_start_program", { name: assignment.path });
          } else {
            await invoke("launch_program_by_path", { path: assignment.path });
          }
        } catch (err) {
          // Вікно лишається: сховане забрало б і причину, і спробу ще раз.
          uiState.setLaunchingKey(null);
          const reason = err instanceof Error ? err.message : String(err);
          logService.error("app", `Failed to launch: ${assignment.path}`, err);
          uiState.showToast(`«${displayName}»: ${reason}`, "error");
          return;
        }
        uiState.setLaunchingKey(null);
        // Hide window after successful launch (like Start Menu)
        void hideAppWindow();
      };

      if (confirmCount > 1) {
        logService.info(
          "app",
          `Opening confirmation modal for assignment (total presses needed: ${confirmCount})`,
        );
        uiState.openActionConfirmation({
          assignment,
          key: code,
          total: confirmCount,
          onConfirm: executeAction,
        });
        return true; // Modal is open, wait for further presses
      } else {
        void executeAction();
        return true;
      }
    }
    return false;
  }

  // Handle Snippets Tab (skip missing ghost cards so we never copy placeholder text)
  const cards = activeTab.cards.filter(
    (c) => c.hotkey === code && !c.isMissing,
  );
  if (cards.length === 0) return false;

  if (cards.length > 1) {
    logService.warn(
      "app",
      `Hotkey conflict detected for ${code}. Opening resolution modal.`,
    );
    uiState.setHotkeyConflict(code, cards);
    return true;
  }

  const card = cards[0];
  const confirmCount = card.confirmCount || 1;
  logService.info(
    "app",
    `Card found for ${code}: ${card.name}, confirmCount=${confirmCount}`,
  );

  const executeAction = () => {
    logService.info("app", `Executing card copy action: ${card.name}`);
    fsState.copyCard(card);
  };

  if (confirmCount > 1) {
    logService.info(
      "app",
      `Opening confirmation modal for card (total presses needed: ${confirmCount})`,
    );
    uiState.openActionConfirmation({
      card,
      key: code,
      total: confirmCount,
      onConfirm: executeAction,
    });
    return true; // Modal is open, wait for further presses
  } else {
    await executeAction();
    return true;
  }
}

/** Global keydown handler for the whole application */
function handleGlobalKeydown(event: KeyboardEvent): void {
  // 1. SYSTEMIC FIX: Robust input detection (HK-TEXT-ENTRY-GUARD)
  const target = event.target as HTMLElement | null;
  const isInput =
    target &&
    typeof target.closest === "function" &&
    (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
      target.isContentEditable ||
      target.closest(
        'input, textarea, select, [role="textbox"], [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
      ));

  if (isInput || event.defaultPrevented) return;

  // 2. Block hotkeys when modals or context menu are open
  if (
    uiState.editingCardPath ||
    uiState.activeContextMenu ||
    uiState.activeSettingsCard ||
    uiState.activeSettingsTab ||
    uiState.isGlobalSettingsOpen ||
    uiState.activeHotkeyPicker ||
    uiState.activeHotkeyConflict ||
    uiState.activeIconPicker ||
    uiState.activeProgramPicker ||
    uiState.activeActionConfirmation ||
    uiState.activePrompt
  )
    return;
  if (!fsState.isConnected) return;

  // Quick paste from clipboard on Ctrl+V
  if ((event.ctrlKey || event.metaKey) && event.code === "KeyV") {
    event.preventDefault();
    quickPasteFromClipboard();
    return;
  }

  if (event.ctrlKey && event.code === "KeyN") {
    event.preventDefault();
    fsState.startNewCardCreation();
    return;
  }

  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (event.code === "Escape") {
    if (!isTauriRuntime()) return;
    event.preventDefault();
    void hideAppWindow();
    return;
  }

  // Toggle Minimal/Full mode (do not swallow Space on interactive controls)
  const toggleConfig = configState.config.toggleModeHotkey;
  const onInteractiveControl =
    target &&
    typeof target.closest === "function" &&
    !!target.closest(
      'button, a[href], summary, [role="button"], [role="link"]',
    );
  const isSpace = event.code === "Space" && !onInteractiveControl;
  const isF11 = event.code === "F11";

  const shouldToggle =
    (toggleConfig === "space_f11" && (isSpace || isF11)) ||
    (toggleConfig === "space" && isSpace) ||
    (toggleConfig === "f11" && isF11);

  if (shouldToggle) {
    event.preventDefault();
    uiState.toggleMinimalMode();
    return;
  }

  const code = event.code;

  // 3. Tab Navigation (1-9 or Arrows)
  if (code === "ArrowLeft" || code === "ArrowRight") {
    const tabCount = fsState.tabs.length;
    if (tabCount > 1) {
      event.preventDefault();
      const direction = code === "ArrowLeft" ? -1 : 1;
      const nextIndex =
        (uiState.activeTabIndex + direction + tabCount) % tabCount;
      const tab = fsState.tabs[nextIndex];
      uiState.selectTab(nextIndex, fsState.tabs.length, tab?.type, true);
    }
    return;
  }

  if (isTabHotkey(code)) {
    const index = TAB_CODES.indexOf(code);
    const tab = fsState.tabs[index];
    if (tab) {
      event.preventDefault();
      uiState.selectTab(index, fsState.tabs.length, tab.type, true);
      return;
    }
  }

  if (isCardHotkey(code)) {
    event.preventDefault();
    copyCardByHotkey(code);
  }
}
