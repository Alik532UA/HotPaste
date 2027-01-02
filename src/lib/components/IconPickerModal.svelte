<script lang="ts" module>
  import type { Component } from "svelte";
  import type { LucideProps } from "@lucide/svelte";
  import { lucideIconModules } from "./ui/IconRenderer.svelte";

  /**
   * Спільний реєстр іконок з `IconRenderer.svelte` — без дублювання `import.meta.glob`
   * і без `import * as LucideIcons` у головному модулі.
   */
  function toPascalCase(kebab: string): string {
    return kebab
      .split("-")
      .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
      .join("");
  }

  const lucidePathByName = new Map<string, string>();
  for (const path of Object.keys(lucideIconModules)) {
    const match = /\/([^/]+)\.js$/.exec(path);
    if (!match) continue;
    lucidePathByName.set(toPascalCase(match[1]), path);
  }
  const ALL_LUCIDE_NAMES = [...lucidePathByName.keys()].sort();
</script>

<script lang="ts">
  import { getState, closeIconPicker } from "../stores/appState.svelte";
  import { Search, Smile, Upload } from "@lucide/svelte";
  import BaseModal from "./ui/BaseModal.svelte";
  import SearchInput from "./ui/SearchInput.svelte";
  import { t } from "../i18n";
  import { iconService } from "../services/iconService.svelte";

  const appState = getState();
  const picker = $derived(appState.activeIconPicker);

  let searchQuery = $state("");
  let activeTab = $state<"lucide" | "emoji">("lucide");
  let activeLucideCategory = $state("all");
  let activeEmojiCategory = $state("smileys");
  let loadedIcons = $state<Record<string, Component<LucideProps>>>({});

  const lucideIconNames = ALL_LUCIDE_NAMES;

  const lucideCategories: Record<string, string[]> = {
    all: lucideIconNames,
    common: ["Star", "Heart", "Home", "Settings", "User", "Bell", "Search", "Check", "X", "Plus", "Minus", "Info", "HelpCircle"].filter((n) => lucidePathByName.has(n)),
    ui: ["Layout", "Menu", "MoreHorizontal", "MoreVertical", "Maximize", "Minimize", "ExternalLink", "Share", "Trash", "Edit", "Copy", "Link"].filter((n) => lucidePathByName.has(n)),
    files: ["File", "Files", "Folder", "FolderOpen", "FileText", "Image", "Music", "Video", "Archive", "Save", "Cloud", "Download", "Upload"].filter((n) => lucidePathByName.has(n)),
    device: ["Monitor", "Smartphone", "Tablet", "Laptop", "Watch", "Tv", "Speaker", "Mic", "Camera", "Battery", "Wifi", "Bluetooth", "Mouse"].filter((n) => lucidePathByName.has(n)),
    arrows: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ChevronUp", "ChevronDown", "ChevronLeft", "ChevronRight", "RefreshCw", "RotateCcw"].filter((n) => lucidePathByName.has(n)),
    nature: ["Sun", "Moon", "Cloud", "Zap", "Flame", "Droplets", "Wind", "Trees", "Leaf", "Flower2", "Bird", "Bug"].filter((n) => lucidePathByName.has(n)),
    tools: ["Hammer", "Wrench", "Cog", "Scissors", "Pencil", "Pen", "Eraser", "Brush", "Palette", "Key"].filter((n) => lucidePathByName.has(n)),
  };

  $effect(() => {
    if (picker) {
      searchQuery = "";
      activeLucideCategory = "all";
    }
  });

  const emojiCategories: Record<string, string[]> = {
    smileys: ["😀", "😃", "😄", "😁", "😆", "😅", "😂", "🤣", "😊", "😇", "🙂", "🙃", "😉", "😌", "😍", "🥰", "😘", "😗", "😙", "😚", "😋", "😛", "😝", "😜", "🤪", "🤨", "🧐", "🤓", "😎", "🤩", "🥳", "😏", "😒", "😞", "😔", "😟", "😕", "🙁", "☹️", "😣", "😖", "😫", "😩", "🥺", "😢", "😭", "😤", "😠", "😡", "🤬", "🤯", "😳", "🥵", "🥶", "😱", "😨", "😰", "😥", "😓", "🤗", "🤔", "🤭", "🤫", "🤥", "😶", "😐", "😑", "😬", "🙄", "😯", "😦", "😧", "😮", "😲", "🥱", "😴", "🤤", "😪", "😵", "🤐", "🥴", "🤢", "🤮", "🤧", "😷", "🤒", "🤕", "🤑", "🤠", "😈", "👿", "👹", "👺", "🤡", "💩", "👻", "💀", "☠️", "👽", "👾", "🤖", "🎃", "😺", "😸", "😻", "😼", "😽", "🙀", "😿", "😾"],
    gestures: ["👋", "🤚", "🖐️", "✋", "🖖", "👌", "🤌", "🤏", "✌️", "🤞", "🤟", "🤘", "🤙", "👈", "👉", "👆", "🖕", "👇", "☝️", "👍", "👎", "✊", "👊", "🤛", "🤜", "👏", "🙌", "👐", "🤲", "🤝", "🙏", "✍️", "💅", "🤳", "💪", "🦾", "🦵", "🦿", "🦶", "👣", "👂", "🦻", "👃", "🧠", "🫀", "🫁", "🦷", "🦴", "👀", "👁️", "👅", "👄"],
    people: ["👶", "🧒", "👦", "👧", "🧑", "👱", "👨", "🧔", "👩", "🧓", "👴", "👵", "👮", "🕵️", "💂", "🥷", "👷", "🤴", "👸", "👳", "👲", "🧕", "🤵", "👰", "🤰", "🤱", "👼", "🎅", "🤶", "🦸", "🦹", "🧙", "🧚", "🧛", "🧜", "🧝", "🧞", "🧟", "🚶", "🏃", "💃", "🕺", "🕴️", "👯", "🧗"],
    animals: ["🐶", "🐱", "🐭", "🐹", "🐰", "🦊", "🐻", "🐼", "🐨", "🐯", "🦁", "🐮", "🐷", "🐽", "🐸", "🐵", "🙈", "🙉", "🙊", "🐒", "🐔", "🐧", "🐦", "🐤", "🐣", "🐥", "🦆", "🦅", "🦉", "🦇", "🐺", "🐗", "🐴", "🦄", "🐝", "🐛", "🦋", "🐌", "🐞", "🐜", "🦟", "🦗", "🕷️", "🕸️", "🦂", "🐢", "🐍", "🦎", "🦖", "🦕", "🐙", "🦑", "🦐", "🦞", "🦀", "🐡", "🐠", "🐟", "🐬", "🐳", "🐋", "🦈", "🐊"],
    nature: ["🌵", "🎄", "🌲", "🌳", "🌴", "🌱", "🌿", "☘️", "🍀", "🎍", "🪴", "🎋", "🍃", "🍂", "🍁", "🍄", "🌾", "💐", "🌷", "🌹", "🥀", "🌺", "🌸", "🌼", "🌻", "🌞", "🌝", "🌛", "🌜", "🌚", "🌕", "🌖", "🌗", "🌘", "🌑", "🌒", "🌓", "🌔", "🌙", "🌎", "🌍", "🌏", "🪐", "💫", "⭐️", "🌟", "✨", "⚡️", "☄️", "💥", "🔥", "🌪️", "🌈", "☀️", "🌤️", "⛅️", "🌥️", "☁️", "🌦️", "🌧️", "⛈️", "🌩️", "❄️", "☃️", "⛄️", "🌬️", "💨", "💧", "💦", "☔️", "☂️", "🌊"],
    food: ["🍏", "🍎", "🍐", "🍊", "🍋", "🍌", "🍉", "🍇", "🍓", "🫐", "🍈", "🍒", "🍑", "🥭", "🍍", "🥥", "🥝", "🍅", "🍆", "🥑", "🥦", "🥬", "🥒", "🌶️", "🫑", "🌽", "🥕", "🫒", "🧄", "🧅", "🥔", "🍠", "🥐", "🥯", "🍞", "🥖", "🥨", "🧀", "🥚", "🍳", "🧈", "🥞", "🧇", "🥓", "🥩", "🍗", "🍖", "🦴", "🌭", "🍔", "🍟", "🍕", "🥪", "🥙", "🧆", "🌮", "🌯", "🥗", "🥘", "🥣", "🍝", "🍜", "🍲", "🍛", "🍣", "🍱", "🥟", "🍤", "🍙", "🍚", "🍘", "🍥", "🍦", "🥧", "🍰", "🎂", "🍮", "🍭", "🍬", "🍫", "🍿", "🍩", "🍪", "🍺", "🍻", "🥂", "🍷", "🥃", "🍸", "🍹", "☕️", "🍵", "🥤"],
    activities: ["⚽️", "🏀", "🏈", "⚾️", "🥎", "🎾", "🏐", "🏉", "🎱", "🪄", "🪅", "🪁", "🎯", "⛳️", "🏹", "🎣", "🤿", "🥊", "🥋", "⛸️", "🎿", "🛷", "🎮", "🕹️", "🎰", "🎲", "🧩", "🧸", "♠️", "♥️", "♦️", "♣️", "♟️", "🎭", "🖼️", "🎨", "🧵", "🪡", "🧶", "🪢"],
    objects: ["⌚️", "📱", "📲", "💻", "⌨️", "🖱️", "🖲️", "📷", "📸", "📹", "🎥", "📽️", "🎞️", "📞", "☎️", "📟", "📠", "📺", "📻", "🎙️", "🧭", "⏰", "🕰️", "⌛️", "⏳", "📡", "🔋", "🔌", "💡", "🔦", "🕯️", "🧯", "💸", "💵", "💴", "💶", "💷", "🪙", "💰", "💳", "💎", "⚖️", "🧰", "🔧", "🔨", "⚒️", "🛠️", "⛏️", "🪚", "🔩", "⚙️", "🧱", "⛓️", "🧲", "🔫", "💣", "🧨", "🪓", "🔪", "🗡️", "⚔️", "🛡️", "🚬", "⚰️", "🪦", "🏺", "🔮", "📿", "🧿", "💈", "⚗️", "🔬", "🩹", "🩺", "💊", "💉", "🩸", "🧬", "🧹", "🧺", "🧻", "🚽", "🚰", "🚿", "🛁", "🛀", "🧼", "🪥", "🪒", "🧽", "🪣", "🧴", "🛎️", "🔑", "🗝️", "🚪", "🪑", "🛋️", "🛏️", "🛌", "🎁", "🎈", "🎏", "🎀", "🎊", "🎉", "🧧", "✉️", "📩", "📨", "📧", "💌", "📥", "📤", "📦", "🏷️", "🪧", "🚚", "🚛", "🚜", "🏎️", "🏍️", "🛵", "🚲", "🛴", "🛹", "🛼", "⛽️", "🚨", "🚥", "🚦", "🛑", "🚧", "⚓️", "⛵️", "🛶", "🚤", "🚢", "✈️", "🚀", "🛸", "🧳"],
    symbols: ["❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🤎", "💔", "❣️", "💕", "💞", "💓", "💗", "💖", "💘", "💝", "💟", "☮️", "✝️", "☪️", "🕉️", "☸️", "✡️", "☯️", "☦️", "🛐", "⛎", "♈️", "♉️", "♊️", "♋️", "♌️", "♍️", "♎️", "♏️", "♐️", "♑️", "♒️", "♓️", "🆔", "⚛️", "☢️", "☣️", "📴", "📳", "🈶", "🈚️", "✴️", "🆚", "💮", "🉐", "㊙️", "㊗️", "🅰️", "🅱️", "🆎", "🆑", "🅾️", "🆘", "❌", "⭕️", "🛑", "⛔️", "📛", "🚫", "💯", "💢", "♨️", "❗️", "❕", "❓", "❔", "‼️", "⁉️", "⚠️", "🔱", "⚜️", "🔰", "♻️", "✅", "🌐", "Ⓜ️", "🌀", "💤", "🏧", "🚾", "♿️", "🅿️", "🛗", "🛂", "🛃", "🛄", "🛅", "🚹", "🚺", "🚼", "⚧️", "🚻", "🚮", "📶", "ℹ️", "🔤", "🔡", "🔠", "🆗", "🆙", "🆒", "🆕", "🆓", "0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟", "▶️", "⏸️", "⏹️", "⏺️", "⏭️", "⏮️", "⏩", "⏪", "⏫", "⏬", "➡️", "⬅️", "⬆️", "⬇️", "↗️", "↘️", "↙️", "↖️", "↕️", "↔️", "🔄", "🎵", "🎶", "➕", "➖", "➗", "✖️", "♾️", "💲", "™️", "©️", "®️", "✔️", "☑️", "🔘", "🔴", "🟠", "🟡", "🟢", "🔵", "🟣", "⚫️", "⚪️", "🟤", "🔺", "🔻", "🔸", "🔹", "🔶", "🔷", "▪️", "▫️", "⬛️", "⬜️", "📁", "📂", "📅", "📆", "🗒️", "🗓️", "📈", "📉", "📊", "📋", "📌", "📍", "📎", "🖇️", "📏", "📐", "✂️", "🗑️"],
    flags: ["🏁", "🚩", "🎌", "🏴", "🏳️", "🏳️‍🌈", "🏳️‍⚧️", "🏴‍☠️", "🇦🇺", "🇦🇹", "🇧🇪", "🇧🇷", "🇨🇦", "🇨🇭", "🇨🇳", "🇩🇪", "🇩🇰", "🇪🇸", "🇪🇺", "🇫🇮", "🇫🇷", "🇬🇧", "🇬🇷", "🇭🇰", "🇭🇺", "🇮🇩", "🇮🇪", "🇮🇱", "🇮🇳", "🇮🇹", "🇯🇵", "🇰🇷", "🇲🇽", "🇳🇱", "🇳🇴", "🇳🇿", "🇵🇱", "🇵🇹", "🇸🇪", "🇸🇬", "🇹🇷", "🇺🇦", "🇺🇸", "🇻🇳"]
  };

  // Обмежуємо початкову вибірку без пошуку, щоб не завантажувати ~1500 чанків одразу.
  const MAX_DISPLAY_ALL = 120;

  const filteredLucide = $derived(
    searchQuery.trim() === "" 
      ? (activeLucideCategory === "all" 
          ? lucideIconNames.slice(0, MAX_DISPLAY_ALL) 
          : (lucideCategories[activeLucideCategory] || []))
      : lucideIconNames.filter(name => name.toLowerCase().includes(searchQuery.toLowerCase())).slice(0, MAX_DISPLAY_ALL)
  );

  $effect(() => {
    if (!picker || activeTab !== "lucide") return;
    let cancelled = false;
    const missing = filteredLucide.filter((name) => !loadedIcons[name] && lucidePathByName.has(name));
    if (missing.length === 0) return;

    void Promise.all(
      missing.map(async (name) => {
        const path = lucidePathByName.get(name);
        if (!path) return null;
        try {
          const mod = await lucideIconModules[path]();
          return [name, mod.default] as const;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      const next: Record<string, Component<LucideProps>> = { ...loadedIcons };
      let changed = false;
      for (const entry of entries) {
        if (entry && !next[entry[0]]) {
          next[entry[0]] = entry[1];
          changed = true;
        }
      }
      if (changed) loadedIcons = next;
    });

    return () => {
      cancelled = true;
    };
  });

  const filteredEmojis = $derived(
    searchQuery.trim() === ""
      ? (emojiCategories[activeEmojiCategory] || [])
      : Object.values(emojiCategories).flat().filter(e => e.includes(searchQuery))
  );

  function handleSelect(icon: string) {
    if (picker) {
      picker.onSelect(icon);
      closeIconPicker();
    }
  }

  function handleClose() {
    closeIconPicker();
  }
</script>

<BaseModal 
  isOpen={!!picker} 
  onClose={handleClose}
  title={picker?.title || t.cards.icon}
  zIndex={3100}
  maxWidth="650px"
  testId="icon-picker-modal"
>
  <div class="picker-container">
    <!-- Main Tabs -->
    <div class="tabs" data-testid="icon-picker-tabs">
      <button 
        type="button"
        class="tab-btn" 
        class:active={activeTab === "lucide"} 
        onclick={() => { activeTab = "lucide"; searchQuery = ""; }}
        data-testid="tab-btn-lucide"
      >
        <Search size={16} />
        Lucide
      </button>
      <button 
        type="button"
        class="tab-btn" 
        class:active={activeTab === "emoji"} 
        onclick={() => { activeTab = "emoji"; searchQuery = ""; }}
        data-testid="tab-btn-emoji"
      >
        <Smile size={16} />
        Emoji
      </button>
      <button 
        type="button"
        class="tab-btn upload-btn" 
        onclick={async () => {
          const path = await iconService.pickAndSaveIcon();
          if (path) handleSelect(path);
        }}
        title="Upload from PC"
        data-testid="tab-btn-upload"
      >
        <Upload size={16} />
        Upload
      </button>
    </div>

    <!-- Search -->
    <SearchInput 
      bind:value={searchQuery} 
      placeholder={activeTab === "lucide" ? t.modals.searchIcons : t.modals.searchEmojis}
      testId="icon-search-input"
    />

    <!-- Sub-tabs (Categories) -->
    {#if searchQuery.trim() === ""}
      <div class="sub-tabs-container" data-testid="icon-picker-sub-tabs">
        <div class="sub-tabs">
          {#if activeTab === "lucide"}
            {#each Object.keys(lucideCategories) as cat}
              <button 
                type="button"
                class="sub-tab-btn" 
                class:active={activeLucideCategory === cat}
                onclick={() => activeLucideCategory = cat}
                data-testid="sub-tab-lucide-{cat}"
              >
                {cat.charAt(0).toUpperCase() + cat.slice(1)}
              </button>
            {/each}
          {:else}
            {#each Object.keys(emojiCategories) as cat}
              <button 
                type="button"
                class="sub-tab-btn" 
                class:active={activeEmojiCategory === cat}
                onclick={() => activeEmojiCategory = cat}
                data-testid="sub-tab-emoji-{cat}"
              >
                {cat.charAt(0).toUpperCase() + cat.slice(1)}
              </button>
            {/each}
          {/if}
        </div>
      </div>
    {/if}

    <!-- Content -->
    <div class="icons-grid-scroll" data-testid="icon-picker-scroll-area">
      {#if activeTab === "lucide"}
        <div class="icons-grid" data-testid="icons-grid-lucide">
          {#each filteredLucide as name}
            {@const IconComp = loadedIcons[name]}
            <button 
              type="button"
              class="icon-item" 
              class:selected={picker?.current === name}
              onclick={() => handleSelect(name)}
              title={name}
              data-testid={`btn-icon-item-${name}`}
            >
              {#if IconComp}
                <IconComp size={22} />
              {/if}
            </button>
          {/each}
        </div>
        {#if filteredLucide.length === 0}
          <div class="empty-state" data-testid="icon-picker-empty-lucide">{t.common.empty}</div>
        {/if}
      {:else}
        <div class="emoji-grid" data-testid="icons-grid-emoji">
          {#each filteredEmojis as emoji}
            <button 
              type="button"
              class="emoji-item" 
              class:selected={picker?.current === emoji}
              onclick={() => handleSelect(emoji)}
              data-testid={`btn-emoji-item-${emoji}`}
            >
              {emoji}
            </button>
          {/each}
        </div>
        {#if filteredEmojis.length === 0}
          <div class="empty-state" data-testid="icon-picker-empty-emoji">{t.common.empty}</div>
        {/if}
      {/if}
    </div>
  </div>
</BaseModal>

<style>
  .picker-container {
    display: flex;
    flex-direction: column;
    gap: 16px;
    height: 550px;
  }

  .tabs {
    display: flex;
    gap: 8px;
    padding: 4px;
    background: var(--color-surface-1);
    border-radius: 12px;
  }

  .tab-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 8px;
    border: none;
    background: transparent;
    color: var(--color-text-muted);
    font-weight: 600;
    font-size: 0.9rem;
    border-radius: 8px;
    cursor: pointer;
    transition: all 0.2s;
  }

  .tab-btn.active {
    background: var(--color-bg-secondary);
    color: var(--color-accent-violet);
    box-shadow: var(--shadow-sm);
  }

  .sub-tabs-container {
    max-height: 120px;
    overflow-y: auto;
    padding-right: 4px;
  }

  .sub-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .sub-tab-btn {
    padding: 6px 12px;
    border-radius: 20px;
    border: 1px solid var(--color-border);
    background: var(--color-surface-1);
    color: var(--color-text-secondary);
    font-size: 0.75rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.2s;
  }

  .sub-tab-btn:hover {
    background: var(--color-surface-2);
    border-color: var(--color-accent-violet);
  }

  .sub-tab-btn.active {
    background: var(--color-accent-violet);
    color: var(--color-on-violet);
    border-color: var(--color-accent-violet);
  }

  .icons-grid-scroll {
    flex: 1;
    overflow-y: auto;
    padding-right: 4px;
  }

  .icons-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(44px, 100%), 1fr));
    gap: 6px;
  }

  .icon-item {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 44px;
    background: var(--color-surface-1);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    cursor: pointer;
    transition: all 0.2s;
    color: var(--color-text-secondary);
  }

  .icon-item:hover {
    background: var(--color-surface-2);
    border-color: var(--color-accent-violet);
    color: var(--color-accent-violet);
    transform: scale(1.05);
  }

  .icon-item.selected {
    background: color-mix(in srgb, var(--color-accent-violet) 15%, transparent);
    border-color: var(--color-accent-violet);
    color: var(--color-accent-violet);
    box-shadow: 0 0 0 2px var(--color-accent-violet);
  }

  .emoji-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(54px, 100%), 1fr));
    gap: 8px;
  }

  .emoji-item {
    font-size: 1.8rem;
    height: 60px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-surface-1);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    cursor: pointer;
    transition: all 0.2s;
  }

  .emoji-item:hover {
    background: var(--color-surface-2);
    transform: scale(1.1);
  }

  .emoji-item.selected {
    background: color-mix(in srgb, var(--color-accent-violet) 15%, transparent);
    border-color: var(--color-accent-violet);
    box-shadow: 0 0 0 2px var(--color-accent-violet);
  }

  .empty-state {
    text-align: center;
    padding: 40px;
    color: var(--color-text-muted);
    font-style: italic;
  }
</style>
