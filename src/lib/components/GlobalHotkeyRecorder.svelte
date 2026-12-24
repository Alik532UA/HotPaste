<script lang="ts">
  import { configState } from "../stores/configState.svelte";
  import { uiState } from "../stores/uiState.svelte";
  import { hotkeyLabel, readHotkey } from "../utils/globalHotkey";
  import { t } from "../i18n";
  import BaseModal from "./ui/BaseModal.svelte";

  interface Props {
    onClose: () => void;
  }

  let { onClose }: Props = $props();

  let shown = $state("");
  let error = $state("");
  let isSaving = $state(false);

  const current = $derived(hotkeyLabel(configState.config.triggerKey));

  /** Поки вікно відкрите, жодна клавіша не йде далі: ні картки, ні вікно під ним. */
  function capture(event: KeyboardEvent) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  async function handleKeydown(event: KeyboardEvent) {
    capture(event);
    if (isSaving || event.repeat) return;

    const press = readHotkey(event);
    if (press.kind === "cancel") return onClose();

    shown = press.label;
    error = press.kind === "refused" ? t.settings.recorderProblems[press.problem] : "";
    if (press.kind !== "combo") return;

    isSaving = true;
    const saved = await configState.setTriggerKey(press.combo);
    isSaving = false;
    if (saved) {
      uiState.showToast(`${t.settings.globalHotkey}: ${press.label}`);
      onClose();
    } else {
      error = `${t.settings.globalHotkeyFailed} ${current}`;
    }
  }

  function handleKeyup(event: KeyboardEvent) {
    capture(event);
    // Відпущені модифікатори зникають з екрана, а відмова лишається прочитаною.
    if (isSaving || error) return;
    const press = readHotkey(event);
    if (press.kind === "held") shown = press.label;
  }
</script>

<svelte:window onkeydowncapture={handleKeydown} onkeyupcapture={handleKeyup} />

<BaseModal
  isOpen
  onClose={() => !isSaving && onClose()}
  title={t.settings.recorderTitle}
  maxWidth="420px"
  zIndex={2500}
  testId="global-hotkey-recorder"
>
  <div class="recorder">
    <p class="hint">{t.settings.recorderHint}</p>
    <div class="combo" class:empty={!shown} class:refused={!!error} data-testid="recorder-combo">
      {shown || t.settings.recorderWaiting}
    </div>
    <p class="status" class:refused={!!error} role="status" data-testid="recorder-status">
      {error || (isSaving ? t.common.loading : `${t.settings.recorderCurrent} ${current}`)}
    </p>
  </div>
</BaseModal>

<style>
  .recorder {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    text-align: center;
  }

  p {
    margin: 0;
    color: var(--color-text-secondary);
    line-height: 1.5;
  }

  .combo {
    padding: 20px;
    border: 2px solid var(--color-accent-violet);
    border-radius: 14px;
    background: var(--color-surface-1);
    color: var(--color-text-primary);
    font-family: var(--font-mono);
    font-size: 1.3rem;
    font-weight: 700;
  }

  .combo.empty {
    border-style: dashed;
    color: var(--color-text-muted);
    font-size: 1rem;
    font-weight: 500;
  }

  .combo.refused {
    border-color: var(--color-danger);
  }

  .status {
    min-height: 3em;
    font-size: 0.9rem;
  }

  .status.refused {
    color: var(--color-danger);
  }
</style>
