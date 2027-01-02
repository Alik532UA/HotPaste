<script lang="ts">
  import { onMount, untrack } from "svelte";
  import {
    getState,
    handleGlobalKeydown,
    connectDirectory,
    adjustScale,
    setScale,
    refreshTabs,
    setCardView,
    setCardDensity,
    restoreDirectory,
  } from "./lib/stores/appState.svelte";
  import TabBar from "./lib/components/TabBar.svelte";
  import CardGrid from "./lib/components/CardGrid.svelte";
  import StartMenu from "./lib/components/StartMenu.svelte";
  import LauncherView from "./lib/components/LauncherView.svelte";
  import Toast from "./lib/components/Toast.svelte";
  import EmptyState from "./lib/components/EmptyState.svelte";
  import ContextMenu from "./lib/components/ContextMenu.svelte";
  import CardSettingsModal from "./lib/components/CardSettingsModal.svelte";
  import TabSettingsModal from "./lib/components/TabSettingsModal.svelte";
  import HotkeyConflictModal from "./lib/components/HotkeyConflictModal.svelte";
  import HotkeyPickerModal from "./lib/components/HotkeyPickerModal.svelte";
  import ProgramPickerModal from "./lib/components/ProgramPickerModal.svelte";
  import IconPickerModal from "./lib/components/IconPickerModal.svelte";
  import GlobalSettingsModal from "./lib/components/GlobalSettingsModal.svelte";
  import DebugListener from "./lib/components/DebugListener.svelte";
  import DynamicBackground from "./lib/components/DynamicBackground.svelte";
  import SegmentedToggle from "./lib/components/ui/SegmentedToggle.svelte";
  import BatchActionBar from "./lib/components/ui/BatchActionBar.svelte";
  import GlobalErrorFallback from "./lib/components/ui/GlobalErrorFallback.svelte";
  import { theme } from "./lib/states/ThemeState.svelte";
  import { background } from "./lib/states/BackgroundState.svelte";
  import { adaptiveHeader } from "./lib/states/AdaptiveHeader.svelte";
  import { language } from "./lib/i18n/language.svelte";
  import {
    initUrlSync,
    restoreTabFromUrl,
  } from "./lib/services/urlSync.svelte";
  import { t } from "./lib/i18n";
  import { logService } from "./lib/services/logService.svelte";
  import { uiState } from "./lib/stores/uiState.svelte";
  import { configState } from "./lib/stores/configState.svelte";
  import { fsState } from "./lib/stores/fileSystemState.svelte";
  import { checkForUpdates } from "./lib/services/versionService";
  import UpdateModal from "./lib/components/ui/UpdateModal.svelte";
  import ReloadPrompt from "./lib/components/ui/ReloadPrompt.svelte";
  import ActionConfirmationModal from "./lib/components/ui/ActionConfirmationModal.svelte";
  import PromptModal from "./lib/components/ui/PromptModal.svelte";
  import LogCopyButton from "./lib/components/ui/LogCopyButton.svelte";
  import { createKeySequence } from "./lib/services/keySequence";
  import { debugMode } from "./lib/services/debugMode.svelte";
  import { isTauri as isTauriRuntime } from './lib/utils/runtime';
  import { hotkeyLabel } from './lib/utils/globalHotkey';
  import { computeKeyboardLayoutMetrics } from './lib/utils/keyboardMetrics';

  const versionSequence = createKeySequence({
    code: 'KeyV',
    threshold: () => debugMode.pressesToToggle,
    onComplete: () => {
      debugMode.toggle();
    }
  });
  import {
    Sparkles,
    Waves,
    Shapes,
    Moon,
    Sun,
    Settings,
    Zap,
    FolderOpen,
    Citrus,
    Leaf,
    Ban,
  } from "@lucide/svelte";

  const appState = getState();

  let headerContentRef = $state<HTMLElement | null>(null);
  let headerLeftRef = $state<HTMLElement | null>(null);
  let headerRightRef = $state<HTMLElement | null>(null);

  // Sync collapsed state from controller
  const collapsed = $derived(adaptiveHeader.collapsed);

  // Determine if running in Tauri environment
  const isTauri = isTauriRuntime();

  /** Scale dragging logic */
  let isDraggingScale = $state(false);
  let startDragX = $state(0);
  let startScale = $state(1.0);

  async function handleRefreshTabs() {
    await refreshTabs();
    restoreTabFromUrl();
  }

  function handleScaleMouseDown(e: MouseEvent) {
    isDraggingScale = true;
    startDragX = e.clientX;
    startScale = appState.scale;
    document.body.style.cursor = "col-resize";
    e.preventDefault();

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingScale) return;
      const deltaX = moveEvent.clientX - startDragX;
      const scaleDelta = deltaX / 500;
      setScale(startScale + scaleDelta);
    };

    const onMouseUp = () => {
      isDraggingScale = false;
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }

  function handleScaleKeydown(e: KeyboardEvent) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setScale(1.0);
    }
  }

  function onKeydown(e: KeyboardEvent) {
    versionSequence.handle(e);
    // F12 to open devtools in production
    if (e.key === "F12" && isTauri) {
      import("@tauri-apps/api/core").then(({ invoke }) => {
        invoke("open_devtools");
      });
    }
    handleGlobalKeydown(e);
  }

  function onWheel(e: WheelEvent) {
    if (e.ctrlKey) {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.05 : 0.05;
      adjustScale(delta);
    }
  }

  // Dynamically update fonts from config (separate from window resizing)
  $effect(() => {
    const buildStack = (primary: string, fallbacks: string[]) => {
      const stack = [primary, ...fallbacks].filter((v, i, a) => a.indexOf(v) === i);
      return stack.map(f => `'${f}'`).join(', ');
    };

    const ff = buildStack(configState.config.fontFamily, ['Inter', 'system-ui', 'sans-serif']);
    const fm_md = buildStack(configState.config.fontMd, ['Arsenal', 'Inter', 'system-ui', 'sans-serif']);
    const fm_txt = buildStack(configState.config.fontTxt, ['IBM Plex Mono', 'Cascadia Mono', 'Source Code Pro', 'monospace']);
    const fm_hk = buildStack(configState.config.fontHotkey, ['Cascadia Mono', 'Source Code Pro', 'monospace']);

    document.documentElement.style.setProperty('--font-family', ff);
    document.documentElement.style.setProperty('--font-md', fm_md);
    document.documentElement.style.setProperty('--font-txt', fm_txt);
    document.documentElement.style.setProperty('--font-hotkey', fm_hk);
  });

  // Sync minimal mode & dynamic keyboard window dimensions to Tauri
  $effect(() => {
    const minimal = uiState.isMinimalMode;
    const activeTab = fsState.activeTab;
    const isKeyboard = activeTab?.type === "keyboard";
    const layout = activeTab?.keyboardLayout;
    // Read individual fields so nested toggles trigger window resizing reliably
    const normalizedLayout = isKeyboard
      ? {
          f1_f12: layout?.f1_f12,
          f13_f24: layout?.f13_f24,
          num_lock: layout?.num_lock,
          navigation_pane: layout?.navigation_pane,
        }
      : undefined;
    const scale = uiState.scale;

    if (minimal) {
      document.documentElement.classList.add("is-minimal");
    } else {
      document.documentElement.classList.remove("is-minimal");
      adaptiveHeader.update();
    }

    if (isTauri) {
      const metrics =
        minimal && isKeyboard
          ? computeKeyboardLayoutMetrics(normalizedLayout)
          : null;
      import("@tauri-apps/api/core").then(({ invoke }) => {
        invoke("set_minimal_mode_tauri", {
          minimal,
          keyboardAspect: metrics?.aspect ?? null,
          keyboardWidthInU: metrics?.widthInU ?? null,
          keyboardScale: metrics ? scale : null,
        }).catch((err) =>
          logService.error("app", "Failed to sync minimal mode to Tauri", err),
        );
      });
    }
  });

  // Effect to force header update when critical content changes
  $effect(() => {
    // These values change the header content width
    const _contentTriggers = [fsState.rootName, language.current, t.app.title];
    adaptiveHeader.update();
  });

  // Global error listeners (ERROR-HANDLING-v10 § 5)
  $effect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      logService.error('unhandled-promise', 'Unhandled promise rejection', event.reason);
    };
    const onError = (event: ErrorEvent) => {
      logService.error('window-error', `${event.message} at ${event.filename}:${event.lineno}`, event.error);
    };

    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('error', onError);
    return () => {
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('error', onError);
    };
  });

  onMount(() => {
    let unlistenVisibility: (() => void) | undefined;

    if (isTauri) {
      document.documentElement.classList.add("is-tauri");

      // Clear any pending confirmation when window is hidden
      import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
        getCurrentWindow()
          .listen<{ visible?: boolean }>(
            "tauri://window-visibility-changed",
            (event) => {
              if (event.payload?.visible === false) {
                uiState.closeActionConfirmation();
              }
            },
          )
          .then((unlisten) => {
            unlistenVisibility = unlisten;
          });
      });

      // Sync trigger key on startup
      const savedKey = hotkeyLabel(configState.config.triggerKey);
      configState.syncTriggerKey().then((result) => {
        if (result === "reset")
          uiState.showToast(`${t.settings.globalHotkeyReset} ${savedKey}`, "error");
        if (result === "failed")
          uiState.showToast(`${t.settings.globalHotkeyNotSet} ${savedKey}`, "error");
      });

      // Initial autostart sync
      if (import.meta.env.DEV) {
        // Keep HotPaste-dev out of Windows startup without overwriting saved prod preference
        void import("@tauri-apps/plugin-autostart").then(
          async ({ disable, isEnabled }) => {
            try {
              if (await isEnabled()) await disable();
            } catch {
              /* ignore in non-registered dev env */
            }
          },
        );
      } else {
        void configState.setAutostartEnabled(
          configState.config.autostartEnabled,
        );
      }
    }

    background.init();
    initUrlSync();

    /*
     * Тека з минулого сеансу — без діалогу.
     *
     * Доти дескриптор жив лише в пам'яті сторінки, тож перезавантаження
     * зустрічало людину порожнім екраном і системним вибором теки. У Tauri
     * виклик нічого не змінює: там тека застосунку постійна.
     */
    const restored = restoreDirectory();

    // Check for updates on startup
    checkForUpdates();

    // Show the Tauri window only after restoring initial tab mode and painting
    // the first frame so users never see a loading error or full→minimal flash.
    if (isTauri) {
      void restored.finally(() => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            import("@tauri-apps/api/core").then(({ invoke }) => {
              invoke("show_main_window").catch((err) =>
                logService.warn("app", "Failed to reveal main window", err),
              );
            });
          });
        });
      });
    }

    return () => {
      unlistenVisibility?.();
    };
  });

  // Adaptive header init — $effect reacts to header DOM appearing/disappearing.
  // Root cause fix: onMount ran when isConnected=false (header not in DOM yet),
  // so adaptiveHeader.init() was never called. $effect re-runs when refs change.
  // untrack() prevents tracking logService/$state dependencies inside init().
  $effect(() => {
    const container = headerContentRef;
    const left = headerLeftRef;
    const right = headerRightRef;
    if (container && left && right) {
      return untrack(() => {
        logService.info('header', 'Header refs available, initializing adaptive header');
        return adaptiveHeader.init(container, left, right);
      });
    }
  });
</script>

<svelte:window onkeydown={onKeydown} onwheel={onWheel} />

{#if !fsState.isConnected}
  <EmptyState onConnect={connectDirectory} />
{:else}
  <div class="app-shell" class:minimal={uiState.isMinimalMode}>
    <!-- App Header -->
    {#if !uiState.isMinimalMode}
      <header class="app-header">
        <div
          class="header-content"
          bind:this={headerContentRef}
        >
          <!-- Left Side: Logo & Info -->
          <div class="header-left" bind:this={headerLeftRef}>
            <h1 class="app-logo">
              <span class="logo-icon"><Zap size={20} /></span>
              {t.app.title}
            </h1>
            <div class="header-divider"></div>
            <span class="root-name" title={fsState.rootName}>
              <FolderOpen size={16} />
              {fsState.rootName}
            </span>
          </div>

          <!-- Right Side: Controls -->
          <div
            class="header-right"
            bind:this={headerRightRef}
            data-testid="header-right"
          >
            <SegmentedToggle
              id="view"
              options={[
                { id: "short", label: t.app.viewShort },
                { id: "full", label: t.app.viewFull },
              ]}
              value={uiState.cardView}
              onSelect={(id) => setCardView(id)}
              isCompact={collapsed["view"]}
            />

            <SegmentedToggle
              id="density"
              options={[
                { id: "compact", label: t.app.densityCompact },
                { id: "normal", label: t.app.densityNormal },
                { id: "expanded", label: t.app.densityExpanded },
              ]}
              value={uiState.cardDensity}
              onSelect={(id) => setCardDensity(id)}
              isCompact={collapsed["density"]}
            />

            <SegmentedToggle
              id="theme"
              options={[
                { id: "dark-gray", icon: Moon, label: "Dark" },
                { id: "light-gray", icon: Sun, label: "Light" },
                { id: "orange", icon: Citrus, label: "Orange" },
                { id: "green", icon: Leaf, label: "Green" },
              ]}
              value={theme.current}
              onSelect={(id) => theme.set(id)}
              isCompact={collapsed["theme"]}
            />

            <SegmentedToggle
              id="lang"
              options={[
                { id: "uk", label: "UA" },
                { id: "en", label: "EN" },
              ]}
              value={language.current}
              onSelect={(id) => language.set(id)}
              isCompact={collapsed["lang"]}
            />

            <SegmentedToggle
              id="bg-type"
              options={[
                { id: "none", icon: Ban, label: "None" },
                { id: "particles", icon: Sparkles, label: "Particles" },
                { id: "waves", icon: Waves, label: "Waves" },
                { id: "floating_shapes", icon: Shapes, label: "Shapes" },
              ]}
              value={background.current}
              onSelect={(id) => background.set(id)}
              isCompact={collapsed["bg-type"]}
            />

            <div class="header-divider"></div>

            <!-- Scale Control -->
            <div class="scale-control">
              <button
                class="scale-btn"
                onclick={() => adjustScale(-0.1)}
                title="Зменшити"
                data-testid="btn-scale-decrease">−</button
              >
              <span
                class="scale-value"
                class:dragging={isDraggingScale}
                onmousedown={handleScaleMouseDown}
                onkeydown={handleScaleKeydown}
                role="button"
                tabindex="0"
                title="Тягніть для зміни"
                data-testid="scale-value"
              >
                {Math.round(appState.scale * 100)}%
              </span>
              <button
                class="scale-btn"
                onclick={() => adjustScale(0.1)}
                title="Збільшити"
                data-testid="btn-scale-increase">+</button
              >
            </div>

            <div class="header-actions">
              <button
                class="icon-btn"
                onclick={handleRefreshTabs}
                title={t.app.refresh}
                data-testid="btn-refresh-tabs"
              >
                <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                  <path
                    d="M14.5 3.5A7 7 0 1 0 16 9"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                  />
                  <path
                    d="M14.5 1v3h-3"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
              <button
                class="icon-btn"
                onclick={connectDirectory}
                title={t.app.changeDir}
                data-testid="btn-change-directory"
              >
                <FolderOpen size={18} />
              </button>
              <button
                class="icon-btn"
                onclick={uiState.openGlobalSettings}
                title={t.common.settings}
                data-testid="btn-global-settings"
              >
                <Settings size={20} />
              </button>
            </div>
          </div>
        </div>
      </header>

      <!-- Tabs Bar -->
      <div class="tab-bar-wrapper">
        <TabBar />
      </div>
    {/if}

    <!-- Main View Area -->
    <main
      class="app-main"
      class:no-scroll={appState.activeTab?.type === "keyboard" ||
        appState.activeTab?.type === "launcher"}
    >
      <GlobalErrorFallback>
        {#if appState.activeTab?.type === "keyboard"}
          <StartMenu />
        {:else if appState.activeTab?.type === "launcher"}
          <LauncherView />
        {:else}
          <div class="drag-layer"></div>
          <CardGrid />
        {/if}
      </GlobalErrorFallback>
    </main>

    <Toast />
    <BatchActionBar />
  </div>
{/if}

<!-- Modals & Overlays -->
<CardSettingsModal />
<TabSettingsModal />
<HotkeyConflictModal />
<HotkeyPickerModal />
<ProgramPickerModal />
<IconPickerModal />
<ActionConfirmationModal />
<PromptModal />
<GlobalSettingsModal />
<DebugListener />
<UpdateModal />
<ReloadPrompt />

{#if uiState.activeContextMenu}
  <ContextMenu />
{/if}

<DynamicBackground />
<LogCopyButton />

<style>
  .app-shell {
    display: flex;
    flex-direction: column;
    height: 100dvh;
    width: 100vw;
    overflow: hidden;
    background-color: transparent;
    color: var(--color-text-primary);
    position: relative;
    z-index: 1;
  }

  .app-header {
    background: var(--color-surface-1);
    border-bottom: 1px solid var(--color-border);
    padding: 0 20px;
    height: 64px;
    display: flex;
    align-items: center;
    flex-shrink: 0;
    position: relative;
    z-index: 200;
  }

  .header-content {
    display: flex;
    justify-content: flex-end; /* Right priority */
    align-items: center;
    width: 100%;
    max-width: 100%;
    gap: 24px;
    /* overflow: hidden; -- removed to allow dropdowns */
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-right: auto; /* Push everything else to the right */
    min-width: 0;
    overflow: hidden; /* Needed for scrollWidth measurement */
  }

  .app-logo {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 1.25rem;
    font-weight: 800;
    background: var(--color-accent-gradient);
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    margin: 0;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .header-divider {
    width: 1px;
    height: 24px;
    background: var(--color-border);
    flex-shrink: 0;
  }

  .root-name {
    font-size: 0.85rem;
    color: var(--color-text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 500;
    flex: 1;
    min-width: 0; /* This is the key for truncation */
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-shrink: 0; /* Right side NEVER cuts off */
    /* overflow: hidden; -- removed to allow dropdowns */
  }

  .tab-bar-wrapper {
    background: var(--color-surface-1);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
    position: relative;
    z-index: 10;
  }

  .scale-control {
    display: flex;
    align-items: center;
    background: var(--color-surface-2);
    border-radius: 10px;
    border: 1px solid var(--color-border);
    padding: 2px;
    height: 36px;
  }

  .scale-btn {
    width: 28px;
    height: 100%;
    border: none;
    background: transparent;
    color: var(--color-text-muted);
    cursor: pointer;
    border-radius: 6px;
  }

  .scale-btn:hover {
    background: var(--color-surface-3);
    color: var(--color-text-primary);
  }

  .scale-value {
    min-width: 44px;
    text-align: center;
    font-size: 0.75rem;
    font-family: var(--font-mono);
    cursor: col-resize;
    user-select: none;
  }

  .header-actions {
    display: flex;
    gap: 8px;
    padding-left: 8px;
    border-left: 1px solid var(--color-border);
  }

  .icon-btn {
    width: 38px;
    height: 38px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 12px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--color-text-muted);
    cursor: pointer;
    transition: all 0.2s;
  }

  .icon-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    border-color: var(--color-border);
  }

  .tab-bar-wrapper {
    position: relative;
    z-index: 20;
  }

  .app-main {
    flex: 1;
    overflow-y: auto;
    background-color: transparent;
    position: relative;
    display: flex;
    flex-direction: column;
  }

  .app-main.no-scroll {
    overflow: hidden;
  }

  .drag-layer {
    position: absolute;
    inset: 0;
    z-index: 0;
  }
</style>
