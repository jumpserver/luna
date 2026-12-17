<script setup lang="ts">
import type { SessionShareAdapter, SessionShareUser } from "@jumpserver/connectors-core";
import { useKokoSessionAdapter } from "#koko";
import { getLionWorkspaceSession } from "@/lion/workspaces/useLionWorkspaceSessionRegistry";

const props = defineProps<{
  disabled?: boolean;
}>();

const { t } = useI18n();
const { activePaneId, activeTab } = useWorkspaceTabs();
const activeSessionId = computed(() => {
  const tab = activeTab.value;
  return tab?.panes.find((pane) => pane.id === activePaneId.value)?.id || tab?.id || "";
});
const kokoAdapter = useKokoSessionAdapter(activeSessionId);
const adapter = computed<SessionShareAdapter>(
  () => getLionWorkspaceSession(activeSessionId.value)?.share || kokoAdapter
);
const onlineUsers = computed(() => adapter.value.onlineUsers.value);
const shareInfo = computed(() => adapter.value.shareInfo.value);
const userOptions = computed(() => adapter.value.userOptions.value);
const hasMoreUsers = computed(() => adapter.value.hasMoreUsers.value);

const shareModalOpen = ref(false);
const shareUserMenuOpen = ref(false);
const searchLoading = ref(false);
const showLinkResult = ref(false);
const searchQuery = ref("");
const selectedUserIds = ref<string[]>([]);
const selectedUsers = ref<Record<string, SessionShareUser>>({});

const shareLinkRequest = reactive({
  expiredTime: 10,
  actionPerm: "writable" as "writable" | "readonly"
});

const expiredOptions = [
  { label: t("RightPanel.ExpiredMinutes", { count: 1 }), value: 1 },
  { label: t("RightPanel.ExpiredMinutes", { count: 5 }), value: 5 },
  { label: t("RightPanel.ExpiredMinutes", { count: 10 }), value: 10 },
  { label: t("RightPanel.ExpiredMinutes", { count: 20 }), value: 20 },
  { label: t("RightPanel.ExpiredHour", { count: 1 }), value: 60 }
];

const actionPermOptions: Array<{ label: string; value: "writable" | "readonly" }> = [
  { label: t("RightPanel.Writable"), value: "writable" },
  { label: t("RightPanel.ReadOnly"), value: "readonly" }
];
const actionPermTabsUi = {
  root: "w-full",
  list: "w-full bg-[var(--app-surface-canvas)] p-1 ring-1 ring-[var(--app-border)]",
  indicator: "bg-[var(--app-state-hover-strong)] shadow-sm",
  trigger: "flex-1 px-3 data-[state=active]:text-highlighted focus-visible:outline-[var(--app-focus-ring)]"
};
const shareControlUi = {
  base: "w-full min-h-9 items-center rounded-[length:var(--app-radius)] bg-[var(--app-input-bg)] text-[var(--app-fg)] ring ring-inset ring-[var(--app-border)]"
};
const shareOverlayContent = {
  side: "bottom" as const,
  sideOffset: 8,
  collisionPadding: 8,
  onPointerDownOutside: (event: Event) => event.preventDefault()
};

const userSelectItems = computed(() => {
  const seen = new Set<string>();
  const items: Array<{ label: string; value: string }> = [];
  const push = (id: string, label?: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    items.push({ label: label || id, value: id });
  };

  for (const id of selectedUserIds.value) {
    const user = selectedUsers.value[id] || userOptions.value.find((item) => item.id === id);
    push(id, user?.username);
  }
  for (const user of userOptions.value || []) push(user.id, user.username);
  return items;
});

function cacheSelectedUsers(ids: string[]) {
  for (const id of ids) {
    if (selectedUsers.value[id]) continue;
    const user = userOptions.value.find((item) => item.id === id);
    if (user) selectedUsers.value[id] = user;
  }
}

watch(
  () => shareInfo.value.sessionId,
  () => {
    selectedUserIds.value = [];
    selectedUsers.value = {};
    searchQuery.value = "";
    searchLoading.value = false;
    showLinkResult.value = Boolean(shareInfo.value.shareCode);
  }
);

watch([activeSessionId, adapter], () => {
  shareModalOpen.value = false;
  shareUserMenuOpen.value = false;
  showLinkResult.value = Boolean(shareInfo.value.shareCode);
  selectedUserIds.value = [];
  selectedUsers.value = {};
  searchQuery.value = "";
  searchLoading.value = false;
});

watch(
  () => shareInfo.value.shareCode,
  (code) => {
    if (code) showLinkResult.value = true;
  }
);

watch(
  () => userOptions.value,
  (options) => {
    if (options?.length) searchLoading.value = false;
    cacheSelectedUsers(selectedUserIds.value);
  }
);

watch(selectedUserIds, (ids) => cacheSelectedUsers(ids));

async function runSearch(query: string, loadMore = false) {
  searchLoading.value = true;
  await adapter.value.searchUsers(query, loadMore);
  searchLoading.value = false;
}

const debouncedSearch = useDebounceFn((query: string) => void runSearch(query), 300);

watch(searchQuery, (query) => {
  if (!shareModalOpen.value) return;
  debouncedSearch(query);
});

const selectedShareUsers = computed<SessionShareUser[]>(() =>
  selectedUserIds.value
    .map((id) => selectedUsers.value[id] || userOptions.value.find((item) => item.id === id))
    .filter((item): item is SessionShareUser => Boolean(item))
);

function openShareModal() {
  showLinkResult.value = Boolean(shareInfo.value.shareCode);
  shareModalOpen.value = true;
}

function handleShareUserOpen(open: boolean) {
  if (open) void runSearch(searchQuery.value);
}

function handleCreateLink() {
  shareUserMenuOpen.value = false;
  const request = {
    expiredTime: shareLinkRequest.expiredTime,
    actionPerm: shareLinkRequest.actionPerm,
    users: selectedShareUsers.value
  };
  void adapter.value.createShareLink(request);
}

function handleRemoveShareUser(userId: string) {
  const user = onlineUsers.value.find((item) => item.user_id === userId && !item.primary);
  if (!user) return;
  void adapter.value.removeShareUser(user);
}

function handleBack() {
  adapter.value.resetShareState();
  showLinkResult.value = false;
  selectedUserIds.value = [];
  selectedUsers.value = {};
  searchQuery.value = "";
}

function handleCopyShareURL() {
  void adapter.value.copyShareURL();
}
</script>

<template>
  <section>
    <div class="mb-2 flex items-center gap-2">
      <div
        class="flex min-w-0 items-center gap-2 text-(length:--app-ui-font-sm) font-medium text-gray-800 dark:text-gray-100"
      >
        <span>{{ t("RightPanel.OnlineUsers") }}</span>
        <UBadge
          class="text-(length:--session-badge-font-size) leading-normal"
          color="success"
          variant="subtle"
          size="xs"
        >
          {{ onlineUsers.length }}
        </UBadge>
      </div>

      <UTooltip :text="props.disabled ? t('RightPanel.ShareDisabled') : t('RightPanel.Share')">
        <UButton
          class="ml-auto shrink-0"
          size="xs"
          color="primary"
          variant="soft"
          icon="i-lucide-share-2"
          :ui="{ leadingIcon: 'size-[calc(16*var(--app-ui-unit))]' }"
          :label="t('RightPanel.Share')"
          :disabled="props.disabled"
          @click="openShareModal"
        />
      </UTooltip>
    </div>

    <div v-if="onlineUsers.length" class="space-y-1.5">
      <div
        v-for="user in onlineUsers"
        :key="user.user_id"
        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 px-2.5 py-2 text-(length:--app-ui-font-xs) dark:border-white/10"
      >
        <div class="min-w-0 max-w-full">
          <div class="truncate font-medium text-gray-800 dark:text-gray-100">
            {{ user.user }}
          </div>
          <UTooltip v-if="user.remote_addr" :text="t('RightPanel.OnlineUserSourceIpHint')">
            <div class="truncate text-(length:--app-ui-font-2xs) text-gray-500 dark:text-gray-400">
              {{ t("RightPanel.OnlineUserSourceIp") }} {{ user.remote_addr }}
            </div>
          </UTooltip>
        </div>

        <div class="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          <UBadge
            v-if="user.primary"
            class="text-(length:--session-badge-font-size) leading-normal"
            size="xs"
            color="success"
            variant="subtle"
          >
            {{ t("RightPanel.PrimaryUser") }}
          </UBadge>
          <UBadge
            v-else
            class="text-(length:--session-badge-font-size) leading-normal"
            size="xs"
            color="info"
            variant="subtle"
          >
            {{ user.writable ? t("RightPanel.Writable") : t("RightPanel.ReadOnly") }}
          </UBadge>
          <UButton
            v-if="!user.primary"
            size="xs"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            :ui="{ leadingIcon: 'size-[calc(16*var(--app-ui-unit))]' }"
            :aria-label="t('RightPanel.RemoveShareUser')"
            @click="handleRemoveShareUser(user.user_id)"
          />
        </div>
      </div>
    </div>
    <p v-else class="text-(length:--app-ui-font-xs) text-gray-500 dark:text-gray-400">
      {{ t("RightPanel.NoOnlineUsers") }}
    </p>

    <UModal
      v-model:open="shareModalOpen"
      :title="showLinkResult ? t('RightPanel.ShareLink') : t('RightPanel.Share')"
      :ui="{ content: 'max-w-md', footer: 'justify-end gap-2' }"
    >
      <template #body>
        <div v-if="!showLinkResult" class="space-y-4">
          <UFormField :label="t('RightPanel.ShareUser')">
            <UInputMenu
              v-model="selectedUserIds"
              v-model:open="shareUserMenuOpen"
              v-model:search-term="searchQuery"
              multiple
              ignore-filter
              value-key="value"
              label-key="label"
              icon="i-lucide-search"
              size="md"
              class="w-full"
              :items="userSelectItems"
              :placeholder="selectedUserIds.length ? '' : t('RightPanel.GetShareUser')"
              :content="shareOverlayContent"
              :ui="{
                ...shareControlUi,
                tagsInput: 'min-w-0 flex-1 placeholder:text-[var(--app-muted)]',
                leadingIcon: 'text-[var(--app-muted)]',
                trailingIcon: 'text-[var(--app-muted)]',
                content:
                  'max-h-48 overflow-y-auto bg-[var(--app-surface-overlay)] text-[var(--app-fg)] ring-[var(--app-border)] shadow-[var(--theme-shadow-soft)] backdrop-blur-md',
                item: 'data-highlighted:not-data-disabled:bg-[var(--app-hover-soft)] data-highlighted:not-data-disabled:before:hidden data-[state=checked]:bg-[var(--app-hover-soft)]'
              }"
              @update:open="handleShareUserOpen"
            >
              <template #content-bottom>
                <div v-if="hasMoreUsers" class="border-t border-default p-1.5">
                  <UButton
                    block
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :loading="searchLoading"
                    :label="t('RightPanel.LoadMoreUsers')"
                    @click.stop="runSearch(searchQuery, true)"
                  />
                </div>
              </template>
            </UInputMenu>
          </UFormField>

          <UFormField :label="t('RightPanel.ExpiredTime')">
            <USelect
              v-model="shareLinkRequest.expiredTime"
              :items="expiredOptions"
              value-key="value"
              label-key="label"
              size="md"
              class="w-full"
              :content="shareOverlayContent"
              :ui="shareControlUi"
            />
          </UFormField>

          <UFormField :label="t('RightPanel.ActionPerm')">
            <UTabs
              v-model="shareLinkRequest.actionPerm"
              :items="actionPermOptions"
              value-key="value"
              label-key="label"
              color="neutral"
              variant="pill"
              size="sm"
              :content="false"
              class="w-full"
              :ui="actionPermTabsUi"
            />
          </UFormField>
        </div>

        <div v-else class="space-y-4">
          <UFormField :label="t('RightPanel.ShareLink')">
            <UInput readonly :model-value="shareInfo.shareURL" icon="i-lucide-link" />
          </UFormField>

          <UCard>
            <div class="py-2 text-center">
              <p class="text-sm text-muted">
                {{ t("RightPanel.VerifyCode") }}
              </p>
              <p class="mt-1 font-ui-mono text-2xl tracking-widest text-highlighted">
                {{ shareInfo.shareCode }}
              </p>
            </div>
          </UCard>
        </div>
      </template>

      <template #footer>
        <template v-if="!showLinkResult">
          <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="shareModalOpen = false" />
          <UButton color="primary" icon="i-lucide-link" :label="t('RightPanel.CreateLink')" @click="handleCreateLink" />
        </template>
        <template v-else>
          <UButton color="neutral" variant="ghost" :label="t('RightPanel.Back')" @click="handleBack" />
          <UButton color="primary" icon="i-lucide-copy" :label="t('RightPanel.CopyLink')" @click="handleCopyShareURL" />
        </template>
      </template>
    </UModal>
  </section>
</template>
