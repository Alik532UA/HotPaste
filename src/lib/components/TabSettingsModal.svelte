<script lang="ts">
  import {
    getState,
    closeTabSettings,
    saveTabSettings,
    resetTabAssignmentsDisplayMode,
    openIconPicker,
  } from "../stores/appState.svelte";
  import { uiState } from "../stores/uiState.svelte";
  import {
    Layout,
    Type,
    Keyboard,
    Rocket,
    Search,
    PanelsTopLeft,
    Image,
    EyeOff,
    RotateCcw,
  } from "@lucide/svelte";
  import type { KeyDisplayMode, TabType } from "../types";
  import BaseModal from "./ui/BaseModal.svelte";
  import Input from "./ui/Input.svelte";
  import SegmentedToggle from "./ui/SegmentedToggle.svelte";
  import IconRenderer from "./ui/IconRenderer.svelte";
  import { t } from "../i18n";
  import { untrack } from "svelte";
  import { logService } from "../services/logService.svelte";

  const appState = getState();
  const tab = $derived(appState.activeSettingsTab);

  /** Local form state */
  let currentTabPath = $state<string | null>(null);
  let displayName = $state("");
  let path = $state("");
  let icon = $state("");
  let color = $state("");
  let type = $state<TabType>("snippets");
  let keyboardLayout = $state({
    f1_f12: true,
    f13_f24: false,
    num_lock: false,
    navigation_pane: false,
  });
  let defaultDisplayMode = $state<KeyDisplayMode>("icon");
  let navDefaultDisplayMode = $state<"inherit" | KeyDisplayMode>("inherit");

  const displayModeOptions: {
    id: KeyDisplayMode;
    label: string;
    icon: typeof PanelsTopLeft;
  }[] = [
    { id: "both", label: "Іконка + Текст", icon: PanelsTopLeft },
    { id: "icon", label: "Тільки іконка", icon: Image },
    { id: "text", label: "Тільки текст", icon: Type },
    { id: "none", label: "Приховати", icon: EyeOff },
  ];

  const overrideCount = $derived.by(() => {
    if (!tab?.assignments) return 0;
    return Object.values(tab.assignments).filter(
      (a) => a.displayMode && a.displayMode !== "default",
    ).length;
  });

  /** Color presets */
  const colorPresets = [
    { name: "Default", value: "" },
    { name: "Blue", value: "rgba(0, 113, 227, 0.15)" },
    { name: "Green", value: "rgba(0, 255, 136, 0.15)" },
    { name: "Violet", value: "rgba(123, 97, 255, 0.15)" },
    { name: "Red", value: "rgba(255, 75, 75, 0.15)" },
    { name: "Orange", value: "rgba(255, 159, 75, 0.15)" },
    { name: "Yellow", value: "rgba(255, 225, 75, 0.15)" },
    { name: "Pink", value: "rgba(255, 107, 157, 0.15)" },
  ];

  $effect(() => {
    if (!tab) {
      currentTabPath = null;
      return;
    }
    if (tab.path !== currentTabPath) {
      untrack(() => {
        currentTabPath = tab.path;
        displayName = tab.displayName || "";
        path = tab.path || "";
        icon = tab.icon || "";
        color = tab.color || "";
        type = tab.type || "snippets";
        keyboardLayout = {
          f1_f12: tab.keyboardLayout?.f1_f12 ?? true,
          f13_f24: tab.keyboardLayout?.f13_f24 ?? false,
          num_lock: tab.keyboardLayout?.num_lock ?? false,
          navigation_pane: tab.keyboardLayout?.navigation_pane ?? false,
        };
        defaultDisplayMode = tab.defaultDisplayMode ?? "icon";
        navDefaultDisplayMode = tab.navDefaultDisplayMode ?? "inherit";
      });
    }
  });

  function handleResetAllDisplayModes() {
    if (!tab) return;
    const target = tab;
    const count = overrideCount;
    uiState.openActionConfirmation({
      title: "Скинути режими клавіш?",
      message: `Усі ${count} клавіш перейдуть на режим за замовчуванням цієї вкладки.`,
      total: 1,
      onConfirm: () => {
        void resetTabAssignmentsDisplayMode(target);
      },
    });
  }

  async function handleSave() {
    if (tab) {
      try {
        await saveTabSettings(tab, {
          displayName: displayName || null,
          icon: icon || null,
          color: color || null,
          type: type,
          keyboardLayout: type === 'keyboard' ? keyboardLayout : undefined,
          defaultDisplayMode:
            type === 'keyboard' ? defaultDisplayMode : undefined,
          navDefaultDisplayMode:
            type === 'keyboard' && navDefaultDisplayMode !== 'inherit'
              ? navDefaultDisplayMode
              : undefined,
        }, path);
        closeTabSettings();
      } catch (error) {
        logService.error('TabSettings', `Failed to save tab settings: ${error}`);
      }
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Enter" && e.ctrlKey) handleSave();
  }
</script>

<BaseModal 
  isOpen={!!tab} 
  onClose={closeTabSettings}
  testId="tab-settings-modal"
>
  {#snippet header()}
    <div class="header-title-inner" data-testid="modal-header-inner">
      <Layout size={20} class="header-icon" />
      <h2 class="modal-title-text" data-testid="modal-title">{t.tabs.settings}</h2>
    </div>
  {/snippet}

  {#if tab}
    <!-- Tab Type -->
    <div class="form-group" data-testid="form-group-tab-type">
      <label for="tab-type-toggle" data-testid="label-tab-type">{t.tabs.type}</label>
      <SegmentedToggle
        id="tab-type-toggle"
        options={[
          { id: "snippets", label: t.tabs.typeSnippets, icon: Type },
          { id: "keyboard", label: t.tabs.typeKeyboard, icon: Keyboard },
          { id: "launcher", label: t.tabs.typeLauncher, icon: Rocket }
        ]}
        value={type}
        onSelect={(v) => (type = v)}
      />
    </div>

    <!-- Keyboard Layout (Only for Keyboard type) -->
    {#if type === "keyboard"}
      <div class="form-group" data-testid="form-group-keyboard-layout">
        <span class="label-text" data-testid="label-keyboard-modules">Клавіатурні модулі</span>
        <div class="checkbox-grid" data-testid="keyboard-modules-grid">
          <label class="checkbox-item" data-testid="label-module-f1-f12">
            <input type="checkbox" bind:checked={keyboardLayout.f1_f12} data-testid="checkbox-module-f1-f12" />
            <span>F1-F12</span>
          </label>
          <label class="checkbox-item" data-testid="label-module-f13-f24">
            <input type="checkbox" bind:checked={keyboardLayout.f13_f24} data-testid="checkbox-module-f13-f24" />
            <span>F13-F24</span>
          </label>
          <label class="checkbox-item" data-testid="label-module-numpad">
            <input type="checkbox" bind:checked={keyboardLayout.num_lock} data-testid="checkbox-module-numpad" />
            <span>Num Pad</span>
          </label>
          <label class="checkbox-item" data-testid="label-module-nav">
            <input type="checkbox" bind:checked={keyboardLayout.navigation_pane} data-testid="checkbox-module-nav" />
            <span>Navigation Pane</span>
          </label>
        </div>
      </div>

      <div class="form-group" data-testid="form-group-default-display-mode">
        <span class="label-text" data-testid="label-default-display-mode">
          Режим відображення за замовчуванням
        </span>
        <div class="mode-grid" data-testid="default-display-mode-grid">
          {#each displayModeOptions as opt}
            {@const ModeIcon = opt.icon}
            <button
              type="button"
              class="mode-option-btn"
              class:active={defaultDisplayMode === opt.id}
              onclick={() => (defaultDisplayMode = opt.id)}
              data-testid={`btn-default-mode-${opt.id}`}
            >
              <ModeIcon size={15} />
              <span>{opt.label}</span>
            </button>
          {/each}
        </div>
        {#if overrideCount > 0}
          <div class="override-reset-row" data-testid="override-reset-row">
            <span class="override-hint">
              Індивідуальний режим у {overrideCount} клавіш
            </span>
            <button
              type="button"
              class="btn-reset-overrides"
              onclick={handleResetAllDisplayModes}
              data-testid="btn-reset-display-modes"
            >
              <RotateCcw size={13} />
              <span>Скинути всі</span>
            </button>
          </div>
        {/if}
      </div>

      {#if keyboardLayout.navigation_pane}
        <div class="form-group" data-testid="form-group-nav-default-mode">
          <label for="nav-default-mode-select" class="label-text">
            Режим для Navigation Pane (Nav01–Nav30)
          </label>
          <select
            id="nav-default-mode-select"
            class="nav-mode-select"
            bind:value={navDefaultDisplayMode}
            data-testid="select-nav-default-mode"
          >
            <option value="inherit">Як у основної клавіатури</option>
            <option value="icon">Тільки іконка</option>
            <option value="text">Тільки текст</option>
            <option value="both">Іконка + Текст</option>
            <option value="none">Приховати</option>
          </select>
        </div>
      {/if}
    {/if}

    <!-- Display Name -->
    <Input
      label={t.tabs.displayName}
      bind:value={displayName}
      onkeydown={(e) => { e.stopPropagation(); handleKeydown(e); }}
      placeholder={tab.path === '__root__' ? 'Файли' : tab.path}
      hint="{t.tabs.displayName} ({t.common.edit})"
      testId="input-tab-display-name"
    />

    <!-- Directory Name (Physical) -->
    {#if tab.path !== '__root__'}
      <Input
        label={t.tabs.dirName}
        bind:value={path}
        onkeydown={(e) => { e.stopPropagation(); handleKeydown(e); }}
        placeholder="folder_name"
        hint="{t.tabs.dirName} (Warning: renames physical directory)"
        testId="input-tab-path"
      />
    {/if}

    <!-- Icon -->
    <div class="form-group" data-testid="form-group-tab-icon">
      <label for="icon-picker-btn" data-testid="label-tab-icon">{t.tabs.icon} (Lucide/Emoji)</label>
      <button
        id="icon-picker-btn"
        class="icon-picker-btn"
        onclick={() => openIconPicker(icon, (v) => (icon = v), t.tabs.settings)}
        data-testid="btn-tab-icon-picker"
      >
        {#if icon}
          <div class="selected-icon-preview">
            <IconRenderer {icon} size={18} />
            <span class="selected-icon-name">{icon}</span>
          </div>
        {:else}
          <div class="icon-placeholder">
            <Search size={16} />
            <span>{t.common.select}...</span>
          </div>
        {/if}
      </button>
    </div>

    <!-- Color Picker -->
    <div class="form-group" data-testid="form-group-tab-color">
      <label for="tab-color-custom" data-testid="label-tab-color">{t.tabs.color}</label>
      <div class="color-grid" data-testid="tab-color-grid">
        {#each colorPresets as preset}
          <button
            type="button"
            class="color-swatch"
            class:active={color === preset.value}
            style="background-color: {preset.value || 'color-mix(in srgb, var(--color-text-primary) 5%, transparent)'}"
            onclick={() => (color = preset.value)}
            title={preset.name}
            aria-label={preset.name}
            data-testid="tab-color-preset-{preset.name.toLowerCase()}"
          ></button>
        {/each}
        <input 
          id="tab-color-custom" 
          type="color" 
          value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : "#7b61ff"}
          oninput={(e) => (color = e.currentTarget.value)}
          class="custom-color-picker" 
          data-testid="input-tab-custom-color"
        />
      </div>
    </div>
  {/if}

  {#snippet footer()}
    <div class="footer-inner" data-testid="modal-footer-inner">
      <span class="edit-hint" data-testid="edit-hint">Ctrl+Enter — {t.common.save}</span>
      <div class="footer-btns">
        <button 
          type="button"
          class="btn-primary" 
          onclick={handleSave}
          data-testid="btn-modal-save"
        >
          {t.common.save}
        </button>
      </div>
    </div>
  {/snippet}
</BaseModal>

<style>
  .header-title-inner {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  :global(.header-icon) {
    color: var(--color-accent-violet);
  }

  .modal-title-text {
    font-size: 1.1rem;
    font-weight: 600;
    margin: 0;
    color: var(--color-text-primary);
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 20px;
  }

  .form-group:last-child {
    margin-bottom: 0;
  }

  label {
    font-size: 0.8rem;
    font-weight: 500;
    color: var(--color-text-secondary);
  }

  .icon-picker-btn {
    width: auto;
    min-width: 120px;
    background: var(--color-surface-2);
    border: 2px solid var(--color-border);
    border-radius: 8px;
    padding: 8px 14px;
    color: var(--color-text-primary);
    font-family: inherit;
    font-size: 0.9rem;
    transition: all 0.2s;
    cursor: pointer;
    display: flex;
    align-items: center;
    min-height: 40px;
  }

  .icon-picker-btn:hover {
    border-color: var(--color-accent-violet);
    background: var(--color-surface-3);
  }

  .icon-placeholder {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--color-text-muted);
  }

  .selected-icon-preview {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--color-accent-violet);
    font-weight: 500;
  }

  .selected-icon-name {
    font-size: 0.85rem;
    color: var(--color-text-primary);
  }

  .color-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(32px, 100%), 1fr));
    gap: 8px;
    align-items: center;
  }

  .checkbox-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    background: var(--color-surface-2);
    padding: 12px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
  }

  .checkbox-item {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    font-size: 0.85rem;
    color: var(--color-text-primary);
  }

  .checkbox-item input {
    cursor: pointer;
    width: 16px;
    height: 16px;
    accent-color: var(--color-accent-violet);
  }

  .mode-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .mode-option-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 9px 10px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
    color: var(--color-text-secondary);
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
  }

  .mode-option-btn:hover {
    background: var(--color-surface-3);
    color: var(--color-text-primary);
  }

  .mode-option-btn.active {
    border-color: var(--color-accent-violet);
    background: color-mix(in srgb, var(--color-accent-violet) 16%, transparent);
    color: var(--color-accent-violet);
  }

  .override-reset-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: 2px;
  }

  .override-hint {
    font-size: 0.76rem;
    color: var(--color-text-muted);
  }

  .btn-reset-overrides {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 7px;
    border: 1px solid var(--color-border);
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 0.76rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
  }

  .btn-reset-overrides:hover {
    border-color: var(--color-accent-violet);
    color: var(--color-accent-violet);
    background: color-mix(in srgb, var(--color-accent-violet) 10%, transparent);
  }

  .nav-mode-select {
    width: 100%;
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    font-size: 0.85rem;
    font-weight: 500;
    cursor: pointer;
  }

  .color-swatch {
    width: 32px;
    height: 32px;
    border-radius: 6px;
    border: 1px solid transparent;
    cursor: pointer;
    transition: transform 0.1s, border-color 0.2s;
  }

  .color-swatch:hover {
    transform: scale(1.1);
  }

  .color-swatch.active {
    border-color: var(--color-text-primary);
    box-shadow: 0 0 0 2px var(--color-accent-violet);
  }

  .custom-color-picker {
    width: 32px;
    height: 32px;
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
  }

  .footer-inner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
  }

  .edit-hint {
    font-size: 0.7rem;
    color: var(--color-text-muted);
    font-family: var(--font-mono);
  }

  .footer-btns {
    display: flex;
    gap: 12px;
  }

  .btn-primary {
    padding: 10px 18px;
    border-radius: 8px;
    font-size: 0.85rem;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.2s;
    font-family: inherit;
  }

  .btn-primary {
    background: var(--color-accent-violet);
    color: var(--color-on-violet);
    border: none;
  }

  .btn-primary:hover {
    opacity: 0.9;
    transform: translateY(-1px);
    box-shadow: 0 4px 12px color-mix(in srgb, var(--color-accent-violet) 30%, transparent);
  }
</style>
