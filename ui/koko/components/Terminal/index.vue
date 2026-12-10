<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";

import { connectorSessionKey } from "@jumpserver/connectors-core";
import KokoSearchInput from "#koko/components/SearchInput/index.vue";
import { TerminalMittEvent } from "#koko/composables/terminal/protocol";
import { useKokoTerminalEvents } from "#koko/composables/terminal/useTerminalEvents";
import { useKokoTerminalSocket } from "#koko/composables/terminal/useTerminalSocket";
import { useKokoHostAdapter } from "#koko/host";

const showSearchInput = ref(false);
const searchInputRef = useTemplateRef<InstanceType<typeof KokoSearchInput>>("searchInput");
const { t } = useI18n();
const shortcuts = useAppShortcuts();
const host = useKokoHostAdapter();
const sessionContext = inject(connectorSessionKey, null);
const { onMittEvent } = useKokoTerminalEvents();
const {
  commandSuggestions,
  connectionError,
  containerRef,
  canUseClipboard,
  contextMenuPosition,
  contextMenuVisible,
  copySelection,
  pasteClipboard,
  searchAddon,
  selectionText,
  zmodem
} = useKokoTerminalSocket((event) => !shortcuts.blocked(event) && shortcuts.matches("terminalSearch", event));
const { uploadOpen, fileInfo, confirmUpload, cancelUpload } = zmodem;
const tabId = computed(() => unref(sessionContext)?.tabId || "");
const riskLabels = computed(() => ({
  low: t("RightPanel.AIRiskLow"),
  medium: t("RightPanel.AIRiskMedium"),
  high: t("RightPanel.AIRiskHigh")
}));
const suggestionListRef = shallowRef<HTMLElement | null>(null);

watch(commandSuggestions.selectedIndex, (index) => {
  nextTick(() => {
    suggestionListRef.value
      ?.querySelector<HTMLElement>(`[data-suggestion-index="${index}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });
});

function closeContextMenu() {
  contextMenuVisible.value = false;
}

function openSearch() {
  showSearchInput.value = true;
  nextTick(() => searchInputRef.value?.focus());
}

const contextMenuItems = computed<DropdownMenuItem[]>(() => [
  {
    label: t("koko.actions.copy"),
    icon: "i-lucide-copy",
    disabled: !selectionText.value || !canUseClipboard("copy"),
    onSelect: () => {
      closeContextMenu();
      void copySelection();
    }
  },
  {
    label: t("koko.actions.paste"),
    icon: "i-lucide-clipboard-paste",
    disabled: !canUseClipboard("paste"),
    onSelect: () => {
      closeContextMenu();
      void pasteClipboard();
    }
  },
  { type: "separator" as const },
  {
    label: t("Operation.Search"),
    icon: "i-lucide-search",
    kbds: shortcuts.kbds("terminalSearch"),
    disabled: !searchAddon.value,
    onSelect: () => {
      closeContextMenu();
      openSearch();
    }
  },
  {
    label: t("koko.terminal.splitVertically"),
    icon: "i-lucide-columns-2",
    disabled: !tabId.value || !host.canSplitSession(tabId.value, "vertical"),
    onSelect: () => {
      closeContextMenu();
      host.splitSession(tabId.value, "vertical");
    }
  },
  {
    label: t("koko.terminal.splitHorizontally"),
    icon: "i-lucide-rows-2",
    disabled: !tabId.value || !host.canSplitSession(tabId.value, "horizontal"),
    onSelect: () => {
      closeContextMenu();
      host.splitSession(tabId.value, "horizontal");
    }
  }
]);

onMittEvent(TerminalMittEvent.OpenSearch, openSearch);
</script>

<template>
  <KokoSearchInput
    v-if="showSearchInput && searchAddon"
    ref="searchInput"
    :search-addon="searchAddon"
    @close="showSearchInput = false"
  />

  <UModal
    v-model:open="uploadOpen"
    :title="$t('koko.terminal.uploadTitle')"
    :dismissible="false"
    :ui="{ footer: 'justify-end gap-2' }"
    @update:open="(open) => !open && cancelUpload()"
  >
    <template #body>
      <UFileUpload
        :model-value="fileInfo"
        icon="i-lucide-upload"
        :label="$t('koko.terminal.uploadTips')"
        layout="list"
        class="w-full min-h-40"
        @update:model-value="(file) => (fileInfo = file ?? null)"
      />
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" @click="cancelUpload">
        {{ $t("koko.actions.cancel") }}
      </UButton>
      <UButton color="primary" @click="confirmUpload">
        {{ $t("koko.actions.upload") }}
      </UButton>
    </template>
  </UModal>

  <div class="relative h-full w-full min-h-0">
    <div
      id="terminal-container"
      ref="containerRef"
      class="h-full w-full min-h-0"
      :class="{ 'overflow-x-auto': unref(sessionContext)?.wsQuery?.type === 'monitor' }"
    />
    <div
      v-if="commandSuggestions.open.value"
      ref="suggestionListRef"
      role="listbox"
      :aria-label="t('koko.terminal.commandSuggestions')"
      class="terminal-command-suggestions absolute z-60 overflow-y-auto py-1"
      :style="{
        left: `${commandSuggestions.position.value.left}px`,
        top:
          commandSuggestions.position.value.bottom === 'auto' ? `${commandSuggestions.position.value.top}px` : 'auto',
        bottom: commandSuggestions.position.value.bottom,
        width: `${commandSuggestions.position.value.maxWidth}px`
      }"
    >
      <button
        v-for="(suggestion, index) in commandSuggestions.suggestions.value"
        :key="`${suggestion.source}:${suggestion.command}`"
        type="button"
        role="option"
        :aria-selected="index === commandSuggestions.selectedIndex.value"
        :data-suggestion-index="index"
        class="terminal-command-suggestion flex w-full items-center justify-between gap-3 px-2.5 py-1.5 text-left font-ui-mono text-xs"
        :class="{ 'terminal-command-suggestion-active': index === commandSuggestions.selectedIndex.value }"
        @mouseenter="commandSuggestions.select(index)"
        @mousedown.prevent
        @click="commandSuggestions.accept(index)"
      >
        <span class="min-w-0 truncate">
          {{
            suggestion.source === "ask"
              ? t("TerminalAi.AskCommand", { question: suggestion.command })
              : suggestion.command
          }}
          <small v-if="suggestion.label" class="block truncate" :title="suggestion.label">{{ suggestion.label }}</small>
        </span>
        <span class="shrink-0 font-sans text-[10px] text-muted">
          {{
            suggestion.source === "ask"
              ? "→"
              : suggestion.risk
                ? riskLabels[suggestion.risk]
                : suggestion.source === "history"
                  ? t("koko.terminal.commandSuggestionHistory")
                  : t("koko.terminal.commandSuggestionCatalog")
          }}
        </span>
      </button>
      <div v-if="commandSuggestions.aiStatus.value !== 'idle'" role="status" class="px-2.5 py-1 text-xs text-muted">
        {{
          commandSuggestions.aiStatus.value === "loading"
            ? t("RightPanel.AIResponding")
            : commandSuggestions.aiStatus.value === "failed"
              ? t("TerminalAi.SuggestionFailed", { shortcut: "→" })
              : t("TerminalAi.NoSuggestions")
        }}
      </div>
    </div>
    <UDropdownMenu
      :open="contextMenuVisible"
      :items="contextMenuItems"
      size="sm"
      :content="{ align: 'start', side: 'bottom' }"
      @update:open="(open) => (contextMenuVisible = open)"
    >
      <div
        class="pointer-events-none fixed size-px"
        :style="{ left: `${contextMenuPosition.x}px`, top: `${contextMenuPosition.y}px` }"
      />
    </UDropdownMenu>
    <div
      v-if="connectionError"
      class="absolute inset-0 grid place-items-center bg-default px-6 text-center text-sm text-muted"
    >
      <div class="flex max-w-md flex-col items-center gap-2">
        <UIcon name="i-lucide-circle-alert" class="size-5 text-error" />
        <div>{{ connectionError }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* FitAddon 会扣除 xterm 根元素的 padding；不要把留白放到内部滚动层，否则会撑出额外空隙 */
#terminal-container {
  background: var(--terminal-background);
  --xterm-scrollbar-top: 4px;
  --xterm-scrollbar-bottom: 4px;
}

#terminal-container :deep(.terminal) {
  height: 100%;
  /* xterm 另行预留滚动条宽度，右侧只补少量留白。 */
  padding: 8px 2px 4px 8px;
}

.terminal-command-suggestions {
  max-height: 224px;
  border: 1px solid var(--app-border);
  border-radius: 8px;
  background: var(--app-surface-overlay);
  color: var(--app-fg);
  box-shadow: var(--theme-shadow-soft);
}

.terminal-command-suggestion:hover,
.terminal-command-suggestion-active {
  background: var(--app-selected-soft);
  color: var(--app-fg);
}
</style>
