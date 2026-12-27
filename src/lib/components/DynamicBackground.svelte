<script lang="ts">
    import { background } from '../states/BackgroundState.svelte';
    import { theme } from '../states/ThemeState.svelte';
    import { uiState } from '../stores/uiState.svelte';
    import Waves from './backgrounds/Waves.svelte';
    import Particles from './backgrounds/Particles.svelte';
    import FloatingShapes from './backgrounds/FloatingShapes.svelte';
    import { fade } from 'svelte/transition';

    const currentTheme = $derived(theme.current);
</script>

<div class="dynamic-bg-container" class:minimal={uiState.isMinimalMode}>
    {#if background.current === 'particles'}
        <div class="bg-layer" transition:fade={{ duration: 1000 }}>
            <Particles theme={currentTheme} />
        </div>
    {:else if background.current === 'waves'}
        <div class="bg-layer" transition:fade={{ duration: 1000 }}>
            <Waves theme={currentTheme} />
        </div>
    {:else if background.current === 'floating_shapes'}
        <div class="bg-layer" transition:fade={{ duration: 1000 }}>
            <FloatingShapes theme={currentTheme} />
        </div>
    {/if}
</div>

<style>
    .dynamic-bg-container {
        position: fixed;
        inset: 0;
        z-index: 0;
        pointer-events: none;
        overflow: hidden;
        background: var(--color-bg-primary);
        transition: background 0.3s ease;
    }

    :global(html.is-tauri) .dynamic-bg-container {
        border-radius: var(--radius-window);
    }

    .bg-layer {
        position: absolute;
        inset: 0;
    }
</style>
