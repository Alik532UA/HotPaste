<script lang="ts" module>
  import type { Component } from "svelte";
  import type { LucideProps } from "@lucide/svelte";

  export const lucideIconModules = import.meta.glob<{ default: Component<LucideProps> }>(
    "/node_modules/@lucide/svelte/dist/icons/*.js",
  );

  // Base64 uses [A-Za-z0-9+/=] — crucially INCLUDING '/', so checking
  // !icon.includes('/') silently dropped every extracted PNG icon.
  export function isRawBase64Image(value: string): boolean {
    if (!value || value.includes(':') || value.includes('.')) return false;
    const compact = value.replace(/\s+/g, '');
    if (compact.length < 16) return false;
    if (!/^[A-Za-z0-9+/=]+$/.test(compact)) return false;
    return compact.startsWith('iVBOR') || compact.length > 100;
  }
</script>

<script lang="ts">
  import { iconService } from "../../services/iconService.svelte";
  import { logService } from "../../services/logService.svelte";
  
  interface Props {
    icon: string | null | undefined;
    size?: number | string;
    class?: string;
  }

  let { icon, size = 16, class: className = "" }: Props = $props();

  const isLucideStr = $derived(icon?.startsWith('lucide:'));
  const rawIconName = $derived(isLucideStr ? icon?.substring(7) : icon);

  // Pascal to kebab
  function toKebabCase(str: string) {
    if (!str) return '';
    return str.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  }

  let LucideIcon = $state<Component<LucideProps> | null>(null);
  let localUrl = $state<string | null>(null);

  $effect(() => {
    let cancelled = false;
    LucideIcon = null;
    localUrl = null;

    if (!icon) return;

    if (icon.startsWith('data:')) {
        localUrl = icon;
        return;
    }

    if (icon.startsWith('.assets/icons/')) {
        // Check cache first (synchronously if possible, though getLocalIconUrl is async)
        if (iconService.iconCache[icon]) {
            localUrl = iconService.iconCache[icon];
        } else {
            iconService.getLocalIconUrl(icon).then(url => {
                if (!cancelled) localUrl = url;
            }).catch((err) => {
                logService.error("icons", `Failed to resolve local icon: ${icon}`, err);
            });
        }
        return () => {
            cancelled = true;
        };
    }

    if (isRawBase64Image(icon)) {
        localUrl = `data:image/png;base64,${icon.replace(/\s+/g, '')}`;
        return;
    }

    if (rawIconName && /^[A-Za-z][A-Za-z0-9]*$/.test(rawIconName) && rawIconName.length <= 100) {
        const kebabName = toKebabCase(rawIconName);
        const path = `/node_modules/@lucide/svelte/dist/icons/${kebabName}.js`;
        
        if (lucideIconModules[path]) {
            lucideIconModules[path]().then((module) => {
                if (!cancelled) LucideIcon = module.default;
            }).catch((err) => {
                logService.error("icons", `Failed to load icon: ${kebabName}`, err);
            });
        }
        return () => {
            cancelled = true;
        };
    }
  });

  const isEmoji = $derived(
    !!icon &&
      !LucideIcon &&
      !localUrl &&
      (icon.length <= 4 ||
        (icon.length <= 12 &&
          Array.from(icon).some((ch) => (ch.codePointAt(0) ?? 0) > 127))),
  );
  const cssSize = $derived(typeof size === 'number' ? `${size}px` : size);
</script>

{#if LucideIcon}
  <LucideIcon {size} class={className} />
{:else if localUrl}
  <img src={localUrl} alt="" loading="lazy" style="width: {cssSize}; height: {cssSize}; object-fit: contain;" class={className} />
{:else if isEmoji}
  <span class={className} style="font-size: {cssSize}; line-height: 1;">{icon}</span>
{/if}
