<script setup lang="ts">
import type { ChenGoApi, GoDocumentSession } from "../api";
import type { MongoFavoriteScope } from "./mongoFavorites";
import type { MongoQueryDraft, MongoQueryField } from "./mongoQuery";
import type { RequestMongoApproval } from "./mongoSource";
import type { WorkspaceSessionTab } from "~/composables/useWorkspaceTabs";
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";
import { getAssetDetailRequest } from "~/composables/useApiRequest";
import { useClientSessionReady } from "~/composables/useClientLockState";
import { useConnectionLauncher } from "~/composables/useConnectionLauncher";
import { useConnectMethods, WEB_CLI_NATIVE_VALUE } from "~/composables/useConnectMethods";
import { useWebSessionLock } from "~/composables/useWebSessionLock";
import { useWorkspaceTabs } from "~/composables/useWorkspaceTabs";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { transformAssetDetail } from "~/utils";
import { needsInputSecret } from "~/utils/connection";
import { isDesktopRuntime } from "~/utils/runtime";
import MongoCollectionPane from "../mongoPreview/MongoCollectionPane.vue";
import { MongoOperationError } from "./mongoBson";
import MongoCollectionSections from "./MongoCollectionSections.vue";
import MongoDocumentResults from "./MongoDocumentResults.vue";
import MongoFavorites from "./MongoFavorites.vue";
import { managedMongoFavorites } from "./mongoManagedFavorites";
import MongoPipelineDraft from "./MongoPipelineDraft.vue";
import { emptyMongoQuery } from "./mongoQuery";
import MongoQueryBar from "./MongoQueryBar.vue";
import { createMongoSource } from "./mongoSource";
import MongoWorkspace from "./MongoWorkspace.vue";

const props = defineProps<{
  api: ChenGoApi;
  session: GoDocumentSession;
  selector?: string;
  assetId?: string;
  workspaceTab?: WorkspaceSessionTab;
  ownerActive: () => boolean;
}>();
const { t } = useI18n();
const user = props.selector === undefined ? useUserInfoStore() : null;
const clientReady = user && useClientSessionReady(() => user.currentAccountId);
const webLock = user && !isDesktopRuntime() ? useWebSessionLock().state : null;
const hidden = computed(
  () =>
    (props.session.state === "locked" && props.session.state_reason !== "session_locked") ||
    (!!user &&
      (!props.ownerActive() ||
        !user.loggedIn ||
        !clientReady?.value ||
        (!!webLock && (!webLock.value.ready || webLock.value.locked || webLock.value.loggingOut))))
);
// Only an administrator pause may keep cached data visible to the original, unlocked client.
const paused = computed(() => !hidden.value && props.session.state === "locked");
const ready = computed(() => !hidden.value && props.session.state === "ready");
let mounted = true;
const scope = computed<MongoFavoriteScope | null>(() => {
  if (!ready.value) return null;
  if (props.selector !== undefined) {
    return { userId: "standalone", connectionId: JSON.stringify(["single", props.selector, props.session.account]) };
  }
  const orgId = props.workspaceTab?.orgId || user?.orgId;
  if (!orgId || !user?.currentUser?.userId) return null;
  const managed: MongoFavoriteScope = {
    userId: user.currentUser.userId,
    connectionId: JSON.stringify(["managed", orgId, props.assetId, props.session.id]),
    orgId,
    current: () => mounted && scope.value === managed
  };
  return managed;
});
const workspace = useTemplateRef<InstanceType<typeof MongoWorkspace>>("workspace");
defineExpose({ reviewClose: () => workspace.value?.reviewClose() });
const approval = shallowRef<{ command: string; review: boolean; decide: (answer: boolean) => void }>();
const approve: RequestMongoApproval = (kind, operation, body, signal) => {
  if (approval.value || signal?.aborted || !ready.value) return Promise.resolve(false);
  return new Promise((resolve) => {
    const abort = () => finish(false);
    function finish(answer: boolean) {
      signal?.removeEventListener("abort", abort);
      approval.value = undefined;
      resolve(answer && ready.value && !signal?.aborted);
    }
    approval.value = {
      command: `${operation} ${JSON.stringify(body, null, 2)}`,
      review: kind === "command_review_required",
      decide: finish
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
};
watch(
  ready,
  (value) => {
    if (!value) approval.value?.decide(false);
  },
  { flush: "sync" }
);
onBeforeUnmount(() => approval.value?.decide(false));
const data = computed(() =>
  createMongoSource(props.api, props.session.id, props.session.document_operations ?? [], approve, () => {
    if (!mounted || !ready.value) throw new MongoOperationError("unavailable", t("Chen.GoV1SessionUnavailable"));
  })
);
const live = computed(() => props.session.document_operations?.includes("find") ?? false);
async function catalog(signal: AbortSignal) {
  const names = await data.value.databases(signal);
  return names.map((database) => ({ database, collections: [] as string[] }));
}
const drafts = reactive(new Map<string, MongoQueryDraft>());
function edit(key: string, field: MongoQueryField, value: string) {
  if (!ready.value) return;
  drafts.set(key, { ...(drafts.get(key) ?? emptyMongoQuery), [field]: value });
}
function insert(key: string, value: string) {
  if (props.session.permissions.can_paste) edit(key, "filter", value);
}
const reason = computed(() => t("Chen.MongoCatalogUnavailable"));
// A Web CLI needs its own Core connection token, asset grant and ACL checks.
const terminal =
  props.selector === undefined && props.workspaceTab
    ? {
        methods: useConnectMethods(),
        launcher: useConnectionLauncher(),
        tabs: useWorkspaceTabs()
      }
    : null;
const openingTerminal = ref(false);
const terminalToast = useToast();
const terminalLabel = computed(() => t("koko.terminal.title"));
const terminalHint = computed(() =>
  t(props.selector !== undefined ? "Chen.MongoTerminalManaged" : "Chen.MongoTerminalOpen")
);
onBeforeUnmount(() => {
  mounted = false;
});

async function openTerminal() {
  const tab = props.workspaceTab;
  if (!terminal || !tab || !user || !scope.value?.orgId || !ready.value || openingTerminal.value) return;
  const currentSession = props.session.id;
  const { id: tabId, assetId } = tab;
  const origin = scope.value;
  const orgId = origin.orgId;
  const accountValue = String(tab.payload?.token?.account || tab.account || "");
  if (!assetId || assetId !== props.assetId || !accountValue) return;
  const current = () =>
    mounted &&
    scope.value === origin &&
    ready.value &&
    props.session.id === currentSession &&
    props.workspaceTab?.id === tabId &&
    props.workspaceTab.assetId === assetId &&
    props.assetId === assetId &&
    (props.workspaceTab.orgId || user.orgId || "") === orgId &&
    String(props.workspaceTab.payload?.token?.account || props.workspaceTab.account || "") === accountValue;
  openingTerminal.value = true;
  try {
    const [detail, methods] = await Promise.all([
      getAssetDetailRequest(assetId, orgId),
      terminal.methods.getMethodsForProtocol("mongodb", assetId)
    ]);
    if (!current()) return;
    const asset = transformAssetDetail(assetId, detail);
    asset.org_id = orgId || undefined;
    const permitted = asset.permedAccounts ?? [];
    const byId = permitted.find((account) => account.id === accountValue);
    const matches = byId
      ? [byId]
      : permitted.filter(
          (account) => accountValue && [account.alias, account.username, account.name].includes(accountValue)
        );
    const account = matches.length === 1 ? matches[0] : undefined;
    if (
      detail.is_active === false ||
      (detail.id && detail.id !== assetId) ||
      !account ||
      !asset.permedProtocols?.some((p) => p.public !== false && p.name.toLowerCase() === "mongodb") ||
      !methods.some((m) => m.value === WEB_CLI_NATIVE_VALUE && !m.disabled)
    ) {
      throw new Error(t("Chen.MongoTerminalUnavailable"));
    }
    if (account.alias.startsWith("@") || needsInputSecret(account)) {
      const pane = terminal.tabs.openSetupSession(asset, { protocol: "mongodb", newTab: true });
      pane.setupDraft = {
        protocol: "mongodb",
        account: account.alias.startsWith("@") ? account.alias : account.name,
        accountId: account.id,
        manualUsername: "",
        manualPassword: "",
        hostedSecret: "",
        inputSecretType: account.secret_type || "password",
        personalCredentialId: "",
        personalCredentialSecretType: "password",
        savePersonalCredential: false,
        dynamicPassword: "",
        rememberSecret: false,
        rememberSelection: false,
        connectMethod: WEB_CLI_NATIVE_VALUE,
        connectOptions: {}
      };
      return;
    }
    await terminal.launcher.launchWithInfo(
      asset,
      {
        protocol: "mongodb",
        account: account.name,
        accountId: account.id,
        accountMode: "hosted",
        manualUsername: "",
        manualPassword: "",
        dynamicPassword: "",
        rememberSecret: false,
        preserveStoredSelection: true,
        connectMethod: WEB_CLI_NATIVE_VALUE
      },
      {
        assertCurrent: () => {
          if (!current()) throw new Error(t("Chen.DatabaseSessionNotReady"));
        }
      }
    );
  } catch (error) {
    if (current())
      terminalToast.add({
        title: terminalLabel.value,
        description: error instanceof Error ? error.message : String(error),
        color: "error"
      });
  } finally {
    openingTerminal.value = false;
  }
}
</script>
<template>
  <p v-if="hidden && session.state === 'ready'" role="status" class="px-3 py-2 text-xs text-warning">
    {{ t("Chen.GoV1SessionUnavailable") }}
  </p>
  <MongoWorkspace
    v-show="!hidden"
    ref="workspace"
    :asset="session.asset"
    :connected="ready"
    :paused="paused"
    :can-copy="session.permissions.can_copy"
    :can-paste="session.permissions.can_paste"
    :read-catalog="live ? catalog : undefined"
    :read-collections="live ? data.collections : undefined"
    @closed="(key) => drafts.delete(key)"
  >
    <template #tools>
      <span :title="terminalHint">
        <UButton
          type="button"
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-square-terminal"
          :label="terminalLabel"
          :aria-label="terminalHint"
          :disabled="!terminal || !scope || !ready || openingTerminal"
          :loading="openingTerminal"
          data-mongo-terminal
          @click="openTerminal"
        />
      </span>
    </template>
    <template #default="{ tab, active, setDirty }">
      <MongoCollectionPane
        v-if="live"
        :source="data.source"
        :database="tab.database"
        :collection="tab.collection"
        :active="active"
        :connected="ready"
        :paused="paused"
        :can-copy="session.permissions.can_copy"
        :can-paste="session.permissions.can_paste"
        @dirty="setDirty"
      >
        <template #favorites="{ filter, insert: insertFavorite, available }">
          <MongoFavorites
            compact
            :scope="scope"
            :filter="filter"
            :storage="selector !== undefined ? 'device' : 'managed'"
            :session-favorites="managedMongoFavorites"
            :can-save="session.permissions.can_copy"
            :can-insert="session.permissions.can_paste"
            :available="available"
            @insert="insertFavorite"
          />
        </template>
      </MongoCollectionPane>
      <MongoCollectionSections v-else-if="ready || paused || hidden">
        <template #documents="{ active: selected }">
          <MongoQueryBar
            :draft="drafts.get(tab.id) ?? emptyMongoQuery"
            :active="active && selected"
            :connected="ready"
            :can-copy="session.permissions.can_copy"
            :can-paste="session.permissions.can_paste"
            :can-run="false"
            :can-reset="Object.values(drafts.get(tab.id) ?? emptyMongoQuery).some(Boolean)"
            :unavailable-reason="reason"
            @edit="(field, value) => edit(tab.id, field, value)"
            @reset="drafts.delete(tab.id)"
          >
            <template #tools>
              <MongoFavorites
                compact
                :scope="scope"
                :filter="drafts.get(tab.id)?.filter ?? ''"
                :storage="selector !== undefined ? 'device' : 'managed'"
                :session-favorites="managedMongoFavorites"
                :can-save="session.permissions.can_copy"
                :can-insert="session.permissions.can_paste"
                :available="active && selected && ready"
                @insert="insert(tab.id, $event)"
              />
            </template>
          </MongoQueryBar>
          <MongoDocumentResults :documents="[]" state="unavailable" :message="reason" />
        </template>
        <template #aggregations>
          <MongoPipelineDraft :connected="ready" :paused="paused" />
        </template>
      </MongoCollectionSections>
    </template>
  </MongoWorkspace>
  <ChenWorkspaceModal
    :open="ready && !!approval"
    portal
    :title="t(approval?.review ? 'Chen.GoV1SubmitReview' : 'Chen.GoV1WarningReview')"
    @update:open="
      (value: boolean) => {
        if (!value) approval?.decide(false);
      }
    "
  >
    <template #body>
      <p class="mb-2 flex items-start gap-1.5 text-sm text-warning">
        <UIcon name="i-lucide-shield-alert" class="mt-0.5 size-4 shrink-0" />
        <span>
          {{ t(approval?.review ? "Chen.GoV1ReviewRequired" : "Chen.GoV1WarningRequired") }}
        </span>
      </p>
      <pre class="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{{ approval?.command }}</pre>
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="approval?.decide(false)" />
      <UButton
        color="warning"
        :label="t(approval?.review ? 'Chen.GoV1SubmitReview' : 'Chen.GoV1WarningConfirm')"
        @click="approval?.decide(true)"
      />
    </template>
  </ChenWorkspaceModal>
</template>
