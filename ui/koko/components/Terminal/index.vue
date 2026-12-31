<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { connectorSessionKey } from "@jumpserver/connectors-core";

import KokoSearchInput from "#koko/components/SearchInput/index.vue";
import KokoTerminalScrollToBottom from "#koko/components/Terminal/ScrollToBottom.vue";
import { TerminalMittEvent } from "#koko/composables/terminal/protocol";
import { getKokoTerminalAiSession, isKokoTerminalAiAvailable } from "#koko/composables/terminal/useTerminalAiSessions";
import { useKokoTerminalEvents } from "#koko/composables/terminal/useTerminalEvents";
import { useKokoTerminalSocket } from "#koko/composables/terminal/useTerminalSocket";
import { isMacTerminalPlatform } from "#koko/constants/keyboard";
import { useKokoHostAdapter } from "#koko/host";
import { workspaceAiEnabled } from "~/shared/aiAvailability";
import { completionSourceOptions } from "~/shared/terminalCompletion";
import { useUserInfoStore } from "~/store/modules/userInfo";

const showSearchInput = ref(false);
const searchInputRef = useTemplateRef<InstanceType<typeof KokoSearchInput>>("searchInput");
const { t } = useI18n();
const shortcuts = useAppShortcuts();
const { terminalCompletionMode, setTerminalCompletionMode, terminalCompletionSources, setTerminalCompletionSource } =
  useSettingManager();
const host = useKokoHostAdapter();
const sessionContext = inject(connectorSessionKey, null);
const { onMittEvent } = useKokoTerminalEvents();
const {
  x11,
  focusTerminal,
  commandSuggestions,
  connectionError,
  containerRef,
  canUseClipboard,
  contextMenuPosition,
  contextMenuVisible,
  copySelection,
  pasteClipboard,
  quickPasteEnabled,
  validateClipboardText,
  searchAddon,
  selectionText,
  terminal,
  zmodem
} = useKokoTerminalSocket((id, event) => !shortcuts.blocked(event) && shortcuts.matches(id, event));
const { uploadOpen, fileInfo, confirmUpload, cancelUpload } = zmodem;
const suggestionMenu = computed<DropdownMenuItem[]>(() => [
  { type: "label", label: t("Setting.CompletionDisplay") },
  {
    type: "checkbox",
    label: t("Setting.CompletionInline"),
    checked: terminalCompletionMode.value === "inline",
    onUpdateChecked: (checked) => {
      if (checked) setTerminalCompletionMode("inline");
    }
  },
  {
    type: "checkbox",
    label: t("Setting.CompletionList"),
    checked: terminalCompletionMode.value === "list",
    onUpdateChecked: (checked) => {
      if (checked) setTerminalCompletionMode("list");
    }
  },
  { type: "separator" },
  { type: "label", label: t("Setting.CompletionSources") },
  ...completionSourceOptions.map(({ value, label }) => ({
    type: "checkbox" as const,
    label: t(label),
    checked: terminalCompletionSources.value[value] !== false,
    onUpdateChecked: (checked: boolean) => setTerminalCompletionSource(value, checked)
  })),
  { type: "separator" },
  { label: t("Common.Close"), onSelect: () => commandSuggestions.close() },
  { label: t("Setting.DisableCompletionForSession"), onSelect: () => commandSuggestions.disableForSession() }
]);
const tabId = computed(() => unref(sessionContext)?.tabId || "");
const suggestionListRef = shallowRef<HTMLElement | null>(null);
const x11Screen = useTemplateRef<HTMLElement>("x11Screen");
const minimized = shallowRef(false);
const watchingX11 = computed(() => x11.value?.viewOnly && !minimized.value);

watchPostEffect(() => {
  // Chromium can defer removing focus from an inert subtree until the next paint.
  if (watchingX11.value) terminal.value?.blur();
});

watchPostEffect((cleanup) => {
  if (!x11Screen.value || !x11.value) return;
  minimized.value = false;
  cleanup(x11.value.close);
  void x11.value.attach(x11Screen.value, containerRef.value, { canUseClipboard, validateClipboardText });
});

function toggleX11() {
  minimized.value = !minimized.value;
  nextTick(() => (minimized.value ? focusTerminal() : x11.value?.focus?.()));
}

watch(commandSuggestions.selectedIndex, (index) => {
  nextTick(() => {
    suggestionListRef.value
      ?.querySelector<HTMLElement>(`[data-suggestion-index="${index}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });
});

const historySearchOpen = ref(false);
const suggestionSourceLabels = computed(() => ({
  ask: "→",
  ai: t("TerminalAi.Title"),
  history: t("koko.terminal.commandSuggestionHistory"),
  snippet: t("koko.terminal.commandSuggestionSnippet"),
  spec: t("koko.terminal.commandSuggestionSpec"),
  catalog: t("koko.terminal.commandSuggestionCatalog")
}));
const riskLabels = computed(() => ({
  low: t("RightPanel.AIRiskLow"),
  medium: t("RightPanel.AIRiskMedium"),
  high: t("RightPanel.AIRiskHigh")
}));
const suggestionHint = computed(() =>
  t("koko.terminal.commandSuggestionHint", {
    word: isMacTerminalPlatform() ? "⌥→" : "Ctrl+→"
  })
);
const historySearchGroups = computed(() => {
  const insert = (command: string) => {
    historySearchOpen.value = false;
    commandSuggestions.insert(command);
  };
  return [
    {
      id: "history",
      label: t("koko.terminal.commandSuggestionHistory"),
      items: commandSuggestions.history.value.map((command) => ({
        label: command,
        icon: "i-lucide-history",
        onSelect: () => insert(command)
      }))
    },
    {
      id: "snippets",
      label: t("koko.terminal.commandSuggestionSnippet"),
      items: commandSuggestions.snippets.value.map((snippet) => ({
        label: snippet.command,
        suffix: snippet.name,
        icon: "i-lucide-scroll-text",
        onSelect: () => insert(snippet.command)
      }))
    }
  ].filter((group) => group.items.length);
});

/** The unaccepted rest of the selected suggestion, split into rows of terminal cells. */
const ghostRows = computed(() => {
  const ghost = commandSuggestions.ghost.value;
  if (!ghost) return [];
  const chars = Array.from(`${ghost.text} →`);
  const rows: Array<{ x: number; y: number; chars: string[] }> = [];
  let x = ghost.x;
  let y = ghost.y;
  let index = 0;
  // ponytail: one cell per character; wide CJK glyphs drift until cells are measured with xterm's unicode service.
  while (index < chars.length && y < ghost.rows) {
    if (x >= ghost.cols) {
      x = 0;
      y += 1;
      continue;
    }
    const count = Math.min(ghost.cols - x, chars.length - index);
    rows.push({ x, y, chars: chars.slice(index, index + count) });
    index += count;
    x += count;
  }
  return rows;
});

function openHistorySearch() {
  if (unref(sessionContext)?.wsQuery?.type === "monitor") return;
  commandSuggestions.invalidate();
  historySearchOpen.value = true;
}

function closeContextMenu() {
  contextMenuVisible.value = false;
}

function openSearch() {
  showSearchInput.value = true;
  nextTick(() => searchInputRef.value?.focus());
}

const { requestTerminalPrompt, openAi } = useAiPanel();
const { setActivePane } = useWorkspaceTabs();
const userInfo = useUserInfoStore();
const canAskAboutSelection = computed(
  () =>
    !quickPasteEnabled.value &&
    workspaceAiEnabled.value &&
    Boolean(selectionText.value.trim()) &&
    canUseClipboard("copy") &&
    isKokoTerminalAiAvailable(tabId.value)
);

function askAboutSelection() {
  const text = selectionText.value;
  const session = getKokoTerminalAiSession(tabId.value);
  if (!session || !canAskAboutSelection.value || !validateClipboardText("copy", text)) return;
  closeContextMenu();
  setActivePane(tabId.value);
  const quote = text
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  requestTerminalPrompt(session.paneId, `${t("TerminalAi.ExplainOutput")}\n\n${quote}`, {
    draftOnly: true,
    resourceId: session.agent.state.resourceSessionId,
    agentId: session.agent.state.agentSessionId,
    loginContext: JSON.stringify([userInfo.currentSite, userInfo.currentAccountId, userInfo.orgId])
  });
  openAi();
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
  ...(canAskAboutSelection.value
    ? [{ label: t("TerminalAi.AskSelection"), icon: "i-lucide-sparkles", onSelect: askAboutSelection }]
    : []),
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
    label: t("Setting.TerminalCommandSuggestions"),
    icon: "i-lucide-list",
    disabled: !commandSuggestions.enabled.value || unref(sessionContext)?.wsQuery?.type === "monitor",
    onSelect: () => {
      closeContextMenu();
      commandSuggestions.openManually();
    }
  },
  {
    label: t("koko.terminal.historySearch"),
    icon: "i-lucide-history",
    kbds: shortcuts.kbds("terminalHistorySearch"),
    disabled: unref(sessionContext)?.wsQuery?.type === "monitor",
    onSelect: () => {
      closeContextMenu();
      openHistorySearch();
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
onMittEvent(TerminalMittEvent.OpenHistorySearch, openHistorySearch);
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

  <UModal
    v-model:open="historySearchOpen"
    :title="$t('koko.terminal.historySearch')"
    :ui="{ content: 'sm:max-w-2xl', body: 'p-0 sm:p-0' }"
  >
    <template #content>
      <UCommandPalette
        :groups="historySearchGroups"
        :placeholder="$t('koko.terminal.historySearchPlaceholder')"
        :fuse="{ resultLimit: 100, fuseOptions: { keys: ['label', 'suffix'], ignoreLocation: true, threshold: 0.3 } }"
        :ui="{ itemLabelBase: 'font-ui-mono text-xs', itemLabelSuffix: 'text-2xs' }"
        class="h-96"
        close
        @update:open="(open: boolean) => !open && (historySearchOpen = false)"
      >
        <template #empty>
          <div class="py-6 text-center text-sm text-muted">{{ $t("koko.terminal.historySearchEmpty") }}</div>
        </template>
      </UCommandPalette>
    </template>
  </UModal>

  <div class="relative h-full w-full min-h-0">
    <div
      id="terminal-container"
      ref="containerRef"
      :inert="watchingX11"
      class="h-full w-full min-h-0"
      :class="{ 'overflow-x-auto': unref(sessionContext)?.wsQuery?.type === 'monitor' }"
      :data-command-suggestions="commandSuggestions.open.value || commandSuggestions.ghost.value ? 'open' : undefined"
      @focusin="!minimized && x11?.focus?.()"
    />
    <div
      v-if="ghostRows.length && commandSuggestions.ghost.value"
      aria-hidden="true"
      class="terminal-suggestion-ghost pointer-events-none absolute z-[1] overflow-hidden whitespace-pre"
      :style="{
        left: `${commandSuggestions.ghost.value.left}px`,
        top: `${commandSuggestions.ghost.value.top}px`,
        width: `${commandSuggestions.ghost.value.cols * commandSuggestions.ghost.value.cellWidth}px`,
        height: `${commandSuggestions.ghost.value.rows * commandSuggestions.ghost.value.cellHeight}px`,
        fontFamily: commandSuggestions.ghost.value.fontFamily,
        fontSize: `${commandSuggestions.ghost.value.fontSize}px`,
        lineHeight: `${commandSuggestions.ghost.value.cellHeight}px`,
        color: commandSuggestions.ghost.value.color || undefined
      }"
    >
      <div
        v-for="row in ghostRows"
        :key="row.y"
        class="absolute flex translate-y-px"
        :style="{
          left: `${row.x * commandSuggestions.ghost.value.cellWidth}px`,
          top: `${row.y * commandSuggestions.ghost.value.cellHeight}px`,
          height: `${commandSuggestions.ghost.value.cellHeight}px`
        }"
      >
        <span
          v-for="(char, index) in row.chars"
          :key="index"
          class="flex-none"
          :style="{ width: `${commandSuggestions.ghost.value.cellWidth}px` }"
        >
          {{ char }}
        </span>
      </div>
    </div>
    <div
      v-if="commandSuggestions.open.value"
      ref="suggestionListRef"
      role="listbox"
      :aria-label="t('koko.terminal.commandSuggestions')"
      class="terminal-command-suggestions absolute z-60 flex flex-col"
      :style="{
        left: `${commandSuggestions.position.value.left}px`,
        top:
          commandSuggestions.position.value.bottom === 'auto' ? `${commandSuggestions.position.value.top}px` : 'auto',
        bottom: commandSuggestions.position.value.bottom,
        width: `${commandSuggestions.position.value.maxWidth}px`
      }"
    >
      <div class="min-h-0 flex-1 overflow-y-auto py-1">
        <button
          v-for="(suggestion, index) in commandSuggestions.suggestions.value"
          :key="`${suggestion.source}:${suggestion.command}`"
          type="button"
          role="option"
          :disabled="commandSuggestions.listUpdatePending.value"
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
            <small
              v-if="suggestion.source === 'ai' || suggestion.description"
              class="block truncate"
              :title="suggestion.description || suggestion.label"
            >
              {{ suggestion.description || suggestion.label }}
            </small>
          </span>
          <span class="max-w-[40%] shrink-0 truncate font-sans text-3xs text-muted">
            {{
              suggestion.risk
                ? riskLabels[suggestion.risk]
                : suggestion.label || suggestionSourceLabels[suggestion.source]
            }}
          </span>
        </button>
      </div>
      <div
        class="terminal-command-suggestions-hint flex shrink-0 items-center justify-between gap-1 px-2.5 py-1 text-3xs text-muted"
      >
        <span role="status" class="min-w-0 truncate">
          {{
            commandSuggestions.aiStatus.value === "loading"
              ? t("RightPanel.AIResponding")
              : commandSuggestions.aiStatus.value === "failed"
                ? t("TerminalAi.SuggestionFailed", { shortcut: "→" })
                : commandSuggestions.aiStatus.value === "empty"
                  ? t("TerminalAi.NoSuggestions")
                  : suggestionHint
          }}
        </span>
        <UDropdownMenu :items="suggestionMenu">
          <UButton
            icon="i-lucide-settings"
            size="xs"
            color="neutral"
            variant="ghost"
            :aria-label="t('Setting.TerminalCommandSuggestions')"
            :title="t('Setting.TerminalCommandSuggestions')"
          />
        </UDropdownMenu>
      </div>
    </div>
    <KokoTerminalScrollToBottom v-if="!connectionError" :terminal="terminal" />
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
    <div v-if="x11" class="absolute z-50 flex flex-col" :class="minimized ? 'right-2 top-2' : 'inset-0 bg-default'">
      <UButton
        class="self-end"
        color="neutral"
        variant="soft"
        size="sm"
        icon="i-lucide-monitor"
        :label="t('koko.terminal.X11Display')"
        :trailing-icon="minimized ? 'i-lucide-maximize-2' : 'i-lucide-minimize-2'"
        :aria-expanded="!minimized"
        :title="minimized ? t('ToolTips.Maximize') : t('ToolTips.Minimize')"
        @click="toggleX11"
      />
      <div v-show="!minimized" ref="x11Screen" class="min-h-0 flex-1 overflow-hidden" />
    </div>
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

.terminal-command-suggestions-hint {
  border-top: 1px solid var(--app-border);
}

.terminal-suggestion-ghost {
  color: var(--terminal-foreground, var(--app-fg));
  opacity: 0.45;
}

.terminal-command-suggestion:hover,
.terminal-command-suggestion-active {
  background: var(--app-selected-soft);
  color: var(--app-fg);
}
</style>
