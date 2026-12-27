<script lang="ts">
  import { onMount } from "svelte";
  import { fade, fly } from "svelte/transition";
  import {
    ArrowLeftRight,
    Rocket,
    Search,
    X,
  } from "@lucide/svelte";
  import { startMenuState } from "../states/StartMenuState.svelte";
  import { fsState } from "../stores/fileSystemState.svelte";
  import { uiState } from "../stores/uiState.svelte";
  import {
    copyCardByHotkey,
    moveOrSwapTabAssignment,
    updateTabAssignment,
  } from "../stores/appState.svelte";
  import { hideAppWindow } from "../services/appWindow";
  import { isTauri as isTauriRuntime } from "../utils/runtime";
  import { invoke } from "@tauri-apps/api/core";
  import IconRenderer from "./ui/IconRenderer.svelte";
  import {
    computeKeyboardLayoutMetrics,
    DEFAULT_KEYBOARD_LAYOUT,
    MINIMAL_KEYBOARD_MARGIN_PX,
  } from "../utils/keyboardMetrics";
  import {
    getHotkeyLabel,
    resolveKeyDisplayMode,
  } from "../utils/keyboardLayout";

  // Keyboard layout metadata
  interface KeyInfo {
    code: string;
    label: string;
    width?: number;
    isSpacer?: boolean;
    isSmall?: boolean;
    isHidden?: boolean;
  }

  // F1-F12 Row
  const f1_f12_row: KeyInfo[] = [
    { code: "Escape", label: "Esc", width: 1.5 },
    { code: "isSpacer", label: "", isSpacer: true, width: 0.5 },
    { code: "F1", label: "F1" },
    { code: "F2", label: "F2" },
    { code: "F3", label: "F3" },
    { code: "F4", label: "F4" },
    { code: "isSpacer", label: "", isSpacer: true, width: 0.5 },
    { code: "F5", label: "F5" },
    { code: "F6", label: "F6" },
    { code: "F7", label: "F7" },
    { code: "F8", label: "F8" },
    { code: "isSpacer", label: "", isSpacer: true, width: 0.5 },
    { code: "F9", label: "F9" },
    { code: "F10", label: "F10" },
    { code: "F11", label: "F11" },
    { code: "F12", label: "F12" },
  ];

  // F13-F24 Row
  const f13_f24_row: KeyInfo[] = [
    { code: "EscapeGhost", label: "", width: 1.5, isHidden: true },
    { code: "isSpacer", label: "", isSpacer: true, width: 0.5 },
    { code: "F13", label: "F13" },
    { code: "F14", label: "F14" },
    { code: "F15", label: "F15" },
    { code: "F16", label: "F16" },
    { code: "isSpacer", label: "", isSpacer: true, width: 0.5 },
    { code: "F17", label: "F17" },
    { code: "F18", label: "F18" },
    { code: "F19", label: "F19" },
    { code: "F20", label: "F20" },
    { code: "isSpacer", label: "", isSpacer: true, width: 0.5 },
    { code: "F21", label: "F21" },
    { code: "F22", label: "F22" },
    { code: "F23", label: "F23" },
    { code: "F24", label: "F24" },
  ];

  // Main QWERTY block rows
  const mainKeyboardRows: KeyInfo[][] = [
    [
      { code: "Backquote", label: "`" },
      { code: "Digit1", label: "1" },
      { code: "Digit2", label: "2" },
      { code: "Digit3", label: "3" },
      { code: "Digit4", label: "4" },
      { code: "Digit5", label: "5" },
      { code: "Digit6", label: "6" },
      { code: "Digit7", label: "7" },
      { code: "Digit8", label: "8" },
      { code: "Digit9", label: "9" },
      { code: "Digit0", label: "0" },
      { code: "Minus", label: "-" },
      { code: "Equal", label: "=" },
      { code: "Backspace", label: "←", width: 2 },
    ],
    [
      { code: "Tab", label: "Tab", width: 1.5 },
      { code: "KeyQ", label: "Q" },
      { code: "KeyW", label: "W" },
      { code: "KeyE", label: "E" },
      { code: "KeyR", label: "R" },
      { code: "KeyT", label: "T" },
      { code: "KeyY", label: "Y" },
      { code: "KeyU", label: "U" },
      { code: "KeyI", label: "I" },
      { code: "KeyO", label: "O" },
      { code: "KeyP", label: "P" },
      { code: "BracketLeft", label: "[" },
      { code: "BracketRight", label: "]" },
      { code: "Backslash", label: "\\", width: 1.5 },
    ],
    [
      { code: "CapsLock", label: "Caps", width: 1.8 },
      { code: "KeyA", label: "A" },
      { code: "KeyS", label: "S" },
      { code: "KeyD", label: "D" },
      { code: "KeyF", label: "F" },
      { code: "KeyG", label: "G" },
      { code: "KeyH", label: "H" },
      { code: "KeyJ", label: "J" },
      { code: "KeyK", label: "K" },
      { code: "KeyL", label: "L" },
      { code: "Semicolon", label: ";" },
      { code: "Quote", label: "'" },
      { code: "Enter", label: "Enter", width: 2.2 },
    ],
    [
      { code: "ShiftLeft", label: "Shift", width: 2.4 },
      { code: "KeyZ", label: "Z" },
      { code: "KeyX", label: "X" },
      { code: "KeyC", label: "C" },
      { code: "KeyV", label: "V" },
      { code: "KeyB", label: "B" },
      { code: "KeyN", label: "N" },
      { code: "KeyM", label: "M" },
      { code: "Comma", label: "," },
      { code: "Period", label: "." },
      { code: "Slash", label: "/" },
      { code: "ShiftRight", label: "Shift", width: 2.6 },
    ],
    [
      { code: "ControlLeft", label: "Ctrl", width: 1.2 },
      { code: "MetaLeft", label: "Win", width: 1.2 },
      { code: "AltLeft", label: "Alt", width: 1.2 },
      { code: "Space", label: "Space", width: 6.6 },
      { code: "AltRight", label: "Alt", width: 1.2 },
      { code: "MetaRight", label: "Win", width: 1.2 },
      { code: "ContextMenu", label: "Menu", width: 1.2 },
      { code: "ControlRight", label: "Ctrl", width: 1.2 },
    ],
  ];

  // Numpad rows
  const numpadRows: KeyInfo[][] = [
    [
      { code: "NumLock", label: "Num" },
      { code: "NumpadDivide", label: "/" },
      { code: "NumpadMultiply", label: "*" },
      { code: "NumpadSubtract", label: "-" },
    ],
    [
      { code: "Numpad7", label: "7" },
      { code: "Numpad8", label: "8" },
      { code: "Numpad9", label: "9" },
      { code: "NumpadAdd", label: "+", width: 1 },
    ],
    [
      { code: "Numpad4", label: "4" },
      { code: "Numpad5", label: "5" },
      { code: "Numpad6", label: "6" },
      { code: "isSpacer", label: "", isSpacer: true, width: 1 },
    ],
    [
      { code: "Numpad1", label: "1" },
      { code: "Numpad2", label: "2" },
      { code: "Numpad3", label: "3" },
      { code: "NumpadEnter", label: "↵", width: 1 },
    ],
    [
      { code: "Numpad0", label: "0", width: 2 },
      { code: "NumpadDecimal", label: "." },
      { code: "isSpacer", label: "", isSpacer: true, width: 1 },
    ],
  ];

  // Navigation Pane (30 keys)
  const navigationPaneRow: KeyInfo[] = Array.from({ length: 30 }, (_, i) => ({
    code: `Nav${(i + 1).toString().padStart(2, '0')}`,
    label: "",
    isSmall: true,
    width: 0.5
  }));

  // Map of key code -> ShortcutInfo
  const assignments = $derived(startMenuState.assignments);
  let hoveredKey = $state<KeyInfo | null>(null);
  let draggedKey = $state<string | null>(null);
  let dragOverKey = $state<string | null>(null);
  let lastDragEndAt = 0;
  let searchOpen = $state(false);
  let searchQuery = $state("");
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let missingPaths = $state<Set<string>>(new Set());
  let missingCheckGeneration = 0;

  const normalizedSearch = $derived(searchQuery.trim().toLowerCase());
  const matchingKeyCodes = $derived.by(() => {
    if (!normalizedSearch) return new Set<string>();
    const matches = new Set<string>();
    for (const [code, item] of Object.entries(assignments)) {
      if (
        (item.customLabel || "").toLowerCase().includes(normalizedSearch) ||
        item.name.toLowerCase().includes(normalizedSearch) ||
        item.path.toLowerCase().includes(normalizedSearch) ||
        getHotkeyLabel(code).toLowerCase() === normalizedSearch
      ) {
        matches.add(code);
      }
    }
    return matches;
  });

  function openKeySearch() {
    searchOpen = true;
    queueMicrotask(() => searchInputEl?.focus());
  }

  function closeKeySearch() {
    searchOpen = false;
    searchQuery = "";
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (
      uiState.activeProgramPicker ||
      uiState.activeContextMenu ||
      uiState.activeSettingsTab ||
      uiState.activeActionConfirmation ||
      uiState.activeIconPicker
    ) {
      return;
    }

    const target = e.target as HTMLElement | null;
    const isInput =
      target &&
      (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
        target.isContentEditable);

    if ((e.ctrlKey || e.metaKey) && e.code === "KeyF") {
      e.preventDefault();
      e.stopPropagation();
      openKeySearch();
      return;
    }

    if (!isInput && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "/") {
      e.preventDefault();
      e.stopPropagation();
      openKeySearch();
      return;
    }

    if (searchOpen && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeKeySearch();
    }
  }

  function handleSearchKeydown(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      closeKeySearch();
    } else if (e.key === "Enter" && matchingKeyCodes.size === 1) {
      e.preventDefault();
      const [onlyCode] = matchingKeyCodes;
      closeKeySearch();
      void copyCardByHotkey(onlyCode);
    }
  }

  // Layout settings from active tab
  const layout = $derived({
    f1_f12: fsState.activeTab?.keyboardLayout?.f1_f12 ?? DEFAULT_KEYBOARD_LAYOUT.f1_f12,
    f13_f24: fsState.activeTab?.keyboardLayout?.f13_f24 ?? DEFAULT_KEYBOARD_LAYOUT.f13_f24,
    num_lock: fsState.activeTab?.keyboardLayout?.num_lock ?? DEFAULT_KEYBOARD_LAYOUT.num_lock,
    navigation_pane:
      fsState.activeTab?.keyboardLayout?.navigation_pane ??
      DEFAULT_KEYBOARD_LAYOUT.navigation_pane,
  });

  // Dynamic aspect ratio calculation to keep keys perfectly square (single source of truth)
  const layoutInfo = $derived(computeKeyboardLayoutMetrics(layout));

  const totalMainRows = $derived(layoutInfo.totalMainRows);

  function isAllowedExternalUrl(raw: string): boolean {
    const trimmed = raw.trim().toLowerCase();
    return (
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("mailto:") ||
      trimmed.startsWith("tel:")
    );
  }

  function nameFromPath(filePath: string): string {
    const base = filePath.split(/[/\\]/).pop() || filePath;
    return base.replace(/\.(exe|lnk)$/i, "") || base;
  }

  function nameFromUrl(url: string): string {
    try {
      const parsed = new URL(url);
      if (parsed.hostname) return parsed.hostname.replace(/^www\./i, "");
    } catch {
      // fall through
    }
    return url.slice(0, 24);
  }

  function assignExternalDrop(
    keyCode: string,
    payload: { name: string; path: string; type: "url" | "start" },
  ) {
    if (!isKeyAssignable(keyCode)) return;
    const existing = assignments[keyCode];
    const apply = () => {
      void updateTabAssignment(keyCode, {
        name: payload.name,
        path: payload.path,
        type: payload.type,
        icon: payload.type === "url" ? "lucide:Link" : null,
        customLabel: payload.name,
        confirmCount: 1,
      });
    };
    if (existing) {
      uiState.openActionConfirmation({
        title: `Замінити клавішу ${getHotkeyLabel(keyCode)}?`,
        message: `${existing.customLabel || existing.name} → ${payload.name}`,
        total: 1,
        onConfirm: apply,
      });
    } else {
      apply();
    }
  }

  function keyCodeAtPhysicalPoint(pos: { x: number; y: number }): string | null {
    const dpr = window.devicePixelRatio || 1;
    const el = document.elementFromPoint(pos.x / dpr, pos.y / dpr);
    const btn = el?.closest("[data-key-code]") as HTMLElement | null;
    const code = btn?.dataset.keyCode ?? null;
    return code && isKeyAssignable(code) ? code : null;
  }

  onMount(() => {
    startMenuState.refreshShortcuts();
    if (!isTauriRuntime()) return;

    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type === "over") {
            const code = keyCodeAtPhysicalPoint(event.payload.position);
            dragOverKey = code;
          } else if (event.payload.type === "leave") {
            dragOverKey = null;
          } else if (event.payload.type === "drop") {
            const code = keyCodeAtPhysicalPoint(event.payload.position);
            dragOverKey = null;
            const filePath = event.payload.paths.find((p) =>
              /\.(exe|lnk)$/i.test(p),
            );
            if (code && filePath) {
              assignExternalDrop(code, {
                name: nameFromPath(filePath),
                path: filePath,
                type: "start",
              });
            }
          }
        }),
      )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Native drag-drop unavailable in this context
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  });

  import { untrack } from "svelte";

  // Sync assignments from the active keyboard tab to the startMenuState
  $effect(() => {
    const activeTab = fsState.activeTab;
    if (activeTab?.type === 'keyboard' && activeTab.assignments) {
      const assignments = activeTab.assignments;
      untrack(() => {
        startMenuState.setAssignments(assignments);
        if (!isTauriRuntime()) return;
        const paths = [
          ...new Set(
            Object.values(assignments)
              .map((a) => a.path)
              .filter((p) => typeof p === "string" && p.length > 0),
          ),
        ];
        if (paths.length === 0) {
          missingPaths = new Set();
          return;
        }
        const gen = ++missingCheckGeneration;
        void invoke<string[]>("check_missing_paths", { paths })
          .then((list) => {
            if (gen === missingCheckGeneration) {
              missingPaths = new Set(list);
            }
          })
          .catch(() => {
            // Keep UI quiet if check command fails
          });
      });
    }
  });

  function canDropOnKey(key: KeyInfo): boolean {
    return (
      !!draggedKey &&
      draggedKey !== key.code &&
      isKeyAssignable(key.code) &&
      !key.isHidden
    );
  }

  function handleKeyDragStart(e: DragEvent, key: KeyInfo) {
    if (!assignments[key.code] || !isKeyAssignable(key.code) || key.isHidden) {
      e.preventDefault();
      return;
    }
    e.stopPropagation();
    draggedKey = key.code;
    dragOverKey = null;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/hotpaste-key", key.code);
      e.dataTransfer.setData("text/plain", key.code);
    }
  }

  function handleKeyDragOver(e: DragEvent, key: KeyInfo) {
    const isExternalDrag =
      !draggedKey &&
      isKeyAssignable(key.code) &&
      !key.isHidden &&
      Array.from(e.dataTransfer?.types ?? []).some(
        (t) => t === "text/uri-list" || t === "text/plain",
      );
    if (!canDropOnKey(key) && !isExternalDrag) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = draggedKey ? "move" : "copy";
    }
    if (dragOverKey !== key.code) {
      dragOverKey = key.code;
    }
  }

  function handleKeyDragEnter(e: DragEvent, key: KeyInfo) {
    const isExternalDrag =
      !draggedKey &&
      isKeyAssignable(key.code) &&
      !key.isHidden &&
      Array.from(e.dataTransfer?.types ?? []).some(
        (t) => t === "text/uri-list" || t === "text/plain",
      );
    if (!canDropOnKey(key) && !isExternalDrag) return;
    e.preventDefault();
    e.stopPropagation();
    dragOverKey = key.code;
  }

  function handleKeyDragLeave(e: DragEvent, key: KeyInfo) {
    const target = e.currentTarget as HTMLElement | null;
    const related = e.relatedTarget as Node | null;
    if (target && related && target.contains(related)) return;
    if (dragOverKey === key.code) {
      dragOverKey = null;
    }
  }

  function handleKeyDrop(e: DragEvent, key: KeyInfo) {
    const fromKey =
      draggedKey || e.dataTransfer?.getData("application/hotpaste-key") || "";
    const valid =
      !!fromKey &&
      fromKey !== key.code &&
      isKeyAssignable(fromKey) &&
      isKeyAssignable(key.code) &&
      !key.isHidden;

    draggedKey = null;
    dragOverKey = null;
    lastDragEndAt = Date.now();

    if (valid) {
      e.preventDefault();
      e.stopPropagation();
      void moveOrSwapTabAssignment(fromKey, key.code);
      return;
    }

    // External URL drop (from browser address bar / link)
    if (isKeyAssignable(key.code) && !key.isHidden) {
      const uriList = e.dataTransfer?.getData("text/uri-list") || "";
      const plain = e.dataTransfer?.getData("text/plain") || "";
      const candidate =
        uriList
          .split(/\r?\n/)
          .find((line) => line && !line.startsWith("#")) || plain;
      if (candidate && isAllowedExternalUrl(candidate)) {
        e.preventDefault();
        e.stopPropagation();
        const url = candidate.trim();
        assignExternalDrop(key.code, {
          name: nameFromUrl(url),
          path: url,
          type: "url",
        });
      }
    }
  }

  function handleKeyDragEnd() {
    draggedKey = null;
    dragOverKey = null;
    lastDragEndAt = Date.now();
  }

  async function handleKeyClick(key: KeyInfo) {
    if (Date.now() - lastDragEndAt < 120) return;

    if (["Escape", "Enter", "Space"].includes(key.code)) {
      await hideAppWindow();
      return;
    }

    const tabIndex = getTabIndexForKey(key.code);
    if (tabIndex !== null) {
      const targetTab = fsState.tabs[tabIndex];
      if (targetTab) {
        uiState.selectTab(tabIndex, fsState.tabs.length, targetTab.type);
      }
      return;
    }

    const assignment = assignments[key.code];
    if (assignment) {
      // Use the global hotkey handler which includes confirmation logic
      await copyCardByHotkey(key.code);
    } else {
      openPicker(key);
    }
  }

  function handleKeyContextMenu(e: MouseEvent, key: KeyInfo) {
    e.preventDefault();
    if (!isKeyAssignable(key.code)) return;
    const assignment = assignments[key.code];
    if (assignment && !e.shiftKey) {
      uiState.openContextMenu(e.clientX, e.clientY, {
        type: "keyboard-key-menu",
        keyCode: key.code,
        keyLabel: getHotkeyLabel(key.code),
        assignment,
        onRun: () => {
          void copyCardByHotkey(key.code);
        },
        onConfigure: () => openPicker(key),
        onCopyPath: () => {
          void navigator.clipboard
            ?.writeText(assignment.path)
            .then(() => uiState.showToast("Шлях скопійовано"))
            .catch(() =>
              uiState.showToast("Не вдалося скопіювати шлях", "error"),
            );
        },
        onClear: () => {
          void updateTabAssignment(key.code, "none");
        },
      });
      return;
    }
    openPicker(key);
  }

  function openPicker(key: KeyInfo) {
    if (fsState.activeTab) {
      uiState.openProgramPicker(key.code, fsState.activeTab);
    }
  }

  function isKeyAssignable(code: string): boolean {
    if (code.startsWith("Key")) return true;
    
    // Numeric row is reserved for tabs (1-0, -, =)
    if (code.startsWith("Digit") || code === "Minus" || code === "Equal") return false;

    // F1-F24
    if (code.startsWith("F")) {
      const numMatch = code.match(/^F(\d+)$/);
      if (numMatch) {
        const num = parseInt(numMatch[1], 10);
        return num >= 1 && num <= 24;
      }
    }
    
    // Numpad (excluding NumLock)
    if (code.startsWith("Numpad")) return true;
    
    if (code.startsWith("Nav")) return true;
    
    // Only punctuation and symbol keys
    const allowedSymbols = [
        "BracketLeft",
        "BracketRight",
        "Backslash",
        "Semicolon",
        "Quote",
        "Comma",
        "Period",
        "Slash",
        "Backquote"
    ];
    
    return allowedSymbols.includes(code);
  }

  function getTabIndexForKey(code: string): number | null {
    if (code.startsWith("Digit")) {
      const num = parseInt(code.replace("Digit", ""), 10);
      return num === 0 ? 9 : num - 1;
    }
    if (code === "Minus") return 10;
    if (code === "Equal") return 11;
    return null;
  }

  function isKeyClickable(code: string): boolean {
    const tabIndex = getTabIndexForKey(code);
    if (tabIndex !== null) {
      return !!fsState.tabs[tabIndex];
    }
    return isKeyAssignable(code);
  }

  function getTabForKey(code: string) {
    const index = getTabIndexForKey(code);
    if (index !== null) return fsState.tabs[index];
    return null;
  }

  function getKeyTitle(key: KeyInfo): string | undefined {
    if (key.isHidden) return undefined;
    const tab = getTabForKey(key.code);
    if (tab) {
      return `Вкладка: ${tab.name} (${getHotkeyLabel(key.code)})`;
    }
    const assignment = assignments[key.code];
    if (assignment) {
      const displayName = assignment.customLabel || assignment.name;
      const count = assignment.confirmCount ?? 1;
      const confirmPart = count > 1 ? ` · ×${count}` : "";
      const keyLabel = getHotkeyLabel(key.code);
      const brokenPart = missingPaths.has(assignment.path)
        ? "\n⚠ Файл не знайдено"
        : "";
      return `${displayName} (${keyLabel})${confirmPart}\n${assignment.path}${brokenPart}`;
    }
    if (isKeyAssignable(key.code)) {
      return `Призначити програму (${getHotkeyLabel(key.code)})`;
    }
    return undefined;
  }
</script>

{#snippet renderKey(key: KeyInfo)}
  {@const assignment = assignments[key.code]}
  {@const effectiveMode = assignment
    ? resolveKeyDisplayMode(
        assignment.displayMode,
        fsState.activeTab?.defaultDisplayMode,
        {
          isNavKey: key.code.startsWith("Nav"),
          navDefaultMode: fsState.activeTab?.navDefaultDisplayMode,
        },
      )
    : null}
  {@const clickable = isKeyClickable(key.code)}
  {@const tab = getTabForKey(key.code)}
  {@const isDraggable = !!assignment && isKeyAssignable(key.code) && !key.isHidden}
  {@const isDragging = draggedKey === key.code}
  {@const isDropTarget = !!draggedKey && draggedKey !== key.code && isKeyAssignable(key.code) && !key.isHidden && dragOverKey === key.code}
  {@const isExternalTarget = !draggedKey && isKeyAssignable(key.code) && !key.isHidden && dragOverKey === key.code}
  {@const isDropMove = (isDropTarget && !assignment) || isExternalTarget}
  {@const isDropSwap = isDropTarget && !!assignment}
  {@const hasSearch = normalizedSearch.length > 0}
  {@const isSearchMatch = hasSearch && matchingKeyCodes.has(key.code)}
  {@const isSearchDim = hasSearch && !matchingKeyCodes.has(key.code)}
  {@const isBroken = !!assignment && missingPaths.has(assignment.path)}
  {@const isLaunching = uiState.launchingKeyCode === key.code}
  <button
    class="key"
    class:is-small={key.isSmall}
    class:hovered={hoveredKey?.code === key.code}
    class:assigned={!!assignment}
    class:selected={uiState.activeProgramPicker?.key === key.code}
    class:disabled={!clickable}
    class:hidden={key.isHidden}
    class:has-tab-color={!!tab?.color}
    class:dragging-key={isDragging}
    class:drop-move={isDropMove}
    class:drop-swap={isDropSwap}
    class:search-match={isSearchMatch}
    class:search-dim={isSearchDim}
    class:broken-path={isBroken}
    class:launching={isLaunching}
    style="--key-width: {key.width || 1}; {tab?.color ? `--tab-color: ${tab.color}` : ''}"
    draggable={isDraggable}
    onmousedown={(e) => {
      if (isDraggable) e.stopPropagation();
    }}
    ondragstart={(e) => handleKeyDragStart(e, key)}
    ondragover={(e) => handleKeyDragOver(e, key)}
    ondragenter={(e) => handleKeyDragEnter(e, key)}
    ondragleave={(e) => handleKeyDragLeave(e, key)}
    ondrop={(e) => handleKeyDrop(e, key)}
    ondragend={handleKeyDragEnd}
    onmouseenter={() => (hoveredKey = key)}
    onmouseleave={() => (hoveredKey = null)}
    onclick={() => clickable && !key.isHidden && handleKeyClick(key)}
    oncontextmenu={(e) => clickable && !key.isHidden && handleKeyContextMenu(e, key)}
    type="button"
    title={getKeyTitle(key)}
    disabled={(!clickable && !assignment) || key.isHidden}
    data-key-code={key.code}
    data-testid="key-{key.code}"
  >
    <span class="key-label">{key.label}</span>
    {#if assignment && effectiveMode && effectiveMode !== 'none'}
      <div class="key-assignment-content" class:mode-icon={effectiveMode === 'icon'} class:mode-text={effectiveMode === 'text'} class:mode-both={effectiveMode === 'both'}>
        {#if effectiveMode === 'both' || effectiveMode === 'icon'}
          <div class="key-app-icon-container">
            {#if assignment.icon}
              <IconRenderer icon={assignment.icon} class="key-app-icon" size="100%" />
            {:else}
              <Rocket class="key-app-icon-fallback" />
            {/if}
          </div>
        {/if}
        
        {#if effectiveMode === 'both' || effectiveMode === 'text'}
          <span class="key-assignment-label">
            {assignment.customLabel || assignment.name}
          </span>
        {/if}
      </div>
    {/if}
    {#if assignment && (assignment.confirmCount ?? 1) > 1}
      <span
        class="key-confirm-badge"
        aria-label="Потрібно {assignment.confirmCount} натискань"
        data-testid="key-confirm-{key.code}"
      >
        ×{assignment.confirmCount}
      </span>
    {/if}
    {#if isBroken}
      <span
        class="key-broken-dot"
        aria-label="Файл не знайдено"
        data-testid="key-broken-{key.code}"
      ></span>
    {/if}
    {#if isDropSwap}
      <div class="drop-swap-badge" aria-hidden="true">
        <ArrowLeftRight class="drop-swap-icon" />
      </div>
    {/if}
  </button>
{/snippet}

<svelte:window onkeydown={handleWindowKeydown} />

<div
  class="start-menu-container"
  class:minimal={uiState.isMinimalMode}
  style="--kb-outer-margin: {MINIMAL_KEYBOARD_MARGIN_PX}px;"
  in:fade={{ duration: 300 }}
  data-testid="start-menu-container"
  data-tauri-drag-region
>
  {#if searchOpen}
    <div
      class="kb-search-overlay"
      transition:fade={{ duration: 120 }}
      data-testid="kb-search-overlay"
    >
      <Search size={14} class="kb-search-icon" />
      <input
        bind:this={searchInputEl}
        bind:value={searchQuery}
        onkeydown={handleSearchKeydown}
        placeholder="Пошук програми на клавіатурі..."
        aria-label="Пошук програми на клавіатурі"
        data-testid="kb-search-input"
      />
      {#if normalizedSearch}
        <span class="kb-search-count" data-testid="kb-search-count">
          {matchingKeyCodes.size}
        </span>
      {/if}
      <button
        type="button"
        class="kb-search-close"
        onclick={closeKeySearch}
        aria-label="Закрити пошук"
      >
        <X size={14} />
      </button>
    </div>
  {/if}
    <div
    class="keyboard-body"
    class:modal-open={!!uiState.activeProgramPicker}
    in:fly={{ y: 20, delay: 100 }}
    data-tauri-drag-region={!uiState.activeProgramPicker ? "" : undefined}
    data-testid="keyboard-body"
    style="--scale: {uiState.scale}; --kb-aspect: {layoutInfo.aspect}; --key-height: {layoutInfo.keyHeightCqi}cqi; --qwerty-width: {layoutInfo.qwertyWidth}cqi; --numpad-width: {layoutInfo.numpadWidth}cqi; --key-gap: {layoutInfo.gap}cqi; --block-gap: {layoutInfo.blockGap}cqi; --f-margin: {layoutInfo.fRowMargin}cqi;"
  >
    <div
      class="keyboard-layout-wrapper"
      data-testid="keyboard-layout-wrapper"
      data-tauri-drag-region
      style="--main-rows: {totalMainRows};"
    >
      <!-- Main Keyboard and Numpad Area -->
      <div class="main-area" data-testid="kb-main-area">
        <div class="main-keyboard-block" data-testid="kb-qwerty-block">
          <!-- F13-F24 Row -->
          {#if layout.f13_f24}
            <div class="keyboard-row f-row">
              {#each f13_f24_row as key}
                {#if key.isSpacer}
                  <div class="key-spacer" style="--spacer-width: {key.width || 1}"></div>
                {:else}
                  {@render renderKey(key)}
                {/if}
              {/each}
            </div>
          {/if}

          <!-- F1-F12 Row -->
          {#if layout.f1_f12}
            <div class="keyboard-row f-row">
              {#each f1_f12_row as key}
                {#if key.isSpacer}
                  <div class="key-spacer" style="--spacer-width: {key.width || 1}"></div>
                {:else}
                  {@render renderKey(key)}
                {/if}
              {/each}
            </div>
          {/if}

          {#each mainKeyboardRows as row}
            <div class="keyboard-row">
              {#each row as key}
                {#if key.isSpacer}
                  <div class="key-spacer" style="--spacer-width: {key.width || 1}"></div>
                {:else}
                  {@render renderKey(key)}
                {/if}
              {/each}
            </div>
          {/each}
        </div>

        {#if layout.num_lock}
          <div class="numpad-block">
            <!-- Add spacers to align NumPad with QWERTY when F-rows are present -->
            {#if layout.f13_f24}
              <div class="keyboard-row spacer-row"></div>
            {/if}
            {#if layout.f1_f12}
              <div class="keyboard-row spacer-row"></div>
            {/if}

            {#each numpadRows as row}
              <div class="keyboard-row">
                {#each row as key}
                  {#if key.isSpacer}
                    <div class="key-spacer" style="--spacer-width: {key.width || 1}"></div>
                  {:else}
                    {@render renderKey(key)}
                  {/if}
                {/each}
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Navigation Pane -->
      {#if layout.navigation_pane}
        <div class="navigation-pane-row">
          {#each navigationPaneRow as key}
            {@render renderKey(key)}
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .start-menu-container {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2%;
    pointer-events: auto;
    overflow: auto;
    container-type: size;
  }

  .start-menu-container.minimal {
    box-sizing: border-box;
    padding: var(--kb-outer-margin, 12px);
    overflow: hidden;
  }

  .keyboard-body {
    width: calc(min(95%, calc(92cqh * var(--kb-aspect))) * var(--scale, 1));
    max-width: calc(1200px * var(--scale, 1));
    height: auto;
    max-height: calc(95cqh * var(--scale, 1));
    aspect-ratio: var(--kb-aspect) / 1;
    box-sizing: border-box;
    flex-shrink: 0;
    background: var(--color-bg-primary);
    backdrop-filter: var(--backdrop-filter);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-xl);
    padding: 2.5cqi;
    box-shadow: var(--shadow-lg);
    pointer-events: auto;
    transition:
      width 0.12s ease-out,
      max-width 0.12s ease-out,
      max-height 0.12s ease-out,
      transform 0.3s cubic-bezier(0.4, 0, 0.2, 1),
      opacity 0.3s ease;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    margin: auto;
    overflow: hidden;
    container-type: inline-size;
  }

  .start-menu-container.minimal .keyboard-body {
    width: min(100%, calc(100cqh * var(--kb-aspect)));
    max-width: none;
    max-height: 100%;
    height: auto;
    margin: auto;
    transition:
      transform 0.3s cubic-bezier(0.4, 0, 0.2, 1),
      opacity 0.3s ease;
  }

  .keyboard-body.modal-open {
    transform: scale(0.98);
    opacity: 0.5;
    filter: blur(4px);
    pointer-events: none;
  }

  .keyboard-layout-wrapper {
    display: flex;
    flex-direction: column;
    gap: var(--key-gap);
    width: 100%;
    height: 100%;
  }

  .main-area {
    display: flex;
    gap: var(--block-gap);
    width: 100%;
    flex: var(--main-rows, 5);
  }

  .main-keyboard-block {
    display: flex;
    flex-direction: column;
    gap: var(--key-gap);
    width: var(--qwerty-width);
    flex: none;
    height: 100%;
  }

  .numpad-block {
    display: flex;
    flex-direction: column;
    gap: var(--key-gap);
    width: var(--numpad-width);
    flex: none;
    height: 100%;
  }

  .spacer-row {
    pointer-events: none;
    visibility: hidden;
    height: var(--key-height);
    flex: 0 0 auto;
    margin-bottom: var(--f-margin);
  }

  .keyboard-row {
    display: flex;
    gap: var(--key-gap);
    width: 100%;
    height: var(--key-height);
    flex: 0 0 auto;
  }

  .f-row {
    margin-bottom: var(--f-margin);
  }

  .navigation-pane-row {
    display: flex;
    gap: 0.4cqi;
    margin-top: 1.5cqi;
    padding-top: 1cqi;
    border-top: 1px solid var(--color-border);
    width: 100%;
    height: auto;
    flex: 0 0 auto;
  }

  .key {
    position: relative;
    flex: var(--key-width, 1);
    width: 0;
    min-width: 0;
    height: 100%;
    background: var(--color-surface-1);
    border: 1px solid var(--color-border);
    border-radius: 0.8cqi;
    color: var(--color-text-primary);
    cursor: pointer;
    transition: all 0.15s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    overflow: hidden;
    container-type: size;
  }

  .key.is-small {
    flex: var(--key-width, 0.5);
    width: 0;
    height: auto;
    aspect-ratio: 1 / 1;
    border-radius: 0.4cqi;
  }

  .key:hover {
    background: var(--color-surface-2);
    border-color: var(--color-accent-cyan);
    box-shadow: 0 0 10px
      color-mix(in srgb, var(--color-accent-cyan) 20%, transparent);
  }

  .key:active,
  .key.selected {
    transform: translateY(0.2cqi);
    box-shadow: var(--shadow-sm);
    background: var(--color-bg-secondary);
  }

  .key.assigned {
    background: var(--color-surface-3);
    border: 1px solid
      color-mix(in srgb, var(--color-accent-cyan) 30%, var(--color-border));
    cursor: grab;
  }

  .key.assigned:active {
    cursor: grabbing;
  }

  .key.dragging-key {
    opacity: 0.45;
    transform: scale(0.95);
    cursor: grabbing;
  }

  .key.drop-move {
    border: 2px dashed var(--color-accent-cyan);
    background: color-mix(
      in srgb,
      var(--color-accent-cyan) 14%,
      var(--color-surface-2)
    );
    box-shadow:
      0 0 14px color-mix(in srgb, var(--color-accent-cyan) 40%, transparent),
      inset 0 0 10px
        color-mix(in srgb, var(--color-accent-cyan) 22%, transparent);
    transform: scale(1.03);
    z-index: 5;
  }

  .key.drop-swap {
    border: 2px solid var(--color-accent-violet);
    background: color-mix(
      in srgb,
      var(--color-accent-violet) 16%,
      var(--color-surface-2)
    );
    box-shadow:
      0 0 14px color-mix(in srgb, var(--color-accent-violet) 45%, transparent),
      inset 0 0 10px
        color-mix(in srgb, var(--color-accent-violet) 25%, transparent);
    transform: scale(1.03);
    z-index: 5;
  }

  .drop-swap-badge {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--color-bg-primary) 55%, transparent);
    backdrop-filter: blur(1px);
    z-index: 6;
    pointer-events: none;
  }

  :global(.drop-swap-icon) {
    width: 48%;
    height: 48%;
    color: var(--color-accent-violet);
    filter: drop-shadow(
      0 0 6px color-mix(in srgb, var(--color-accent-violet) 60%, transparent)
    );
  }

  .key.disabled {
    opacity: 0.4;
    background: transparent;
    cursor: default;
    pointer-events: none;
  }

  .key.has-tab-color {
    box-shadow: inset 0 0 16px color-mix(in srgb, var(--tab-color) 65%, transparent);
    border-color: color-mix(in srgb, var(--tab-color) 45%, var(--color-border));
  }

  .key.has-tab-color:hover {
    background: color-mix(in srgb, var(--tab-color) 15%, var(--color-surface-1));
    box-shadow: inset 0 0 24px color-mix(in srgb, var(--tab-color) 85%, transparent);
    border-color: var(--tab-color);
  }

  .key.hidden {
    opacity: 0;
    pointer-events: none;
    visibility: hidden;
  }

  .key.search-match {
    border: 2px solid var(--color-accent-cyan);
    box-shadow: 0 0 14px
      color-mix(in srgb, var(--color-accent-cyan) 55%, transparent);
    transform: scale(1.04);
    z-index: 6;
  }

  .key.search-dim {
    opacity: 0.22;
  }

  .kb-search-overlay {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px 6px 12px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-bg-secondary) 92%, black);
    border: 1px solid var(--color-accent-cyan);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(12px);
    min-width: 250px;
    max-width: min(360px, 85%);
  }

  :global(.kb-search-icon) {
    color: var(--color-accent-cyan);
    flex-shrink: 0;
  }

  .kb-search-overlay input {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    color: var(--color-text-primary);
    font-size: 0.85rem;
    font-weight: 500;
    outline: none;
  }

  .kb-search-count {
    font-size: 0.72rem;
    font-weight: 700;
    color: var(--color-accent-cyan);
    background: color-mix(in srgb, var(--color-accent-cyan) 15%, transparent);
    padding: 2px 7px;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .kb-search-close {
    width: 22px;
    height: 22px;
    border: none;
    background: transparent;
    color: var(--color-text-muted);
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }
  .kb-search-close:hover {
    background: var(--color-surface-3);
    color: var(--color-text-primary);
  }

  .key-confirm-badge {
    position: absolute;
    top: 6%;
    right: 6%;
    z-index: 4;
    padding: 0 5%;
    min-width: 24%;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-accent-violet) 85%, black);
    color: white;
    font-size: 18cqh;
    font-weight: 800;
    line-height: 1.3;
    letter-spacing: -0.02em;
    pointer-events: none;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
  }

  .key.broken-path {
    border-color: color-mix(in srgb, #f59e0b 65%, var(--color-border));
  }

  .key.launching {
    border: 2px solid var(--color-accent-cyan);
    box-shadow: 0 0 18px
      color-mix(in srgb, var(--color-accent-cyan) 70%, transparent);
    transform: scale(0.94);
    animation: keyLaunchPulse 0.6s ease-in-out infinite alternate;
  }

  @keyframes keyLaunchPulse {
    from {
      opacity: 1;
    }
    to {
      opacity: 0.72;
    }
  }

  .key-broken-dot {
    position: absolute;
    bottom: 8%;
    right: 8%;
    width: 16cqh;
    height: 16cqh;
    min-width: 6px;
    min-height: 6px;
    border-radius: 50%;
    background: #f59e0b;
    box-shadow: 0 0 6px rgba(245, 158, 11, 0.75);
    z-index: 4;
    pointer-events: none;
  }

  .key-label {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    font-size: 45cqh;
    font-weight: 700;
    color: var(--color-text-muted);
    letter-spacing: -0.01em;
    z-index: 2;
    transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
    white-space: nowrap;
    line-height: 1;
  }

  .key.assigned .key-label {
    top: 10%;
    left: 10%;
    transform: none;
    font-size: 22cqh;
    opacity: 0.8;
  }

  .key.disabled .key-label {
    font-size: 40cqh;
    font-weight: 500;
  }

  .key-app-icon-container {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 55%;
    height: 55%;
    margin-top: 8%;
  }

  :global(.key-app-icon) {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .key-assignment-content {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 5%;
  }

  .mode-icon .key-app-icon-container {
    width: 70%;
    height: 70%;
    margin-top: 8%;
  }

  .mode-text .key-assignment-label {
    font-size: 25cqh;
    font-weight: 700;
    text-align: center;
    margin-top: 8%;
  }

  .mode-both .key-app-icon-container {
    width: 35%;
    height: 35%;
    margin-top: 4%;
  }

  .mode-both .key-assignment-label {
    font-size: 18cqh;
    max-width: 95%;
    margin-top: 2%;
  }

  .key-assignment-label {
    color: var(--color-text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
    text-align: center;
  }

  .key-spacer {
    flex: var(--spacer-width, 1);
    width: 0;
    min-width: 0;
    height: 100%;
    pointer-events: none;
  }
</style>
