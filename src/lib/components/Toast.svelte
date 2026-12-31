<script lang="ts">
    import { CheckCircle2, AlertCircle, Loader2, X } from "@lucide/svelte";
    import { fade, fly } from "svelte/transition";
    import { getState } from "../stores/appState.svelte";

    const appState = getState();
    const isError = $derived(appState.toastKind === "error");
    const isInfo = $derived(appState.toastKind === "info");
</script>

{#if appState.toastVisible}
    <div class="toast-container" data-testid="toast-notifications-container">
        {#key appState.toastId}
            <div
                class="toast"
                class:visible={appState.toastVisible}
                class:error={isError}
                class:info={isInfo}
                class:paused={appState.toastPaused}
                class:has-action={!!appState.toastAction}
                role={isError ? "alert" : "status"}
                in:fly={{ y: 18, duration: 220 }}
                out:fade={{ duration: 150 }}
                onmouseenter={() => appState.pauseToast()}
                onmouseleave={() => appState.resumeToast()}
                onfocusin={() => appState.pauseToast()}
                onfocusout={() => appState.resumeToast()}
                data-testid="toast-notification"
            >
                <span class="toast-icon" data-testid="toast-icon">
                    {#if isError}
                        <AlertCircle size={20} />
                    {:else if isInfo}
                        <Loader2 size={20} class="toast-spinner" />
                    {:else}
                        <CheckCircle2 size={20} />
                    {/if}
                </span>

                <div class="toast-body">
                    <span class="toast-text" data-testid="toast-text">
                        {appState.toastMessage}
                    </span>
                    {#if appState.toastAction}
                        <button
                            type="button"
                            class="toast-action-btn"
                            onclick={() => {
                                const action = appState.toastAction;
                                appState.dismissToast();
                                action?.onClick();
                            }}
                            data-testid="toast-action-btn"
                        >
                            {appState.toastAction.label}
                        </button>
                    {/if}
                </div>

                <button
                    type="button"
                    class="toast-close-btn"
                    onclick={() => appState.dismissToast()}
                    aria-label="Закрити сповіщення"
                    title="Закрити"
                    data-testid="toast-close-btn"
                >
                    <X size={16} />
                </button>

                <div
                    class="toast-progress"
                    style="animation-duration: {appState.toastDuration}ms"
                    data-testid="toast-progress-bar"
                    aria-hidden="true"
                ></div>
            </div>
        {/key}
    </div>
{/if}

<style>
    .toast-container {
        position: fixed;
        bottom: 20px;
        right: 20px;
        z-index: 6000;
        pointer-events: none;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
    }

    .toast {
        --toast-accent: var(--color-success, #22c55e);
        pointer-events: auto;
        position: relative;
        overflow: hidden;
        display: flex;
        align-items: flex-start;
        gap: 12px;
        min-width: 260px;
        max-width: min(420px, calc(100vw - 40px));
        padding: 14px 14px 16px 16px;
        border-radius: 14px;
        background: color-mix(in srgb, var(--color-bg-secondary) 94%, transparent);
        border: 1px solid color-mix(in srgb, var(--toast-accent) 45%, var(--color-border));
        color: var(--color-text-primary);
        font-family: var(--font-family);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(18px);
    }

    .toast.error {
        --toast-accent: var(--color-danger, #ef4444);
    }

    .toast.info {
        --toast-accent: var(--color-accent-cyan, #38bdf8);
    }

    .toast-icon {
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--toast-accent);
        flex-shrink: 0;
        margin-top: 1px;
    }

    :global(.toast-spinner) {
        animation: toastSpin 0.9s linear infinite;
    }

    @keyframes toastSpin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
    }

    .toast-body {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .toast-text {
        font-size: 0.9rem;
        font-weight: 600;
        line-height: 1.35;
        overflow-wrap: anywhere;
    }

    .toast-action-btn {
        align-self: flex-start;
        padding: 5px 12px;
        border-radius: 8px;
        border: 1px solid var(--color-accent-cyan);
        background: color-mix(in srgb, var(--color-accent-cyan) 14%, transparent);
        color: var(--color-accent-cyan);
        font-size: 0.8rem;
        font-weight: 700;
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .toast-action-btn:hover {
        background: var(--color-accent-cyan);
        color: var(--color-on-cyan);
    }

    .toast-close-btn {
        width: 24px;
        height: 24px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: var(--color-text-muted);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        margin-top: -1px;
        margin-right: -2px;
        transition: all 0.15s ease;
    }

    .toast-close-btn:hover {
        background: var(--color-surface-3);
        color: var(--color-text-primary);
    }

    @keyframes toastShrink {
        from { transform: scaleX(1); }
        to { transform: scaleX(0); }
    }

    .toast-progress {
        position: absolute;
        left: 0;
        bottom: 0;
        width: 100%;
        height: 3px;
        background: var(--toast-accent);
        transform-origin: left center;
        animation: toastShrink linear forwards;
    }

    .toast.paused .toast-progress {
        animation-play-state: paused;
    }
</style>
