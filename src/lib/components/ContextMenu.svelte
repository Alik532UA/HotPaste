<script lang="ts">
  import {
    getState,
    closeContextMenu,
    copyCard,
    duplicateCard,
    deleteCard,
    moveCardToTab,
    openSettings,
    openTabSettings,
    deleteTab,
    duplicateTab,
    startEditingCard,
    moveCardRelative,
    openTabInExplorer,
  } from "../stores/appState.svelte";
  import { LayoutGrid, Check, Folder, FolderOpen, Type, Keyboard, Rocket, Copy, Edit3, Settings, CopyPlus, ExternalLink, ChevronRight, Move, ChevronUp, ChevronLeft, ChevronDown, Trash2, Play } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { t } from "../i18n";
  import IconRenderer from "./ui/IconRenderer.svelte";

  const appState = getState();
  const contextMenu = $derived(appState.activeContextMenu);
  
  // Рівно одне з чотирьох: над чим відкрито меню
  const target = $derived(contextMenu?.target);
  const card = $derived(target && "filePath" in target ? target : null);
  const tab = $derived(target && "path" in target ? target : null);
  const addTabMenu = $derived(
    target && "type" in target && target.type === "add-tab-menu" ? target : null,
  );
  const subfolderMenu = $derived(
    target && "type" in target && target.type === "subfolder-filter-menu" ? target : null,
  );
  const keyMenu = $derived(
    target && "type" in target && target.type === "keyboard-key-menu" ? target : null,
  );

  let menuElement = $state<HTMLElement | null>(null);

  // Close on click outside (capture phase so draggable tabs/cards calling
  // stopPropagation on mousedown cannot swallow the dismissal click)
  function handleOutsideClick(e: Event) {
    if (menuElement && !menuElement.contains(e.target as Node)) {
      closeContextMenu();
    }
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && contextMenu) {
      e.preventDefault();
      e.stopPropagation();
      closeContextMenu();
    }
  }

  function handleWindowResize() {
    if (contextMenu) closeContextMenu();
  }

  // Adjust menu position if it goes off screen, clamped inside viewport bounds
  let position = $derived.by(() => {
    if (!contextMenu) return { x: 0, y: 0 };

    const margin = 8;
    const menuWidth = menuElement?.offsetWidth || 230;
    const menuHeight = menuElement?.offsetHeight || 280;

    let x = contextMenu.x;
    let y = contextMenu.y;

    if (x + menuWidth > window.innerWidth - margin) {
      x = Math.max(margin, window.innerWidth - menuWidth - margin);
    }
    if (y + menuHeight > window.innerHeight - margin) {
      y = Math.max(margin, window.innerHeight - menuHeight - margin);
    }

    return { x: Math.max(margin, x), y: Math.max(margin, y) };
  });

  // Check if submenus should open to the left instead of right
  const flipSubmenuLeft = $derived(
    position.x + (menuElement?.offsetWidth || 230) + 200 > window.innerWidth,
  );

  // Available snippet tabs to move a card to (excluding active tab and keyboard tabs)
  const moveTargets = $derived(
    appState.tabs.filter(
      (t_item) =>
        t_item.path !== appState.activeTab?.path && t_item.type === "snippets",
    ),
  );

  onMount(() => {
    document.addEventListener("mousedown", handleOutsideClick, true);
    document.addEventListener("touchstart", handleOutsideClick, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", handleWindowResize);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick, true);
      document.removeEventListener("touchstart", handleOutsideClick, true);
      window.removeEventListener("resize", handleWindowResize);
    };
  });

  function handleAction(action: () => void) {
    action();
    closeContextMenu();
  }

  function handleMove(tabPath: string) {
    if (card) {
      moveCardToTab(card, tabPath);
    }
    closeContextMenu();
  }
</script>

<svelte:window onkeydowncapture={handleWindowKeydown} />

{#if contextMenu}
  <div
    class="context-menu"
    bind:this={menuElement}
    style="left: {position.x}px; top: {position.y}px;"
    oncontextmenu={(e) => e.preventDefault()}
    role="menu"
    tabindex="-1"
    data-testid="context-menu"
  >
    <div class="menu-header">
      <span class="card-name" data-testid="menu-title">
        {#if card}{card?.name}{:else if tab}{tab?.name}{:else if addTabMenu}{t.tabs.add}{:else if subfolderMenu}Фільтр{:else if keyMenu}{keyMenu.assignment.customLabel || keyMenu.assignment.name} ({keyMenu.keyLabel}){:else}Menu{/if}
      </span>
    </div>

    {#if subfolderMenu}
      <button 
        class="menu-item" 
        class:active={subfolderMenu.activeFilter === 'all'}
        onclick={() => handleAction(() => subfolderMenu.onSelect('all'))} 
        role="menuitem"
        data-testid="menu-item-filter-all"
      >
        <LayoutGrid size={14} />
        <span>All - всі</span>
        {#if subfolderMenu.activeFilter === 'all'}<Check size={14} class="shortcut" />{/if}
      </button>
      
      <button 
        class="menu-item" 
        class:active={subfolderMenu.activeFilter === 'root'}
        onclick={() => handleAction(() => subfolderMenu.onSelect('root'))} 
        role="menuitem"
        data-testid="menu-item-filter-root"
      >
        <Folder size={14} />
        <span>only root - тільки корнева</span>
        {#if subfolderMenu.activeFilter === 'root'}<Check size={14} class="shortcut" />{/if}
      </button>
      
      <div class="divider" role="separator"></div>
      
      {#each subfolderMenu.subfolders as folder}
        <button 
          class="menu-item" 
          class:active={subfolderMenu.activeFilter === folder}
          onclick={() => handleAction(() => subfolderMenu.onSelect(folder))} 
          role="menuitem"
          data-testid={`menu-item-filter-folder-${folder}`}
        >
          <FolderOpen size={14} />
          <span>{folder}</span>
          {#if subfolderMenu.activeFilter === folder}<Check size={14} class="shortcut" />{/if}
        </button>
      {/each}

    {:else if keyMenu}
      <button class="menu-item" onclick={() => handleAction(keyMenu.onRun)} role="menuitem" data-testid="menu-item-key-run">
        <Play size={14} />
        <span>Запустити</span>
        <span class="shortcut">{keyMenu.keyLabel}</span>
      </button>
      <button class="menu-item" onclick={() => handleAction(keyMenu.onConfigure)} role="menuitem" data-testid="menu-item-key-configure">
        <Settings size={14} />
        <span>Налаштувати</span>
      </button>
      <button class="menu-item" onclick={() => handleAction(keyMenu.onCopyPath)} role="menuitem" data-testid="menu-item-key-copy-path">
        <Copy size={14} />
        <span>Скопіювати шлях</span>
      </button>
      <div class="divider" role="separator"></div>
      <button class="menu-item danger" onclick={() => handleAction(keyMenu.onClear)} role="menuitem" data-testid="menu-item-key-clear">
        <Trash2 size={14} />
        <span>Очистити призначення</span>
      </button>

    {:else if addTabMenu}
      <button class="menu-item" onclick={() => handleAction(addTabMenu.onAddSnippets)} role="menuitem" data-testid="menu-item-add-snippets">
        <Type size={14} />
        <span>{t.tabs.typeSnippets || "Нотатки"}</span>
      </button>
      <button class="menu-item" onclick={() => handleAction(addTabMenu.onAddKeyboard)} role="menuitem" data-testid="menu-item-add-keyboard">
        <Keyboard size={14} />
        <span>{t.tabs.typeKeyboard || "Клавіатура"}</span>
      </button>
      {#if addTabMenu.onAddLauncher}
        <button class="menu-item" onclick={() => handleAction(addTabMenu.onAddLauncher!)} role="menuitem" data-testid="menu-item-add-launcher">
          <Rocket size={14} />
          <span>{t.tabs.typeLauncher || "Запуск сайтів"}</span>
        </button>
      {/if}

    {:else if card}
      <!-- Card Menu Items -->
      <button class="menu-item" onclick={() => handleAction(() => copyCard(card))} role="menuitem" data-testid="menu-item-copy">
        <Copy size={14} />
        <span>{t.menu.copyText}</span>
        <span class="shortcut" data-testid="menu-item-shortcut">{appState.getHotkeyLabel(card.hotkey)}</span>
      </button>

      <button class="menu-item" onclick={() => handleAction(() => startEditingCard(card))} role="menuitem" data-testid="menu-item-edit">
        <Edit3 size={14} />
        <span>{t.menu.edit}</span>
      </button>

      <button class="menu-item" onclick={() => handleAction(() => openSettings(card))} role="menuitem" data-testid="menu-item-settings">
        <Settings size={14} />
        <span>{t.menu.settings}</span>
      </button>

      <div class="divider" role="separator"></div>

      <button class="menu-item" onclick={() => handleAction(() => duplicateCard(card))} role="menuitem" data-testid="menu-item-duplicate">
        <CopyPlus size={14} />
        <span>{t.menu.duplicate}</span>
      </button>

      <div class="menu-item move-item" role="menuitem" aria-haspopup="true" data-testid="menu-item-move">
        <ExternalLink size={14} />
        <span>{t.menu.move}</span>
        <ChevronRight size={14} class="arrow-icon" />
        
        <div class="submenu" class:flip-left={flipSubmenuLeft} role="menu" data-testid="submenu-move">
          {#each moveTargets as t_item}
            <button class="menu-item" onclick={() => handleMove(t_item.path)} role="menuitem" data-testid="submenu-item-move-to" data-tab-path={t_item.path}>
              <span class="submenu-tab-label">{#if t_item.icon}<IconRenderer icon={t_item.icon} size={14} />{:else}<Folder size={14} />{/if} {t_item.name}</span>
            </button>
          {/each}
          {#if moveTargets.length === 0}
              <div class="menu-item disabled" role="menuitem" aria-disabled="true">{t.menu.moveTarget}</div>
          {/if}
        </div>
      </div>

      <!-- Nudge / Move around -->
      <div class="menu-item move-item" role="menuitem" aria-haspopup="true" data-testid="menu-item-nudge">
        <Move size={14} />
        <span>{t.menu.nudge}</span>
        <ChevronRight size={14} class="arrow-icon" />
        
        <div class="submenu nudge-submenu" class:flip-left={flipSubmenuLeft} role="menu" data-testid="submenu-nudge">
          <div class="nudge-grid">
            <button type="button" class="nudge-btn" onclick={() => moveCardRelative(card, -3)} title="{t.menu.nudgeUp} (3)" data-testid="nudge-up">
              <ChevronUp size={16} />
            </button>
            <div class="nudge-row">
              <button type="button" class="nudge-btn" onclick={() => moveCardRelative(card, -1)} title={t.menu.nudgeLeft} data-testid="nudge-left">
                <ChevronLeft size={16} />
              </button>
              <button type="button" class="nudge-btn" onclick={() => moveCardRelative(card, 1)} title={t.menu.nudgeRight} data-testid="nudge-right">
                <ChevronRight size={16} />
              </button>
            </div>
            <button type="button" class="nudge-btn" onclick={() => moveCardRelative(card, 3)} title="{t.menu.nudgeDown} (3)" data-testid="nudge-down">
              <ChevronDown size={16} />
            </button>
          </div>
        </div>
      </div>

      <div class="divider" role="separator"></div>

      <button class="menu-item danger" onclick={() => handleAction(() => deleteCard(card))} role="menuitem" data-testid="menu-item-delete">
        <Trash2 size={14} />
        <span>{t.menu.delete}</span>
      </button>

    {:else if tab}
      <!-- Tab Menu Items -->
      <button class="menu-item" onclick={() => handleAction(() => openTabInExplorer(tab))} role="menuitem" data-testid="menu-item-tab-open-folder">
        <FolderOpen size={14} />
        <span>{t.menu.openFolder}</span>
      </button>

      <button class="menu-item" onclick={() => handleAction(() => openTabSettings(tab))} role="menuitem" data-testid="menu-item-tab-settings">
        <Settings size={14} />
        <span>{t.menu.tabSettings}</span>
      </button>

      <button class="menu-item" onclick={() => handleAction(() => duplicateTab(tab))} role="menuitem" data-testid="menu-item-tab-duplicate">
        <CopyPlus size={14} />
        <span>{t.menu.tabDuplicate}</span>
      </button>

      <div class="divider" role="separator"></div>

      <button 
        class="menu-item danger" 
        class:disabled={tab.path === '__root__'}
        disabled={tab.path === '__root__'}
        onclick={() => { if (tab.path !== '__root__') handleAction(() => deleteTab(tab)); }}
        role="menuitem"
        aria-disabled={tab.path === '__root__'}
        data-testid="menu-item-tab-delete"
      >
        <Trash2 size={14} />
        <span>{t.menu.tabDelete}</span>
      </button>
    {/if}
  </div>
{/if}

<style>
  .context-menu {
    position: fixed;
    z-index: 4000;
    width: 230px;
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 14px;
    box-shadow: var(--shadow-lg), 0 0 0 1px color-mix(in srgb, var(--color-text-primary) 5%, transparent) inset;
    padding: 6px;
    backdrop-filter: blur(32px);
    animation: menuAppear 0.15s cubic-bezier(0.16, 1, 0.3, 1);
    outline: none;
  }

  @keyframes menuAppear {
    from { opacity: 0; transform: scale(0.95) translateY(-5px); }
    to { opacity: 1; transform: scale(1) translateY(0); }
  }

  .menu-header {
    padding: 10px 14px;
    font-size: 0.7rem;
    color: var(--color-text-muted);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    border-bottom: 1px solid var(--color-border);
    margin-bottom: 6px;
    opacity: 0.9;
  }

  .menu-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    background: transparent;
    border: none;
    border-radius: 10px;
    color: var(--color-text-secondary);
    font-size: 0.9rem;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
    position: relative;
    text-align: left;
    font-family: inherit;
  }

  .menu-item:hover {
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    transform: translateX(4px);
  }

  .menu-item.danger {
    color: var(--color-danger);
  }

  .menu-item.danger:hover {
    background: color-mix(in srgb, var(--color-danger) 15%, transparent);
  }

  .menu-item.disabled {
    opacity: 0.4;
    cursor: not-allowed;
    pointer-events: none;
  }

  .shortcut {
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: 0.7rem;
    opacity: 0.5;
  }

  .divider {
    height: 1px;
    background: var(--color-border);
    margin: 6px 8px;
  }

  /* Custom styling for icons inside menu items if needed */
  :global(.context-menu .arrow-icon) {
    margin-left: auto;
    opacity: 0.5;
  }

  /* Submenu logic */
  .move-item:hover .submenu {
    display: block;
  }

  .submenu {
    display: none;
    position: absolute;
    left: calc(100% + 2px);
    top: -6px;
    width: 190px;
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 14px;
    padding: 6px;
    box-shadow: var(--shadow-lg);
    animation: menuAppear 0.2s ease-out;
  }

  .submenu.flip-left {
    left: auto;
    right: calc(100% + 2px);
  }

  .submenu-tab-label {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  /* Nudge controls */
  .nudge-submenu {
    width: auto;
    min-width: 120px;
  }
  .nudge-grid {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 4px;
  }
  .nudge-row {
    display: flex;
    gap: 4px;
  }
  .nudge-btn {
    width: 38px;
    height: 38px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    color: var(--color-text-primary);
    cursor: pointer;
    transition: all 0.2s;
  }
  .nudge-btn:hover {
    background: var(--color-accent-violet);
    color: var(--color-on-violet);
    border-color: var(--color-accent-violet);
    transform: scale(1.1) rotate(5deg);
    box-shadow: 0 4px 12px color-mix(in srgb, var(--color-accent-violet) 40%, transparent);
  }
</style>
