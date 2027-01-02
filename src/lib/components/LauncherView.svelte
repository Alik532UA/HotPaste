<script lang="ts">
  import {
    Play,
    Square,
    ExternalLink,
    Plus,
    FileCode,
    FileJson,
    RefreshCw,
    Terminal,
    FolderOpen,
    Copy,
    Code2,
    Pencil,
    Trash2,
    X,
    Rocket,
    AlertTriangle,
    Hammer,
    Gamepad2,
    Wrench,
  } from "@lucide/svelte";
  import { fsState } from "../stores/fileSystemState.svelte";
  import { updateTabSettings } from "../stores/appState.svelte";
  import { uiState } from "../stores/uiState.svelte";
  import { launcherState } from "../stores/launcherState.svelte";
  import { isTauri as isTauriRuntime } from "../utils/runtime";
  import LauncherModal from "./LauncherModal.svelte";
  import SearchInput from "./ui/SearchInput.svelte";
  import IconRenderer from "./ui/IconRenderer.svelte";
  import type { LauncherEntry } from "../types";

  const isTauri = isTauriRuntime();
  const activeTab = $derived(fsState.activeTab);
  const launchers = $derived<LauncherEntry[]>(activeTab?.launchers ?? []);

  let selectedGroup = $state<string>("all");
  let localSearch = $state("");
  let modalOpen = $state(false);
  let editingEntry = $state<LauncherEntry | null>(null);

  const groups = $derived.by(() => {
    const set = new Set<string>();
    for (const l of launchers) {
      if (l.group) set.add(l.group);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  });

  const filtered = $derived.by(() => {
    const q = (localSearch || uiState.searchQuery).trim().toLowerCase();
    return launchers.filter((l) => {
      if (selectedGroup !== "all" && (l.group || "") !== selectedGroup) {
        return false;
      }
      if (!q) return true;
      return (
        l.name.toLowerCase().includes(q) ||
        (l.group ?? "").toLowerCase().includes(q) ||
        String(l.port ?? "").includes(q) ||
        (l.url ?? "").toLowerCase().includes(q)
      );
    });
  });

  const runningCount = $derived(
    launchers.filter((l) => {
      const s = launcherState.getStatus(l).status;
      return s === "running" || s === "external" || s === "starting";
    }).length,
  );

  // Poll statuses while this tab is mounted
  $effect(() => {
    const entries = launchers;
    if (!isTauri || entries.length === 0) {
      launcherState.stopPolling();
      return;
    }
    launcherState.startPolling(() => launchers, 2500);
    return () => {
      launcherState.stopPolling();
    };
  });

  async function saveList(next: LauncherEntry[]) {
    if (!activeTab) return;
    await updateTabSettings(activeTab, { launchers: next });
    if (isTauri) {
      await Promise.all([
        launcherState.refreshStatuses(next),
        launcherState.loadIcons(next, true),
      ]);
    }
  }

  function handleAddNew() {
    editingEntry = null;
    modalOpen = true;
  }

  function handleEdit(entry: LauncherEntry) {
    editingEntry = entry;
    modalOpen = true;
  }

  async function handleSaveEntry(saved: LauncherEntry) {
    const list = [...launchers];
    const idx = list.findIndex(
      (e) => e.id === (editingEntry?.id ?? saved.id),
    );
    if (idx !== -1) {
      list[idx] = saved;
    } else {
      list.push(saved);
    }
    await saveList(list);
  }

  function handleDelete(entry: LauncherEntry) {
    uiState.openActionConfirmation({
      title: `Видалити «${entry.name}»?`,
      message: "Запис буде прибрано з цієї вкладки (файли проєкту не видаляються).",
      total: 1,
      onConfirm: () => {
        void saveList(launchers.filter((e) => e.id !== entry.id));
      },
    });
  }

  async function handleImportCmd() {
    if (!isTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({
      multiple: true,
      filters: [{ name: "Batch scripts", extensions: ["cmd", "bat"] }],
    });
    const paths = Array.isArray(picked)
      ? picked
      : typeof picked === "string"
        ? [picked]
        : [];
    if (paths.length === 0) return;

    const next = [...launchers];
    let added = 0;
    for (const p of paths) {
      try {
        const parsed = await launcherState.parseCmdFile(p);
        const existingIdx = next.findIndex((e) => e.id === parsed.id);
        if (existingIdx !== -1) next[existingIdx] = parsed;
        else {
          next.push(parsed);
          added += 1;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        uiState.showToast(`Помилка імпорту: ${msg}`, "error");
      }
    }
    await saveList(next);
    uiState.showToast(`Імпортовано скриптів: ${paths.length} (нових: ${added})`);
  }

  async function handleImportGodot() {
    if (!isTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({
      multiple: true,
      filters: [{ name: "Godot project", extensions: ["godot"] }],
    });
    const paths = Array.isArray(picked)
      ? picked
      : typeof picked === "string"
        ? [picked]
        : [];
    if (paths.length === 0) return;

    const next = [...launchers];
    let added = 0;
    for (const p of paths) {
      try {
        const parsed = await launcherState.parseGodotProject(p);
        const existingIdx = next.findIndex((e) => e.id === parsed.id);
        if (existingIdx !== -1) next[existingIdx] = parsed;
        else {
          next.push(parsed);
          added += 1;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        uiState.showToast(`Помилка імпорту Godot: ${msg}`, "error");
      }
    }
    await saveList(next);
    uiState.showToast(
      `Імпортовано Godot-проєктів: ${paths.length} (нових: ${added})`,
    );
  }

  async function handleImportLaunchJson() {
    if (!isTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({
      multiple: false,
      filters: [{ name: "Launch JSON", extensions: ["json"] }],
    });
    if (typeof picked !== "string") return;
    try {
      const imported = await launcherState.importLaunchJson(picked);
      const next = [...launchers];
      let added = 0;
      let updated = 0;
      for (const item of imported) {
        const idx = next.findIndex((e) => e.id === item.id);
        if (idx !== -1) {
          next[idx] = item;
          updated += 1;
        } else {
          next.push(item);
          added += 1;
        }
      }
      await saveList(next);
      uiState.showToast(
        `Імпортовано з launch.json: ${added} нових, ${updated} оновлено`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Помилка імпорту launch.json: ${msg}`, "error");
    }
  }

  async function copyLogs() {
    try {
      await navigator.clipboard.writeText(launcherState.logLines.join("\n"));
      uiState.showToast("Логи скопійовано");
    } catch {
      uiState.showToast("Не вдалося скопіювати логи", "error");
    }
  }

  function monogram(name: string): string {
    const clean = name.replace(/\(.*?\)/g, "").trim();
    const parts = clean.split(/[\s\-_.]+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase() || "?";
  }

  function logoHue(entry: LauncherEntry): number {
    const seed = `${entry.group ?? ""}:${entry.name}`;
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = (hash * 31 + seed.charCodeAt(i)) | 0;
    }
    return Math.abs(hash) % 360;
  }

  function isImageIcon(value: string | null | undefined): boolean {
    if (!value) return false;
    return /^(data:|https?:\/\/)/i.test(value.trim());
  }

  function statusLabel(status: string): string {
    switch (status) {
      case "running":
        return "Працює";
      case "starting":
        return "Запускається…";
      case "external":
        return "Зовнішній";
      case "error":
        return "Помилка";
      default:
        return "Зупинено";
    }
  }
</script>

<div class="launcher-view" data-testid="launcher-view">
  <!-- Toolbar -->
  <div class="launcher-toolbar">
    <div class="toolbar-left">
      <div class="search-wrap">
        <SearchInput
          bind:value={localSearch}
          placeholder="Пошук проєктів, портів, груп..."
        />
      </div>

      <span class="summary-badge" title="Запущено зараз">
        <span class="status-dot" class:running={runningCount > 0}></span>
        {runningCount}/{launchers.length}
      </span>
    </div>

    <div class="toolbar-right">
      <button type="button" class="tool-btn primary" onclick={handleAddNew}>
        <Plus size={15} />
        Додати
      </button>
      {#if isTauri}
        <button type="button" class="tool-btn" onclick={handleImportCmd} title="Імпортувати .cmd/.bat скрипти">
          <FileCode size={15} />
          .cmd
        </button>
        <button
          type="button"
          class="tool-btn"
          onclick={handleImportGodot}
          title="Додати Godot-проєкт (project.godot)"
        >
          <Gamepad2 size={15} />
          project.godot
        </button>
        <button
          type="button"
          class="tool-btn"
          onclick={handleImportLaunchJson}
          title="Імпортувати .claude/launch.json (об'єднує dev і preview)"
        >
          <FileJson size={15} />
          launch.json
        </button>
        <button
          type="button"
          class="tool-btn icon-only"
          onclick={() => {
            void launcherState.refreshStatuses(launchers);
            void launcherState.loadIcons(launchers, true);
          }}
          title="Оновити статуси та іконки"
        >
          <RefreshCw size={15} />
        </button>
      {/if}
    </div>
  </div>

  {#if groups.length > 0}
    <div class="group-pills">
      <button
        type="button"
        class="pill"
        class:active={selectedGroup === "all"}
        onclick={() => (selectedGroup = "all")}
      >
        Усі ({launchers.length})
      </button>
      {#each groups as g (g)}
        <button
          type="button"
          class="pill"
          class:active={selectedGroup === g}
          onclick={() => (selectedGroup = g)}
        >
          {g}
        </button>
      {/each}
    </div>
  {/if}

  {#if !isTauri}
    <div class="web-notice">
      <AlertTriangle size={16} />
      <span>
        Керування локальними серверами доступне лише в десктопному застосунку HotPaste (Tauri).
      </span>
    </div>
  {/if}

  {#if filtered.length === 0}
    <div class="empty-launcher">
      <Rocket size={36} class="empty-icon" />
      <h3>Немає записів для запуску</h3>
      <p>
        Додайте проєкт вручну, імпортуйте <code>.claude/launch.json</code> або оберіть готові <code>.cmd</code>-файли.
      </p>
      <div class="empty-actions">
        <button type="button" class="tool-btn primary" onclick={handleAddNew}>
          <Plus size={15} />
          Додати запуск
        </button>
        {#if isTauri}
          <button type="button" class="tool-btn" onclick={handleImportLaunchJson}>
            <FileJson size={15} />
            Імпортувати launch.json
          </button>
        {/if}
      </div>
    </div>
  {:else}
    <div class="launcher-grid">
      {#each filtered as entry (entry.id)}
        {@const st = launcherState.getStatus(entry)}
        {@const isGodot = entry.kind === "godot"}
        {@const edRunning = Boolean(st.editorRunning)}
        {@const gmRunning = Boolean(st.gameRunning)}
        {@const edBusy = Boolean(launcherState.busy[`${entry.id}::editor`])}
        {@const gmBusy = Boolean(launcherState.busy[`${entry.id}::game`])}
        {@const isRunning = st.status === "running"}
        {@const isStarting = st.status === "starting"}
        {@const isExternal = st.status === "external"}
        {@const isError = st.status === "error"}
        {@const isBusy = Boolean(launcherState.busy[entry.id])}
        {@const isBuilding = Boolean(launcherState.building[entry.id])}
        {@const activePort = st.port ?? launcherState.effectivePort(entry)}
        {@const activeUrl = st.url ?? launcherState.effectiveUrl(entry)}
        {@const canPlay = isTauri && !isBusy && !isRunning && !isStarting && !isExternal}
        {@const canStop = isTauri && !isBusy && (isRunning || isStarting || isExternal)}
        {@const canOpen = Boolean(activeUrl) && (isRunning || isExternal)}
        {@const usingAlt = launcherState.isUsingAlt(entry)}
        {@const needsBuild = !isGodot && usingAlt && st.hasBuild === false}
        {@const imgSrc = launcherState.icons[entry.id] ?? (isImageIcon(entry.icon) ? entry.icon : null)}
        {@const hasTextOrLucideIcon = !imgSrc && Boolean(entry.icon) && !/[\\/]/.test(entry.icon ?? "")}

        <article
          class="launcher-card"
          class:state-running={isRunning}
          class:state-starting={isStarting}
          class:state-external={isExternal}
          class:state-error={isError}
          data-testid={`launcher-card-${entry.id}`}
        >
          <div class="card-top">
            <div class="logo-tile" style="--logo-hue: {logoHue(entry)}">
              {#if imgSrc}
                <img class="logo-img" src={imgSrc} alt="" loading="lazy" />
              {:else if hasTextOrLucideIcon}
                <IconRenderer icon={entry.icon!} size={20} />
              {:else}
                <span class="logo-monogram">{monogram(entry.name)}</span>
              {/if}
              <span
                class="status-dot logo-status-dot"
                class:running={isRunning}
                class:starting={isStarting}
                class:external={isExternal}
                class:error={isError}
                title={statusLabel(st.status)}
              ></span>
            </div>

            <div class="card-heading">
              <h3 class="card-name" title={entry.name}>{entry.name}</h3>
              <div class="card-badges">
                {#if entry.group}
                  <span class="badge group">{entry.group}</span>
                {/if}
                {#if activePort}
                  <span class="badge port">:{activePort}</span>
                {/if}
                {#if entry.kind === "script"}
                  <span class="badge kind">.cmd</span>
                {:else if isGodot}
                  <span class="badge kind godot">Godot</span>
                {/if}
              </div>
            </div>
          </div>

          <div class="card-meta">
            <span class="status-text">
              {#if isGodot}
                {#if edRunning && gmRunning}
                  Редактор + Гра
                {:else if edRunning}
                  Редактор
                  {#if st.editorPid}
                    <span class="pid-text">PID {st.editorPid}</span>
                  {/if}
                {:else if gmRunning}
                  Гра
                  {#if st.gamePid}
                    <span class="pid-text">PID {st.gamePid}</span>
                  {/if}
                {:else}
                  {statusLabel(st.status)}
                {/if}
              {:else if isBuilding}
                Збирається…
              {:else}
                {statusLabel(st.status)}
              {/if}
              {#if !isGodot && st.pid}
                <span class="pid-text">PID {st.pid}</span>
              {/if}
              {#if needsBuild}
                <span class="build-warn">немає збірки</span>
              {/if}
            </span>

            {#if !isGodot && entry.altMode}
              <div class="mode-switch">
                <button
                  type="button"
                  class="mode-btn"
                  class:active={!usingAlt}
                  disabled={isRunning || isStarting || isExternal}
                  onclick={() => launcherState.setMode(entry, false)}
                >
                  {entry.mode || "dev"}
                </button>
                <button
                  type="button"
                  class="mode-btn"
                  class:active={usingAlt}
                  disabled={isRunning || isStarting || isExternal}
                  onclick={() => launcherState.setMode(entry, true)}
                >
                  {entry.altMode.label}
                </button>
              </div>
            {/if}
          </div>

          {#if isError && st.lastError}
            <div class="error-hint" title={st.lastError}>
              {st.lastError}
            </div>
          {/if}

          <!-- Primary controls: adaptive for Godot vs web/script entries -->
          {#if isGodot}
            <div class="card-controls godot-controls">
              {#if edRunning}
                <button
                  type="button"
                  class="ctrl-btn stop"
                  disabled={!isTauri || edBusy}
                  onclick={() => launcherState.stopGodot(entry, false, launchers)}
                  title="Закрити редактор Godot"
                >
                  <Square size={14} />
                  Стоп (ред.)
                </button>
              {:else}
                <button
                  type="button"
                  class="ctrl-btn editor"
                  disabled={!isTauri || edBusy}
                  onclick={() => launcherState.startGodot(entry, false)}
                  title="Відкрити проєкт у редакторі Godot"
                >
                  <Wrench size={14} />
                  Відкрити редактор
                </button>
              {/if}

              {#if gmRunning}
                <button
                  type="button"
                  class="ctrl-btn stop"
                  disabled={!isTauri || gmBusy}
                  onclick={() => launcherState.stopGodot(entry, true, launchers)}
                  title="Зупинити запущену гру"
                >
                  <Square size={14} />
                  Стоп (гра)
                </button>
              {:else}
                <button
                  type="button"
                  class="ctrl-btn play"
                  disabled={!isTauri || gmBusy}
                  onclick={() => launcherState.startGodot(entry, true)}
                  title="Запустити гру напряму в Godot"
                >
                  <Gamepad2 size={14} />
                  Відкрити гру
                </button>
              {/if}
            </div>
          {:else}
            <div class="card-controls">
              <button
                type="button"
                class="ctrl-btn play"
                disabled={!canPlay}
                onclick={() => launcherState.start(entry)}
                title="Запустити"
              >
                <Play size={14} />
                Play
              </button>
              <button
                type="button"
                class="ctrl-btn stop"
                disabled={!canStop}
                onclick={() => launcherState.stop(entry)}
                title={isExternal ? "Зупинити зовнішній процес" : "Зупинити"}
              >
                <Square size={14} />
                Stop
              </button>
              <button
                type="button"
                class="ctrl-btn open"
                disabled={!canOpen}
                onclick={() => launcherState.openUrl(entry)}
                title={activeUrl || "Немає URL"}
              >
                <ExternalLink size={14} />
                Відкрити
              </button>
            </div>
          {/if}

          <!-- Secondary quick actions -->
          <div class="card-actions">
            {#if isTauri}
              <button
                type="button"
                class="mini-btn"
                onclick={() => launcherState.openLogs(entry)}
                title="Логи"
              >
                <Terminal size={13} />
                {#if st.logCount > 0}
                  <span>{st.logCount}</span>
                {/if}
              </button>
              {#if entry.cwd || entry.scriptPath}
                <button
                  type="button"
                  class="mini-btn"
                  onclick={() => launcherState.openFolder(entry)}
                  title="Відкрити папку"
                >
                  <FolderOpen size={13} />
                </button>
                <button
                  type="button"
                  class="mini-btn"
                  onclick={() => launcherState.openVscode(entry)}
                  title="Відкрити у VS Code"
                >
                  <Code2 size={13} />
                </button>
              {/if}
              {#if !isGodot && entry.altMode && entry.cwd}
                <button
                  type="button"
                  class="mini-btn"
                  class:build-highlight={needsBuild}
                  disabled={isBusy}
                  onclick={() => launcherState.build(entry)}
                  title="Зібрати (npm run build) для preview"
                >
                  <Hammer size={13} />
                </button>
              {/if}
            {/if}
            {#if activeUrl}
              <button
                type="button"
                class="mini-btn"
                onclick={() => launcherState.copyUrl(entry)}
                title="Копіювати URL"
              >
                <Copy size={13} />
              </button>
            {/if}
            <div class="spacer"></div>
            <button
              type="button"
              class="mini-btn"
              onclick={() => handleEdit(entry)}
              title="Редагувати"
            >
              <Pencil size={13} />
            </button>
            <button
              type="button"
              class="mini-btn danger"
              onclick={() => handleDelete(entry)}
              title="Видалити"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </article>
      {/each}
    </div>
  {/if}
</div>

<LauncherModal
  isOpen={modalOpen}
  entry={editingEntry}
  onClose={() => (modalOpen = false)}
  onSave={handleSaveEntry}
/>

{#if launcherState.logEntry}
  <div class="log-backdrop" role="dialog" aria-modal="true">
    <div class="log-drawer">
      <div class="log-header">
        <div class="log-title">
          <Terminal size={16} />
          <span>Логи: {launcherState.logEntry.name}</span>
        </div>
        <div class="log-actions">
          <button
            type="button"
            class="mini-btn"
            onclick={() =>
              launcherState.logEntry &&
              launcherState.refreshLogs(launcherState.logEntry.id)}
            title="Оновити"
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            class="mini-btn"
            onclick={copyLogs}
            title="Копіювати"
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            class="mini-btn danger"
            onclick={() =>
              launcherState.logEntry &&
              launcherState.clearLogs(launcherState.logEntry.id)}
            title="Очистити"
          >
            <Trash2 size={13} />
          </button>
          <button
            type="button"
            class="mini-btn"
            onclick={() => launcherState.closeLogs()}
            title="Закрити"
          >
            <X size={15} />
          </button>
        </div>
      </div>
      <pre class="log-body">{launcherState.logLines.length > 0
          ? launcherState.logLines.join("\n")
          : "(журнал порожній)"}</pre>
    </div>
  </div>
{/if}

<style>
  .launcher-view {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 20px;
    height: 100%;
    overflow-y: auto;
    box-sizing: border-box;
  }

  .launcher-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .toolbar-left,
  .toolbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .search-wrap {
    width: 260px;
    max-width: 100%;
  }

  .summary-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 999px;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--color-text-secondary);
  }

  .tool-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s ease, filter 0.15s ease;
  }

  .tool-btn.icon-only {
    padding: 0 9px;
  }

  .tool-btn:hover {
    background: var(--color-surface-3);
  }

  .tool-btn.primary {
    border: none;
    background: var(--color-accent, #3b82f6);
    color: var(--color-on-accent, #fff);
  }

  .tool-btn.primary:hover {
    filter: brightness(1.08);
  }

  .group-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .pill {
    padding: 5px 11px;
    border-radius: 999px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-1);
    color: var(--color-text-secondary);
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }

  .pill.active {
    background: var(--color-accent, #3b82f6);
    border-color: transparent;
    color: var(--color-on-accent, #fff);
  }

  .web-notice {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid rgba(245, 158, 11, 0.4);
    background: rgba(245, 158, 11, 0.1);
    color: var(--color-text-primary);
    font-size: 0.84rem;
  }

  .empty-launcher {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: 10px;
    padding: 64px 20px;
    color: var(--color-text-secondary);
  }

  .empty-launcher h3 {
    margin: 0;
    color: var(--color-text-primary);
    font-size: 1.1rem;
  }

  .empty-launcher p {
    margin: 0;
    max-width: 440px;
    font-size: 0.88rem;
    line-height: 1.5;
  }

  .empty-actions {
    display: flex;
    gap: 8px;
    margin-top: 8px;
  }

  .launcher-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr));
    gap: 14px;
  }

  .launcher-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border-radius: 12px;
    background: var(--color-surface-1);
    border: 1px solid var(--color-border);
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .launcher-card.state-running {
    border-color: rgba(34, 197, 94, 0.5);
  }

  .launcher-card.state-starting {
    border-color: rgba(234, 179, 8, 0.5);
  }

  .launcher-card.state-external {
    border-color: rgba(59, 130, 246, 0.5);
  }

  .launcher-card.state-error {
    border-color: rgba(239, 68, 68, 0.55);
  }

  .card-top {
    display: flex;
    align-items: center;
    gap: 11px;
  }

  .logo-tile {
    position: relative;
    width: 38px;
    height: 38px;
    border-radius: 10px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: hsl(var(--logo-hue, 220) 45% 24% / 0.55);
    border: 1px solid hsl(var(--logo-hue, 220) 60% 60% / 0.28);
    color: hsl(var(--logo-hue, 220) 90% 82%);
  }

  .logo-img {
    width: 24px;
    height: 24px;
    object-fit: contain;
    border-radius: 5px;
  }

  .logo-monogram {
    font-size: 0.78rem;
    font-weight: 800;
    letter-spacing: 0.03em;
    line-height: 1;
  }

  .logo-status-dot {
    position: absolute;
    right: -3px;
    bottom: -3px;
    border: 2px solid var(--color-surface-1);
    width: 11px;
    height: 11px;
    box-sizing: border-box;
  }

  .card-heading {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    flex: 1;
  }

  .card-name {
    margin: 0;
    font-size: 0.96rem;
    font-weight: 700;
    line-height: 1.2;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .status-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--color-text-muted, #6b7280);
    flex-shrink: 0;
  }

  .status-dot.running {
    background: #22c55e;
    box-shadow: 0 0 8px rgba(34, 197, 94, 0.65);
  }

  .status-dot.starting {
    background: #eab308;
    animation: pulse-dot 1s infinite ease-in-out;
  }

  .status-dot.external {
    background: #3b82f6;
  }

  .status-dot.error {
    background: #ef4444;
  }

  @keyframes pulse-dot {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }

  .card-badges {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    align-items: center;
  }

  .badge {
    padding: 2px 7px;
    border-radius: 6px;
    font-size: 0.7rem;
    font-weight: 600;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
    color: var(--color-text-secondary);
  }

  .badge.port {
    font-family: var(--font-hotkey, monospace);
    color: var(--color-text-primary);
  }

  .badge.godot {
    color: #7cc0f7;
    background: rgba(71, 140, 191, 0.16);
    border-color: rgba(71, 140, 191, 0.42);
  }

  .card-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 24px;
  }

  .status-text {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    color: var(--color-text-secondary);
  }

  .pid-text {
    font-family: var(--font-hotkey, monospace);
    font-size: 0.7rem;
    opacity: 0.75;
  }

  .mode-switch {
    display: inline-flex;
    padding: 2px;
    border-radius: 7px;
    background: var(--color-surface-2);
    border: 1px solid var(--color-border);
  }

  .mode-btn {
    padding: 2px 8px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 0.72rem;
    font-weight: 600;
    cursor: pointer;
  }

  .mode-btn.active {
    background: var(--color-surface-3);
    color: var(--color-text-primary);
  }

  .mode-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .error-hint {
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(239, 68, 68, 0.12);
    color: #ef4444;
    font-size: 0.75rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .card-controls {
    display: grid;
    grid-template-columns: 1fr 1fr 1.2fr;
    gap: 6px;
  }

  .card-controls.godot-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .card-controls.godot-controls .ctrl-btn {
    flex: 1 1 auto;
    white-space: nowrap;
    padding: 0 10px;
    font-size: 0.78rem;
  }

  .ctrl-btn.editor:not(:disabled) {
    background: rgba(71, 140, 191, 0.18);
    border-color: rgba(71, 140, 191, 0.48);
    color: #7cc0f7;
  }

  .ctrl-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 34px;
    padding: 0 8px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s ease, opacity 0.15s ease;
  }

  .ctrl-btn.play:not(:disabled) {
    background: rgba(34, 197, 94, 0.16);
    border-color: rgba(34, 197, 94, 0.45);
    color: #22c55e;
  }

  .ctrl-btn.stop:not(:disabled) {
    background: rgba(239, 68, 68, 0.14);
    border-color: rgba(239, 68, 68, 0.45);
    color: #ef4444;
  }

  .ctrl-btn.open:not(:disabled) {
    background: rgba(59, 130, 246, 0.16);
    border-color: rgba(59, 130, 246, 0.45);
    color: #60a5fa;
  }

  .ctrl-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .card-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--color-border);
  }

  .spacer {
    flex: 1;
  }

  .mini-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 26px;
    min-width: 26px;
    padding: 0 6px;
    justify-content: center;
    border-radius: 6px;
    border: none;
    background: transparent;
    color: var(--color-text-secondary);
    font-size: 0.72rem;
    cursor: pointer;
  }

  .mini-btn:hover {
    background: var(--color-surface-2);
    color: var(--color-text-primary);
  }

  .mini-btn.danger:hover {
    color: #ef4444;
  }

  .mini-btn.build-highlight {
    color: #f59e0b;
    background: rgba(245, 158, 11, 0.14);
  }

  .build-warn {
    font-size: 0.68rem;
    font-weight: 600;
    color: #f59e0b;
    background: rgba(245, 158, 11, 0.14);
    padding: 1px 6px;
    border-radius: 5px;
  }

  .log-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: flex-end;
    justify-content: center;
    padding: 20px;
    z-index: 900;
  }

  .log-drawer {
    width: min(920px, 100%);
    max-height: 70dvh;
    display: flex;
    flex-direction: column;
    border-radius: 12px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-1);
    overflow: hidden;
  }

  .log-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-surface-2);
  }

  .log-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.88rem;
    font-weight: 700;
  }

  .log-actions {
    display: flex;
    gap: 4px;
  }

  .log-body {
    margin: 0;
    padding: 14px;
    overflow: auto;
    font-family: var(--font-hotkey, monospace);
    font-size: 0.78rem;
    line-height: 1.5;
    color: var(--color-text-primary);
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
