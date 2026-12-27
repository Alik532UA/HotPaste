<script lang="ts">
  /**
   * TextHighlight — highlights matches of a query within a string.
   */
  interface Props {
    text: string;
    query: string;
  }

  let { text, query }: Props = $props();

  const trimmedQuery = $derived(query.trim());
  const parts = $derived.by(() => {
    if (!trimmedQuery) return [text];

    // Escape special regex characters
    const escapedQuery = trimmedQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escapedQuery})`, 'gi');
    return text.split(regex);
  });
</script>

{#each parts as part}
  {#if trimmedQuery && part.toLowerCase() === trimmedQuery.toLowerCase()}
    <mark class="highlight">{part}</mark>
  {:else}
    {part}
  {/if}
{/each}

<style>
  .highlight {
    background: var(--color-accent-cyan);
    color: var(--color-bg-primary);
    padding: 0 2px;
    border-radius: 2px;
    font-weight: inherit;
  }
</style>
