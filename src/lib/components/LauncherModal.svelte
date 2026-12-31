<script lang="ts">
  import { Rocket, FileCode, FolderOpen, Gamepad2 } from "@lucide/svelte";
  import BaseModal from "./ui/BaseModal.svelte";
  import Input from "./ui/Input.svelte";
  import SegmentedToggle from "./ui/SegmentedToggle.svelte";
  import { launcherState } from "../stores/launcherState.svelte";
  import { uiState } from "../stores/uiState.svelte";
  import { isTauri as isTauriRuntime } from "../utils/runtime";
  import type { LauncherEntry, LauncherKind, LauncherMode } from "../types";
  import { untrack } from "svelte";

  interface Props {
    isOpen: boolean;
    entry: LauncherEntry | null;
    onClose: () => void;
    onSave: (entry: LauncherEntry) => void;
  }

  let { isOpen, entry, onClose, onSave }: Props = $props();

  let id = $state("");
  let name = $state("");
  let group = $state("");
  let icon = $state("");
  let kind = $state<LauncherKind>("service");
  let mode = $state<LauncherMode>("dev");
  let executable = $state("npm");
  let argsText = $state("run dev");
  let cwd = $state("");
  let scriptPath = $state("");
  let portText = $state("");
  let url = $state("");

  // Optional altMode (e.g. preview)
  let hasAlt = $state(false);
  let altExecutable = $state("npm");
  let altArgsText = $state("run preview");
  let altPortText = $state("");
  let altUrl = $state("");

  const isTauri = isTauriRuntime();

  function slugify(text: string): string {
    return (
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "") || "launcher"
    );
  }

  function parseArgsInput(raw: string): string[] {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (const ch of raw) {
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if ((ch === " " || ch === "\t") && !inQuotes) {
        if (cur) {
          out.push(cur);
          cur = "";
        }
      } else {
        cur += ch;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  $effect(() => {
    if (!isOpen) return;
    untrack(() => {
      if (entry) {
        id = entry.id;
        name = entry.name;
        group = entry.group ?? "";
        icon = entry.icon ?? "";
        kind = entry.kind ?? "service";
        mode = entry.mode ?? "dev";
        executable = entry.executable ?? "npm";
        argsText = (entry.args ?? []).join(" ");
        cwd = entry.cwd ?? "";
        scriptPath = entry.scriptPath ?? "";
        portText = entry.port ? String(entry.port) : "";
        url = entry.url ?? "";
        hasAlt = Boolean(entry.altMode);
        altExecutable = entry.altMode?.executable ?? "npm";
        altArgsText = (entry.altMode?.args ?? ["run", "preview"]).join(" ");
        altPortText = entry.altMode?.port ? String(entry.altMode.port) : "";
        altUrl = entry.altMode?.url ?? "";
      } else {
        id = "";
        name = "";
        group = "";
        icon = "";
        kind = "service";
        mode = "dev";
        executable = "npm";
        argsText = "run dev -- --port 5173 --strictPort";
        cwd = "";
        scriptPath = "";
        portText = "";
        url = "";
        hasAlt = false;
        altExecutable = "npm";
        altArgsText = "run preview";
        altPortText = "";
        altUrl = "";
      }
    });
  });

  async function browseScript() {
    if (!isTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({
      multiple: false,
      filters: [{ name: "Scripts", extensions: ["cmd", "bat"] }],
    });
    if (typeof picked !== "string") return;
    scriptPath = picked;
    try {
      const parsed = await launcherState.parseCmdFile(picked);
      if (!name) name = parsed.name;
      if (!id) id = parsed.id;
      if (!group && parsed.group) group = parsed.group;
      if (!cwd && parsed.cwd) cwd = parsed.cwd;
      if (parsed.port) portText = String(parsed.port);
      if (parsed.url) url = parsed.url;
      if (parsed.executable) {
        executable = parsed.executable;
        argsText = (parsed.args ?? []).join(" ");
      }
      uiState.showToast(`Розібрано «${parsed.name}»`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Не вдалося розібрати файл: ${msg}`, "error");
    }
  }

  async function browseGodotProject() {
    if (!isTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({
      multiple: false,
      filters: [{ name: "Godot Project", extensions: ["godot"] }],
    });
    if (typeof picked !== "string") return;
    scriptPath = picked;
    try {
      const parsed = await launcherState.parseGodotProject(picked);
      if (!name) name = parsed.name;
      if (!id) id = parsed.id;
      if (!group && parsed.group) group = parsed.group;
      if (!cwd && parsed.cwd) cwd = parsed.cwd;
      if (!icon && parsed.icon) icon = parsed.icon;
      if (parsed.executable) executable = parsed.executable;
      argsText = "";
      uiState.showToast(`Підтягнуто Godot-проєкт «${parsed.name}»`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      uiState.showToast(`Не вдалося прочитати project.godot: ${msg}`, "error");
    }
  }

  async function browseFolder() {
    if (!isTauri) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === "string") {
      cwd = picked;
      if (!name) {
        const folder = picked.split(/[\\/]/).filter(Boolean).pop();
        if (folder) name = folder;
      }
    }
  }

  function handleSave() {
    const cleanName = name.trim();
    if (!cleanName) {
      uiState.showToast("Вкажіть назву проєкту", "error");
      return;
    }
    const cleanUrl = url.trim();
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
      uiState.showToast("URL має починатися з http:// або https://", "error");
      return;
    }
    const parsedPort = portText.trim() ? Number(portText.trim()) : null;
    if (
      parsedPort !== null &&
      (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)
    ) {
      uiState.showToast("Порт має бути числом від 1 до 65535", "error");
      return;
    }

    const parsedAltPort = altPortText.trim()
      ? Number(altPortText.trim())
      : null;
    const cleanAltUrl = altUrl.trim();
    if (cleanAltUrl && !/^https?:\/\//i.test(cleanAltUrl)) {
      uiState.showToast(
        "Alt URL має починатися з http:// або https://",
        "error",
      );
      return;
    }

    const isGodot = kind === "godot";
    const result: LauncherEntry = {
      id: id.trim() || slugify(cleanName),
      name: cleanName,
      group: group.trim() || null,
      icon: icon.trim() || null,
      kind,
      mode: isGodot ? "tool" : mode,
      executable: executable.trim() || null,
      args: parseArgsInput(argsText),
      cwd: cwd.trim() || null,
      scriptPath:
        kind === "script" || isGodot ? scriptPath.trim() || null : null,
      port: isGodot ? null : parsedPort,
      url: isGodot
        ? null
        : cleanUrl || (parsedPort ? `http://localhost:${parsedPort}` : null),
      altMode:
        kind === "service" && hasAlt && altExecutable.trim()
          ? {
              label: "preview",
              mode: "preview",
              executable: altExecutable.trim(),
              args: parseArgsInput(altArgsText),
              cwd: cwd.trim() || null,
              port: parsedAltPort,
              url:
                cleanAltUrl ||
                (parsedAltPort ? `http://localhost:${parsedAltPort}` : null),
            }
          : null,
    };
    onSave(result);
    onClose();
  }
</script>

<BaseModal
  {isOpen}
  {onClose}
  testId="launcher-modal"
>
  {#snippet header()}
    <div class="header-title-inner">
      <Rocket size={20} class="header-icon" />
      <h2 class="modal-title-text">
        {entry ? "Редагувати запуск" : "Новий запуск"}
      </h2>
    </div>
  {/snippet}

  <div class="form-grid">
    <div class="form-group">
      <span class="label-text">Тип</span>
      <SegmentedToggle
        id="launcher-kind"
        options={[
          { id: "service", label: "Сервіс", icon: Rocket },
          { id: "script", label: "Скрипт (.cmd)", icon: FileCode },
          { id: "godot", label: "Godot", icon: Gamepad2 },
        ]}
        value={kind}
        onSelect={(v) => {
          kind = v;
          if (v === "godot" && !entry) {
            executable = "";
            argsText = "";
            if (!group) group = "games";
          }
        }}
      />
    </div>

    {#if kind === "script"}
      <div class="form-group">
        <label for="launcher-script-path">Шлях до .cmd / .bat</label>
        <div class="row-input">
          <Input
            id="launcher-script-path"
            bind:value={scriptPath}
            placeholder="C:\...\Дашборд.cmd"
          />
          {#if isTauri}
            <button type="button" class="btn-browse" onclick={browseScript}>
              <FolderOpen size={15} />
              Огляд
            </button>
          {/if}
        </div>
      </div>
    {:else if kind === "godot"}
      <div class="form-group">
        <label for="launcher-godot-path">Шлях до project.godot</label>
        <div class="row-input">
          <Input
            id="launcher-godot-path"
            bind:value={scriptPath}
            placeholder="C:\...\project.godot"
          />
          {#if isTauri}
            <button
              type="button"
              class="btn-browse"
              onclick={browseGodotProject}
            >
              <FolderOpen size={15} />
              Огляд
            </button>
          {/if}
        </div>
      </div>
    {/if}

    <div class="two-col">
      <div class="form-group">
        <label for="launcher-name">Назва</label>
        <Input id="launcher-name" bind:value={name} placeholder="Дашборд" />
      </div>
      <div class="form-group">
        <label for="launcher-group">Група</label>
        <Input id="launcher-group" bind:value={group} placeholder="VetCrew / ДТШ" />
      </div>
    </div>

    <div class="form-group">
      <label for="launcher-icon">
        {kind === "godot"
          ? "Іконка (необовʼязково — авто з project.godot)"
          : "Лого / іконка (необовʼязково — автопошук favicon)"}
      </label>
      <Input
        id="launcher-icon"
        bind:value={icon}
        placeholder={kind === "godot"
          ? "Авто (config/icon), або шлях / емодзі / назва Lucide"
          : "Авто (favicon), або шлях / емодзі / назва Lucide"}
      />
    </div>

    {#if kind !== "godot"}
      <div class="two-col">
        <div class="form-group">
          <label for="launcher-port">Порт</label>
          <Input
            id="launcher-port"
            bind:value={portText}
            placeholder="5199"
          />
        </div>
        <div class="form-group">
          <label for="launcher-url">URL для «Відкрити»</label>
          <Input
            id="launcher-url"
            bind:value={url}
            placeholder="http://localhost:5199"
          />
        </div>
      </div>
    {/if}

    <div class="form-group">
      <label for="launcher-cwd">Робоча папка (cwd)</label>
      <div class="row-input">
        <Input
          id="launcher-cwd"
          bind:value={cwd}
          placeholder="C:\Users\alik5\Documents\GitHub\..."
        />
        {#if isTauri}
          <button type="button" class="btn-browse" onclick={browseFolder}>
            <FolderOpen size={15} />
            Папка
          </button>
        {/if}
      </div>
    </div>

    <div class="two-col">
      <div class="form-group">
        <label for="launcher-exec">
          {kind === "godot"
            ? "Godot executable (автопошук)"
            : "Програма (executable)"}
        </label>
        <Input
          id="launcher-exec"
          bind:value={executable}
          placeholder={kind === "godot"
            ? "Авто (GODOT_BIN / Documents\\Godot)"
            : "npm / python / node"}
        />
      </div>
      <div class="form-group">
        <label for="launcher-args">
          {kind === "godot" ? "Додаткові аргументи гри" : "Аргументи"}
        </label>
        <Input
          id="launcher-args"
          bind:value={argsText}
          placeholder={kind === "godot"
            ? "необовʼязково, напр. --verbose"
            : "run dev -- --port 5199"}
        />
      </div>
    </div>

    {#if kind === "service"}
      <label class="checkbox-row">
        <input type="checkbox" bind:checked={hasAlt} />
        <span>Додати режим <strong>preview</strong> на цю ж картку</span>
      </label>

      {#if hasAlt}
        <div class="alt-box">
          <div class="two-col">
            <div class="form-group">
              <label for="launcher-alt-exec">Preview програма</label>
              <Input id="launcher-alt-exec" bind:value={altExecutable} placeholder="npm" />
            </div>
            <div class="form-group">
              <label for="launcher-alt-port">Preview порт</label>
              <Input id="launcher-alt-port" bind:value={altPortText} placeholder="5188" />
            </div>
          </div>
          <div class="two-col">
            <div class="form-group">
              <label for="launcher-alt-args">Preview аргументи</label>
              <Input id="launcher-alt-args" bind:value={altArgsText} placeholder="run preview" />
            </div>
            <div class="form-group">
              <label for="launcher-alt-url">Preview URL</label>
              <Input id="launcher-alt-url" bind:value={altUrl} placeholder="http://localhost:5188" />
            </div>
          </div>
        </div>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    <button type="button" class="btn-secondary" onclick={onClose}>
      Скасувати
    </button>
    <button type="button" class="btn-primary" onclick={handleSave}>
      Зберегти
    </button>
  {/snippet}
</BaseModal>

<style>
  .header-title-inner {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .modal-title-text {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 700;
  }

  .form-grid {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .form-group label,
  .label-text {
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--color-text-secondary);
  }

  .two-col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }

  .row-input {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .row-input :global(input) {
    flex: 1;
  }

  .btn-browse {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 38px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    font-size: 0.82rem;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }

  .btn-browse:hover {
    background: var(--color-surface-3);
  }

  .checkbox-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.85rem;
    color: var(--color-text-primary);
    cursor: pointer;
  }

  .alt-box {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
    border-radius: 10px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
  }

  .btn-secondary,
  .btn-primary {
    padding: 8px 16px;
    border-radius: 8px;
    font-size: 0.88rem;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-secondary {
    border: 1px solid var(--color-border);
    background: var(--color-surface-2);
    color: var(--color-text-primary);
  }

  .btn-primary {
    border: none;
    background: var(--color-accent, #3b82f6);
    color: var(--color-on-accent, #fff);
  }

  .btn-primary:hover {
    filter: brightness(1.08);
  }
</style>
