<script setup lang="ts">
import type { Snippet } from "~/composables/useSnippets";
import {
  resolveTerminalCommandProfile,
  terminalCommandAssetHistoryScope
} from "#koko/composables/terminal/terminalCommandSuggestions";
import {
  getAuthenticatedTerminalCommandHistoryScope,
  loadTerminalCommandHistory,
  subscribeTerminalCommandHistory
} from "~/composables/useTerminalCommandHistory";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { writeClipboardText } from "~/utils/clipboard";
import { snippetMatchesTerminalProfile } from "~/utils/snippetVariables";

type CommandsView = "snippets" | "history";

const { t } = useI18n();
const toast = useToast();
const { addErrorToast } = useErrorToast();
const { activeTab, activePaneId } = useWorkspaceTabs();
const { currentSite, currentUser, loggedIn } = storeToRefs(useUserInfoStore());
const { snippets, loading: snippetsLoading, load: loadSnippets } = useSnippets();
const writeSnippet = useTerminalSnippetWriter();
const view = useState<CommandsView>("right-panel-commands-view", () => "snippets");
const search = ref("");
const history = ref<string[]>([]);

const pane = computed(() => {
  const tab = activeTab.value;
  return tab?.panes.find((item) => item.id === activePaneId.value) || tab;
});
const profile = computed(() =>
  resolveTerminalCommandProfile({
    protocol: pane.value?.protocol,
    assetPlatform: pane.value?.assetPlatform,
    assetType: pane.value?.assetType,
    assetCategory: pane.value?.assetCategory
  })
);
const snippetsEnabled = computed(() => currentUser.value?.commandExecutionEnabled === true);
const activeView = computed<CommandsView>(() => (snippetsEnabled.value ? view.value : "history"));
const viewItems = computed(() => [
  ...(snippetsEnabled.value
    ? [{ label: t("RightPanel.CommandsSnippets"), value: "snippets", icon: "i-lucide-scroll-text" }]
    : []),
  { label: t("RightPanel.CommandsHistory"), value: "history", icon: "i-lucide-history" }
]);
const historyScope = computed(() =>
  terminalCommandAssetHistoryScope(
    getAuthenticatedTerminalCommandHistoryScope({
      authenticated: loggedIn.value,
      site: currentSite.value,
      userId: currentUser.value?.userId || ""
    }),
    pane.value?.assetId
  )
);
const query = computed(() => search.value.trim().toLocaleLowerCase());
const visibleSnippets = computed(() =>
  snippets.value.filter(
    (snippet) =>
      snippetMatchesTerminalProfile(snippet.module.value, profile.value) &&
      (!query.value ||
        [snippet.name, snippet.args, snippet.comment].some((text) => text.toLocaleLowerCase().includes(query.value)))
  )
);
const visibleHistory = computed(() =>
  query.value ? history.value.filter((command) => command.toLocaleLowerCase().includes(query.value)) : history.value
);
const connected = computed(() => pane.value?.status === "connected");

watch(
  [historyScope, profile],
  ([scope, currentProfile], _previous, onCleanup) => {
    history.value = [];
    if (!scope) return;
    let disposed = false;
    void loadTerminalCommandHistory(scope, currentProfile).then((loaded) => {
      if (!disposed) history.value = loaded;
    });
    const stop = subscribeTerminalCommandHistory(scope, currentProfile, (next) => (history.value = next));
    onCleanup(() => {
      disposed = true;
      stop();
    });
  },
  { immediate: true }
);

watch(
  [snippetsEnabled, activeView],
  ([enabled, current]) => {
    if (enabled && current === "snippets" && !snippets.value.length) void loadSnippets().catch(() => {});
  },
  { immediate: true }
);

function writeCommand(command: Snippet | string, run: boolean) {
  const paneId = pane.value?.id;
  if (paneId && connected.value) void writeSnippet(command, paneId, run);
}

async function copy(text: string) {
  try {
    await writeClipboardText(text);
    toast.add({ title: t("Common.CopySuccess"), color: "success", duration: 1200 });
  } catch (error) {
    addErrorToast({ title: t("Common.CopyFailed"), error, icon: "i-lucide-circle-alert" });
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="flex shrink-0 flex-col gap-2 px-3 py-2">
      <div
        v-if="viewItems.length > 1"
        role="radiogroup"
        :aria-label="t('RightPanel.Commands')"
        class="flex flex-wrap gap-1"
      >
        <label v-for="item in viewItems" :key="item.value" class="cursor-pointer">
          <input
            v-model="view"
            type="radio"
            name="right-panel-command-source"
            :value="item.value"
            class="peer sr-only"
          />
          <span
            class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-(--app-text-muted) peer-checked:bg-(--app-state-selected) peer-checked:text-(--app-fg) peer-focus-visible:outline-2 peer-focus-visible:outline-(--app-focus-ring)"
          >
            <UIcon :name="item.icon" class="size-3.5" />
            {{ item.label }}
          </span>
        </label>
      </div>
      <UInput
        v-model="search"
        size="xs"
        icon="i-lucide-search"
        :placeholder="t('RightPanel.CommandsSearch')"
        class="w-full"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto pb-2">
      <template v-if="activeView === 'snippets'">
        <div v-if="snippetsLoading && !snippets.length" class="flex justify-center py-6">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-muted" />
        </div>
        <UEmpty
          v-else-if="!visibleSnippets.length"
          icon="i-lucide-scroll-text"
          size="sm"
          variant="naked"
          class="py-6"
          :title="t('RightPanel.CommandsSnippetsEmpty')"
        />
        <div
          v-for="snippet in visibleSnippets"
          :key="snippet.id"
          class="commands-row group flex items-center gap-1.5 px-3 py-1.5"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 cursor-default flex-col text-left disabled:opacity-50"
            :title="t('RightPanel.CommandsInsert')"
            :disabled="!connected"
            @click="writeCommand(snippet, false)"
          >
            <span class="truncate text-[11px] font-medium">{{ snippet.name }}</span>
            <span class="truncate font-ui-mono text-[10px] text-muted">{{ snippet.args }}</span>
          </button>
          <div class="commands-row-actions flex shrink-0 items-center gap-0.5">
            <UTooltip :text="t('RightPanel.CommandsRun')" :delay-duration="120">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-play"
                class="size-6 justify-center p-0"
                :aria-label="t('RightPanel.CommandsRun')"
                :disabled="!connected"
                @click="writeCommand(snippet, true)"
              />
            </UTooltip>
            <UTooltip :text="t('Common.CopyOnly')" :delay-duration="120">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-copy"
                class="size-6 justify-center p-0"
                :aria-label="t('Common.CopyOnly')"
                @click="copy(snippet.args)"
              />
            </UTooltip>
          </div>
        </div>
      </template>

      <template v-else>
        <UEmpty
          v-if="!visibleHistory.length"
          icon="i-lucide-history"
          size="sm"
          variant="naked"
          class="py-6"
          :title="t('RightPanel.CommandsHistoryEmpty')"
        />
        <div
          v-for="command in visibleHistory"
          :key="command"
          class="commands-row group flex items-center gap-1.5 px-3 py-1"
        >
          <button
            type="button"
            class="min-w-0 flex-1 cursor-default truncate text-left font-ui-mono text-[11px] disabled:opacity-50"
            :title="command"
            :disabled="!connected"
            @click="writeCommand(command, false)"
          >
            {{ command }}
          </button>
          <div class="commands-row-actions flex shrink-0 items-center gap-0.5">
            <UTooltip :text="t('RightPanel.CommandsRun')" :delay-duration="120">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-play"
                class="size-6 justify-center p-0"
                :aria-label="t('RightPanel.CommandsRun')"
                :disabled="!connected"
                @click="writeCommand(command, true)"
              />
            </UTooltip>
            <UTooltip :text="t('Common.CopyOnly')" :delay-duration="120">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-copy"
                class="size-6 justify-center p-0"
                :aria-label="t('Common.CopyOnly')"
                @click="copy(command)"
              />
            </UTooltip>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.commands-row:hover {
  background: var(--app-selected-soft);
}

.commands-row-actions {
  opacity: 0.4;
  transition: opacity 140ms ease;
}

.commands-row:hover .commands-row-actions,
.commands-row:focus-within .commands-row-actions {
  opacity: 1;
}
</style>
