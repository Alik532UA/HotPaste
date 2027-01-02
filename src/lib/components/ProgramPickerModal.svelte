<script lang="ts">
  import type { Component } from "svelte";
  import type { LucideProps } from "@lucide/svelte";
  import {
    X,
    Monitor,
    Play,
    Settings2,
    Power,
    RotateCcw,
    Moon,
    Zap,
    Lock,
    LogOut,
    Link,
    Terminal,
    Check,
    Info,
    LayoutGrid,
    List,
    Trash2,
    Download,
    Music,
    Video,
    Image,
    User,
    Network,
    PanelsTopLeft,
    Type,
    EyeOff,
    Folder,
    FolderOpen,
    SlidersHorizontal,
  } from "@lucide/svelte";
  import {
    updateTabAssignment,
    openIconPicker,
  } from "../stores/appState.svelte";
  import SearchInput from "./ui/SearchInput.svelte";
  import IconRenderer from "./ui/IconRenderer.svelte";
  import { t } from "../i18n";
  import type { ShortcutInfo } from "../types";
  import { logService } from "../services/logService.svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { iconService } from "../services/iconService.svelte";
  import { uiState } from "../stores/uiState.svelte";
  import { fade, scale, fly } from "svelte/transition";
  import { untrack } from "svelte";
  import { isTauri as isTauriRuntime } from "../utils/runtime";
  import {
    getDisplayModeLabel,
    getHotkeyLabel,
    resolveKeyDisplayMode,
  } from "../utils/keyboardLayout";

  const context = $derived(uiState.activeProgramPicker);
  let searchQuery = $state("");
  let activeTab = $state<
    "local" | "running" | "start" | "system" | "url" | "commands"
  >("running");
  let viewMode = $state<"grid" | "list">("grid");

  // Draft state for current selection
  let selectedProg = $state<ShortcutInfo | null>(null);
  let customUrl = $state("");
  let customCommand = $state("");

  let programs = $state<ShortcutInfo[]>([]);
  let isLoading = $state(false);
  let isConfirming = $state(false);
  let icons = $state<Record<string, string>>({});
  let loadRequestId = 0;

  const isTauri = isTauriRuntime();
  const keyLabel = $derived(context ? getHotkeyLabel(context.key) : "");
  const hasExistingAssignment = $derived(
    !!(context && context.tab.assignments?.[context.key]),
  );
  const isNavKey = $derived(!!context?.key.startsWith("Nav"));
  const tabDefaultMode = $derived(
    resolveKeyDisplayMode("default", context?.tab.defaultDisplayMode, {
      isNavKey,
      navDefaultMode: context?.tab.navDefaultDisplayMode,
    }),
  );
  const tabDefaultModeLabel = $derived(getDisplayModeLabel(tabDefaultMode));
  const previewMode = $derived(
    resolveKeyDisplayMode(selectedProg?.displayMode, tabDefaultMode),
  );

  async function openLocalFolder() {
    try {
      await invoke("open_local_shortcuts_folder");
    } catch (err) {
      logService.error("app", "Failed to open local folder", err);
    }
  }

  const SYSTEM_COMMANDS: ShortcutInfo[] = [
    { name: "Shutdown", path: "shutdown /s /t 0", icon: "power" },
    { name: "Restart", path: "shutdown /r /t 0", icon: "rotate-ccw" },
    {
      name: "Sleep",
      path: "rundll32.exe powrprof.dll,SetSuspendState 0,1,0",
      icon: "moon",
    },
    { name: "Hibernate", path: "shutdown /h", icon: "zap" },
    {
      name: "Lock",
      path: "rundll32.exe user32.dll,LockWorkStation",
      icon: "lock",
    },
    { name: "Log off", path: "shutdown /l", icon: "log-out" },
  ];

  const SYSTEM_FOLDERS: ShortcutInfo[] = [
    { name: "Documents", path: "Documents", icon: "folder" },
    { name: "Downloads", path: "Downloads", icon: "download" },
    { name: "Music", path: "Music", icon: "music" },
    { name: "Videos", path: "Videos", icon: "video" },
    { name: "Pictures", path: "Pictures", icon: "image" },
    { name: "Personal Folder", path: ".", icon: "user" },
    { name: "File Explorer", path: "explorer", icon: "monitor" },
    { name: "Settings", path: "ms-settings:", icon: "settings" },
    { name: "Control Panel", path: "control", icon: "layout-grid" },
    { name: "Network", path: "shell:NetworkPlacesFolder", icon: "network" },
  ];

  const COMMAND_ICONS: Record<string, Component<LucideProps>> = {
    power: Power,
    "rotate-ccw": RotateCcw,
    moon: Moon,
    zap: Zap,
    lock: Lock,
    "log-out": LogOut,
    folder: Folder,
    download: Download,
    music: Music,
    video: Video,
    image: Image,
    user: User,
    monitor: Monitor,
    settings: Settings2,
    "layout-grid": LayoutGrid,
    network: Network,
  };

  const tabs = [
    { id: "local", label: "Local", icon: Folder },
    { id: "running", label: "Running", icon: Play },
    { id: "start", label: "Start", icon: Settings2 },
    { id: "system", label: "System", icon: Monitor },
    { id: "url", label: "URL", icon: Link },
    { id: "commands", label: "Commands", icon: Terminal },
  ] as const;

  const displayModes = [
    { id: "default", label: "За замовч.", icon: SlidersHorizontal },
    { id: "both", label: "Іконка + Текст", icon: PanelsTopLeft },
    { id: "icon", label: "Тільки іконка", icon: Image },
    { id: "text", label: "Тільки текст", icon: Type },
    { id: "none", label: "Приховати", icon: EyeOff },
  ] as const;

  function clampConfirmCount(value: number | undefined): number {
    if (!Number.isFinite(value)) return 1;
    return Math.min(10, Math.max(1, Math.round(value as number)));
  }

  async function loadPrograms() {
    if (!context) return;
    const reqId = ++loadRequestId;
    if (activeTab === "url" || activeTab === "commands") {
      programs =
        activeTab === "commands"
          ? [...SYSTEM_COMMANDS, ...SYSTEM_FOLDERS]
          : [];
      isLoading = false;
      return;
    }

    if (!isTauri) {
      logService.info(
        "icons",
        `Skipping program load (Not in Tauri environment)`,
      );
      programs = [];
      isLoading = false;
      return;
    }

    isLoading = true;
    try {
      let result: ShortcutInfo[] = [];
      switch (activeTab) {
        case "local":
          result = await invoke<ShortcutInfo[]>("get_local_shortcuts");
          break;
        case "running":
          result = await invoke<ShortcutInfo[]>("get_running_processes");
          break;
        case "start":
          result = await invoke<ShortcutInfo[]>("get_system_shortcuts");
          break;
        case "system":
          result = await invoke<ShortcutInfo[]>("get_system_apps");
          break;
      }
      if (reqId !== loadRequestId) return;
      programs = result;
      loadIconsChunked(
        result.map((p) => p.path),
        reqId,
      );
    } catch (err) {
      if (reqId !== loadRequestId) return;
      logService.error("icons", "Failed to load programs", err);
    } finally {
      if (reqId === loadRequestId) isLoading = false;
    }
  }

  async function loadIconsChunked(paths: string[], reqId: number) {
    if (paths.length === 0 || !isTauri) return;
    const CHUNK_SIZE = 5;
    const allPaths = [...paths];
    for (let i = 0; i < allPaths.length; i += CHUNK_SIZE) {
      if (reqId !== loadRequestId || !context) return;
      const chunk = allPaths.slice(i, i + CHUNK_SIZE);
      try {
        const batch: [string, string][] = await invoke(
          "get_shortcut_icons_batch",
          { paths: chunk },
        );
        if (reqId !== loadRequestId || !context) return;
        const newIcons = { ...icons };
        batch.forEach(([path, b64]) => {
          if (b64) newIcons[path] = `data:image/png;base64,${b64}`;
        });
        icons = newIcons;
      } catch (err) {
        logService.error("icons", `Failed to load icons`, err);
      }
    }
  }

  async function prepareSelection(prog: ShortcutInfo) {
    const iconData = icons[prog.path] || "";
    let finalIcon = prog.icon ? `lucide:${prog.icon}` : null;

    if (iconData.startsWith("data:")) {
      finalIcon = iconData;
    }

    selectedProg = {
      ...prog,
      icon: finalIcon,
      displayMode: prog.displayMode || "default",
      customLabel: prog.customLabel || prog.name,
      confirmCount: clampConfirmCount(prog.confirmCount),
    };
  }

  async function handleConfirm() {
    if (!context || !selectedProg || isConfirming) return;
    isConfirming = true;
    try {
      let finalIcon = selectedProg.icon;

      if (finalIcon?.startsWith("data:")) {
        finalIcon = await iconService.saveBase64Icon(
          finalIcon,
          selectedProg.name,
        );
      }

      const nextDisplayMode =
        !selectedProg.displayMode || selectedProg.displayMode === "default"
          ? undefined
          : selectedProg.displayMode;

      await updateTabAssignment(context.key, {
        name: selectedProg.name,
        path: selectedProg.path,
        type: selectedProg.type || activeTab,
        icon: finalIcon,
        displayMode: nextDisplayMode,
        customLabel: selectedProg.customLabel,
        confirmCount: clampConfirmCount(selectedProg.confirmCount),
      });
      handleClose();
    } finally {
      isConfirming = false;
    }
  }

  async function selectAndConfirm(prog: ShortcutInfo) {
    await prepareSelection(prog);
    await handleConfirm();
  }

  function handleAddUrl() {
    if (context && customUrl.trim()) {
      let url = customUrl.trim();
      if (!/^https?:\/\//i.test(url) && !url.includes("://")) {
        url = "https://" + url;
      }
      prepareSelection({
        name: customUrl.trim(),
        path: url,
        type: "url",
        icon: "lucide:Link",
        confirmCount: 1,
      });
    }
  }

  function handleAddCustomCommand() {
    if (context && customCommand.trim()) {
      const cmd = customCommand.trim();
      prepareSelection({
        name: cmd,
        path: cmd,
        type: "commands",
        icon: "lucide:Terminal",
        confirmCount: 1,
      });
    }
  }

  function openDraftIconPicker() {
    if (!selectedProg) return;
    openIconPicker(selectedProg.icon || "", (v) => {
      if (selectedProg) selectedProg.icon = v;
    });
  }

  function handleClear() {
    if (context) {
      updateTabAssignment(context.key, "none");
      handleClose();
    }
  }

  function handleClose() {
    uiState.closeProgramPicker();
  }

  $effect(() => {
    if (context && activeTab) {
      untrack(() => {
        loadPrograms();
        if (selectedProg?.type && selectedProg.type !== activeTab) {
          selectedProg = null;
        }
      });
    }
  });

  $effect(() => {
    if (context) {
      untrack(() => {
        searchQuery = "";
        const assignment = context.tab.assignments?.[context.key];
        if (assignment) {
          activeTab = assignment.type || "running";
          selectedProg = {
            ...assignment,
            displayMode: assignment.displayMode || "default",
            confirmCount: clampConfirmCount(assignment.confirmCount),
          };
        } else {
          activeTab = "running";
          selectedProg = null;
        }
      });
    }
  });

  const filteredPrograms = $derived.by(() => {
    const q = searchQuery.toLowerCase();
    const seen = new Set<string>();
    return programs.filter((p) => {
      if (
        !p.name.toLowerCase().includes(q) &&
        !p.path.toLowerCase().includes(q)
      ) {
        return false;
      }
      const key = p.path.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

  function onKeydown(e: KeyboardEvent) {
    if (!context || uiState.activeIconPicker) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      handleClose();
    }
  }
</script>

{#snippet iconButton(icon: string | null | undefined, onclick: () => void)}
  <button
    class="icon-edit-btn"
    {onclick}
    title="Змінити іконку"
    type="button"
  >
    <IconRenderer {icon} size={36} />
    <div class="edit-overlay"><Settings2 size={12} /></div>
  </button>
{/snippet}

{#snippet skeleton()}
  <div class="program-container grid-mode">
    {#each Array(12) as _}
      <div class="program-item skeleton-item">
        <div class="prog-icon skeleton-bg"></div>
        <div class="prog-info">
          <div
            class="skeleton-line skeleton-bg"
            style="width: 75%; height: 14px; border-radius: 4px; margin: 0 auto;"
          ></div>
        </div>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet section(title: string, items: ShortcutInfo[])}
  {@const filtered = items.filter(
    (p) =>
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.path.toLowerCase().includes(searchQuery.toLowerCase()),
  )}
  {#if filtered.length > 0}
    <div class="section-block">
      <h4>{title}</h4>
      <div class="program-container grid-mode">
        {#each filtered as item}
          <button
            class="program-item"
            class:selected={selectedProg?.path === item.path}
            onclick={() => prepareSelection(item)}
            ondblclick={() => void selectAndConfirm(item)}
            title={item.path}
            type="button"
          >
            <div class="prog-icon command-icon">
              {#if COMMAND_ICONS[item.icon || ""]}
                {@const Icon = COMMAND_ICONS[item.icon || ""]}
                <Icon size={28} />
              {/if}
            </div>
            <div class="prog-info">
              <span class="prog-name">{item.name}</span>
            </div>
            {#if selectedProg?.path === item.path}
              <div class="selection-check" in:scale><Check size={12} /></div>
            {/if}
          </button>
        {/each}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet inspector()}
  <div class="inspector-panel">
    {#if selectedProg}
      <div class="inspector-content" in:fly={{ y: 8, duration: 180 }}>
        <!-- Верхній рядок: іконка + назва/шлях + кількість натискань -->
        <div class="inspector-top-row" data-testid="inspector-header">
          <div class="inspector-identity">
            {@render iconButton(selectedProg.icon, openDraftIconPicker)}
            <div
              class="key-preview-tile"
              title="Попередній вигляд клавіші"
              data-testid="key-live-preview"
            >
              <span class="key-preview-label">{keyLabel}</span>
              {#if (selectedProg.confirmCount ?? 1) > 1}
                <span class="key-preview-confirm">
                  ×{clampConfirmCount(selectedProg.confirmCount)}
                </span>
              {/if}
              {#if previewMode !== "none"}
                <div
                  class="key-preview-content"
                  class:mode-icon={previewMode === "icon"}
                  class:mode-text={previewMode === "text"}
                  class:mode-both={previewMode === "both"}
                >
                  {#if previewMode === "icon" || previewMode === "both"}
                    <div class="key-preview-icon">
                      <IconRenderer
                        icon={selectedProg.icon}
                        size={previewMode === "icon" ? 28 : 20}
                      />
                    </div>
                  {/if}
                  {#if previewMode === "text" || previewMode === "both"}
                    <span class="key-preview-name">
                      {selectedProg.customLabel || selectedProg.name}
                    </span>
                  {/if}
                </div>
              {/if}
            </div>
            <div class="draft-details">
              <label
                for="custom-label"
                class="field-label"
                data-testid="label-custom-name"
              >
                Назва для клавіатури
              </label>
              <input
                id="custom-label"
                class="text-input"
                type="text"
                bind:value={selectedProg.customLabel}
                placeholder="Введіть назву..."
                spellcheck="false"
                data-testid="input-custom-name"
              />
              <span
                class="draft-path"
                title={selectedProg.path}
                data-testid="draft-path"
              >
                {selectedProg.path}
              </span>
            </div>
          </div>

          <div
            class="confirm-count-group"
            data-testid="setting-group-confirm-count"
          >
            <label
              for="confirm-count"
              class="field-label"
              data-testid="label-confirm-count"
            >
              Натискань для запуску
            </label>
            <div class="number-input-row">
              <input
                id="confirm-count"
                type="number"
                min="1"
                max="10"
                bind:value={selectedProg.confirmCount}
                data-testid="input-confirm-count"
              />
              <span class="hint" data-testid="hint-confirm-count">
                1 = миттєво
              </span>
            </div>
          </div>
        </div>

        <!-- Нижній рядок: режим відображення + кнопки дій -->
        <div class="inspector-bottom-row" data-testid="inspector-settings">
          <div
            class="display-mode-group"
            data-testid="setting-group-display-mode"
          >
            <span class="field-label" data-testid="label-display-mode">
              Режим відображення
              <span class="default-mode-hint">
                · за замовч.: {tabDefaultModeLabel}
              </span>
            </span>
            <div class="mode-row" data-testid="display-mode-grid">
              {#each displayModes as mode}
                {@const ModeIcon = mode.icon}
                <button
                  class="mode-btn"
                  class:active={selectedProg?.displayMode === mode.id}
                  onclick={() => {
                    if (selectedProg) selectedProg.displayMode = mode.id;
                  }}
                  type="button"
                  title={mode.id === "default"
                    ? `За замовчуванням: ${tabDefaultModeLabel}`
                    : mode.label}
                  data-testid={`btn-display-mode-${mode.id}`}
                >
                  <ModeIcon size={15} />
                  <span>{mode.label}</span>
                </button>
              {/each}
            </div>
          </div>

          <div class="inspector-actions" data-testid="inspector-actions">
            {#if hasExistingAssignment}
              <button
                class="btn-clear-inline"
                onclick={handleClear}
                type="button"
                data-testid="btn-clear-assignment"
              >
                <Trash2 size={16} />
                <span>Очистити призначення</span>
              </button>
            {/if}
            <button
              class="btn-confirm"
              onclick={handleConfirm}
              type="button"
              data-testid="btn-assign-program"
            >
              <Check size={18} />
              <span>Призначити</span>
            </button>
          </div>
        </div>
      </div>
    {:else}
      <div class="inspector-placeholder">
        <Monitor size={18} />
        <p>Оберіть програму або команду вище, щоб налаштувати клавішу</p>
      </div>
    {/if}
  </div>
{/snippet}

<svelte:window onkeydown={onKeydown} />

{#if context}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="modal-backdrop"
    onmousedown={handleClose}
    transition:fade={{ duration: 200 }}
  >
    <div
      class="modal-content"
      class:minimal-layout={uiState.isMinimalMode}
      onmousedown={(e) => e.stopPropagation()}
      transition:scale={{ duration: 250, start: 0.96 }}
      data-testid="program-picker-modal"
      role="dialog"
      aria-modal="true"
      tabindex="-1"
    >
      <!-- HEADER -->
      <div class="modal-header">
        <div class="header-title">
          <Monitor size={18} />
          <h2>{t.modals.programPickerTitle}:</h2>
          <kbd class="header-keycap" title={context.key}>{keyLabel}</kbd>
        </div>
        <button
          class="btn-close"
          onclick={handleClose}
          type="button"
          aria-label={t.common.close}
        >
          <X size={20} />
        </button>
      </div>

      <!-- BODY: Sidebar + Programs -->
      <div class="main-layout">
        <div class="sidebar" data-testid="sidebar-tabs">
          {#each tabs as tab}
            {@const TabIcon = tab.icon}
            <button
              class="side-tab"
              class:active={activeTab === tab.id}
              onclick={() => {
                activeTab = tab.id;
                if (tab.id !== "url" && tab.id !== "commands") isLoading = true;
              }}
              type="button"
              data-testid={`btn-side-tab-${tab.id}`}
            >
              <TabIcon size={18} />
              <span>{tab.label}</span>
            </button>
          {/each}
        </div>

        <div class="content-area" data-testid="content-area">
          <div class="search-box" data-testid="search-box">
            <SearchInput
              bind:value={searchQuery}
              placeholder={t.modals.searchPrograms}
              testId="input-search-programs"
            />
            <div class="view-toggle" data-testid="view-toggle-container">
              <button
                class="view-btn"
                class:active={viewMode === "grid"}
                onclick={() => (viewMode = "grid")}
                type="button"
                aria-label="Grid view"
                data-testid="btn-view-grid"
              >
                <LayoutGrid size={18} />
              </button>
              <button
                class="view-btn"
                class:active={viewMode === "list"}
                onclick={() => (viewMode = "list")}
                type="button"
                aria-label="List view"
                data-testid="btn-view-list"
              >
                <List size={18} />
              </button>
            </div>
          </div>

          <div class="modal-body">
            {#if activeTab === "url"}
              <div class="custom-input-section">
                <h3>Add Custom URL</h3>
                <div class="input-group">
                  <input
                    type="text"
                    bind:value={customUrl}
                    placeholder="example.com"
                    onkeydown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") handleAddUrl();
                    }}
                    aria-label="URL"
                  />
                  <button
                    class="btn-add"
                    onclick={handleAddUrl}
                    disabled={!customUrl.trim()}
                    type="button"
                  >
                    Add
                  </button>
                </div>
              </div>
            {:else if activeTab === "commands"}
              <div class="commands-section">
                <div class="custom-command-box">
                  <div class="info-tag">
                    <Info size={14} /> Підтримує шляхи до папок та системні команди
                  </div>
                  <h4>Custom Command / Path</h4>
                  <div class="input-group">
                    <input
                      type="text"
                      bind:value={customCommand}
                      placeholder="C:\Users\Documents"
                      onkeydown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") handleAddCustomCommand();
                      }}
                      aria-label="Command"
                    />
                    <button
                      class="btn-add"
                      onclick={handleAddCustomCommand}
                      disabled={!customCommand.trim()}
                      type="button"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {@render section("Системні папки", SYSTEM_FOLDERS)}
                {@render section("Системні команди", SYSTEM_COMMANDS)}
              </div>
            {:else if isLoading}
              {@render skeleton()}
            {:else}
              {#if activeTab === "local" && context?.tab?.path}
                <div class="tab-action-bar">
                  <button
                    class="btn-action-outline"
                    onclick={openLocalFolder}
                    type="button"
                  >
                    <FolderOpen size={18} />
                    <span>Відкрити локальну папку</span>
                  </button>
                  <div class="path-display" title={context.tab.path}>
                    {context.tab.path}
                  </div>
                </div>
              {/if}

              {#if filteredPrograms.length === 0}
                <div class="empty" data-testid="empty-programs">
                  {t.modals.noPrograms}
                </div>
              {:else}
                <div
                  class="program-container"
                  class:grid-mode={viewMode === "grid"}
                  class:list-mode={viewMode === "list"}
                  data-testid="program-list"
                >
                  {#each filteredPrograms as prog}
                    <button
                      class="program-item"
                      class:selected={selectedProg?.path === prog.path}
                      onclick={() => prepareSelection(prog)}
                      ondblclick={() => void selectAndConfirm(prog)}
                      title={prog.path}
                      type="button"
                      data-testid={`program-item-${prog.name.toLowerCase().replace(/\s+/g, "-")}`}
                    >
                      <div class="prog-icon">
                        {#if icons[prog.path]}
                          <img
                            src={icons[prog.path]}
                            alt=""
                            loading="lazy"
                            data-testid="prog-icon-img"
                          />
                        {:else}
                          <div
                            class="icon-placeholder"
                            data-testid="prog-icon-placeholder"
                          ></div>
                        {/if}
                      </div>
                      <div class="prog-info">
                        <span class="prog-name" data-testid="prog-name">
                          {prog.name}
                        </span>
                        {#if viewMode === "list"}
                          <span class="prog-path" data-testid="prog-path">
                            {prog.path}
                          </span>
                        {/if}
                      </div>
                      {#if selectedProg?.path === prog.path}
                        <div
                          class="selection-check"
                          in:scale
                          data-testid="selection-check"
                        >
                          <Check size={12} />
                        </div>
                      {/if}
                    </button>
                  {/each}
                </div>
              {/if}
            {/if}
          </div>
        </div>
      </div>

      <!-- FULL-WIDTH BOTTOM INSPECTOR DOCK (zero scrolling) -->
      <div class="side-inspector" data-testid="side-inspector">
        {@render inspector()}
      </div>
    </div>
  </div>
{/if}

<style>
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: color-mix(in srgb, var(--color-bg-primary) 72%, transparent);
    backdrop-filter: blur(12px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 3000;
    padding: 16px;
  }

  .modal-content {
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 22px;
    width: 100%;
    max-width: 1180px;
    height: min(92dvh, 860px);
    box-shadow: var(--shadow-2xl);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
  }

  /* HEADER */
  .modal-header {
    padding: 14px 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-surface-1);
    flex-shrink: 0;
  }

  .header-title {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .header-title h2 {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 700;
    white-space: nowrap;
  }

  .header-keycap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 28px;
    height: 26px;
    padding: 0 8px;
    border-radius: 7px;
    background: var(--color-surface-2);
    border: 1px solid
      color-mix(in srgb, var(--color-accent-violet) 45%, var(--color-border));
    color: var(--color-text-primary);
    font-family: inherit;
    font-size: 0.9rem;
    font-weight: 700;
    box-shadow: inset 0 -2px 0 color-mix(in srgb, black 25%, transparent);
  }

  .btn-close {
    background: transparent;
    border: none;
    color: var(--color-text-muted);
    cursor: pointer;
    border-radius: 50%;
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: all 0.15s ease;
  }
  .btn-close:hover {
    background: var(--color-surface-3);
    color: var(--color-text-primary);
  }

  /* MIDDLE: SIDEBAR + CONTENT */
  .main-layout {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .sidebar {
    width: 185px;
    flex-shrink: 0;
    background: var(--color-surface-1);
    border-right: 1px solid var(--color-border);
    padding: 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    overflow-y: auto;
  }

  .side-tab {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border: none;
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 0.9rem;
    font-weight: 600;
    border-radius: 10px;
    cursor: pointer;
    transition: all 0.15s ease;
    text-align: left;
    white-space: nowrap;
  }
  .side-tab:hover {
    background: var(--color-surface-2);
    color: var(--color-text-primary);
  }
  .side-tab.active {
    background: var(--color-accent-violet);
    color: var(--color-on-violet);
  }

  .content-area {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .search-box {
    padding: 12px 16px;
    border-bottom: 1px solid var(--color-border);
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--color-surface-1);
    flex-shrink: 0;
  }

  .view-toggle {
    display: flex;
    gap: 4px;
    background: var(--color-surface-2);
    padding: 3px;
    border-radius: 10px;
    flex-shrink: 0;
  }

  .view-btn {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--color-text-muted);
    border-radius: 7px;
    cursor: pointer;
  }
  .view-btn.active {
    background: var(--color-bg-primary);
    color: var(--color-accent-cyan);
    box-shadow: var(--shadow-sm);
  }

  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    min-height: 0;
  }

  .program-container.grid-mode {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(138px, 100%), 1fr));
    gap: 10px;
  }

  .program-container.list-mode {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .program-item {
    position: relative;
    background: var(--color-surface-1);
    border: 1px solid var(--color-border);
    border-radius: 14px;
    cursor: pointer;
    text-align: left;
    transition: all 0.15s ease;
    overflow: hidden;
    min-width: 0;
    box-sizing: border-box;
  }
  .program-item:hover {
    transform: translateY(-2px);
    background: var(--color-surface-2);
    border-color: var(--color-text-muted);
  }
  .program-item.selected {
    border-color: var(--color-accent-cyan);
    background: color-mix(in srgb, var(--color-accent-cyan) 8%, transparent);
    box-shadow: 0 0 0 1px
      color-mix(in srgb, var(--color-accent-cyan) 35%, transparent);
  }

  .grid-mode .program-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    padding: 16px 10px 12px;
    gap: 10px;
    text-align: center;
    min-height: 112px;
  }

  .list-mode .program-item {
    display: flex;
    align-items: center;
    padding: 10px 14px;
    gap: 14px;
  }

  .prog-icon {
    width: 48px;
    height: 48px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, black 12%, transparent);
    border-radius: 12px;
    flex-shrink: 0;
    color: var(--color-text-primary);
  }
  .prog-icon img {
    width: 72%;
    height: 72%;
    object-fit: contain;
  }

  .prog-info {
    width: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .prog-name {
    font-size: 0.85rem;
    font-weight: 600;
    line-height: 1.25;
    color: var(--color-text-primary);
    display: block;
    width: 100%;
  }

  .grid-mode .prog-name {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: normal;
  }

  .list-mode .prog-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .prog-path {
    font-size: 0.74rem;
    color: var(--color-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    width: 100%;
  }

  .selection-check {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 20px;
    height: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-accent-cyan);
    color: var(--color-on-cyan);
    border-radius: 50%;
  }

  .empty {
    text-align: center;
    padding: 40px 20px;
    color: var(--color-text-muted);
    font-size: 0.9rem;
  }

  /* FULL-WIDTH BOTTOM INSPECTOR DOCK */
  .side-inspector {
    flex-shrink: 0;
    width: 100%;
    background: var(--color-surface-1);
    border-top: 1px solid var(--color-border);
    padding: 14px 20px;
    box-sizing: border-box;
  }

  .inspector-panel {
    width: 100%;
  }

  .inspector-content {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .inspector-top-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 20px;
    flex-wrap: wrap;
  }

  .inspector-identity {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    flex: 1;
    min-width: 240px;
  }

  .icon-edit-btn {
    position: relative;
    width: 56px;
    height: 56px;
    border-radius: 14px;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s ease;
    flex-shrink: 0;
    color: var(--color-text-primary);
  }
  .icon-edit-btn:hover {
    background: var(--color-surface-3);
    border-color: var(--color-accent-cyan);
    transform: translateY(-1px);
  }

  .edit-overlay {
    position: absolute;
    bottom: -4px;
    right: -4px;
    background: var(--color-accent-cyan);
    color: var(--color-on-cyan);
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
  }

  .key-preview-tile {
    position: relative;
    width: 56px;
    height: 56px;
    flex-shrink: 0;
    border-radius: 10px;
    background: var(--color-surface-3);
    border: 1px solid
      color-mix(in srgb, var(--color-accent-cyan) 40%, var(--color-border));
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: inset 0 -2px 0 color-mix(in srgb, black 25%, transparent);
  }

  .key-preview-label {
    position: absolute;
    top: 4px;
    left: 5px;
    font-size: 0.6rem;
    font-weight: 700;
    color: var(--color-text-muted);
    line-height: 1;
    z-index: 2;
  }

  .key-preview-confirm {
    position: absolute;
    top: 3px;
    right: 4px;
    font-size: 0.52rem;
    font-weight: 800;
    padding: 1px 4px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-accent-violet) 85%, black);
    color: white;
    line-height: 1.1;
    z-index: 3;
  }

  .key-preview-content {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 10px 3px 3px;
    gap: 2px;
  }

  .key-preview-icon {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .key-preview-name {
    font-size: 0.58rem;
    font-weight: 600;
    color: var(--color-text-primary);
    width: 100%;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.1;
  }

  .key-preview-content.mode-text .key-preview-name {
    font-size: 0.7rem;
    font-weight: 700;
  }

  .draft-details {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .field-label {
    font-size: 0.7rem;
    font-weight: 700;
    color: var(--color-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    display: block;
    line-height: 1.2;
  }

  .default-mode-hint {
    text-transform: none;
    letter-spacing: 0;
    font-weight: 600;
    color: var(--color-accent-cyan);
    opacity: 0.9;
  }

  .text-input {
    width: 100%;
    height: 36px;
    box-sizing: border-box;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
    border-radius: 9px;
    padding: 0 12px;
    color: var(--color-text-primary);
    font-size: 0.92rem;
    font-weight: 600;
  }
  .text-input:focus {
    outline: none;
    border-color: var(--color-accent-cyan);
  }

  .draft-path {
    font-size: 0.72rem;
    color: var(--color-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .confirm-count-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex-shrink: 0;
  }

  .number-input-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .number-input-row input {
    width: 68px;
    height: 36px;
    box-sizing: border-box;
    padding: 0 10px;
    border-radius: 9px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    font-size: 0.92rem;
    font-weight: 700;
    text-align: center;
  }
  .number-input-row input:focus {
    outline: none;
    border-color: var(--color-accent-cyan);
  }

  .hint {
    font-size: 0.78rem;
    color: var(--color-text-muted);
    white-space: nowrap;
  }

  .inspector-bottom-row {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    padding-top: 12px;
    border-top: 1px solid color-mix(in srgb, var(--color-border) 60%, transparent);
  }

  .display-mode-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }

  .mode-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .mode-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 12px;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
    border-radius: 9px;
    color: var(--color-text-secondary);
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
  }
  .mode-btn:hover {
    background: var(--color-surface-3);
    color: var(--color-text-primary);
  }
  .mode-btn.active {
    background: color-mix(in srgb, var(--color-accent-cyan) 15%, transparent);
    border-color: var(--color-accent-cyan);
    color: var(--color-accent-cyan);
  }

  .inspector-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
    margin-left: auto;
  }

  .btn-confirm {
    height: 40px;
    padding: 0 22px;
    background: var(--color-accent-cyan);
    color: var(--color-on-cyan);
    border: none;
    border-radius: 10px;
    font-size: 0.9rem;
    font-weight: 800;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: 0 4px 12px
      color-mix(in srgb, var(--color-accent-cyan) 28%, transparent);
    transition: filter 0.15s ease, transform 0.15s ease;
  }
  .btn-confirm:hover {
    filter: brightness(1.08);
    transform: translateY(-1px);
  }

  .btn-clear-inline {
    height: 40px;
    padding: 0 14px;
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    color: var(--color-danger);
    font-size: 0.82rem;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    cursor: pointer;
    white-space: nowrap;
    transition: all 0.15s ease;
  }
  .btn-clear-inline:hover {
    background: color-mix(in srgb, var(--color-danger) 10%, transparent);
    border-color: var(--color-danger);
  }

  .inspector-placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--color-text-muted);
    padding: 8px 0;
  }
  .inspector-placeholder p {
    font-size: 0.88rem;
    line-height: 1.4;
    margin: 0;
  }

  /* LOCAL / URL / COMMANDS */
  .tab-action-bar {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 10px 14px;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    margin-bottom: 14px;
  }

  .btn-action-outline {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    background: transparent;
    border: 1px solid var(--color-accent-cyan);
    color: var(--color-accent-cyan);
    border-radius: 8px;
    font-size: 0.84rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
  }
  .btn-action-outline:hover {
    background: color-mix(in srgb, var(--color-accent-cyan) 10%, transparent);
  }

  .path-display {
    font-size: 0.78rem;
    color: var(--color-text-muted);
    font-family: monospace;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
    min-width: 0;
  }

  .commands-section {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .section-block {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .section-block h4 {
    margin: 0;
    font-size: 0.78rem;
    font-weight: 700;
    color: var(--color-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .custom-command-box {
    background: var(--color-surface-2);
    padding: 16px;
    border-radius: 14px;
    border: 1px solid var(--color-border);
  }
  .custom-command-box h4 {
    margin: 0 0 10px 0;
    font-size: 0.9rem;
  }

  .info-tag {
    font-size: 0.75rem;
    color: var(--color-accent-cyan);
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
  }

  .input-group {
    display: flex;
    gap: 8px;
    width: 100%;
    max-width: 560px;
  }

  .input-group input {
    flex: 1;
    height: 40px;
    box-sizing: border-box;
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    padding: 0 12px;
    color: var(--color-text-primary);
    font-size: 0.9rem;
  }

  .btn-add {
    background: var(--color-accent-violet);
    color: var(--color-on-violet);
    border: none;
    border-radius: 10px;
    padding: 0 20px;
    font-weight: 700;
    cursor: pointer;
    height: 40px;
    white-space: nowrap;
  }
  .btn-add:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .custom-input-section {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    padding: 36px 24px;
    background: var(--color-surface-1);
    border-radius: 16px;
    border: 1px solid var(--color-border);
  }
  .custom-input-section h3 {
    margin: 0;
    font-size: 1.1rem;
  }

  .skeleton-bg {
    background: linear-gradient(
      90deg,
      var(--color-surface-2) 25%,
      var(--color-surface-3) 50%,
      var(--color-surface-2) 75%
    );
    background-size: 200% 100%;
    animation: skeleton-loading 1.5s infinite linear;
  }
  @keyframes skeleton-loading {
    0% {
      background-position: 100% 0;
    }
    100% {
      background-position: -100% 0;
    }
  }

  @media (max-width: 760px) {
    .sidebar {
      width: 140px;
    }
  }
</style>
