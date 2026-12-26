<script setup lang="ts">
import type {
  GoBrowseRequest,
  GoCatalogCapabilities,
  GoCatalogEntry,
  GoCatalogRelation,
  GoConsole,
  GoEditPlan,
  GoEvent,
  GoExecution,
  GoExport,
  GoExportFormat,
  GoProgramDefinition,
  GoProgramDetail,
  GoProgramDraft,
  GoProgramIdentity,
  GoProgramIntent,
  GoProgramPlan,
  GoProgramRef,
  GoProgramRequest,
  GoProgramSummary,
  GoQueryPageRequest,
  GoRows,
  GoTransactionRequest,
  GoWorkspaceSession
} from "./api";
import type { DraftLocation } from "./definitionPosition";
import type { ProgramBottomPanel, ProgramInvokeDraft } from "./programInvocation";
import type { GoSqlEditorSnapshot } from "./sqlAi";
import type {
  ChenWorkspaceTab,
  CloseReceipt,
  ExportTaskAction,
  GoResultLoadingSettings,
  ObjectWorkspaceSection,
  ObjectWorkspaceTab,
  ProgramWorkspaceTab,
  QueryContext,
  QueryWorkspaceTab
} from "./workspace";
import type {
  ChenSqlAiFrameSender,
  ChenSqlAiOperation,
  ChenSqlEditorContext,
  ChenSqlProposal
} from "~/chen/composables/useChenSqlAiSessions";
import type { ChenLogConsoleEntry } from "~/chen/types";
import type { WorkspaceSessionTab } from "~/composables/useWorkspaceTabs";
import { createReusableTemplate, useElementSize, useIntervalFn } from "@vueuse/core";
import {
  computed,
  markRaw,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  toRaw,
  useId,
  useTemplateRef,
  watch
} from "vue";
import { useI18n } from "vue-i18n";
import { parseKokoMcpFrame } from "#koko/composables/agent/types";
import LogConsolePanel from "~/chen/components/LogConsolePanel.vue";
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";
import {
  getChenSqlAiSession,
  handleChenSqlAiError,
  handleChenSqlAiWireMessage,
  invalidateChenSqlAiContext,
  registerChenSqlAiSession,
  unregisterChenSqlAiSession
} from "~/chen/composables/useChenSqlAiSessions";
import { chenErrorText } from "~/chen/utils/errorMessages";
import WorkspaceSubTabStrip from "~/components/Workspace/subTabStrip.vue";
import { registerWorkspaceSessionCloseGuard } from "~/composables/useWorkspaceTabs";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { ChenGoError, createChenGoApi, executionActive, executionCanCancel } from "./api";
import { sameProgramRef } from "./catalogIdentity";
import { acceptEditExecution, createEditDraft, editDirty, hasStagedEdits } from "./dataEditing";
import { readChenEvents } from "./events";
import { downloadGoExportFile } from "./exportDownload";
import GoCatalogTree from "./GoCatalogTree.vue";
import GoConnectionHistory from "./GoConnectionHistory.vue";
import GoObjectActionDialog from "./GoObjectActionDialog.vue";
import GoObjectPane from "./GoObjectPane.vue";
import GoOverviewPane from "./GoOverviewPane.vue";
import GoProgramPane from "./GoProgramPane.vue";
import GoQueryPane from "./GoQueryPane.vue";
import GoSchemaEditor from "./GoSchemaEditor.vue";
import GoTriggerTablePicker from "./GoTriggerTablePicker.vue";
import MongoSessionWorkspace from "./mongo/MongoSessionWorkspace.vue";
import {
  isMySQLRoutine,
  isPostgresRoutine,
  newProgramActionLabel,
  readProgramMetadata,
  supportsMySQLRoutineEditor
} from "./programActions";
import { programInvocationSignature } from "./programInvocation";
import {
  beginInvocationRun,
  beginQueryRun,
  matchesPendingReceipt,
  pendingRunReceipts,
  restoreRunPage,
  retireResults,
  runForExecution,
  sharedFirstRead,
  trackRunReceipt,
  updateRunRecord
} from "./programRunRecord";
import { beginResultRead, firstRows } from "./resultPages";
import { newChenRequestId } from "./requestId";
import { goSqlExecutionError, prepareGoSqlProposal } from "./sqlAi";

import { useChenSidebarWidth } from "./usePaneResize";
import {
  acceptQueryExecution,
  appendResultRows,
  archiveConnection,
  closeQueryPlan,
  closeQuerySession,
  closeWarnings,
  committedObjectChange,
  createQueryTab,
  executionRowsReady,
  exportActive,
  exportNeedsSync,
  finishResultTransaction,
  firstPageSize,
  hasMoreResultRows,
  interruptQueryPlans,
  isQueryWorkspaceTab,
  keepResultSelection,
  loadQueryPlan,
  mysqlRoutineTemplate,
  mysqlTriggerTemplate,
  needsCloseTransactionCheck,
  normalizeResultLoading,
  objectSelect,
  objectWorkspaceKey,
  openQueryPlan,
  postgresRoutineTemplate,
  postgresTriggerTemplate,
  programDirty,
  programEditorLocked,
  queryDirty,
  reconcileExport,
  recoverableObjectDraft,
  resolveSubmission,
  resultLoadingLocked,
  reviewSubmission,
  tabContext,
  useChenWorkspacePreferences,
  useResultLoadingPreferences,
  warningSubmission,
  workspaceQueries,
  workspaceQuery
} from "./workspace";

const props = defineProps<{ tab?: WorkspaceSessionTab; selector?: string }>();
const { t } = useI18n();
const toast = useToast();
const loadingPreferences = useResultLoadingPreferences();
const workspacePreferences = useChenWorkspacePreferences();
// Session-scoped metadata and logs never persist credentials, SQL, or object names to disk.
const tabs = ref<ChenWorkspaceTab[]>([]);
const recentObjects = ref<GoCatalogEntry[]>([]);
const programIntent = ref<GoProgramIntent | null>(null);
interface SubmittedProgram {
  consoleId: string;
  planId: string;
  createdRef?: GoProgramRef;
  draftAtSubmit: string;
  submitted: string;
  rollbackBaseline?: GoProgramDefinition | null;
}
const submittedPrograms = new WeakMap<ProgramWorkspaceTab, SubmittedProgram>();
interface ProgramSaveFollowup {
  tab: ProgramWorkspaceTab;
  planId?: string;
  resolve: (success: boolean) => void;
}
let saveFollowup: ProgramSaveFollowup | undefined;
let closeResolver: ((value: boolean) => void) | undefined;
const programRevision = ref(0);
const catalogCapabilities = ref(new Map<string, GoCatalogCapabilities>());
function supportsTriggers(database: string) {
  return catalogCapabilities.value.get(database)?.collections.trigger?.actions.includes("inspect") ?? false;
}
const logs = ref<ChenLogConsoleEntry[]>([]);
const logsOpen = ref(false);
const unreadLogErrors = ref(0);
const loggedExecutions = new Map<string, string>();
const requestedDownloads = new WeakMap<QueryWorkspaceTab, Set<string>>();
const syncingExports = new Set<string>();
function appendLog(sourceId: string, sourceTitle: string, level: ChenLogConsoleEntry["level"], message: string) {
  logs.value.push({ id: newChenRequestId(), timestamp: Date.now(), sourceId, sourceTitle, level, message });
  if (logs.value.length > 200) logs.value.shift();
  if (level === "error" && !logsOpen.value) unreadLogErrors.value++;
}
watch(logsOpen, (open) => {
  if (open) unreadLogErrors.value = 0;
});
function objectTitle(tab: ChenWorkspaceTab) {
  if (tab.kind === "program") {
    if (mysqlFunctionTab(tab)) {
      const { database, schema, name } = tab.object.ref;
      return [database === schema ? "" : database, schema, name].filter(Boolean).join(".");
    }
    const peers = tabs.value.filter((item): item is ProgramWorkspaceTab =>
      item.kind === "program" && item.id !== tab.id && item.title === tab.title
    );
    if (!peers.length) return tab.title;
    const ref = tab.object.ref;
    const inSchema = peers.filter((item) => item.object.ref.schema === ref.schema);
    if (!inSchema.length) return [ref.schema, tab.title].filter(Boolean).join(".");
    const inDatabase = inSchema.filter((item) => item.object.ref.database === ref.database);
    const scope = [ref.database === ref.schema ? "" : ref.database, ref.schema, tab.title].filter(Boolean).join(".");
    if (!inDatabase.length) return scope;
    if (tab.createState === "draft" && inDatabase.some((item) => item.createState === "draft"))
      return `${scope} · ${tab.id.slice(0, 8)}`;
    if (inDatabase.every((item) => item.object.ref.kind !== ref.kind))
      return `${scope} · ${t(`Chen.ProgramKind.${ref.kind}`)}`;
    return `${scope} · ${tab.sessionId}`;
  }
  if (tab.kind !== "object" || tab.title !== tab.object.name) return tab.title;
  const { name, schema, database } = tab.object;
  if (workspacePreferences.value.tabTitleFormat === "table-schema" && schema) return `${name}.${schema}`;
  // public.users and auth.users must not render as two identical "users" tabs.
  const peers = tabs.value.filter(
    (item): item is ObjectWorkspaceTab => item !== tab && item.kind === "object" && item.object.name === name
  );
  if (peers.some((item) => item.object.schema !== schema)) return `${schema || database}.${name}`;
  return peers.some((item) => item.object.database !== database) ? `${database}.${name}` : tab.title;
}
function queryTarget(query: QueryWorkspaceTab, owner?: ProgramWorkspaceTab) {
  const { database, schema } = query.context;
  return [database === schema ? "" : database, schema || database, owner?.object.ref.table,
    owner?.object.signature || owner?.object.ref.name].filter(Boolean).join(".");
}
function newQueryTab(...args: Parameters<typeof createQueryTab>) {
  const query = createQueryTab(...args);
  query.loadingSettings = normalizeResultLoading(loadingPreferences.value);
  query.browseDraft.page_size = query.loadingSettings.batchSize;
  return query;
}
const aiPanel = props.tab ? useAiPanel() : null;
const workspace = props.tab ? useWorkspaceTabs() : null;
const userInfo = props.tab ? useUserInfoStore() : null;
// Freeze the authenticated Core site for this workspace; a Chen endpoint or renderer URL is not a Core site.
const reviewCoreSite = userInfo?.currentSite || undefined;
const ownerIdentity = () => JSON.stringify([
  userInfo?.currentSite, userInfo?.currentAccountId, userInfo?.currentUser?.userId, userInfo?.orgId, props.tab?.orgId
]);
const originalOwner = ownerIdentity();
const ownerActive = () => originalOwner === ownerIdentity();
const single = props.selector !== undefined;
const endpoint = computed(
  () =>
    String(props.tab?.payload?.endpointUrl || "").trim() ||
    (props.tab?.payload?.webUrl ? new URL(String(props.tab.payload.webUrl), window.location.origin).origin : "") ||
    (isDesktopRuntime() ? userInfo?.currentSite : "") ||
    window.location.origin
);
const credential = computed(() => {
  const token = props.tab?.payload?.token as { id?: string } | undefined;
  return single ? props.selector || "" : String(token?.id || props.tab?.payload?.id || "");
});
interface SessionConnection {
  identity: string;
  assetKey: string;
  credential: string;
  api: ReturnType<typeof createChenGoApi>;
  controller: AbortController;
  session: GoWorkspaceSession | null;
  previous?: Pick<GoWorkspaceSession, "asset" | "account" | "dialect">;
  connecting?: Promise<void>;
}
let api = createChenGoApi(endpoint.value, fetch, { mode: single ? "single" : "managed" });
let connection: SessionConnection | null = null;
let replacement = 0;
let replacementConfirmation: Promise<boolean> | null = null;
const session = ref<GoWorkspaceSession | null>(null);
const activeId = ref("");
const defaultContext = ref<QueryContext>({ database: "", schema: "" });
const error = ref("");
const busy = ref(true);
const authenticationUnknown = ref(false);
const sessionCapacityReached = ref(false);
const canRetryAuthentication = computed(() => authenticationUnknown.value || sessionCapacityReached.value);
const eventConnected = ref(false);
const drawer = ref(false);
const workspaceBody = useTemplateRef<HTMLElement>("workspaceBody");
const { width: workspaceWidth } = useElementSize(workspaceBody);
const sidebarId = useId();
const {
  desktop: desktopTree,
  width: sidebarWidth,
  max: sidebarMax,
  resize: sidebarResize
} = useChenSidebarWidth(workspaceWidth);
// The drawer is a narrow-layout overlay; widening must not leave it armed to pop open on the next resize.
watch(desktopTree, (desktop) => desktop && (drawer.value = false));
let eventController = new AbortController();
interface QueryPaneHandle {
  focus: () => void;
  run: () => void;
  insertText: (text: string) => void;
  snapshot: () => GoSqlEditorSnapshot | undefined;
  replaceDocument: (sql: string) => boolean;
}
const queryPanes = new Map<string, QueryPaneHandle>();
const definitionPanes = new Map<string, { focusDefinition: (location?: DraftLocation) => void }>();
function setDefinitionPane(id: string, pane: unknown) {
  if (pane) definitionPanes.set(id, pane as { focusDefinition: (location?: DraftLocation) => void });
  else definitionPanes.delete(id);
}
const tabStrip = ref<HTMLElement>();
const queries = computed(() => workspaceQueries(tabs.value));
const activeTab = computed(() => tabs.value.find((tab) => tab.id === activeId.value));
const mongoWorkspace = useTemplateRef<InstanceType<typeof MongoSessionWorkspace>>("mongoWorkspace");
const sessionReady = computed(() => session.value?.state === "ready" && session.value.data_model !== "document");
let resultsController = new AbortController();
watch(
  [sessionReady, () => session.value?.id],
  ([ready]) => {
    resultsController.abort();
    if (ready) resultsController = new AbortController();
    else
      for (const query of queries.value) {
        ++query.loadGeneration;
        query.loadingRows = false;
        if (query.pending) query.pending.resync = true;
      }
  },
  { flush: "sync" }
);
function sessionNotice({ state, state_reason: reason, data_model: model }: GoWorkspaceSession) {
  if (state === "closed") return t("Chen.GoV1SessionClosed");
  if (state !== "locked") return t("Chen.GoV1SessionUnavailable");
  if (reason === "session_control_unavailable") return t("Chen.GoV1ControlUnavailable");
  if (model === "document")
    return t(reason === "session_locked" ? "Chen.MongoSessionPaused" : "Chen.GoV1SessionUnavailable");
  return t(reason === "session_locked" ? "Chen.GoV1SessionPausedByAdmin" : "Chen.GoV1SessionPaused");
}
const insertTarget = computed(() =>
  activeTab.value && ["query", "console"].includes(activeTab.value.kind) ? workspaceQuery(activeTab.value) : undefined
);
let disposed = false;
let sequence = 0;
function nextQueryTitle(prefix = t("Chen.Query")) {
  const titles = new Set(tabs.value.map((tab) => tab.title));
  if (!titles.has(prefix)) return prefix;
  let number = 2;
  while (titles.has(`${prefix} ${number}`)) number++;
  return `${prefix} ${number}`;
}
const tabDefinitions = computed(() =>
  tabs.value.map((tab) => {
    const query = workspaceQuery(tab);
    const busy = !!query && executionActive(query.execution);
    const lost = query?.console?.state === "lost";
    const label = objectTitle(tab);
    return {
      id: tab.id,
      label,
      dirty: tab.kind === "program" ? programDirty(tab) : !!query && queryDirty(query),
      busy,
      icon: lost
        ? "i-lucide-unplug"
        : tab.kind === "overview"
          ? "i-lucide-list-tree"
          : tab.kind === "program"
            ? mysqlFunctionTab(tab) ? "i-tabler-math-function" : "i-lucide-braces"
            : tab.kind === "object"
              ? "i-lucide-table-properties"
              : tab.kind === "console"
                ? "i-lucide-square-terminal"
                : "i-lucide-terminal-square",
      title: [label, busy ? t("Chen.Running") : lost ? t("Chen.GoV1ConnectionLost") : ""].filter(Boolean).join(" · ")
    };
  })
);
const createTabItems = computed(() => [
  {
    label: t("Chen.NewQuery"),
    icon: "i-lucide-file-code-2",
    disabled: !sessionReady.value,
    onSelect: () => newQuery()
  },
  {
    label: t("Chen.NewConsole"),
    icon: "i-lucide-square-terminal",
    disabled: !sessionReady.value,
    onSelect: () => newQuery(undefined, undefined, false, false, "console")
  }
]);
const contextTab = ref<ChenWorkspaceTab>();
const tabMenuOpen = ref(false);
const tabMenuPosition = ref({ x: 0, y: 0 });
function openTabMenu(id: string, event: MouseEvent) {
  contextTab.value = tabs.value.find((tab) => tab.id === id);
  tabMenuPosition.value = { x: event.clientX, y: event.clientY };
  tabMenuOpen.value = true;
}
function selectTabById(id: string) {
  const tab = tabs.value.find((item) => item.id === id);
  if (tab) selectTab(tab);
}
function closeTabById(id: string) {
  const tab = tabs.value.find((item) => item.id === id);
  if (tab) void closeTab(tab);
}
const failureText = (cause: unknown) => chenErrorText(cause, t);
const aiAvailable = computed(() => !!props.tab && !!getChenSqlAiSession(props.tab.id)?.enabled);
let aiGeneration = 0;
function sqlAiContext(): ChenSqlEditorContext | null {
  const active = activeTab.value;
  if (!props.tab || !sessionReady.value || !session.value || session.value.data_model === "document") return null;
  if (active?.kind === "preview" || active?.kind === "program") return null;
  const query = active ? workspaceQuery(active) : null;
  const editor = active && (active.kind === "query" || active.kind === "console");
  const catalogTable = active?.kind === "object" && getChenSqlAiSession(props.tab.id)?.supportsSelectedTable;
  if ((editor || (active?.kind === "object" && !catalogTable)) && query?.console?.state !== "ready") return null;
  const snapshot = editor ? queryPanes.get(active.id)?.snapshot() : null;
  if (editor && !snapshot) return null;
  const context = tabContext(active, defaultContext.value);
  // An object tab identifies a catalog relation even before its data grid loads.
  const consoleId = catalogTable ? "" : query?.console?.id || "";
  return {
    documentSql: "",
    selectedSql: "",
    selectionFrom: 0,
    selectionTo: 0,
    revision: 0,
    ...snapshot,
    dialect: session.value.dialect,
    database: context.database,
    schema: context.schema,
    table: catalogTable ? active.object.name : undefined,
    nodeKey: consoleId || JSON.stringify([session.value.id, context.database, context.schema]),
    consoleId,
    paneId: props.tab.id,
    tabId: editor ? active.id : "",
    workspaceTabId: active?.id || "",
    workspaceTabKind:
      active?.kind === "object" ? "data-view" : active?.kind === "overview" ? "database" : active?.kind || "none",
    currentContext: editor ? JSON.stringify(context) : "",
    lastError: editor && query && snapshot ? goSqlExecutionError(query, snapshot) : null
  };
}
function applySqlProposal(proposal: ChenSqlProposal) {
  const context = sqlAiContext();
  const prepared = session.value?.permissions.can_paste ? prepareGoSqlProposal(proposal, context) : null;
  if (!prepared || !context) return { applied: false, reason: t("RightPanel.SQLAIProposalStale") };
  if (prepared.target === "new_query") {
    void restoreQuery({ database: context.database || "", schema: context.schema || "" }, prepared.sql);
    return { applied: true };
  }
  const applied = queryPanes.get(context.tabId)?.replaceDocument(prepared.sql) ?? false;
  return applied ? { applied } : { applied, reason: t("RightPanel.SQLAIProposalStale") };
}
const sendSqlAiFrame: ChenSqlAiFrameSender = (frame) => {
  if (!props.tab || !sessionReady.value || disposed || !session.value) return false;
  const sessionId = session.value.id;
  const generation = aiGeneration;
  const paneId = props.tab.id;
  const requestContext = getChenSqlAiSession(paneId)?.requestContext;
  void api.aiMessage(sessionId, frame, eventController.signal).catch((cause) => {
    if (
      disposed ||
      generation !== aiGeneration ||
      session.value?.id !== sessionId ||
      !sessionReady.value ||
      !requestContext ||
      requestContext !== getChenSqlAiSession(paneId)?.requestContext
    )
      return;
    const request = parseKokoMcpFrame(frame);
    if (request?.type === "mcp.request") {
      handleChenSqlAiWireMessage(paneId, {
        type: "mcp.response",
        version: 1,
        resource_session_id: request.resource_session_id,
        data: { jsonrpc: "2.0", id: request.data.id, error: { code: -32000, message: failureText(cause) } }
      });
    } else handleChenSqlAiError(paneId, { code: "transport_failed", message: failureText(cause) });
  });
  return true;
};
function closeSqlAi() {
  aiGeneration++;
  if (props.tab) unregisterChenSqlAiSession(props.tab.id, sendSqlAiFrame);
}
async function connectSqlAi() {
  if (!props.tab || !session.value || !sessionReady.value || disposed) return;
  closeSqlAi();
  const generation = aiGeneration;
  const sessionId = session.value.id;
  const paneId = props.tab.id;
  registerChenSqlAiSession(paneId, sendSqlAiFrame, sqlAiContext, applySqlProposal);
  try {
    const manifest = await api.aiManifest(sessionId, eventController.signal);
    if (disposed || generation !== aiGeneration || session.value?.id !== sessionId || !sessionReady.value) return;
    if (!handleChenSqlAiWireMessage(paneId, manifest)) throw new Error(t("RightPanel.SQLAIUnavailableDescription"));
  } catch (cause) {
    if (disposed || generation !== aiGeneration) return;
    handleChenSqlAiError(paneId, { code: "unavailable", message: failureText(cause) });
  }
}
watch(
  () => `${session.value?.id}:${session.value?.state}`,
  () => {
    if (sessionReady.value) void connectSqlAi();
    else closeSqlAi();
  }
);
watch(
  () => {
    const query = activeTab.value;
    return [
      props.tab?.id,
      activeId.value,
      query?.kind,
      query && isQueryWorkspaceTab(query) && ["query", "console"].includes(query.kind)
        ? [query.console?.id, query.console?.state, query.context.database, query.context.schema, query.sql]
        : query?.kind === "object"
          ? [
              query.data?.console?.id,
              query.data?.console?.state,
              query.object.database,
              query.object.schema,
              query.object.name
            ]
          : query?.kind === "overview"
            ? [query.context.database, query.context.schema]
            : [defaultContext.value.database, defaultContext.value.schema]
    ];
  },
  () => {
    if (props.tab) invalidateChenSqlAiContext(props.tab.id);
  },
  { flush: "sync" }
);
function updateQuerySql(query: QueryWorkspaceTab, sql: string) {
  query.sql = sql;
  // Monaco may advance the model version without changing the final text.
  if (props.tab && activeId.value === query.id) invalidateChenSqlAiContext(props.tab.id);
}
function requestSqlAi(operation: ChenSqlAiOperation) {
  const context = sqlAiContext();
  if (!props.tab || !context) return;
  const current = getChenSqlAiSession(props.tab.id);
  if (context.workspaceTabKind === "query" || context.workspaceTabKind === "console")
    current?.targetNextRequestToEditor();
  aiPanel?.openAi();
  if (operation === "generate" || !current?.enabled) return;
  const prompt = t(operation === "explain" ? "RightPanel.SQLAIExplainPrompt" : "RightPanel.SQLAIRepairPrompt");
  void current.request(operation, prompt, "editor").catch((cause) => {
    toast.add({ title: t("RightPanel.SQLAIUnavailableTitle"), description: failureText(cause), color: "warning" });
  });
}
function markDisconnected(reason: string) {
  appendLog("session", session.value?.asset || "Chen", "warning", reason);
  if (props.tab) workspace?.markSessionDisconnected(props.tab.id, reason, { inline: canRetryAuthentication.value });
}
function setQueryPane(id: string, value: unknown) {
  if (value) queryPanes.set(id, value as QueryPaneHandle);
  else queryPanes.delete(id);
}
function selectTab(tab: ChenWorkspaceTab) {
  activeId.value = tab.id;
  if (tab.kind === "object" && tab.section === "data") void enterObjectData(tab);
  if (tab.kind === "program" && tab.ownsConsole && !tab.data.console) void ensureProgramConsole(tab);
}
function insertName(text: string) {
  if (!session.value?.permissions.can_paste || !insertTarget.value) return;
  queryPanes.get(insertTarget.value.id)?.insertText(text);
  drawer.value = false;
}
async function tabKeydown(event: KeyboardEvent) {
  const elements = Array.from(tabStrip.value?.querySelectorAll<HTMLElement>('[role="tab"]') || []);
  const index = elements.indexOf(event.target as HTMLElement);
  if (index < 0) return;
  let target: ChenWorkspaceTab | undefined;
  if (event.key === "ArrowRight") target = tabs.value[(index + 1) % tabs.value.length];
  if (event.key === "ArrowLeft") target = tabs.value[(index + tabs.value.length - 1) % tabs.value.length];
  if (event.key === "Home") target = tabs.value[0];
  if (event.key === "End") target = tabs.value.at(-1);
  if (!target) return;
  event.preventDefault();
  selectTab(target);
  await nextTick();
  tabStrip.value?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
}
const renameTarget = ref<ChenWorkspaceTab | null>(null);
const renameTitle = ref("");
const renamable = (tab: ChenWorkspaceTab) => tab.kind === "query" || tab.kind === "console";
function renameTab(tab: ChenWorkspaceTab) {
  if (!renamable(tab)) return;
  renameTitle.value = tab.title;
  renameTarget.value = tab;
}
function finishRename() {
  const title = renameTitle.value.trim();
  if (!title || !renameTarget.value) return;
  renameTarget.value.title = title.slice(0, 80);
  renameTarget.value = null;
}
function tabMenu(tab: ChenWorkspaceTab) {
  const index = tabs.value.indexOf(tab);
  const others = tabs.value.filter((item) => item.id !== tab.id);
  const right = tabs.value.slice(index + 1);
  const blocked = (item: ChenWorkspaceTab) => {
    const query = workspaceQuery(item);
    return !!query && closeBlocked(query);
  };
  const cannotClose = (list: ChenWorkspaceTab[]) => !list.length || list.some(blocked);
  return [
    ...(renamable(tab)
      ? [{ label: t("Chen.GoV1RenameTab"), icon: "i-lucide-pencil", onSelect: () => renameTab(tab) }]
      : []),
    ...(isQueryWorkspaceTab(tab)
      ? [
          {
            label: t("Chen.GoV1DuplicateQuery"),
            icon: "i-lucide-copy-plus",
            disabled: !sessionReady.value || !session.value?.permissions.can_paste,
            onSelect: () => restoreQuery(tab.context, tab.sql)
          }
        ]
      : []),
    {
      label: t("Chen.GoV1CloseTab"),
      icon: "i-lucide-x",
      disabled: blocked(tab),
      onSelect: () => closeTab(tab)
    },
    {
      label: t("Chen.GoV1CloseOtherTabs"),
      icon: "i-lucide-panel-top-close",
      disabled: cannotClose(others),
      onSelect: () => closeTabs(others)
    },
    {
      label: t("Chen.GoV1CloseTabsRight"),
      icon: "i-lucide-arrow-right-to-line",
      disabled: cannotClose(right),
      onSelect: () => closeTabs(right)
    }
  ];
}
function isCurrent(query: QueryWorkspaceTab) {
  return !disposed && !query.closed;
}
function isConnectionCurrent(scope: SessionConnection) {
  return !disposed && connection === scope;
}
function retireConnection(scope: SessionConnection | null) {
  scope?.controller.abort();
  if (scope?.session && scope.session.state !== "closed") void scope.api.closeSession(scope.session.id).catch(() => {});
}

async function loadRows(
  query: QueryWorkspaceTab,
  id: string,
  offset = 0,
  execution = query.resultTabs.find((result) => result.id === id)?.execution ||
    query.resultExecution ||
    query.execution,
  sql = query.resultTabs.find((result) => result.id === id)?.sql ||
    (execution?.id === query.execution?.id ? query.executionSql : query.resultSql),
  append = false,
  firstPage?: GoRows | Promise<GoRows>
) {
  if (
    !sessionReady.value ||
    !execution ||
    query.console?.state !== "ready" ||
    execution.console_id !== query.console.id ||
    editDirty(query.edit) ||
    query.edit.busy
  )
    return;
  const generation = ++query.loadGeneration;
  query.loadingRows = true;
  query.resultLoadError = null;
  const endRead = beginResultRead(api, id);
  try {
    const settings = query.pendingLoading || query.loadingSettings;
    const limit = settings.batchSize;
    const failedArchive = !offset && runForExecution(query, execution)?.sets.find((set) => set.id === id)?.error;
    const transactionRevision = query.console?.transaction?.revision;
    // Other statement results already have a 50-row history page. When the
    // user selects one, fetch only the missing suffix of a larger grid batch.
    if (
      !firstPage && !offset && !append && !execution.object_plan && !query.edit.refreshRequired &&
      query.rows?.id !== id && query.resultTabs.some((item) => item.id === id && item.execution.id === execution.id)
    ) firstPage = sharedFirstRead(query, execution.id, id);
    const signal = resultsController.signal;
    const read = () => api.rows(id, offset, failedArchive ? Math.max(50, limit) : limit, signal);
    const checked = (result: GoRows) => {
      if (result.id !== id || result.offset !== Math.min(offset, result.total_rows))
        throw new Error(t("Chen.GoV1ResultLoadFailed"));
      return result;
    };
    // A validated inline page can enter the grid in the same Vue flush as
    // its history record. Do not render the just-finished snapshot in between.
    let page = checked(firstPage && "rows" in firstPage ? firstPage : await (firstPage ?? read()));
    if (firstPage && page.rows.length < limit && page.next_offset === page.rows.length) {
      signal.throwIfAborted();
      const tail = await api.rows(id, page.next_offset, limit - page.rows.length, signal);
      const combined = appendResultRows(page, tail);
      if (!combined || tail.total_rows !== page.total_rows) throw new Error(t("Chen.GoV1ResultLoadFailed"));
      page = combined;
    }
    const replacesSource =
      execution.id === query.execution?.id &&
      !query.resultTabs.some((result) => result.id === page.id) &&
      !!(query.executionRefresh || query.executionBrowse || query.executionQueryPage);
    const refreshing = replacesSource && !!query.executionRefresh;
    if (
      refreshing &&
      !page.browse?.supported &&
      page.query_page?.mode !== "database" &&
      offset >= page.total_rows &&
      offset > 0
    ) {
      offset = Math.floor(Math.max(0, page.total_rows - 1) / limit) * limit;
      if (!isCurrent(query) || generation !== query.loadGeneration || !sessionReady.value) return;
      page = checked(await read());
    }
    if (
      isCurrent(query) &&
      generation === query.loadGeneration &&
      sessionReady.value &&
      query.console?.id === execution.console_id &&
      query.console.state === "ready"
    ) {
      if (signal.aborted || (query.execution?.id === execution.id && query.execution.audit_status === "failed")) return;
      // Rows are a read-only projection. Only the draft overlay changes individual cells.
      markRaw(page.rows);
      if (failedArchive) restoreRunPage(query, execution.id, page);
      if (firstPage || failedArchive) page = firstRows(page, limit);
      const previousResultId = query.rows?.id;
      const changedResult = previousResultId !== page.id;
      const previousResults = [...query.resultTabs.map((result) => result.id), query.cachedResult?.id].filter(
        (value): value is string => !!value
      );
      const previousBrowse = query.rows?.browse;
      const browseCount = query.browseCount;
      const browseRequest = execution?.id === query.execution?.id ? query.executionBrowse : undefined;
      // Carry a server count only across pages of the same applied query. Refresh and new filters invalidate it.
      const keepBrowseCount =
        browseCount &&
        browseRequest &&
        browseRequest.source_result_id === query.rows?.id &&
        browseCount.source_result_id === query.rows?.id &&
        (browseRequest.offset === undefined || browseRequest.offset === page.browse?.offset) &&
        (browseRequest.page_size === undefined || browseRequest.page_size === page.browse?.page_size) &&
        ((browseRequest.offset !== undefined && browseRequest.offset !== previousBrowse?.offset) ||
          (browseRequest.page_size !== undefined && browseRequest.page_size !== previousBrowse?.page_size));
      if (refreshing || (page.query_page?.mode !== "database" && page.id !== query.cachedResult?.id))
        query.cachedResult = undefined;
      if (
        page.browse?.supported &&
        (!query.rows?.browse?.supported ||
          (changedResult &&
            execution?.id === query.execution?.id &&
            query.executionBrowse &&
            !query.executionBrowse.source_result_id))
      ) {
        query.browseDraft = {
          where: page.browse.where,
          filter: page.browse.filter ? structuredClone(toRaw(page.browse.filter)) : undefined,
          sort: page.browse.sort.map((item) => ({ ...item })),
          page_size: page.browse.page_size
        };
      }
      if (page.cursor_source) {
        // Cursor handles expire independently of the archived display values.
        page = { ...page };
        if (query.console?.transaction?.revision !== transactionRevision) delete page.cursor_source;
      }
      if (append) {
        const merged = appendResultRows(query.rows, page);
        if (!merged) return;
        markRaw(merged.rows);
        query.rows = merged;
      } else query.rows = page;
      if (query.pendingLoading) {
        query.loadingSettings = { ...query.pendingLoading };
        loadingPreferences.value = { ...query.pendingLoading };
        query.browseDraft.page_size = query.pendingLoading.batchSize;
        query.pendingLoading = null;
      }
      if (page.browse?.supported) {
        query.browseDraft.page_size = page.browse.page_size;
        query.loadingSettings.batchSize = page.browse.page_size;
      }
      query.loadMoreFailed = false;
      if (changedResult) {
        query.browseCount =
          page.browse?.supported && keepBrowseCount ? { ...browseCount, source_result_id: page.id } : null;
        query.queryCount =
          !refreshing &&
          page.query_page?.mode === "database" &&
          page.query_page.scope_id &&
          query.queryCount?.scope_id === page.query_page.scope_id
            ? { ...query.queryCount, source_result_id: page.id }
            : null;
      }
      if (page.query_page?.mode === "database") {
        query.loadingSettings = { mode: "page", batchSize: page.query_page.page_size };
      }
      const refresh = refreshing ? query.executionRefresh : undefined;
      const resultRevision =
        execution.transaction?.revision ?? refresh?.transactionRevision ?? query.console?.transaction?.revision;
      if (changedResult) {
        const previousEdit = query.edit;
        query.resultViewId = refresh?.viewId || id;
        query.edit = createEditDraft();
        if (refresh) {
          query.edit.status = previousEdit.status;
          query.edit.saveError = previousEdit.saveError;
          if (previousEdit.transactionStale && (query.console?.transaction?.revision ?? 0) > (resultRevision ?? -1)) {
            query.edit.transactionStale = previousEdit.transactionStale;
            query.edit.refreshRequired = true;
          }
          const currentOffset = page.browse?.supported
            ? page.browse.offset
            : page.query_page?.mode === "database"
              ? page.query_page.offset
              : 0;
          const pageSize = page.browse?.page_size || page.query_page?.page_size || limit;
          if (!page.rows.length && currentOffset > 0) refresh.retryOffset = Math.max(0, currentOffset - pageSize);
        }
      }
      query.resultId = id;
      query.resultTransactionRevision = resultRevision;
      // Row loading may finish after more statements or audit updates arrive.
      // Retain the latest snapshot for this execution without changing its SQL source.
      query.resultExecution = {
        ...(query.execution?.id === execution.id
          ? query.execution
          : query.resultExecution?.id === execution.id
            ? query.resultExecution
            : execution)
      };
      query.resultSql = page.source_sql || sql;
      if (execution.id === query.execution?.id) query.loadedExecutionId = execution.id;
      const resultTab = { id: page.id, execution: query.resultExecution, sql: query.resultSql };
      if (query.resultTabs.some((result) => result.id === page.id)) {
        query.resultTabs = query.resultTabs.map((result) => (result.id === page.id ? resultTab : result));
      } else if (previousResultId && replacesSource) {
        query.replacedResultIds.push(previousResultId);
        query.resultTabs = query.resultTabs.length
          ? query.resultTabs.map((result) => (result.id === previousResultId ? resultTab : result))
          : [resultTab];
      } else {
        query.replacedResultIds = [];
        query.resultTabs = (query.pinnedSource ? [page.id] : query.resultExecution.result_ids).map((resultId) => ({
          id: resultId,
          execution: query.resultExecution!,
          sql:
            query.resultExecution!.statement_results.find((result) => result.result_id === resultId)?.source_sql ||
            query.resultSql
        }));
      }
      // Pinning retains the same data view until its owner runs another SQL result.
      // A refreshed shared source must not reappear stale when the pin is removed.
      if (changedResult && previousResultId && replacesSource) {
        for (const peer of queries.value) {
          if (
            peer === query ||
            peer.console?.id !== query.console?.id ||
            !peer.resultTabs.some((result) => result.id === previousResultId)
          )
            continue;
          if (
            peer.rows?.id === previousResultId &&
            (editDirty(peer.edit) || peer.edit.busy || executionActive(peer.execution))
          ) {
            peer.edit.refreshRequired = true;
            continue;
          }
          peer.replacedResultIds.push(previousResultId);
          peer.resultTabs = peer.resultTabs.map((result) => (result.id === previousResultId ? resultTab : result));
          if (peer.rows?.id !== previousResultId) continue;
          const previousExecution = peer.resultExecution;
          peer.rows = query.rows;
          peer.resultId = page.id;
          peer.resultSql = query.resultSql;
          peer.resultTransactionRevision = query.resultTransactionRevision;
          peer.loadingSettings = { ...query.loadingSettings };
          peer.browseDraft = JSON.parse(JSON.stringify(query.browseDraft));
          peer.browseCount = query.browseCount;
          peer.queryCount = query.queryCount;
          peer.cachedResult = query.cachedResult;
          peer.resultExecution = query.resultExecution;
          if (peer.execution?.id === previousExecution?.id) {
            peer.execution = query.execution;
            peer.executionSql = query.executionSql;
            peer.executionVersion = query.executionVersion;
            peer.loadedExecutionId = query.loadedExecutionId;
            peer.executionBrowse = query.executionBrowse;
            peer.executionQueryPage = query.executionQueryPage;
            peer.executionRefresh = undefined;
            peer.executionEditPlan = undefined;
            peer.executionPlanNumber = undefined;
          }
          peer.edit = {
            ...createEditDraft(),
            status: query.edit.status,
            saveError: query.edit.saveError,
            refreshRequired: query.edit.refreshRequired,
            transactionStale: query.edit.transactionStale
          };
        }
      }
      if (query.kind !== "console") retireResults(api, queries, execution.console_id, previousResults);
    }
  } catch (cause) {
    if (
      isCurrent(query) &&
      generation === query.loadGeneration &&
      query.console?.id === execution.console_id &&
      sessionReady.value
    ) {
      query.resultLoadError = { message: failureText(cause), id, offset, execution, sql, append };
      if (query.executionRefresh && execution.id === query.execution?.id)
        recordSavedRefreshError(query, query.resultLoadError.message);
      if (append) query.loadMoreFailed = true;
    }
  } finally {
    endRead();
    if (generation === query.loadGeneration) query.loadingRows = false;
  }
}
function retryRows(query: QueryWorkspaceTab) {
  const failed = query.resultLoadError;
  if (failed && !query.busy && !query.pending)
    void loadRows(query, failed.id, failed.offset, failed.execution, failed.sql, failed.append);
}
function recordSavedRefreshError(query: QueryWorkspaceTab, message: string) {
  if (query.edit.refreshRequired && (query.edit.status === "committed" || query.edit.status === "staged"))
    query.edit.refreshError = message;
}
// A missing SSE snapshot also marks the local console lost. Only an explicit
// server state authorizes retiring the old handle without an idle probe.
const confirmedLost = new WeakSet<GoConsole>();
function acceptExecution(query: QueryWorkspaceTab, snapshot: GoExecution, requestId?: string, firstPage?: GoRows) {
  if (!isCurrent(query)) return;
  if (query.closeReceipt && acceptRollbackEvent(query, snapshot)) return;
  // A failed browse commit can retire the connection before its receipt arrives.
  // Accept only the original edit's unknown outcome and later audit updates.
  if (query.console?.purpose === "browse" && query.console.state === "lost" &&
      (query.pending?.editPlanId || (query.executionEditPlan && query.execution?.status === "unknown"))) {
    const pending = query.pending;
    const known = pending ? pending.accepted : query.execution;
    const plan = pending ? pending.editPlanId : query.executionEditPlan;
    if (!confirmedLost.has(query.console) || !plan || query.edit.plan?.plan_id !== plan ||
        snapshot.console_id !== query.console.id || !snapshot.id || !snapshot.request_id ||
        snapshot.request_id !== (pending?.id ?? known?.request_id) ||
        (known && (known.id !== snapshot.id || (snapshot.revision ?? 0) < (known.revision ?? 0))) ||
        snapshot.status !== "unknown" || snapshot.edit?.plan_id !== plan || snapshot.edit.outcome !== "unknown" ||
        snapshot.edit.changes_applied || snapshot.result_ids.length) return;
    if (pending) {
      finishSubmission(query, snapshot);
      return;
    }
  }
  if (
    query.pending?.submissionUnknown &&
    !query.busy &&
    !query.closeActivity &&
    query.closeReceipt?.outcome !== "unknown" &&
    snapshot.request_id === query.pending.id &&
    query.console?.state === "ready" &&
    snapshot.console_id === query.console.id
  ) {
    finishSubmission(query, snapshot);
    return;
  }
  const live = acceptQueryExecution(query, snapshot);
  if (!live) {
    if (query.console?.state !== "ready" || !matchesPendingReceipt(query, snapshot)) return;
    const previous = query.runs?.find(
      (run) => run.executionId === snapshot.id && run.consoleId === snapshot.console_id
    );
    // A delayed receipt belongs to the preceding run, never to the new
    // request. Keep its status if the new POST is subsequently rejected.
    if (query.execution?.id === snapshot.id) query.execution = snapshot;
    // An evicted or indeterminate prompt has no reader for a late result.
    const detached = query.execution?.id !== snapshot.id &&
      (query.kind !== "console" || !previous || snapshot.status === "unknown");
    const abandoned = detached && sessionReady.value && executionRowsReady(snapshot)
      ? snapshot.result_ids.filter((id) => !previous?.sets.some((set) => set.id === id && (set.page || set.error)))
      : [];
    if (previous) void updateRunRecord(query, previous, snapshot, api, resultsController.signal, failureText);
    else trackRunReceipt(query, snapshot, resultsController.signal.aborted);
    retireResults(api, queries, snapshot.console_id, abandoned);
    logReceipt(snapshot);
    return;
  }
  const value = query.execution!;
  const record = runForExecution(query, value, requestId);
  if (record && query.console?.state === "ready")
    void updateRunRecord(query, record, value, api, resultsController.signal, failureText, firstPage);
  else if (query.console?.state === "ready") trackRunReceipt(query, value, resultsController.signal.aborted);
  acceptEditExecution(query.edit, value);
  if (!query.pinnedSource && query.resultTabs.some((result) => result.execution.id === value.id)) {
    for (const id of value.result_ids) {
      if (!query.replacedResultIds.includes(id) && !query.resultTabs.some((result) => result.id === id)) {
        query.resultTabs.push({
          id,
          execution: value,
          sql:
            value.statement_results.find((result) => result.result_id === id)?.source_sql ||
            value.sql ||
            query.executionSql
        });
      }
    }
  }
  if (loggedExecutions.get(value.id)?.split(":")[0] !== value.status && !executionActive(value)) {
    if (
      committedObjectChange(value) ||
      value.transaction?.outcome === "committed" ||
      value.transaction?.outcome === "implicit_commit"
    ) {
      programRevision.value++;
    }
    const owner = programOwner(query);
    if (owner) finishProgramExecution(owner, value);
  }
  logReceipt(value);
  function logReceipt(value: GoExecution) {
    const logState = `${value.status}:${value.audit_status}`;
    const notExecuted = value.error?.code === "implicit_commit_confirmation_required";
    if (loggedExecutions.get(value.id) === logState) return;
    loggedExecutions.set(value.id, logState);
    if (loggedExecutions.size > 200) loggedExecutions.delete(loggedExecutions.keys().next().value!);
    appendLog(
      query.id,
      query.title,
      (value.status === "failed" && !notExecuted) || value.audit_status === "failed"
        ? "error"
        : value.status === "unknown"
          ? "warning"
          : "info",
      `${t(notExecuted ? "Chen.Transaction.NotExecuted" : `Chen.GoV1Status_${value.status}`)} · ${value.id}${value.error && !notExecuted ? ` · ${failureText(value.error)}` : ""} · ${t("Chen.GoV1Audit")}: ${t(`Chen.GoV1Audit_${value.audit_status}`)}`
    );
  }
  if (!["queued", "running", "waiting_review", "cancel_requested", "succeeded"].includes(value.status)) {
    if (query.executionBrowse?.action === "append") query.loadMoreFailed = true;
    if (!["command_review_required", "command_warning_confirmation_required"].includes(value.error?.code || ""))
      query.pendingLoading = null;
  }
  if (value.status === "succeeded" && value.browse_count && value.browse_count.source_result_id === query.rows?.id)
    query.browseCount = value.browse_count;
  if (
    value.status === "succeeded" &&
    value.query_count &&
    value.query_count.source_result_id === query.rows?.id &&
    value.query_count.scope_id === query.rows.query_page?.scope_id
  )
    query.queryCount = value.query_count;
  const execution = query.execution!;
  if (query.executionRefresh && ["failed", "unknown", "canceled"].includes(execution.status))
    recordSavedRefreshError(
      query,
      execution.error ? failureText(execution.error) : t(`Chen.GoV1Status_${execution.status}`)
    );
  const run = query.planRuns.find((item) => item.number === query.executionPlanNumber);
  if (run && run.state === "pending" && !executionActive(execution)) {
    if (execution.plan) {
      run.planRequestId = execution.plan.request_id;
      void loadQueryPlan(query, run, api);
    } else {
      run.state = "failed";
      run.error = execution.error ? failureText(execution.error) : t(`Chen.GoV1Status_${execution.status}`);
    }
  }
  if (
    // The prompt console renders its own timeline, with no second, hidden result grid.
    query.kind !== "console" &&
    executionRowsReady(value) &&
    (!query.executionBrowse || value.status === "succeeded") &&
    (!query.executionQueryPage || value.status === "succeeded") &&
    query.loadedExecutionId !== value.id &&
    !query.loadingRows &&
    !query.resultLoadError
  )
    void loadRows(
      query,
      value.result_ids[0]!,
      query.executionBrowse?.action === "append"
        ? query.executionBrowse.offset || 0
        : query.executionRefresh?.offset || 0,
      query.execution,
      query.executionSql,
      query.executionBrowse?.action === "append",
      firstPage ?? (record && sharedFirstRead(query, value.id, value.result_ids[0]!))
    );
}
function requestExportDownload(query: QueryWorkspaceTab, id: string) {
  const requested = requestedDownloads.get(query) || new Set<string>();
  requested.add(id);
  requestedDownloads.set(query, requested);
}
function acceptExport(query: QueryWorkspaceTab, value: GoExport) {
  if (!isCurrent(query)) return;
  const requested = requestedDownloads.get(query);
  const index = query.exportJobs.findIndex((job) => job.id === value.id);
  if (index < 0 && !requested?.has(value.id)) return;
  const job = index < 0 ? value : reconcileExport(query.exportJobs[index]!, value);
  if (index < 0) query.exportJobs.unshift(job);
  else query.exportJobs[index] = job;
  if (!requested?.has(job.id) || exportActive(job) || (job.status === "succeeded" && !job.ready)) return;
  if (job.status === "succeeded" && query.exportActions[job.id]?.busy === "cancel") return;
  requested.delete(job.id);
  if (job.status === "succeeded") {
    void handleExportAction(query, job.id, "download");
  } else if (job.status === "failed" || job.status === "unknown") {
    toast.add({
      title: job.filename || t("Chen.GoV1ExportTask"),
      description: job.error ? failureText(job.error) : t(`Chen.GoV1Status_${job.status}`),
      color: "error"
    });
  }
}
function exportNotFound(cause: unknown) {
  return cause instanceof ChenGoError && cause.status === 404 && cause.code === "not_found";
}
function forgetExport(query: QueryWorkspaceTab, id: string) {
  requestedDownloads.get(query)?.delete(id);
  query.exportJobs = query.exportJobs.filter((job) => job.id !== id);
  delete query.exportActions[id];
}
async function syncExport(query: QueryWorkspaceTab, id: string) {
  if (session.value?.state === "closed" || syncingExports.has(id)) return;
  const sessionApi = api;
  syncingExports.add(id);
  try {
    const current = await sessionApi.getExport(id);
    if (sessionApi === api && session.value?.state !== "closed") acceptExport(query, current);
  } catch (cause) {
    if (!exportNotFound(cause)) throw cause;
    if (isCurrent(query) && sessionApi === api) forgetExport(query, id);
  } finally {
    syncingExports.delete(id);
  }
}
function syncTrackedExports() {
  if (!sessionReady.value) return;
  const reads: Promise<void>[] = [];
  for (const query of queries.value) {
    const ids = new Set(requestedDownloads.get(query));
    for (const job of query.exportJobs) if (exportNeedsSync(job)) ids.add(job.id);
    for (const id of ids) reads.push(syncExport(query, id));
  }
  return Promise.allSettled(reads);
}
// A fast job can finish before its submission response identifies it to the event listener.
useIntervalFn(syncTrackedExports, 3000);
function disconnectProgram(query: QueryWorkspaceTab) {
  if (saveFollowup?.tab.data === query) endSaveFollowup(false);
  const owner = programOwner(query);
  if (!owner) return;
  if (submittedPrograms.get(owner)?.createdRef) {
    owner.createState = "unknown";
    owner.readError = t("Chen.Transaction.OutcomeUnknown");
  }
  finishProgramTransaction(owner, "unknown");
}
function closeWorkspaceQuery(query: QueryWorkspaceTab) {
  archiveConnection(query, session.value?.id || "");
  query.busy = false;
  disconnectProgram(query);
  closeQuerySession(query);
}
function loseConsole(query: QueryWorkspaceTab) {
  archiveConnection(query, session.value?.id || "");
  query.busy = false;
  disconnectProgram(query);
  interruptQueryPlans(query);
  if (query.console) query.console.state = "lost";
  if (query.execution && executionActive(query.execution)) query.execution = { ...query.execution, status: "unknown" };
  query.error = t("Chen.GoV1ConnectionLost");
  if (query.console?.purpose === "browse" && query.pending?.editPlanId && query.pending.accepted)
    acceptExecution(query, query.pending.accepted);
}
function acceptConsole(query: QueryWorkspaceTab, value: GoConsole) {
  if (query.console?.id !== value.id || (value.transaction?.revision ?? 0) < (query.console?.transaction?.revision ?? 0)) return;
  if (
    query.rows &&
    value.transaction?.notice &&
    value.transaction.notice.id !== query.console?.transaction?.notice?.id
  ) {
    finishResultTransaction(query, value.transaction.notice.outcome);
  }
  const notice = value.transaction?.notice;
  if (notice && notice.id !== query.console?.transaction?.notice?.id) {
    const owner = programOwner(query);
    if (owner) finishProgramTransaction(owner, notice.outcome);
  }
  query.console = value;
  if (value.state === "lost") confirmedLost.add(query.console);
  query.context = { database: value.database, schema: value.schema };
}
function acceptEvent(event: GoEvent) {
  if (event.type !== "reset") {
    if (event.sequence <= sequence) return;
    if (event.sequence !== sequence + 1) {
      // A fresh subscription asks the server for a complete session/console reset.
      sequence = 0;
      throw new Error("Chen event sequence gap");
    }
  }
  sequence = event.sequence;
  if (event.type === "ai.message" && props.tab && sessionReady.value)
    handleChenSqlAiWireMessage(props.tab.id, event.data);
  if (event.type === "execution.updated") {
    const value = event.data as GoExecution;
    for (const query of queries.value.filter((query) => query.console?.id === value.console_id))
      acceptExecution(query, value);
  }
  if (event.type === "export.updated") {
    const value = event.data as GoExport;
    const query = queries.value.find(
      (query) => query.exportJobs.some((job) => job.id === value.id) || requestedDownloads.get(query)?.has(value.id)
    );
    if (query) acceptExport(query, value);
  }
  if (event.type === "session.updated") {
    const wasReady = sessionReady.value;
    session.value = event.data as GoWorkspaceSession;
    if (!wasReady && sessionReady.value) {
      for (const query of queries.value) {
        if (query.execution) acceptExecution(query, query.execution);
        for (const receipt of pendingRunReceipts(query)) {
          if (receipt.id !== query.execution?.id && receipt.audit_status !== "pending") acceptExecution(query, receipt);
        }
      }
    }
  }
  if (event.type === "console.updated") {
    const value = event.data as GoConsole;
    for (const query of queries.value.filter((query) => query.console?.id === value.id)) {
      acceptConsole(query, value);
      if (value.state === "lost" && query.console?.state === "lost") loseConsole(query);
    }
  }
  if (event.type === "session.closed") {
    if (session.value) session.value.state = "closed";
    eventController.abort();
    error.value = chenErrorText((event.data as { reason?: string }).reason, t, "session_closed");
    for (const query of queries.value) closeWorkspaceQuery(query);
    markDisconnected(error.value);
  }
  if (event.type === "reset") {
    const snapshot = event.data as { session: GoWorkspaceSession; consoles: GoConsole[]; executions: GoExecution[] };
    session.value = snapshot.session;
    if (sessionReady.value) void connectSqlAi();
    for (const query of queries.value) {
      if (!query.console) continue;
      const current = (snapshot.consoles || []).find((item) => item.id === query.console!.id);
      if (current) acceptConsole(query, current);
      if (!current || (current.state === "lost" && query.console?.state === "lost")) loseConsole(query);
      const execution = (snapshot.executions || []).find((item) =>
        query.pending
          ? item.console_id === query.console?.id && item.request_id === query.pending.id
          : item.id === query.execution?.id
      );
      if (query.pending && !execution) query.pending.resync = true;
      if (execution) acceptExecution(query, execution);
      const rollback = query.closeReceipt;
      if (rollback && (!rollback.executionId || rollback.executionId !== execution?.id)) {
        const update = snapshot.executions?.find((item) =>
          item.console_id === rollback.consoleId &&
          (rollback.executionId ? item.id === rollback.executionId : item.request_id === rollback.requestId)
        );
        if (update) acceptRollbackEvent(query, update);
      }
      for (const receipt of pendingRunReceipts(query)) {
        if (receipt.id === execution?.id) continue;
        const updated = snapshot.executions?.find(
          (item) => item.id === receipt.id && item.console_id === receipt.console_id
        );
        if (updated) acceptExecution(query, updated);
        else if (receipt.audit_status !== "pending") acceptExecution(query, receipt);
        else void syncExecution(query, receipt).catch(() => {});
      }
    }
    if (snapshot.session.state === "closed") {
      eventController.abort();
      for (const query of queries.value) closeWorkspaceQuery(query);
      markDisconnected(t("Chen.GoV1SessionClosed"));
    }
  }
}
async function syncExecution(query: QueryWorkspaceTab, missing?: GoExecution) {
  if (!isCurrent(query) || !sessionReady.value || query.console?.state !== "ready") return;
  const sessionId = session.value?.id;
  const consoleId = query.console.id;
  const signal = resultsController.signal;
  const sync = async (receipt: GoExecution) => {
    const snapshot = await api.execution(receipt.id);
    if (
      signal.aborted || !isCurrent(query) || session.value?.id !== sessionId ||
      query.console?.id !== consoleId || snapshot.console_id !== consoleId || snapshot.id !== receipt.id ||
      (query.execution?.id !== snapshot.id && !matchesPendingReceipt(query, snapshot))
    ) return;
    acceptExecution(query, snapshot);
  };
  if (missing) return sync(missing);
  const current = !query.pending && query.execution;
  const preceding = pendingRunReceipts(query).filter(
    (receipt) => receipt.audit_status === "pending" && (!current || current.id !== receipt.id)
  );
  await Promise.all([
    Promise.allSettled(preceding.map(sync)),
    current && current.console_id === consoleId && (executionActive(current) || current.audit_status === "pending")
      ? sync(current)
      : undefined
  ]);
}
async function watchEvents(scope: SessionConnection) {
  const { api, controller } = scope;
  let delay = 1000;
  while (isConnectionCurrent(scope) && !controller.signal.aborted && scope.session) {
    try {
      const stream = await api.events(scope.session.id, sequence, controller.signal);
      if (!isConnectionCurrent(scope) || controller.signal.aborted) break;
      eventConnected.value = true;
      // Last-Event-ID resumes the stream. On a fresh subscription reset contains the snapshots.
      if (sequence) void Promise.allSettled(queries.value.map((query) => syncExecution(query)));
      void syncTrackedExports();
      delay = 1000;
      await readChenEvents(
        stream,
        (event) => {
          if (isConnectionCurrent(scope) && !controller.signal.aborted) acceptEvent(event);
        },
        controller.signal
      );
    } catch (cause) {
      if (!isConnectionCurrent(scope) || controller.signal.aborted) break;
      if (cause instanceof ChenGoError && [401, 403, 404, 410].includes(cause.status)) {
        error.value = failureText(cause);
        if (session.value) session.value.state = "closed";
        for (const query of queries.value) closeWorkspaceQuery(query);
        markDisconnected(error.value);
        break;
      }
    } finally {
      if (isConnectionCurrent(scope)) eventConnected.value = false;
    }
    if (!isConnectionCurrent(scope) || controller.signal.aborted) break;
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const done = () => {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", done);
        resolve();
      };
      timer = setTimeout(done, delay);
      controller.signal.addEventListener("abort", done, { once: true });
    });
    delay = Math.min(delay * 2, 10_000);
  }
}
const connectionLimit = reactive(new WeakSet<QueryWorkspaceTab>());
function capacityConnections(current: ChenWorkspaceTab) {
  const query = workspaceQuery(current);
  if (!query || !connectionLimit.has(query)) return [];
  return tabs.value.filter((tab) => tab !== current && workspaceQuery(tab)?.console?.state === "ready")
    .map((tab) => ({ label: objectTitle(tab), onSelect: () => selectTab(tab) }));
}
async function connectQuery(query: QueryWorkspaceTab, browseOnOpen = false) {
  if (!sessionReady.value || !session.value || query.busy) return;
  const sessionId = session.value.id;
  const queryApi = api;
  query.busy = true;
  connectionLimit.delete(query);
  query.error = "";
  try {
    const console = await queryApi.openConsole(
      sessionId,
      { database: query.context.database || undefined, schema: query.context.schema || undefined },
      query.kind === "preview" && query.browseObject ? "browse" : undefined
    );
    if (!isCurrent(query) || session.value?.id !== sessionId || api !== queryApi) {
      await releaseConsole(queryApi, console);
      return;
    }
    if (session.value?.id !== sessionId || session.value.state === "closed" || eventController.signal.aborted) {
      query.console = { ...console, state: "closed" };
      return;
    }
    query.console = console;
    query.context = { database: console.database, schema: console.schema };
  } catch (cause) {
    if (isCurrent(query)) {
      query.error = failureText(cause);
      if (cause instanceof ChenGoError && cause.code === "console_limit") connectionLimit.add(query);
    }
    return;
  } finally {
    if (isCurrent(query)) query.busy = false;
  }
  // Submit before Vue renders a temporary ready-but-empty table between these two requests.
  if (browseOnOpen && isCurrent(query)) await browseTable(query);
}
async function newQuery(
  context = tabContext(activeTab.value, defaultContext.value),
  object?: GoCatalogRelation,
  preview = false,
  browse = false,
  kind: "query" | "console" = "query"
) {
  if (!sessionReady.value) return;
  if (object && !preview && !browse && !session.value?.permissions.can_paste) return;
  const sql = object ? objectSelect(object, session.value!.dialect, preview) : "";
  const query = reactive(
    newQueryTab(
      nextQueryTitle(t(preview ? "Chen.GoV1Preview" : kind === "console" ? "Chen.Console" : "Chen.Query")),
      context,
      sql,
      !!object && !preview
    )
  );
  query.kind = kind;
  if (preview || browse) query.kind = "preview";
  if (browse && object) {
    query.browseObject = object;
    query.title = object.name;
  }
  tabs.value.push(query);
  activeId.value = query.id;
  drawer.value = false;
  await connectQuery(query, !!query.browseObject);
  if (!isCurrent(query)) return;
  if (!query.browseObject && preview && query.console) await submit(query, sql, 1);
  return query;
}
type RefreshSource = "manual" | "automatic" | "confirmed";
async function browseTable(query: QueryWorkspaceTab, request?: GoBrowseRequest, refresh?: RefreshSource): Promise<void> {
  if (
    !query.browseObject ||
    !sessionReady.value ||
    query.console?.state !== "ready" ||
    query.busy ||
    query.pending ||
    executionActive(query.execution) ||
    query.loadingRows ||
    query.edit.busy ||
    editDirty(query.edit)
  )
    return;
  const appliedRequest: GoBrowseRequest =
    request ||
    (query.rows?.browse?.supported
      ? { source_result_id: query.rows.id, offset: query.rows.browse.offset }
      : {
          schema: query.browseObject.schema,
          table: query.browseObject.name,
          page_size: query.loadingSettings.batchSize
        });
  appliedRequest.confirm_reexecution = refresh !== "automatic";
  query.loadGeneration++;
  query.pending = {
    sql: objectSelect(query.browseObject, session.value!.dialect, true),
    version: 1,
    id: newChenRequestId(),
    browse: appliedRequest,
    refresh: !!refresh
  };
  await recoverSubmission(query);
}
async function pageQuery(query: QueryWorkspaceTab, request: GoQueryPageRequest, refresh?: RefreshSource): Promise<void> {
  if (
    !isCurrent(query) ||
    !sessionReady.value ||
    resultLoadingLocked(query, !!refresh) ||
    request.source_result_id !== query.rows?.id
  )
    return;
  request = { ...request, confirm_reexecution: refresh !== "automatic" };
  if (request.action === "page" && query.rows?.query_page?.mode !== "database" && query.resultExecution) {
    query.cachedResult = {
      id: query.rows!.id,
      offset: query.rows!.offset,
      execution: query.resultExecution,
      sql: query.resultSql,
      loadingSettings: { ...query.loadingSettings }
    };
  }
  query.loadGeneration++;
  query.pending = {
    sql: query.resultSql,
    version: query.executionVersion,
    id: newChenRequestId(),
    queryPage: request,
    refresh: !!refresh
  };
  await recoverSubmission(query);
}
async function restoreCachedResult(query: QueryWorkspaceTab) {
  const cached = query.cachedResult;
  if (
    !cached ||
    cached.execution.console_id !== query.console?.id ||
    !isCurrent(query) ||
    !sessionReady.value ||
    resultLoadingLocked(query)
  )
    return;
  query.pendingLoading = { ...cached.loadingSettings };
  await loadRows(query, cached.id, cached.offset, cached.execution, cached.sql);
}
async function changeLoading(query: QueryWorkspaceTab, input: GoResultLoadingSettings) {
  if (!sessionReady.value || resultLoadingLocked(query)) return;
  const settings = normalizeResultLoading(input);
  settings.batchSize = Math.min(
    settings.batchSize,
    query.rows?.browse?.supported ? query.rows.browse.max_page_size : 1000
  );
  if (query.rows?.query_page?.mode === "database") settings.mode = "page";
  if (settings.mode === query.loadingSettings.mode && settings.batchSize === query.loadingSettings.batchSize) return;
  query.pendingLoading = settings;
  query.loadMoreFailed = false;
  if (query.rows?.query_page?.mode === "database") {
    settings.batchSize = Math.min(settings.batchSize, query.rows.query_page.max_page_size);
    await pageQuery(query, {
      source_result_id: query.rows.id,
      action: "page",
      page_size: settings.batchSize,
      offset: 0
    });
  } else if (query.rows?.browse?.supported) {
    await browseTable(query, { source_result_id: query.rows.id, page_size: settings.batchSize, offset: 0 });
  } else if (query.rows) await loadRows(query, query.rows.id, 0);
  else {
    query.loadingSettings = settings;
    query.browseDraft.page_size = settings.batchSize;
    loadingPreferences.value = { ...settings };
    query.pendingLoading = null;
  }
}
async function loadMore(query: QueryWorkspaceTab, automatic = false) {
  if (
    !sessionReady.value ||
    resultLoadingLocked(query) ||
    !hasMoreResultRows(query) ||
    (automatic && (query.loadMoreFailed || !queryVisible(query)))
  )
    return;
  query.loadMoreFailed = false;
  const rows = query.rows!;
  if (query.resultLoadError) {
    retryRows(query);
    return;
  }
  if (rows.next_offset !== undefined) {
    await loadRows(query, rows.id, rows.next_offset, undefined, undefined, true);
  } else if (rows.browse?.supported) {
    await browseTable(query, { action: "append", source_result_id: rows.id, offset: rows.rows.length });
    if (query.error) query.loadMoreFailed = true;
  }
}
async function applyEdits(query: QueryWorkspaceTab, plan: GoEditPlan) {
  if (
    !isCurrent(query) ||
    query.edit.refreshRequired ||
    query.readOnly ||
    !sessionReady.value ||
    query.console?.state !== "ready" ||
    query.busy ||
    query.pending ||
    executionActive(query.execution) ||
    query.edit.plan?.plan_id !== plan.plan_id
  )
    return;
  query.pending = { sql: plan.sql, version: 1, id: newChenRequestId(), editPlanId: plan.plan_id };
  await recoverSubmission(query);
}
const refreshPrompt = shallowRef<{ query: QueryWorkspaceTab; resultId: string; consoleId: string; sql: string }>();
function confirmRefresh() {
  const prompt = refreshPrompt.value;
  refreshPrompt.value = undefined;
  if (!prompt || prompt.query.rows?.id !== prompt.resultId || prompt.query.console?.id !== prompt.consoleId) return;
  void refreshData(prompt.query, "confirmed");
}
async function refreshData(query: QueryWorkspaceTab, source: RefreshSource = "manual", targetOffset?: number) {
  const automatic = source === "automatic";
  const afterSave = automatic || !!query.edit.refreshError;
  if (query.edit.refreshError) {
    if (query.pending?.refresh) return recoverSubmission(query);
    if (query.resultLoadError) return retryRows(query);
  }
  if (!isCurrent(query) || !sessionReady.value || resultLoadingLocked(query, true) || !query.rows) return;
  if (query.resultExecution?.object_plan) {
    await loadRows(query, query.rows.id, targetOffset ?? query.rows.offset, query.resultExecution, query.resultSql);
    return;
  }
  // Saving a draft does not authorize replaying the source SQL, even for an empty last page.
  const page = query.browseObject ? query.rows.browse : query.rows.query_page;
  if (page?.requires_reexecution_confirmation && source !== "confirmed") {
    if (automatic && query.edit.refreshRequired) {
      // Pinned views share the same stale result until a confirmed refresh replaces it.
      for (const peer of queries.value) {
        if (peer === query || peer.console?.id !== query.console?.id || peer.rows?.id !== query.rows.id) continue;
        peer.edit.refreshRequired = true;
        if (!peer.edit.busy && !editDirty(peer.edit) && !peer.edit.transactionStale) peer.edit.status = query.edit.status;
      }
    } else if (!automatic && query.console) {
      refreshPrompt.value = {
        query,
        resultId: query.rows.id,
        consoleId: query.console.id,
        sql: query.rows.browse?.full_sql || query.rows.source_sql || query.resultSql
      };
    }
    return;
  }
  if (query.browseObject)
    await browseTable(
      query,
      query.rows.browse?.supported
        ? {
            source_result_id: query.rows.id,
            action: !afterSave && session.value?.dialect === "sqlserver" ? "refresh" : "page",
            offset: targetOffset ?? query.rows.browse.offset
          }
        : undefined,
      source
    );
  // Never infer permission to resubmit arbitrary editor text from missing edit metadata.
  else
    await pageQuery(
      query,
      {
        source_result_id: query.rows.id,
        action: query.rows.query_page?.mode === "database" ? "page" : "refresh",
        offset:
          targetOffset ??
          (query.rows.query_page?.mode === "database" ? query.rows.query_page.offset : query.rows.offset),
        page_size:
          query.rows.query_page?.mode === "database" ? query.rows.query_page.page_size : query.loadingSettings.batchSize
      },
      source
    );
}
// Refresh from the session lifecycle, including background tabs and manual transactions.
// Failed/uncertain writes retain their draft and outcome until the user discards it.
const refreshedEdits = new WeakMap<QueryWorkspaceTab, string>();
watch(
  () =>
    queries.value.map((query) => [
      query.execution?.id,
      query.execution?.status,
      query.execution?.audit_status,
      query.busy,
      query.pending,
      query.loadingRows,
      query.edit.status,
      query.edit.busy,
      query.executionRefresh?.retryOffset,
      sessionReady.value
    ]),
  () => {
    for (const query of queries.value) {
      const execution = query.execution;
      if (
        execution?.status === "succeeded" &&
        execution.audit_status === "recorded" &&
        query.executionRefresh?.retryOffset !== undefined &&
        sessionReady.value &&
        !resultLoadingLocked(query, true)
      ) {
        const offset = query.executionRefresh.retryOffset;
        query.executionRefresh.retryOffset = undefined;
        void refreshData(query, "automatic", offset);
        continue;
      }
      if (
        execution?.status !== "succeeded" ||
        execution.audit_status !== "recorded" ||
        !execution.edit?.changes_applied ||
        !["committed", "staged"].includes(query.edit.status) ||
        refreshedEdits.get(query) === execution.id ||
        !query.rows ||
        !sessionReady.value ||
        resultLoadingLocked(query, true)
      )
        continue;
      refreshedEdits.set(query, execution.id);
      if (query.console?.purpose === "browse" && execution.edit.outcome === "committed")
        toast.add({ title: query.title, description: t("Chen.Transaction.Committed"), color: "success" });
      void refreshData(query, "automatic");
    }
  }
);

const [DefineQueryPane, ReuseQueryPane] = createReusableTemplate<{
  item: ChenWorkspaceTab;
  query: QueryWorkspaceTab;
  resultsOnly?: boolean;
}>();
const programEditor = useTemplateRef<InstanceType<typeof GoObjectActionDialog>>("programEditor");
const restoredProgram = shallowRef<GoProgramDraft>();
const stagedPrograms = shallowReactive(new WeakMap<ProgramWorkspaceTab, SubmittedProgram>());
const createdInTransaction = new WeakMap<ProgramWorkspaceTab, string>();
const pendingRenames = new WeakMap<
  QueryWorkspaceTab,
  { planId: string; object: GoProgramSummary; name: string; oid: number }
>();
const renamedInTransaction = new WeakMap<
  QueryWorkspaceTab,
  { object: GoProgramSummary; title: string; baseline: GoProgramDefinition | null }
>();
const sourceReads = shallowReactive(new WeakMap<ProgramWorkspaceTab, { save: SubmittedProgram; rollback: boolean }>());
const definitionRequests = new WeakMap<ProgramWorkspaceTab, { key: string; promise: Promise<GoProgramDefinition> }>();
const programSourceBaseline = shallowRef<GoProgramDefinition>();
let previewEditRevision: number | undefined;
const dialogQueries = computed(() => {
  const bound = programIntent.value?.consoleId || restoredProgram.value?.consoleId;
  return bound ? queries.value.filter((query) => query.console?.id === bound) : tabs.value.filter(isQueryWorkspaceTab);
});
function canLocateDefinition(query: QueryWorkspaceTab) {
  const owner = programOwner(query);
  const draft = recoverableObjectDraft(query);
  return !!owner && !!draft && !draft.requiresRecovery && !!draft.definition &&
    query.execution?.status === "failed" && query.execution.object_plan?.plan_id === draft.planId &&
    (draft.intent.action === "create" || (draft.intent.action === "edit" && !mysqlRoutineTab(owner))) &&
    (!owner.createState || owner.createState === "draft");
}
async function restoreProgram(query: QueryWorkspaceTab) {
  const draft = recoverableObjectDraft(query);
  if (!draft || !sessionReady.value || !query.console || programIntent.value) return;
  if (canLocateDefinition(query)) {
    const owner = programOwner(query)!;
    activeId.value = owner.id;
    owner.section = "definition";
    const execution = query.execution!;
    const plan = execution.object_plan!;
    const oldObject = draft.intent.ref;
    const sameTarget = sameProgramRef(owner.object.ref, plan.ref) ||
      (owner.createState === "draft" && draft.intent.action === "create" &&
        owner.object.ref.database === plan.ref.database && owner.object.ref.schema === plan.ref.schema &&
        owner.object.ref.kind === plan.ref.kind && owner.object.ref.table === plan.ref.table &&
        (!oldObject.name || sameProgramRef(oldObject, plan.ref)));
    const location = execution.console_id === query.console.id && sameTarget &&
      (!draft.intent.oid || draft.intent.oid === owner.object.oid) &&
      !!execution.error?.message && plan.draft_position !== undefined && owner.source.draft === draft.definition
      ? { sql: draft.definition, position: plan.draft_position } : undefined;
    await nextTick();
    if (activeTab.value === owner && query.execution?.id === execution.id)
      definitionPanes.get(owner.id)?.focusDefinition(location);
    return;
  }
  if (draft.submissionRejected) {
    reopenProgram(draft);
    return;
  }
  let recovery: GoProgramDraft = draft;
  const execution = query.execution;
  if (
    draft.requiresRecovery &&
    execution?.object_plan &&
    execution.object_plan.plan_id === query.executionObjectPlan &&
    ["failed", "unknown", "canceled"].includes(execution.status)
  ) {
    const scope = connection;
    const consoleId = query.console.id;
    try {
      const recoveryExecutionId = draft.recoveryExecutionId || execution.id;
      const saved = await api.objectRecovery(consoleId, recoveryExecutionId);
      if (
        connection !== scope ||
        !isCurrent(query) ||
        query.console?.id !== consoleId ||
        query.execution?.id !== execution.id ||
        query.objectDraft !== draft ||
        programIntent.value
      )
        return;
      recovery = {
        ...draft,
        recoveryExecutionId,
        original: { status: "complete", ref: saved.ref, source: "SHOW CREATE", text: saved.definition },
        environment: saved.environment,
        currentStatus: saved.current_status
      };
    } catch (cause) {
      if (connection === scope && isCurrent(query) && query.console?.id === consoleId) query.error = failureText(cause);
      return;
    }
  }
  if (draft.requiresRecovery && !recovery.currentStatus) return;
  reopenProgram(recovery);
}
interface ProgramPanelState {
  panel: ProgramBottomPanel;
  inputs: ProgramInvokeDraft | null;
  signature: string;
  detail?: GoProgramDetail;
  effectiveVersion?: string;
  consoleReturnSection?: "definition" | "properties";
  boundQueryOpened?: boolean;
  editRevision: number;
  allowed?: { draft: string; version: string; consoleId: string };
}
const programPanels = new WeakMap<ProgramWorkspaceTab, ProgramPanelState>();
function panelState(tab: ProgramWorkspaceTab): ProgramPanelState {
  let state = programPanels.get(tab);
  if (!state) {
    state = reactive<ProgramPanelState>({ panel: null, inputs: null, signature: "", editRevision: 0 });
    programPanels.set(tab, state);
  }
  return state;
}
function updateProgramDraft(tab: ProgramWorkspaceTab, draft: string) {
  if (draft === tab.source.draft) return;
  tab.source.draft = draft;
  const panel = panelState(tab);
  panel.editRevision++;
  panel.allowed = undefined;
}
type ProgramChoice = "save" | "existing" | "cancel";
interface ProgramPrompt {
  tab: ProgramWorkspaceTab;
  portal: boolean;
}
const programPrompt = shallowRef<ProgramPrompt>();
let answerProgramPrompt: ((value: ProgramChoice) => void) | undefined;
function chooseProgram(prompt: ProgramPrompt) {
  if (answerProgramPrompt || closeResolver || disposed) return Promise.resolve<ProgramChoice>("cancel");
  programPrompt.value = prompt;
  return new Promise<ProgramChoice>((resolve) => {
    answerProgramPrompt = resolve;
  });
}
function answerProgram(value: ProgramChoice) {
  programPrompt.value = undefined;
  answerProgramPrompt?.(value);
  answerProgramPrompt = undefined;
}

function endSaveFollowup(success: boolean) {
  saveFollowup?.resolve(success);
  saveFollowup = undefined;
}
async function saveBeforeContinuing(tab: ProgramWorkspaceTab) {
  if (saveFollowup || programIntent.value || tab.readError || !isCurrent(tab.data)) return false;
  activeId.value = tab.id;
  tab.section = "definition";
  const done = new Promise<boolean>((resolve) => {
    saveFollowup = { tab, resolve };
  });
  const action = tab.createState === "draft" ? "create" : "edit";
  await programAction({ ...tab.object, action }, tab);
  if (!previewIsOpen(action)) endSaveFollowup(false);
  return done;
}
function previewIsOpen(action: GoProgramIntent["action"]) {
  return programIntent.value?.action === action;
}
async function returnToSourceDraft() {
  const intent = programIntent.value;
  if (!intent?.consoleId || !["create", "edit"].includes(intent.action)) return;
  const owner = tabs.value.find((tab): tab is ProgramWorkspaceTab =>
    tab.kind === "program" && tab.ownsConsole && tab.data.console?.id === intent.consoleId);
  if (!owner || (intent.action === "edit" && (!sameProgramRef(owner.object.ref, intent.ref) || mysqlRoutineTab(owner))))
    return;
  dismissProgramPreview();
  activeId.value = owner.id;
  owner.section = "definition";
  await nextTick();
  if (activeTab.value === owner) definitionPanes.get(owner.id)?.focusDefinition();
}
function dismissProgramPreview() {
  previewEditRevision = undefined;
  if (!saveFollowup?.planId) endSaveFollowup(false);
  programIntent.value = null;
  restoredProgram.value = undefined;
  programSourceBaseline.value = undefined;
}
function mysqlRoutineTab(tab: ProgramWorkspaceTab) {
  return tab.ownsConsole && isMySQLRoutine(session.value?.dialect, tab.object.ref.kind);
}
function mysqlFunctionTab(tab: ProgramWorkspaceTab) {
  return !tab.createState && tab.object.ref.kind === "function" && mysqlRoutineTab(tab);
}
function mysqlTriggerTab(tab: ProgramWorkspaceTab) {
  return tab.ownsConsole && session.value?.dialect === "mysql" && tab.object.ref.kind === "trigger";
}
function mysqlProcedureTab(tab: ProgramWorkspaceTab) {
  return tab.ownsConsole && session.value?.dialect === "mysql" && tab.object.ref.kind === "procedure";
}
function canInvokeDefinition(tab: ProgramWorkspaceTab) {
  if (tab.object.ref.kind === "trigger" || tab.createState || tab.readError || sourceReads.has(tab)) return false;
  if (mysqlRoutineTab(tab) ? !tab.object.ref.name : !tab.object.oid) return false;
  if (!programDirty(tab)) return true;
  const allowed = panelState(tab).allowed;
  return (
    !!allowed &&
    allowed.draft === tab.source.draft &&
    allowed.version === panelState(tab).effectiveVersion &&
    allowed.consoleId === tab.data.console?.id
  );
}
async function openProgramInvocation(tab: ProgramWorkspaceTab) {
  if (
    !sessionReady.value ||
    !isCurrent(tab.data) ||
    programEditorLocked(tab.data) ||
    tab.readError ||
    sourceReads.has(tab) ||
    (tab.createState && tab.createState !== "draft")
  )
    return;
  const console = await ensureProgramConsole(tab);
  if (!console || activeTab.value !== tab) return;
  const panel = panelState(tab);
  if (programDirty(tab) || tab.createState === "draft") {
    const draft = tab.source.draft;
    const baseline = tab.source.baseline;
    const choice = await chooseProgram({ tab, portal: false });
    if (
      choice === "cancel" ||
      activeTab.value !== tab ||
      tab.source.draft !== draft ||
      tab.source.baseline !== baseline ||
      tab.data.console?.id !== console.id
    )
      return;
    if (choice === "save") {
      if (!(await saveBeforeContinuing(tab)) || programDirty(tab)) return;
    } else if (choice === "existing" && baseline?.version && !tab.createState) {
      panel.allowed = { draft, version: panel.effectiveVersion ?? baseline.version, consoleId: console.id };
    } else return;
  }
  if (activeTab.value !== tab || !isCurrent(tab.data) || tab.createState) return;
  tab.section = "definition";
  panel.panel = "parameters";
}
function rememberProgramDetail(tab: ProgramWorkspaceTab, detail: GoProgramDetail) {
  const panel = panelState(tab);
  panel.signature = programInvocationSignature(detail);
  panel.detail = detail;
}
function rejectedInvocation(tab: ProgramWorkspaceTab, cause: unknown) {
  const panel = panelState(tab);
  if (!panel.detail || !panel.inputs || !session.value || !isCurrent(tab.data)) return;
  const record = beginInvocationRun(tab.data, newChenRequestId(), session.value.dialect, panel.detail, panel.inputs);
  if (!record) return;
  record.status = "failed";
  record.finishedAt = new Date().toISOString();
  record.error = cause instanceof ChenGoError ? { code: cause.code, message: cause.message } : { message: failureText(cause) };
  panel.panel = "results";
}
function runProgramInvocation(
  tab: ProgramWorkspaceTab,
  plan: GoProgramPlan,
  request: GoProgramRequest,
  signature: string,
  confirmImplicit: boolean
) {
  const console = tab.data.console;
  const panel = panelState(tab);
  if (
    activeTab.value !== tab ||
    !sessionReady.value ||
    tab.sessionId !== session.value?.id ||
    !canInvokeDefinition(tab) ||
    !console ||
    console.state !== "ready" ||
    programEditorLocked(tab.data) ||
    plan.action !== "invoke" ||
    request.action !== "invoke" ||
    (request.oid || 0) !== (tab.object.oid || 0) ||
    (mysqlRoutineTab(tab) &&
      objectWorkspaceKey(tab.sessionId, { ...request, label: "" }) !== objectWorkspaceKey(tab.sessionId, tab.object)) ||
    (request.baseline !== undefined && request.baseline !== panel.effectiveVersion) ||
    (plan.requires_implicit_commit && !confirmImplicit) ||
    objectWorkspaceKey(tab.sessionId, { ...plan, label: "" }) !== objectWorkspaceKey(tab.sessionId, tab.object) ||
    !signature ||
    panel.signature !== signature ||
    plan.transaction_revision !== (console.transaction?.revision ?? 0) ||
    Date.parse(plan.expires_at) <= Date.now()
  ) {
    tab.data.error = t("Chen.ProgramDefinitionChanged");
    return;
  }
  const requestId = newChenRequestId();
  if (panel.detail && panel.inputs) beginInvocationRun(tab.data, requestId, session.value!.dialect, panel.detail, panel.inputs, plan);
  panel.panel = "results";
  tab.data.objectDraft = undefined;
  tab.data.pending = {
    sql: plan.sql,
    version: 1,
    id: requestId,
    objectPlanId: plan.plan_id,
    ...(plan.requires_implicit_commit && confirmImplicit
      ? { transaction: { confirmImplicit: true, revision: plan.transaction_revision } }
      : {})
  };
  void recoverSubmission(tab.data);
}

function reopenProgram(draft: GoProgramDraft) {
  previewEditRevision = undefined;
  programSourceBaseline.value = undefined;
  restoredProgram.value = draft;
  programIntent.value = { ...draft.intent, consoleId: draft.consoleId };
}
function objectPlanLocked(query: QueryWorkspaceTab, action: GoProgramIntent["action"]) {
  return programOwner(query) && action !== "fetchCursor" ? programEditorLocked(query) : resultLoadingLocked(query);
}
function applyObjectPlan(
  query: QueryWorkspaceTab,
  plan: GoProgramPlan & { renameTo?: string },
  consoleId: string,
  draft?: GoProgramDraft
) {
  if (
    !sessionReady.value ||
    !queries.value.includes(query) ||
    query.console?.id !== consoleId ||
    query.console.database !== plan.ref.database ||
    (query.execution?.object_plan?.plan_id === plan.plan_id && committedObjectChange(query.execution)) ||
    objectPlanLocked(query, plan.action)
  )
    return false;
  const owner = programOwner(query);
  const boundConsole = programIntent.value?.consoleId || restoredProgram.value?.consoleId;
  if (boundConsole && boundConsole !== consoleId) return false;
  if (owner) {
    if (
      owner.sessionId !== session.value?.id ||
      !programIntent.value ||
      programIntent.value.action !== plan.action ||
      (programIntent.value.consoleId || restoredProgram.value?.consoleId) !== consoleId
    )
      return false;
    if (
      programSourceBaseline.value &&
      (!owner.source.baseline ||
        owner.source.baseline.version !== programSourceBaseline.value.version ||
        owner.source.baseline.oid !== programSourceBaseline.value.oid ||
        (owner.object.oid && owner.object.oid !== programSourceBaseline.value.oid) ||
        (!mysqlRoutineTab(owner) && owner.source.draft !== restoredProgram.value?.definition))
    ) {
      dismissProgramPreview();
      owner.section = "definition";
      toast.add({ title: t("Chen.ProgramDefinitionChanged"), color: "warning" });
      return false;
    }
    if (
      previewEditRevision !== undefined &&
      ["create", "edit"].includes(plan.action) &&
      panelState(owner).editRevision !== previewEditRevision
    ) {
      dismissProgramPreview();
      toast.add({ title: t("Chen.ProgramDefinitionChanged"), color: "warning" });
      return false;
    }
    const creating = plan.action === "create" && owner.createState === "draft";
    if (
      (owner.object.ref.kind === "trigger" || mysqlRoutineTab(owner)) &&
      !creating &&
      objectWorkspaceKey(owner.sessionId, { ref: plan.ref, label: "" }) !==
        objectWorkspaceKey(owner.sessionId, owner.object)
    )
      return false;
    if (
      creating &&
      (!draft ||
        owner.source.draft !== draft.definition ||
        plan.ref.database !== owner.object.ref.database ||
        plan.ref.schema !== owner.object.ref.schema ||
        plan.ref.kind !== owner.object.ref.kind ||
        plan.ref.table !== owner.object.ref.table ||
        !plan.ref.name)
    )
      return false;
    if (plan.action === "rename" && session.value?.dialect === "postgresql") {
      const oid = programIntent.value.oid;
      if (!plan.renameTo || !oid || (owner.object.oid && owner.object.oid !== oid) || !sameProgramRef(owner.object.ref, plan.ref))
        return false;
      pendingRenames.set(query, { planId: plan.plan_id, object: owner.object, name: plan.renameTo, oid });
    }
    if (saveFollowup && saveFollowup.tab === owner) saveFollowup.planId = plan.plan_id;
    const commentEdit = plan.action === "edit" && mysqlRoutineTab(owner);
    owner.section = commentEdit ? "properties" : "definition";
    panelState(owner).panel = "results";
    if (((plan.action === "edit" && !commentEdit) || creating) && draft) {
      submittedPrograms.set(owner, {
        consoleId,
        planId: plan.plan_id,
        ...(creating ? { createdRef: plan.ref } : {}),
        rollbackBaseline:
          stagedPrograms.get(owner)?.rollbackBaseline ?? renamedInTransaction.get(query)?.baseline ?? owner.source.baseline,
        draftAtSubmit: owner.source.draft,
        submitted: draft.definition || owner.source.draft
      });
    }
  }
  activeId.value = owner?.id || query.id;
  query.objectDraft = draft && { ...draft, planId: plan.plan_id };
  query.pending = {
    sql: plan.sql,
    version: 1,
    id: newChenRequestId(),
    objectPlanId: plan.plan_id,
    ...(plan.requires_implicit_commit
      ? { transaction: { confirmImplicit: true, revision: plan.transaction_revision } }
      : {})
  };
  void recoverSubmission(query);
  return true;
}
interface SchemaEdit {
  id: string;
  sessionId: string;
  context: QueryContext;
  object?: GoCatalogRelation;
  mode: "create" | "alter" | "index";
  transferSql: (sql: string, execute: boolean) => boolean;
  close: () => void;
}
const schemaEdit = ref<SchemaEdit | null>(null);
const schemaEditor = useTemplateRef<InstanceType<typeof GoSchemaEditor>>("schemaEditor");
async function confirmSchemaDiscard() {
  const target = schemaEdit.value;
  if (!target) return true;
  const confirmed = await schemaEditor.value?.confirmDiscard();
  return !!confirmed && !disposed && schemaEdit.value === target;
}
function confirmSessionLeave(options?: Pick<CloseOptions, "preserveSqlDrafts" | "portal" | "disconnect">) {
  return confirmClose(queries.value, { ...options, includeSchema: true });
}
async function openSchemaEditor(
  mode: "create" | "alter" | "index",
  object?: GoCatalogRelation,
  context = tabContext(activeTab.value, defaultContext.value)
) {
  const sessionId = session.value?.id;
  if (!sessionReady.value || !(await confirmSchemaDiscard()) || !sessionReady.value || session.value?.id !== sessionId)
    return;
  const id = newChenRequestId();
  schemaEdit.value = {
    id,
    sessionId: sessionId!,
    mode,
    object,
    context: { ...(object ? { database: object.database, schema: object.schema } : context) },
    transferSql: (sql, execute) => applySchemaSql(id, sql, execute),
    close: () => {
      if (schemaEdit.value?.id === id) schemaEdit.value = null;
    }
  };
}
function applySchemaSql(id: string, sql: string, execute: boolean): boolean {
  const target = schemaEdit.value;
  if (
    disposed ||
    !target ||
    target.id !== id ||
    !sessionReady.value ||
    target.sessionId !== session.value?.id ||
    !sql.trim()
  )
    return false;
  const scope = connection;
  const query = reactive(newQueryTab(nextQueryTitle(), target.context, sql, true));
  tabs.value.push(query);
  activeId.value = query.id;
  drawer.value = false;
  // Acknowledge only after SQL is in a query draft. Connection/execution failures leave that draft available.
  schemaEdit.value = null;
  void (async () => {
    await connectQuery(query);
    if (execute && connection === scope && isCurrent(query) && query.console) await submit(query, sql, 1);
  })();
  return true;
}
// Forced server closure is authoritative, including while a discard confirmation is open.
watch(
  () => [session.value?.id, session.value?.state],
  () => {
    if (schemaEdit.value && (session.value?.id !== schemaEdit.value.sessionId || session.value?.state === "closed"))
      schemaEdit.value = null;
  },
  { flush: "sync" }
);
async function restoreQuery(context: QueryContext, sql: string, uploaded = false) {
  if (!sessionReady.value || !(uploaded ? session.value?.permissions.can_upload : session.value?.permissions.can_paste))
    return;
  const query = reactive(newQueryTab(nextQueryTitle(), context, sql, true));
  tabs.value.push(query);
  activeId.value = query.id;
  drawer.value = false;
  await connectQuery(query);
}
function queryVisible(query: QueryWorkspaceTab) {
  const tab = activeTab.value;
  const owner = tab && workspaceQuery(tab);
  return (
    !!owner &&
    (owner === query || owner.pinnedResultId === query.id) &&
    (tab!.kind !== "object" || tab!.section === "data") &&
    (tab!.kind !== "program" || tab!.section === "execution" || panelState(tab!).panel === "results")
  );
}
async function enterObjectData(tab: ObjectWorkspaceTab) {
  if (!sessionReady.value || tab.section !== "data") return;
  rememberObject(tab.object);
  if (!tab.data) {
    const query = newQueryTab(
      tab.title,
      { database: tab.object.database, schema: tab.object.schema },
      objectSelect(tab.object, session.value!.dialect, true)
    );
    query.kind = "preview";
    query.readOnly = tab.object.kind === "view" || session.value!.dialect === "clickhouse";
    query.browseObject = tab.object;
    tab.data = query;
  }
  const query = tab.data;
  if (query.console || query.busy) return;
  if (query.browseObject) return connectQuery(query, true);
  await connectQuery(query);
  if (!isCurrent(query) || (query.console as GoConsole | null)?.state !== "ready") return;
  await submit(query, query.sql, 1);
}
function objectSection(tab: ObjectWorkspaceTab, section: ObjectWorkspaceSection) {
  if (section === "diagram" && tab.object.kind !== "table") return;
  tab.section = section;
  if (section === "data") void enterObjectData(tab);
  if (
    section === "triggers" &&
    session.value?.dialect === "mysql" &&
    supportsTriggerEditor(tab.object.database) &&
    tab.object.can_create_trigger === undefined
  ) {
    // Related objects can omit table capabilities. Resolve the exact parent on the current session.
    const parent = tab.object;
    void triggerParentTable(tab.sessionId, parent.database, parent.schema, parent.name).then(
      (found) => {
        if (session.value?.id === tab.sessionId && tab.object === parent)
          parent.can_create_trigger = found?.can_create_trigger === true;
      },
      (cause) => {
        if (session.value?.id === tab.sessionId && tab.section === "triggers")
          toast.add({ title: failureText(cause), color: "error" });
      }
    );
  }
}
function rememberObject(object: GoCatalogEntry) {
  const sessionId = session.value?.id;
  if (!sessionId) return;
  const key = objectWorkspaceKey(sessionId, object);
  recentObjects.value = [
    object,
    ...recentObjects.value.filter((item) => objectWorkspaceKey(sessionId, item) !== key)
  ].slice(0, 10);
}
function programOwner(query: QueryWorkspaceTab) {
  return tabs.value.find(
    (tab): tab is ProgramWorkspaceTab => tab.kind === "program" && tab.ownsConsole && tab.data === query
  );
}
const connectingPrograms = new WeakMap<ProgramWorkspaceTab, Promise<void>>();
async function ensureProgramConsole(tab: ProgramWorkspaceTab) {
  if (tab.dropState === "removed" || !tab.ownsConsole || !sessionReady.value || tab.sessionId !== session.value?.id || !isCurrent(tab.data)) return;
  if (!tab.data.console && !connectingPrograms.has(tab)) {
    const pending = connectQuery(tab.data).finally(() => connectingPrograms.delete(tab));
    connectingPrograms.set(tab, pending);
  }
  await connectingPrograms.get(tab);
  if (tab.sessionId !== session.value?.id || !isCurrent(tab.data)) return;
  if (tab.data.console?.state === "ready" && tab.data.console.database === tab.object.ref.database)
    return tab.data.console;
  if (tab.data.console?.state === "ready") tab.data.error = t("Chen.GoV1ConnectionLost");
}
const triggerTablePicker = ref<{ sessionId: string; database: string; schema: string }>();
function supportsTriggerEditor(database: string) {
  return (
    (session.value?.dialect === "postgresql" || session.value?.dialect === "mysql") &&
    !!catalogCapabilities.value.get(database)?.collections.trigger?.actions.includes("sourceEditor")
  );
}
async function hasObjectSourceEditor(object: GoProgramIntent | GoProgramSummary) {
  if (!session.value) return false;
  const { kind, database } = object.ref;
  if (!(kind === "trigger" && supportsTriggerEditor(database)) && !isMySQLRoutine(session.value.dialect, kind))
    return false;
  const detail = await api.catalogObjectDetail(session.value.id, object, eventController.signal);
  if (session.value?.dialect === "mysql" && !sameProgramRef(object.ref, detail.ref))
    throw new Error(t("Chen.ProgramDefinitionChanged"));
  return detail.actions.includes("sourceEditor");
}
async function openCatalogProgram(object: GoProgramSummary) {
  const sessionId = session.value?.id;
  // A newly staged trigger may be visible only in its owning console.
  const existing =
    session.value?.dialect === "postgresql" &&
    object.ref.kind === "trigger" &&
    tabs.value.find(
      (tab): tab is ProgramWorkspaceTab =>
        tab.kind === "program" &&
        tab.ownsConsole &&
        tab.sessionId === sessionId &&
        tab.object.oid === object.oid &&
        objectWorkspaceKey(tab.sessionId, tab.object) === objectWorkspaceKey(tab.sessionId, object)
    );
  if (existing) {
    selectTab(existing);
    drawer.value = false;
    return;
  }
  try {
    const sourceEditor = await hasObjectSourceEditor(object);
    if (sessionReady.value && sessionId === session.value?.id) openProgram(object, undefined, sourceEditor);
  } catch (cause) {
    if (sessionId === session.value?.id) toast.add({ title: failureText(cause), color: "error" });
  }
}
async function triggerParentTable(sessionId: string, database: string, schema: string, name: string) {
  let cursor: string | undefined;
  do {
    const page = await api.catalogRelations(
      sessionId,
      { database, schema, kind: "table", q: name, cursor },
      eventController.signal
    );
    const parent = page.items.find(
      (item) => item.kind === "table" && item.database === database && item.schema === schema && item.name === name
    );
    if (parent) return parent;
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor && session.value?.id === sessionId);
}
function openTriggerDraft(table: GoCatalogRelation) {
  if (!sessionReady.value || table.kind !== "table" || !table.can_create_trigger || !supportsTriggerEditor(table.database))
    return;
  triggerTablePicker.value = undefined;
  openProgram(
    {
      ref: { database: table.database, schema: table.schema, kind: "trigger", table: table.name, name: "" },
      label: newProgramTitle("trigger")
    },
    session.value?.dialect === "mysql"
      ? mysqlTriggerTemplate(table.schema, table.name)
      : postgresTriggerTemplate(table.schema, table.name),
    true
  );
}
function openProgram(object: GoProgramSummary, initialSource?: string, sourceEditor = false) {
  if (!sessionReady.value || !session.value) return;
  const create = initialSource !== undefined;
  const sessionId = session.value.id;
  const key = objectWorkspaceKey(sessionId, object);
  let tab = create
    ? undefined
    : tabs.value.find(
        (item): item is ProgramWorkspaceTab =>
          item.kind === "program" &&
          !item.createState && item.dropState !== "removed" &&
          objectWorkspaceKey(item.sessionId, item.object) === key &&
          (!object.oid || item.object.oid === object.oid)
      );
  tab ??= create
    ? undefined
    : tabs.value.find(
        (item): item is ProgramWorkspaceTab =>
          item.kind === "program" &&
          item.dropState !== "removed" && (!item.createState || item.createState === "binding") &&
          objectWorkspaceKey(item.sessionId, item.object) === key
      );
  if (!tab) {
    const title = object.signature || [object.ref.table, object.label].filter(Boolean).join(" · ");
    const data = newQueryTab(title, { database: object.ref.database, schema: object.ref.schema }, "");
    tab = reactive<ProgramWorkspaceTab>({
      id: data.id,
      kind: "program",
      ownsConsole: sourceEditor || isPostgresRoutine(session.value.dialect, object.ref.kind),
      title,
      sessionId,
      object,
      data,
      section: "definition",
      createState: create ? "draft" : undefined,
      source: { baseline: null, draft: initialSource ?? "" },
      revision: 0,
      readError: ""
    });
    tabs.value.push(tab);
  } else if (!tab.createState && object.oid && object.oid !== tab.object.oid) {
    if (
      programDirty(tab) ||
      tab.data.console?.transaction?.state === "active" ||
      tab.data.pending ||
      tab.data.busy ||
      executionActive(tab.data.execution)
    ) {
      toast.add({ title: t("Chen.ProgramDefinitionChanged"), color: "warning" });
    } else {
      tab.object = object;
      tab.source = { baseline: null, draft: "" };
    }
  }
  if (!create) rememberObject(object);
  activeId.value = tab.id;
  drawer.value = false;
  if (tab.ownsConsole) void ensureProgramConsole(tab);
  return tab;
}
function matchesProgramDefinition(
  tab: ProgramWorkspaceTab,
  value: GoProgramDefinition
): value is GoProgramDefinition & { text: string; version: string } {
  return (
    tab.sessionId === session.value?.id &&
    (value.status === "complete" ||
      (value.status === "truncated" && (mysqlRoutineTab(tab) || mysqlTriggerTab(tab)))) &&
    !!value.version &&
    typeof value.text === "string" &&
    (!tab.object.oid || value.oid === tab.object.oid) &&
    objectWorkspaceKey(tab.sessionId, { ...value, label: "" }) === objectWorkspaceKey(tab.sessionId, tab.object)
  );
}
function acceptProgramDefinition(tab: ProgramWorkspaceTab, definition: GoProgramDefinition, discard = false) {
  if (tab.createState || !matchesProgramDefinition(tab, definition)) return;
  panelState(tab).effectiveVersion = definition.version;
  if (definition.status !== "complete" || sourceReads.has(tab)) return;
  if (!discard && programDirty(tab)) {
    const previous = tab.source.baseline;
    if (previous?.oid && previous.oid === definition.oid && !sameProgramRef(previous.ref, definition.ref))
      tab.source.baseline = definition;
    return;
  }
  tab.source = { baseline: definition, draft: definition.text };
}
async function readProgramDefinition(
  tab: ProgramWorkspaceTab,
  consoleId: string,
  signal?: AbortSignal
): Promise<GoProgramDefinition> {
  if (
    signal?.aborted ||
    tab.sessionId !== session.value?.id ||
    !isCurrent(tab.data) ||
    tab.data.console?.id !== consoleId
  )
    throw new DOMException("Object context closed", "AbortError");
  const key = JSON.stringify([consoleId, tab.object.ref, tab.object.oid, tab.revision, programRevision.value]);
  const active = definitionRequests.get(tab);
  if (active) {
    if (active.key === key) return active.promise;
    await active.promise.catch(() => {});
    return readProgramDefinition(tab, consoleId, signal);
  }
  // A hidden pane can stop consuming the result while the owning tab still needs the same readback.
  const requestSignal = eventController.signal;
  const identity = tab.object;
  const promise = readProgramMetadata(
    () => api.consoleObjectDefinition(consoleId, identity, requestSignal),
    requestSignal
  ).finally(() => {
    definitionRequests.delete(tab);
  });
  definitionRequests.set(tab, { key, promise });
  return promise;
}
function bindProgramObject(tab: ProgramWorkspaceTab, identity: GoProgramIdentity) {
  const name = identity.ref.name;
  const types = (identity.ref.input_types || []).map(({ schema, name }) =>
    schema === "pg_catalog" ? name : `${schema}.${name}`
  );
  const signature =
    identity.ref.input_types || (!mysqlRoutineTab(tab) && identity.ref.kind !== "trigger")
      ? `${name}(${types.join(", ")})`
      : undefined;
  tab.object = { ref: identity.ref, ...(identity.oid ? { oid: identity.oid } : {}), label: name, signature };
  tab.title = signature || [identity.ref.table, name].filter(Boolean).join(" · ");
  tab.data.title = tab.title;
}
async function readAppliedProgram(tab: ProgramWorkspaceTab) {
  const read = sourceReads.get(tab);
  if (!read) return;
  const current = () =>
    sourceReads.get(tab) === read &&
    isCurrent(tab.data) &&
    tab.sessionId === session.value?.id &&
    tab.data.console?.id === read.save.consoleId &&
    tab.data.console.state === "ready";
  if (!current()) return;
  tab.readError = "";
  try {
    // The create plan contains the logical identity. Resolve the actual instance
    // in this transaction before treating the tab as an existing object.
    const requested = read.save.createdRef;
    const signal = eventController.signal;
    const created = requested
      ? await readProgramMetadata(
          () => api.consoleObjectDetail(read.save.consoleId, { ref: requested }, signal),
          signal
        )
      : undefined;
    if (!current()) return;
    if (
      created &&
      ((!mysqlRoutineTab(tab) && !mysqlTriggerTab(tab) && !created.oid) ||
        objectWorkspaceKey(tab.sessionId, { ...created, label: "" }) !== objectWorkspaceKey(tab.sessionId, tab.object))
    )
      throw new Error(t("Chen.ProgramDefinitionChanged"));
    if (created) {
      bindProgramObject(tab, created);
      if (mysqlRoutineTab(tab) || (mysqlTriggerTab(tab) && created.actions.includes("definition"))) {
        // The pane reads SHOW CREATE on the same console after the name and parent table are bound.
        // Source visibility and paging are independent of a successful creation.
        tab.createState = undefined;
        tab.source = { baseline: null, draft: "" };
        sourceReads.delete(tab);
        if (saveFollowup?.tab === tab && saveFollowup.planId === read.save.planId) endSaveFollowup(true);
        return;
      }
      if (created.ref.kind === "trigger" && !created.actions.includes("definition")) {
        const replace = !read.rollback && tab.source.draft === read.save.draftAtSubmit;
        tab.createState = undefined;
        tab.section = "properties";
        tab.source = { baseline: null, draft: replace ? "" : tab.source.draft };
        sourceReads.delete(tab);
        tab.readError = t("Chen.ProgramDefinitionUnavailable");
        if (saveFollowup?.tab === tab && saveFollowup.planId === read.save.planId) endSaveFollowup(replace);
        return;
      }
    }
    const value = created
      ? await readProgramMetadata(() => api.consoleObjectDefinition(read.save.consoleId, created, signal), signal)
      : await readProgramDefinition(tab, read.save.consoleId);
    if (!current()) return;
    if (value.status !== "complete" || !matchesProgramDefinition(tab, value) || (created && value.oid !== created.oid))
      throw new Error(t("Chen.ProgramDefinitionChanged"));
    const replace = !read.rollback && tab.source.draft === read.save.draftAtSubmit;
    if (created) tab.createState = undefined;
    panelState(tab).effectiveVersion = value.version;
    tab.source = { baseline: value, draft: replace ? value.text : tab.source.draft };
    sourceReads.delete(tab);
    if (saveFollowup?.tab === tab && saveFollowup.planId === read.save.planId)
      endSaveFollowup(replace);
  } catch (cause) {
    if (current() && saveFollowup?.tab === tab && saveFollowup.planId === read.save.planId) endSaveFollowup(false);
    if (current())
      tab.readError = [
        t(read.rollback ? "Chen.Transaction.RolledBack" : "Chen.GoSavedRefreshFailed"),
        failureText(cause)
      ].join(" · ");
  }
}
function finishProgramTransaction(tab: ProgramWorkspaceTab, outcome: string, closeReceipt = false) {
  if (tab.dropState === "staged" && outcome === "rolled_back") tab.dropState = undefined;
  if (tab.data.closeActivity === "rollback" && !closeReceipt) return;
  const original = renamedInTransaction.get(tab.data);
  if (original) {
    renamedInTransaction.delete(tab.data);
    if (outcome === "rolled_back") {
      tab.object = original.object;
      tab.title = tab.data.title = original.title;
      tab.source = {
        baseline: original.baseline,
        draft: programDirty(tab) ? tab.source.draft : original.baseline?.text ?? ""
      };
      panelState(tab).effectiveVersion = original.baseline?.version;
    }
  }
  const staged = stagedPrograms.get(tab);
  if (!staged || staged.consoleId !== tab.data.console?.id) return;
  stagedPrograms.delete(tab);
  const createdSource = createdInTransaction.get(tab);
  createdInTransaction.delete(tab);
  if (outcome === "rolled_back") {
    // Closing does not replace the visible execution. Resolve its pending steps
    // without rewriting the original execution in the run history.
    const shown = tab.data.execution;
    const plan = shown?.object_plan;
    if (shown?.console_id === staged.consoleId && plan?.plan_id === staged.planId && plan.outcome === "staged") {
      tab.data.execution = { ...shown, object_plan: {
        ...plan,
        outcome,
        steps: plan.steps.map(step => step.durability === "pending" ? { ...step, durability: outcome } : step)
      } };
    }
    if (!programDirty(tab) || tab.source.draft === staged.draftAtSubmit) tab.source.draft = staged.submitted;
    if (createdSource !== undefined) {
      const { database, schema, kind, table } = tab.object.ref;
      if (tab.source.draft === staged.submitted && !staged.createdRef) {
        const canonical = tab.source.baseline?.text;
        if (kind === "trigger") {
          // pg_get_triggerdef deparses the complete definition as CREATE TRIGGER.
          tab.source.draft = canonical?.startsWith("CREATE TRIGGER ")
            ? canonical
            : staged.submitted.replace(/^(\s*CREATE)\s+OR\s+REPLACE(?=\s+TRIGGER\b)/i, "$1");
        } else {
          const prefix = `CREATE OR REPLACE ${kind.toUpperCase()} `;
          tab.source.draft = canonical?.startsWith(prefix)
            ? canonical.replace("CREATE OR REPLACE", "CREATE")
            : createdSource;
        }
      }
      sourceReads.delete(tab);
      const title = newProgramTitle(kind);
      tab.object = {
        ref: { database, schema, kind, ...(table ? { table } : {}), name: "" },
        label: title
      };
      tab.title = tab.data.title = [table, title].filter(Boolean).join(" · ");
      tab.source = { baseline: null, draft: tab.source.draft };
      tab.createState = "draft";
      tab.readError = "";
      tab.section = "definition";
      tab.revision++;
      return;
    }
    // The connection can disappear immediately after a confirmed close rollback.
    // Restore the pre-transaction baseline without racing a final metadata request.
    if (closeReceipt && staged.rollbackBaseline) {
      sourceReads.delete(tab);
      tab.source.baseline = staged.rollbackBaseline;
      panelState(tab).effectiveVersion = staged.rollbackBaseline.version;
      tab.readError = "";
      tab.revision++;
      return;
    }
    sourceReads.set(tab, { save: staged, rollback: true });
    tab.revision++;
    void readAppliedProgram(tab);
  } else if (outcome === "unknown") {
    sourceReads.delete(tab);
    if (!programDirty(tab)) tab.source.draft = staged.submitted;
    if (createdSource !== undefined) tab.createState = "unknown";
    tab.readError = t("Chen.Transaction.OutcomeUnknown");
  }
}
async function releaseDeletedObject(tab: ProgramWorkspaceTab) {
  const q = tab.data;
  const c = q.console;
  if (tab.dropState === "removed" || !c || c.state !== "ready") return;
  tab.dropState = "removed";
  archiveConnection(q, tab.sessionId);
  try {
    await api.closeConsole(c.id, c.transaction?.supported ? c.transaction.revision : undefined);
    if (isCurrent(q) && q.console?.id === c.id) {
      q.console = { ...c, state: "closed" };
      q.busy = false;
    }
  } catch (cause) {
    if (isCurrent(q)) q.error = failureText(cause);
  }
}
function finishProgramExecution(tab: ProgramWorkspaceTab, value: GoExecution) {
  const plan = value.object_plan;
  const committed = committedObjectChange(value);
  if (value.console_id === tab.data.console?.id && (value.status === "succeeded" || committed)) {
    const rename = pendingRenames.get(tab.data);
    if (
      plan?.action === "rename" &&
      rename &&
      rename.planId === plan.plan_id &&
      rename.object === tab.object &&
      sameProgramRef(plan.ref, tab.object.ref) &&
      (plan.outcome === "committed" || plan.outcome === "staged")
    ) {
      pendingRenames.delete(tab.data);
      if (plan.outcome === "staged" && !renamedInTransaction.has(tab.data))
        renamedInTransaction.set(tab.data, {
          object: tab.object.oid ? tab.object : { ...tab.object, oid: rename.oid },
          title: tab.title,
          baseline: tab.source.baseline
        });
      bindProgramObject(tab, { ref: { ...tab.object.ref, name: rename.name }, oid: rename.oid });
    }
    if (tab.dropState === "staged") {
      if (value.transaction?.outcome === "rolled_back") tab.dropState = undefined;
      if (value.transaction?.outcome === "committed") void releaseDeletedObject(tab);
    }
    if (value.object_plan?.action === "drop" && sameProgramRef(value.object_plan.ref, tab.object.ref)) {
      if (value.object_plan.outcome === "committed") void releaseDeletedObject(tab);
      else if (value.object_plan.outcome === "staged") tab.dropState = "staged";
    }
  }
  if (value.console_id === tab.data.console?.id && value.transaction?.outcome)
    finishProgramTransaction(tab, value.transaction.outcome);
  const save = submittedPrograms.get(tab);
  if (!plan || !save || plan.plan_id !== save.planId || value.console_id !== save.consoleId) return;
  if (
    [
      "command_review_required",
      "command_warning_confirmation_required",
      "implicit_commit_confirmation_required"
    ].includes(value.error?.code || "")
  )
    return;
  if (saveFollowup?.tab === tab && saveFollowup.planId === plan.plan_id && value.status !== "succeeded")
    endSaveFollowup(false);
  submittedPrograms.delete(tab);
  if (!committed && !(value.status === "succeeded" && plan.outcome === "staged")) {
    if (save.createdRef && (value.status === "unknown" || plan.outcome === "unknown" || plan.outcome === "partial")) {
      tab.createState = "unknown";
      tab.readError = t("Chen.Transaction.OutcomeUnknown");
    }
    return;
  }
  if (save.createdRef) {
    tab.createState = "binding";
    tab.object = { ref: save.createdRef, label: tab.title };
    if (plan.outcome === "staged") createdInTransaction.set(tab, save.submitted);
  }
  if (plan.outcome === "staged") stagedPrograms.set(tab, save);
  sourceReads.set(tab, { save, rollback: false });
  tab.revision++;
  void readAppliedProgram(tab);
}
function newProgramTitle(kind: GoProgramRef["kind"]) {
  if (kind === "event") return `${t("Chen.ProgramAction.create")} · ${t("Chen.ProgramKind.event")}`;
  return newProgramActionLabel(kind, t);
}
async function programAction(intent: GoProgramIntent, owner?: ProgramWorkspaceTab, parentTable?: GoCatalogRelation) {
  if (owner?.dropState || !sessionReady.value || programIntent.value || !session.value) return;
  const { database, schema, kind, table } = intent.ref;
  const sessionId = session.value.id;
  const mysqlTrigger = session.value.dialect === "mysql" && kind === "trigger" && supportsTriggerEditor(database);
  if (mysqlTrigger && (intent.action === "edit" || intent.action === "invoke")) return;
  let triggerEditor = owner?.ownsConsole && kind === "trigger";
  let mysqlEditor = !!owner && mysqlRoutineTab(owner);
  if (!owner && isMySQLRoutine(session.value.dialect, kind)) {
    try {
      mysqlEditor =
        intent.action === "create"
          ? supportsMySQLRoutineEditor(session.value.dialect, kind, catalogCapabilities.value.get(database))
          : await hasObjectSourceEditor(intent);
    } catch (cause) {
      if (session.value?.id === sessionId) toast.add({ title: failureText(cause), color: "error" });
      return;
    }
    if (session.value?.id !== sessionId || !sessionReady.value || programIntent.value) return;
  }
  if (!owner && kind === "trigger" && supportsTriggerEditor(database)) {
    if (intent.action === "create" && !table) {
      triggerTablePicker.value = { sessionId, database, schema };
      return;
    }
    try {
      if (intent.action === "create" && table) {
        let parent = parentTable;
        if (parent?.can_create_trigger === undefined)
          parent = await triggerParentTable(sessionId, database, schema, table);
        if (session.value?.id !== sessionId || !sessionReady.value) return;
        if (
          parent?.can_create_trigger &&
          parent.kind === "table" &&
          parent.name === table &&
          parent.database === database &&
          parent.schema === schema
        ) {
          openTriggerDraft(parent);
          return;
        }
        if (mysqlTrigger) {
          toast.add({ title: t("Chen.ProgramMySQLTriggerTableRequired"), color: "warning" });
          return;
        }
      } else {
        triggerEditor = await hasObjectSourceEditor(intent);
      }
    } catch (cause) {
      if (session.value?.id === sessionId) toast.add({ title: failureText(cause), color: "error" });
      return;
    }
    if (session.value?.id !== sessionId || !sessionReady.value || programIntent.value) return;
  }
  if (
    !mysqlEditor &&
    intent.action === "edit" &&
    supportsMySQLRoutineEditor(session.value.dialect, kind, catalogCapabilities.value.get(database))
  ) {
    toast.add({ title: t("Chen.ProgramMySQLRoutineCommentUnavailable"), color: "warning" });
    return;
  }
  if (mysqlEditor && intent.action === "create" && !owner && isMySQLRoutine(session.value.dialect, kind)) {
    openProgram(
      { ref: { database, schema, kind, name: "" }, label: newProgramTitle(kind) },
      mysqlRoutineTemplate(kind, schema),
      true
    );
    return;
  }
  if (!mysqlEditor && !triggerEditor && !isPostgresRoutine(session.value?.dialect, kind)) {
    programIntent.value = intent;
    return;
  }
  if (intent.action === "create" && !owner && isPostgresRoutine(session.value?.dialect, kind)) {
    openProgram(
      { ref: { database, schema, kind, name: "" }, label: newProgramTitle(kind) },
      postgresRoutineTemplate(kind, schema)
    );
    return;
  }
  if (kind === "trigger" && intent.action === "invoke") return;
  if (owner?.createState && (owner.createState !== "draft" || !["create", "invoke"].includes(intent.action))) return;
  const signature = kind === "trigger" ? undefined : intent.ref.input_types?.map((type) => type.name).join(", ");
  const tab =
    owner ||
    openProgram(
      {
        ref: intent.ref,
        oid: intent.oid,
        label: intent.ref.name,
        signature: signature === undefined ? undefined : `${intent.ref.name}(${signature})`
      },
      undefined,
      triggerEditor || mysqlEditor
    );
  if (!tab) return;
  if (triggerEditor && !owner && intent.action === "edit") {
    tab.section = "definition";
    return;
  }
  if (intent.action === "invoke" && tab.ownsConsole) {
    await openProgramInvocation(tab);
    return;
  }
  if (
    (intent.action === "edit" || (intent.action === "rename" && session.value.dialect === "postgresql")) &&
    sourceReads.has(tab)
  ) {
    toast.add({ title: tab.readError || t("Chen.GoV1Loading"), color: "warning" });
    return;
  }
  if (intent.oid && tab.object.oid && intent.oid !== tab.object.oid) {
    toast.add({ title: t("Chen.ProgramDefinitionChanged"), color: "warning" });
    return;
  }
  const console = await ensureProgramConsole(tab);
  if (!console || activeTab.value !== tab || programIntent.value) return;
  const baseline = tab.source.baseline;
  const savedVersion = baseline && sameProgramRef(tab.object.ref, baseline.ref) ? baseline.version : undefined;
  const dropVersion = mysqlRoutineTab(tab) || mysqlTriggerTab(tab)
    ? panelState(tab).effectiveVersion ?? savedVersion
    : savedVersion;
  const bound = {
    ...intent,
    ref: tab.object.ref,
    oid: tab.object.oid || intent.oid || tab.source.baseline?.oid,
    ...(intent.action === "drop" && dropVersion ? { baseline: dropVersion } : {}),
    consoleId: console.id
  };
  if (intent.action === "create" && tab.createState === "draft") {
    if (!tab.source.draft.trim() || programEditorLocked(tab.data)) return;
    restoredProgram.value = { intent: bound, consoleId: console.id, definition: tab.source.draft };
  }
  if (mysqlEditor && intent.action === "edit") {
    programSourceBaseline.value = tab.source.baseline ?? undefined;
    tab.section = "properties";
    programIntent.value = bound;
    return;
  }
  if (intent.action === "edit" && tab.source.baseline) {
    programSourceBaseline.value = tab.source.baseline;
    restoredProgram.value = { intent: bound, consoleId: console.id, definition: tab.source.draft };
  }
  previewEditRevision = ["edit", "create"].includes(intent.action) ? panelState(tab).editRevision : undefined;
  programIntent.value = bound;
}
async function toggleProgramConsole(tab: ProgramWorkspaceTab) {
  if (!tab.ownsConsole || activeTab.value !== tab) return;
  const state = panelState(tab);
  const opening = tab.section !== "execution";
  if (tab.section === "execution") {
    tab.section = tab.createState ? "definition" : state.consoleReturnSection || "definition";
  } else {
    state.consoleReturnSection = tab.section;
    state.boundQueryOpened = true;
    tab.section = "execution";
  }
  await nextTick();
  if (activeTab.value !== tab || opening !== (tab.section === "execution")) return;
  if (opening) {
    document.getElementById(`${tab.id}-sql-console`)?.focus();
    queryPanes.get(tab.id)?.focus();
  } else {
    document.getElementById(`${tab.id}-bound-entry`)?.focus();
  }
}
function openRelation(object: GoCatalogRelation, section: ObjectWorkspaceSection = "data") {
  if (!session.value) return;
  const key = objectWorkspaceKey(session.value.id, object);
  let tab = tabs.value.find(
    (item): item is ObjectWorkspaceTab =>
      item.kind === "object" && objectWorkspaceKey(item.sessionId, item.object) === key
  );
  if (!tab) {
    tab = reactive<ObjectWorkspaceTab>({
      id: newChenRequestId(),
      kind: "object",
      title: object.name,
      object: { ...object },
      sessionId: session.value.id,
      section,
      data: null
    });
    tabs.value.push(tab);
  }
  activeId.value = tab.id;
  drawer.value = false;
  objectSection(tab, section);
}
function openOverview(context: QueryContext, section: "diagram" | "basic" = "basic") {
  if (!sessionReady.value || !context.database) return;
  const id = `overview:${JSON.stringify([session.value?.id, context.database, context.schema])}`;
  if (!tabs.value.some((tab) => tab.id === id))
    tabs.value.push({
      id,
      kind: "overview",
      section,
      title: context.schema || context.database,
      context: { ...context }
    });
  const tab = tabs.value.find((tab) => tab.id === id);
  if (tab?.kind === "overview") tab.section = section;
  activeId.value = id;
  drawer.value = false;
}
async function submit(query: QueryWorkspaceTab, sql: string, version: number, plan = false, refresh = false) {
  if (
    !isCurrent(query) ||
    query.console?.purpose === "browse" ||
    !!query.closeActivity || query.closeReceipt?.outcome === "unknown" ||
    !sessionReady.value ||
    query.console?.state !== "ready" ||
    executionActive(query.execution) ||
    query.busy ||
    query.pending ||
    editDirty(query.edit) ||
    query.edit.busy ||
    !sql.trim()
  )
    return;
  query.loadGeneration++;
  query.loadingRows = false;
  if (!plan) query.resultPane = "results";
  query.pending = {
    sql,
    version,
    id: newChenRequestId(),
    refresh,
    ...(plan ? { planNumber: openQueryPlan(query, sql) } : {})
  };
  if (!plan && !refresh && !query.browseObject && (query.kind === "query" || query.kind === "console")) {
    const owner = programOwner(query);
    beginQueryRun(query, { requestId: query.pending.id, sql, dialect: session.value!.dialect,
      target: queryTarget(query, owner), bound: !!owner });
  }
  await recoverSubmission(query);
}
async function transactionAction(query: QueryWorkspaceTab, transaction: GoTransactionRequest) {
  if (
    !isCurrent(query) ||
    query.console?.purpose === "browse" ||
    !!query.closeActivity || query.closeReceipt?.outcome === "unknown" ||
    !sessionReady.value ||
    query.console?.state !== "ready" ||
    query.busy ||
    query.pending ||
    executionActive(query.execution) ||
    editDirty(query.edit) ||
    query.edit.busy
  )
    return;
  query.pending = {
    sql:
      transaction.action === "commit"
        ? "COMMIT"
        : transaction.action === "rollback"
          ? "ROLLBACK"
          : transaction.action === "manual"
            ? "BEGIN"
            : "AUTOCOMMIT",
    version: 0,
    id: newChenRequestId(),
    transaction
  };
  await recoverSubmission(query);
}
async function confirmImplicitCommit(query: QueryWorkspaceTab, executionId: string) {
  if (
    !isCurrent(query) ||
    !!query.closeActivity || query.closeReceipt?.outcome === "unknown" ||
    !sessionReady.value ||
    query.console?.state !== "ready" ||
    query.busy ||
    query.pending ||
    editDirty(query.edit) ||
    query.edit.busy ||
    query.execution?.id !== executionId ||
    query.execution.error?.code !== "implicit_commit_confirmation_required"
  )
    return;
  const revision = query.execution.transaction?.revision;
  if (!revision || query.console.transaction?.revision !== revision) return;
  query.pending = {
    sql: query.executionSql,
    version: query.executionVersion,
    id: newChenRequestId(),
    transaction: { confirmImplicit: true, revision },
    objectPlanId: query.executionObjectPlan,
    submitReview: query.executionSubmitReview,
    confirmWarnings: query.executionConfirmWarnings
  };
  await recoverSubmission(query);
}
async function explainQuery(query: QueryWorkspaceTab, sql: string, version: number) {
  await submit(query, sql, version, true);
}
async function recoverSubmission(query: QueryWorkspaceTab) {
  const pending = query.pending;
  if (!pending || !sessionReady.value || query.console?.state !== "ready" || query.busy || query.closeActivity || query.closeReceipt?.outcome === "unknown") return;
  const origin = connection;
  const delivery = resultsController;
  const sessionId = session.value?.id;
  const ownerId = query.console.id;
  const sameOwner = () => isCurrent(query) && connection === origin && session.value?.id === sessionId &&
    query.console?.id === ownerId;
  const ownsRequest = () => sameOwner() && query.console?.state === "ready";
  if (!pending.submissionUnknown) pending.transactionRevision = query.console.transaction?.revision;
  const continuing = pending.submitReview || pending.confirmWarnings || pending.transaction?.confirmImplicit;
  const prior = continuing && query.execution && query.executionSql === pending.sql
    ? runForExecution(query, query.execution) : undefined;
  const recordId = prior?.key || pending.id;
  const run = query.planRuns.find((item) => item.number === pending.planNumber);
  if (run) {
    run.state = "pending";
    run.error = "";
    run.plan = null;
    run.executionId = "";
    run.planRequestId = "";
  }
  query.busy = true;
  query.error = "";
  query.edit.refreshError = undefined;
  try {
    const value = pending.objectPlanId
      ? await api.applyProgram(
          query.console.id,
          pending.objectPlanId,
          pending.id,
          pending.submitReview,
          pending.confirmWarnings,
          pending.transaction,
          true
        )
      : pending.queryPage
        ? await api.queryPage(
            query.console.id,
            pending.queryPage,
            pending.id,
            pending.submitReview,
            pending.confirmWarnings
          )
        : pending.editPlanId
          ? await api.applyEdits(
              query.console.id,
              pending.editPlanId,
              pending.id,
              pending.submitReview,
              pending.confirmWarnings
            )
          : pending.browse
            ? await api.browse(
                query.console.id,
                pending.browse.schema || "",
                pending.browse.table || "",
                pending.id,
                pending.submitReview,
                pending.confirmWarnings,
                pending.browse,
                query.console.purpose === "browse" && query.kind === "preview" && query.browseObject?.kind === "table" &&
                  query.loadingSettings.mode === "page" && !query.rows && !query.execution &&
                  eventConnected.value && !pending.refresh && !pending.submissionUnknown && !pending.resync
                  ? firstPageSize(query)
                  : undefined
              )
            : pending.exportFormat
              ? await api.exportQuery(
                  query.console.id,
                  pending.sql,
                  pending.version,
                  pending.id,
                  pending.exportFormat,
                  pending.submitReview,
                  pending.confirmWarnings
                )
              : await api.execute(
                  query.console.id,
                  pending.sql,
                  pending.version,
                  pending.id,
                  pending.submitReview,
                  pending.confirmWarnings,
                  !!pending.planNumber,
                  pending.transaction,
                  query.kind === "console" && !pending.planNumber && !pending.transaction?.action,
                  session.value?.exclusive_execution === true,
                  undefined,
                  eventConnected.value && !pending.refresh && !pending.submissionUnknown
                    ? firstPageSize(query)
                    : undefined
                );
    if (query.pending !== pending) return;
    if (!ownsRequest()) {
      if (pending.editPlanId && sameOwner() && query.console?.purpose === "browse" && confirmedLost.has(query.console))
        acceptExecution(query, value);
      return;
    }
    finishSubmission(query, value, recordId, delivery === resultsController);
  } catch (cause) {
    if (!ownsRequest() || query.pending !== pending) return;
    // A lost receipt may still have a verified execution id on the event stream.
    if (pending.accepted) {
      finishSubmission(query, pending.accepted, recordId);
      return;
    }
    // A denied retry cannot establish what happened to an earlier request whose response was lost.
    if (cause instanceof ChenGoError && cause.status >= 400 && cause.status < 500 && !pending.submissionUnknown) {
      if (
        query.pending &&
        query.objectDraft &&
        query.objectDraft.planId === pending.objectPlanId &&
        query.execution?.object_plan?.plan_id !== pending.objectPlanId
      )
        query.objectDraft.submissionRejected = true;
      query.pending = null;
      query.pendingLoading = null;
      if (query.execution && executionRowsReady(query.execution) && query.loadedExecutionId !== query.execution.id)
        acceptExecution(query, query.execution);
    } else {
      pending.submissionUnknown = true;
      pending.early = undefined;
    }
    query.error = query.pending ? `${t("Chen.GoV1SubmissionUnknown")} ${failureText(cause)}` : failureText(cause);
    const record = query.runs?.find((item) => item.key === recordId && item.consoleId === query.console?.id);
    if (record && !record.executionId) {
      record.status = query.pending ? "unknown" : "failed";
      record.error = cause instanceof ChenGoError ? { code: cause.code, message: cause.message } : { message: query.error };
      record.finishedAt = new Date().toISOString();
    }
    if (saveFollowup && saveFollowup.tab.data === query && saveFollowup.planId === pending.objectPlanId)
      endSaveFollowup(false);
    if (pending.refresh) recordSavedRefreshError(query, query.error);
    if (run && !run.executionId) {
      run.state = "failed";
      run.error = query.error;
    }
  } finally {
    if (ownsRequest()) query.busy = false;
  }
}
function finishSubmission(
  query: QueryWorkspaceTab,
  receipt: GoExecution & { first_page?: GoRows },
  recordId = query.pending!.id,
  fromPost = false
) {
  const pending = query.pending!;
  const { value, page } = resolveSubmission(query, receipt);
  const run = query.planRuns.find((item) => item.number === pending.planNumber);
  if (run) run.state = "pending";
  if (query.console?.state !== "lost") query.error = "";
  query.edit.refreshError = undefined;
  query.pending = null;
  const previous = query.execution;
  query.execution = value;
  if (!pending.planNumber && !pending.transaction?.action && !pending.editPlanId && !pending.exportFormat) {
    const failed = query.resultLoadError?.execution;
    query.resultLoadError = null;
    // The old execution can own results even if the very first read failed
    // or the next submission interrupted it before any tabs were installed.
    if (query.kind !== "console") {
      const abandoned = [previous, failed].flatMap((prior) =>
        prior && prior.console_id === value.console_id && prior.id !== value.id &&
        query.loadedExecutionId !== prior.id && executionRowsReady(prior) ? prior.result_ids : []
      );
      retireResults(api, queries, value.console_id, abandoned);
    }
  }
  query.executionSql = value.sql || pending.sql;
  if (pending.browse && value.sql) {
    query.sql = value.sql;
    query.baselineSql = value.sql;
  }
  query.executionVersion = pending.version;
  query.executionPlanNumber = pending.planNumber;
  if (run) run.executionId = value.id;
  if (!keepResultSelection(pending)) query.resultPane = "results";
  query.executionTransaction = pending.transaction;
  query.executionConfirmWarnings = !!pending.confirmWarnings;
  query.executionSubmitReview = !!pending.submitReview;
  query.executionExportFormat = pending.exportFormat;
  query.executionEditPlan = pending.editPlanId;
  query.executionObjectPlan = pending.objectPlanId;
  query.executionRefresh =
    pending.refresh && query.rows
      ? {
          viewId: query.resultViewId || query.rows.id,
          offset: query.rows.browse?.supported || query.rows.query_page?.mode === "database" ? 0 : query.rows.offset,
          transactionRevision: pending.transactionRevision
        }
      : undefined;
  query.executionBrowse = pending.browse;
  query.executionQueryPage = pending.queryPage;
  if (value.export_id && pending.exportFormat) requestExportDownload(query, value.export_id);
  // A close event may precede the HTTP response. Do not revive a running spinner after SSE has ended.
  if (session.value?.state === "closed" || (query.console as GoConsole).state === "closed") {
    closeWorkspaceQuery(query);
    return;
  }
  acceptExecution(query, value, recordId, fromPost && sessionReady.value ? page : undefined);
  if (value.export_id)
    void syncExport(query, value.export_id).catch((cause) => {
      if (isCurrent(query)) query.error = failureText(cause);
    });
  if (query.console?.state === "ready" && (!eventConnected.value || pending.resync))
    void syncExecution(query).catch((cause) => {
      if (isCurrent(query) && query.execution?.id === value.id) query.error = failureText(cause);
    });
}
async function startExport(
  query: QueryWorkspaceTab,
  mode: "query" | "cached",
  format: GoExportFormat,
  snapshot: { sql: string; resultId: string; version: number; rows?: number }
): Promise<void> {
  if (
    !isCurrent(query) ||
    !sessionReady.value ||
    !session.value?.permissions.can_download ||
    query.busy ||
    query.exportBusy ||
    editDirty(query.edit) ||
    query.edit.busy ||
    query.pending
  )
    return;
  if (mode === "query") {
    if (query.pendingCachedExport || query.resultExecution?.object_plan) return;
    if (query.console?.state !== "ready" || executionActive(query.execution) || !snapshot.sql.trim()) return;
    if (query.browseObject && !query.rows?.browse?.supported) return;
    query.pending = {
      sql: snapshot.sql,
      version: snapshot.version,
      id: newChenRequestId(),
      exportFormat: format,
      ...(query.rows?.query_page?.supported
        ? {
            queryPage: {
              source_result_id: snapshot.resultId,
              action: "export",
              format,
              confirm_reexecution: true
            } as GoQueryPageRequest
          }
        : query.browseObject
          ? {
              browse: {
                source_result_id: snapshot.resultId,
                action: "export",
                format,
                confirm_reexecution: true
              } as GoBrowseRequest
            }
          : {})
    };
    await recoverSubmission(query);
    return;
  }
  if (!snapshot.resultId) return;
  // On an unknown HTTP outcome, recover exactly the same request before offering another export.
  query.pendingCachedExport ||= { resultId: snapshot.resultId, format, id: newChenRequestId(), rows: snapshot.rows };
  const pending = query.pendingCachedExport;
  query.exportBusy = true;
  query.error = "";
  try {
    const value = await api.exportCached(pending.resultId, pending.format, pending.id, pending.rows);
    if (!isCurrent(query) || session.value?.state === "closed") return;
    query.pendingCachedExport = null;
    requestExportDownload(query, value.id);
    acceptExport(query, value);
    if (exportNeedsSync(value))
      void syncExport(query, value.id).catch(() => {
        /* Retried by background sync. */
      });
  } catch (cause) {
    if (isCurrent(query)) {
      if (cause instanceof ChenGoError && cause.status >= 400 && cause.status < 500) query.pendingCachedExport = null;
      query.error = query.pendingCachedExport
        ? `${t("Chen.GoV1SubmissionUnknown")} ${failureText(cause)}`
        : failureText(cause);
    }
  } finally {
    if (isCurrent(query)) query.exportBusy = false;
  }
}
async function handleExportAction(query: QueryWorkspaceTab, id: string, action: ExportTaskAction) {
  const job = query.exportJobs.find((item) => item.id === id);
  if (!job || !isCurrent(query) || query.exportActions[id]?.busy) return;
  const closed = session.value?.state === "closed";
  const sessionApi = api;
  const currentJob = () =>
    isCurrent(query) && api === sessionApi ? query.exportJobs.find((item) => item.id === id) : undefined;
  query.exportActions[id] = { busy: action };
  try {
    if (action === "download") {
      const result = await downloadGoExportFile(sessionApi, job, () => {
        if (
          !currentJob()?.ready ||
          !sessionReady.value ||
          !session.value?.permissions.can_download ||
          query.console?.state !== "ready" ||
          editDirty(query.edit) ||
          query.edit.busy
        )
          throw new Error(t("Chen.GoV1ExportUnavailable"));
      });
      if (currentJob() && result !== "cancelled")
        toast.add({
          title: t(result === "saved" ? "Chen.ExportDownloaded" : "Chen.GoV1ExportDownloadStarted"),
          description: job.filename
        });
    } else if (action === "cancel") {
      if (sessionReady.value && exportActive(job)) acceptExport(query, await sessionApi.cancelExport(id));
    } else {
      if (!closed && exportActive(job)) return;
      if (!closed) await sessionApi.deleteExport(id);
      if (currentJob()) forgetExport(query, id);
    }
  } catch (cause) {
    if (currentJob() && action !== "download" && exportNotFound(cause)) {
      forgetExport(query, id);
    } else if (currentJob()) {
      const error = failureText(cause);
      query.exportActions[id] = { error };
      toast.add({ title: job.filename || t("Chen.GoV1ExportTask"), description: error, color: "error" });
    }
  } finally {
    if (query.exportActions[id]?.busy === action) delete query.exportActions[id];
    const latest = currentJob();
    if (action === "cancel" && latest?.ready && requestedDownloads.get(query)?.has(id)) acceptExport(query, latest);
  }
}
async function confirmPolicy(query: QueryWorkspaceTab, executionId: string, confirmationId: string, accepted: boolean) {
  if (
    !isCurrent(query) ||
    !sessionReady.value ||
    query.busy ||
    query.pending ||
    query.execution?.id !== executionId ||
    query.execution.confirmation?.id !== confirmationId
  )
    return;
  query.busy = true;
  query.error = "";
  try {
    acceptExecution(query, await api.confirmExecution(executionId, confirmationId, accepted));
    if (!eventConnected.value) await syncExecution(query);
  } catch (cause) {
    if (isCurrent(query)) query.error = failureText(cause);
  } finally {
    if (isCurrent(query)) query.busy = false;
  }
}
async function requestReview(query: QueryWorkspaceTab, executionId: string, confirmationId?: string) {
  if (query.execution?.id !== executionId) return;
  if (confirmationId) return confirmPolicy(query, executionId, confirmationId, true);
  if (!isCurrent(query) || !sessionReady.value || query.console?.state !== "ready" || query.busy || query.pending)
    return;
  const pending = reviewSubmission(query);
  if (!pending) return;
  query.pending = pending;
  await recoverSubmission(query);
}
async function confirmWarning(query: QueryWorkspaceTab, executionId: string, confirmationId?: string) {
  if (confirmationId) return confirmPolicy(query, executionId, confirmationId, true);
  if (
    !isCurrent(query) ||
    !sessionReady.value ||
    query.console?.state !== "ready" ||
    query.busy ||
    query.pending ||
    query.execution?.id !== executionId
  )
    return;
  const pending = warningSubmission(query);
  if (!pending) return;
  query.pending = pending;
  await recoverSubmission(query);
}
async function cancel(query: QueryWorkspaceTab) {
  const execution = query.pending?.accepted ?? query.execution;
  if (!execution || !executionCanCancel(execution, session.value?.can_cancel)) return;
  try {
    acceptExecution(query, await api.cancel(execution.id));
  } catch (cause) {
    if (isCurrent(query)) query.error = failureText(cause);
  }
}

const closeTitles = {
  connection: "Chen.GoV1ConfirmClose",
  program: "Chen.GoV1CloseTab",
  table: "Chen.GoV1ConfirmCloseTable",
  query: "Chen.GoV1ConfirmCloseQuery",
  console: "Chen.GoV1ConfirmCloseConsole",
  tabs: "Chen.GoV1ConfirmCloseTabs",
  reconnect: "Chen.GoV1ConfirmReconnect"
} as const;
const closeDescriptionId = useId();
const closeDialogPortal = ref(false);
// The workspace close prompt must stay reachable even if a pane is hidden or covered.
const portalCloseDialog = computed(
  () =>
    closeDialogPortal.value ||
    workspaceWidth.value === 0 ||
    (!!props.tab?.connectionProgress && props.tab.status !== "disconnected")
);
const closeWarningText = {
  sql: "Chen.GoV1CloseSqlDraft",
  data: "Chen.DiscardDataViewEditsMessage",
  schema: "Chen.DiscardTableStructureChangesMessage",
  running: "Chen.GoV1CloseRunning",
  unknown: "Chen.GoV1CloseUnknown",
  transaction: "Chen.Transaction.RollbackOnClose",
  transactionUnknown: "Chen.GoV1CloseDescription"
} as const;
const closeDialog = ref<{ title: string; messages: string[]; confirm: string } | null>(null);
// Discard / rollback loses work; disconnect, reconnect and unpin keep the page content.
const closeDestructive = computed(() => /Discard|Rollback/.test(closeDialog.value?.confirm ?? ""));
let closeFocus: HTMLElement | null = null;
function restoreCloseFocus(event: Event) {
  if (closeFocus?.isConnected) {
    event.preventDefault();
    closeFocus.focus({ preventScroll: true });
  }
  closeFocus = null;
}
interface CloseOptions {
  checkIdleOnRelease?: () => boolean;
  preserveSqlDrafts?: boolean;
  keepConnection?: boolean;
  includeSchema?: boolean;
  portal?: boolean;
  target?: keyof typeof closeTitles;
  disconnect?: boolean;
}
function queryCloseState(q: QueryWorkspaceTab) {
  return [
    q.id, q.console?.id, q.execution?.id, q.pending?.id, q.pendingCachedExport?.id,
    q.edit.busy, q.edit.pendingInputs, q.edit.changes, q.edit.inserts
  ];
}
async function reviewClose(list: QueryWorkspaceTab[], options: CloseOptions = {}) {
  if (disposed || closeResolver || (options.includeSchema && schemaEdit.value && !schemaEditor.value?.canLeave))
    return false;
  if (session.value?.can_cancel === false) {
    const running = list.filter(
      (query) => executionActive(query.execution) && query.execution?.status !== "waiting_review"
    );
    if (running.length) {
      for (const query of running) query.error = t("Chen.GoV1CloseCancelUnsupported");
      return false;
    }
  }
  const scope = connection;
  const mongo = options.includeSchema ? mongoWorkspace.value : null;
  const mongoReview = mongo?.reviewClose();
  const source = options.includeSchema ? () => queries.value : () => list;
  const revisions = new Map(list.filter(q => !q.pinnedSource).map(q => [q, q.console?.transaction?.revision]));
  const signature = () =>
    JSON.stringify(
      source().map((q) => [
        ...queryCloseState(q),
        q.console?.state,
        q.busy,
        q.exportBusy,
        Object.entries(q.exportActions).filter(([, action]) => action.busy),
        q.exportJobs.filter(exportActive).map((job) => job.id),
        q.sql !== q.baselineSql,
        executionActive(q.execution),
        q.execution?.status === "unknown",
        session.value?.can_cancel === false && q.execution?.status === "waiting_review"
      ])
    );
  const programs = tabs.value.filter(
    (tab): tab is ProgramWorkspaceTab => tab.kind === "program" && list.includes(tab.data)
  );
  const programDrafts = programs.map((tab) => tab.source.draft);
  const sqlDrafts = new Map(source().map((query) => [query, query.sql]));
  const before = signature();
  const schema = options.includeSchema ? schemaEdit.value : null;
  const draftDirty = () => !!(options.includeSchema && (schemaEditor.value?.dirty || programEditor.value?.dirty));
  const dirtySchema = draftDirty();
  const current = () =>
    !disposed &&
    scope === connection &&
    (!options.checkIdleOnRelease || options.checkIdleOnRelease()) &&
    (!options.includeSchema || (mongoWorkspace.value === mongo && (!mongoReview || mongoReview.current()))) &&
    source().every(q => sqlDrafts.get(q) === q.sql &&
      (q.pinnedSource || revisions.get(q) === q.console?.transaction?.revision)) &&
    programs.every((tab, index) => tab.source.draft === programDrafts[index]) &&
    (!options.includeSchema || (schema === schemaEdit.value && dirtySchema === draftDirty())) &&
    before === signature();
  const states = new Map<string, string>();
  const owners = [...new Map(list.filter(q => !q.pinnedSource && q.console).map(q => [q.console!.id, q])).values()];
  if (!options.keepConnection && !options.checkIdleOnRelease) {
    await Promise.all(owners.map(async (q) => {
      const c = q.console!;
      if (c.state !== "ready") return;
      if (session.value?.dialect === "clickhouse" && c.transaction?.supported === false && !c.transaction.manual) return;
      if (c.purpose === "browse" || c.transaction?.supported || c.idle_release_checked === true || needsCloseTransactionCheck(q)) {
        try { states.set(c.id, (await api.transactionState(c.id)).state); }
        catch { states.set(c.id, "unknown"); }
      }
    }));
  }
  if (!current()) return false;
  const warnings = { ...closeWarnings(list, states), schema: dirtySchema };
  const messages: string[] = [];
  if (mongoReview?.dirty) messages.push(t("Chen.MongoDiscardChanges"));
  const preserving = options.preserveSqlDrafts || options.disconnect;
  const targetPrograms = programs.filter(tab => tab.ownsConsole);
  for (const tab of targetPrograms) {
    const target = targetPrograms.length > 1 ? `${tab.title} · ` : "";
    if (!preserving && programDirty(tab)) messages.push(target + t("Chen.CloseLifecycle.Definition"));
    if (!preserving && tab.data.sql !== tab.data.baselineSql) messages.push(target + t("Chen.CloseLifecycle.Query"));
  }
  if (options.target === "program" && targetPrograms.length && (messages.length || warnings.transaction || warnings.running || warnings.unknown || warnings.transactionUnknown))
    messages.unshift(t("Chen.CloseLifecycle.Targets", { name: targetPrograms[0]!.title }));
  if (options.disconnect) {
    messages.unshift(t("Chen.CloseLifecycle.DisconnectKeep"));
    const identity = [session.value?.asset, session.value?.account].filter(Boolean).join(" · ");
    if (identity) messages.push(identity);
  }
  // Only replacing the whole workspace can clear it; a per-query reconnect keeps everything on the page.
  if (options.target === "reconnect" && options.includeSchema && !mongo) messages.unshift(t(preserving
    ? "Chen.CloseLifecycle.ReconnectKeep" : "Chen.CloseLifecycle.ReconnectDiscard"));
  if (preserving || targetPrograms.length === 1 && list.every(q => q === targetPrograms[0]!.data || q.pinnedSource))
    warnings.sql = false;
  const rollbacks: QueryWorkspaceTab[] = [];
  for (const query of owners) {
    if (options.keepConnection) break;
    const c = query.console!;
    const state = states.get(c.id) ?? c.transaction?.state;
    const lost = c.state !== "ready" || session.value?.state === "closed";
    const unknown = state === "unknown" ||
      (query.closeReceipt?.outcome === "unknown" && !(state === "active" && retryableRollback(query)));
    if (unknown || lost && state === "active") messages.push(t("Chen.CloseLifecycle.PendingVerification", { connection: c.id }));
    if (!lost && !unknown && (state === "active" || state === "failed")) {
      if (!c.transaction?.manual) {
        query.error = t("Chen.CloseLifecycle.FinishSqlTransaction", { connection: c.id });
        toast.add({ title: [session.value?.asset, query.title].filter(Boolean).join(" · "), description: query.error, color: "warning" });
        return false;
      }
      messages.push(t("Chen.CloseLifecycle.ActiveTransaction", { connection: c.id }));
      rollbacks.push(query);
    }
    if ((unknown || lost && state === "active") &&
        !(options.target === "reconnect" && (lost || !options.includeSchema && (query.closeReceipt?.outcome === "unknown" || c.transaction?.state === "unknown"))) &&
        !(options.disconnect && lost)) {
      query.error = t("Chen.CloseLifecycle.PendingVerification", { connection: c.id });
      return false;
    }
  }
  warnings.transaction = warnings.transactionUnknown = false;
  for (const key of Object.keys(closeWarningText) as (keyof typeof closeWarningText)[])
    if (warnings[key]) messages.push(t(closeWarningText[key]));
  const finalize = async () => {
    if (!current()) return false;
    for (const q of rollbacks) {
      const activity = q.closeActivity;
      try {
        const revision = await rollbackForClose(q);
        if (revision === false) return false;
        // Only this receipt can advance the reviewed revision. Another execution may already have arrived.
        revisions.set(q, revision);
        const unchanged = current();
        const index = programs.findIndex(tab => tab.data === q);
        const owner = programs[index];
        if (owner) {
          finishProgramTransaction(owner, "rolled_back", true);
          programDrafts[index] = owner.source.draft;
        }
        if (!unchanged) return false;
      } finally {
        q.closeActivity = activity;
      }
    }
    return current();
  };
  const hasDraft = warnings.sql || warnings.data || warnings.schema || targetPrograms.some(tab => programDirty(tab) || tab.data.sql !== tab.data.baselineSql);
  const confirm = options.disconnect
    ? rollbacks.length ? "Chen.CloseLifecycle.RollbackDisconnect" : "Chen.CloseLifecycle.Disconnect"
    : options.target === "reconnect" ? rollbacks.length ? "Chen.CloseLifecycle.RollbackReconnect" : "Chen.GoV1NewConnection"
    : rollbacks.length ? hasDraft ? "Chen.CloseLifecycle.DiscardRollback" : "Chen.CloseLifecycle.RollbackClose"
    : "Chen.CloseLifecycle.DiscardClose";
  return { messages: [...new Set(messages)], current, finalize, confirm };
}

const ambiguousCloseErrors = new Set(["transaction_outcome_unknown", "transaction_state_unknown", "connection_lost", "session_closed", "console_closed"]);

// A negative lookup is a point-in-time observation. The original POST can still arrive.
function retryableRollback(query: QueryWorkspaceTab) {
  const receipt = query.closeReceipt;
  const c = query.console;
  return receipt?.outcome === "unknown" && receipt.notReceived && !receipt.executionId &&
    receipt.sessionId === session.value?.id && c?.id === receipt.consoleId && c.state === "ready" &&
    c.transaction?.manual && c.transaction.state === "active" && c.transaction.revision === receipt.revision;
}

// Keep a close approval separate from the editor's last execution and its results.
const rollbackPolicies = shallowReactive(new WeakMap<QueryWorkspaceTab, GoExecution>());
const answeredRollback = new WeakMap<CloseReceipt, string>();
async function respondToRollback(query: QueryWorkspaceTab, policy: GoExecution, accepted: boolean) {
  const receipt = query.closeReceipt;
  const c = query.console;
  if (!isCurrent(query) || !sessionReady.value || query.busy || query.closeActivity || query.pending || query.edit.busy ||
      receipt?.outcome !== "unknown" || receipt.sessionId !== session.value?.id || receipt.consoleId !== c?.id ||
      c.state !== "ready" || !c.transaction?.manual || c.transaction.state !== "active" ||
      c.transaction.revision !== receipt.revision || rollbackPolicies.get(query) !== policy ||
      receipt.executionId !== policy.id || policy.console_id !== c.id) return;
  const prompt = policy.confirmation;
  if (!prompt && (accepted || policy.review?.state !== "pending")) return;
  query.busy = true;
  rollbackPolicies.delete(query);
  try {
    if (prompt) {
      await api.confirmExecution(policy.id, prompt.id, accepted);
      answeredRollback.set(receipt, prompt.id);
    } else {
      await api.cancel(policy.id);
    }
  } catch (cause) {
    if (isCurrent(query)) query.error = failureText(cause);
    return;
  } finally {
    if (isCurrent(query)) query.busy = false;
  }
  if (isCurrent(query) && query.closeReceipt === receipt) await verifyCloseReceipt(query);
}

function rollbackMatches(receipt: CloseReceipt, result: GoExecution) {
  return !!result.id && (!receipt.executionId || receipt.executionId === result.id) &&
    result.console_id === receipt.consoleId && (!result.request_id || result.request_id === receipt.requestId) &&
    (!result.transaction?.action || result.transaction.action === "rollback");
}

// Transaction revision and execution revision advance independently. An older
// server can finish audit at the same execution revision or omit the revision.
function mergeRollbackAudit(receipt: CloseReceipt, result: GoExecution) {
  const tx = result.transaction;
  if (!rollbackMatches(receipt, result) || result.status !== "succeeded") return false;
  if (tx ? tx.outcome !== "rolled_back" || tx.state !== "idle" || !(tx.revision > receipt.revision) ||
      (receipt.rollbackRevision !== undefined && tx.revision !== receipt.rollbackRevision) :
      receipt.outcome !== "rolled_back") return false;
  if (receipt.executionRevision !== undefined && (result.revision === undefined || result.revision < receipt.executionRevision))
    return true;
  receipt.executionId = result.id;
  if (tx) receipt.rollbackRevision = tx.revision;
  receipt.executionRevision = result.revision;
  if (result.audit_status === "failed") receipt.auditStatus = "failed";
  else if (result.audit_status === "recorded" && receipt.auditStatus !== "failed") receipt.auditStatus = "recorded";
  else receipt.auditStatus ??= "pending";
  return true;
}

function reportRollbackAudit(query: QueryWorkspaceTab, receipt: CloseReceipt, previous?: GoExecution["audit_status"]) {
  const status = receipt.auditStatus!;
  const title = t("Chen.Transaction.RolledBack");
  const description = [t("Chen.GoV1Audit"), t(`Chen.GoV1Audit_${status}`)].join(" · ");
  const level = status === "failed" ? "error" : status === "pending" ? "warning" : "info";
  appendLog(query.id, query.title, level, [title, description, receipt.executionId].join(" · "));
  // The tab (or entire session surface) can disappear as soon as close succeeds.
  const id = `chen-rollback-${receipt.executionId}`;
  if (level !== "info") toast.add({ id, title, description, color: level, duration: 0 });
  else if (previous === "pending") toast.remove(id);
}

function acceptRollbackEvent(query: QueryWorkspaceTab, result: GoExecution) {
  const receipt = query.closeReceipt;
  if (!receipt || !(receipt.executionId ? receipt.executionId === result.id : receipt.requestId === result.request_id)) return false;
  if (!isCurrent(query) || session.value?.id !== receipt.sessionId || query.console?.id !== receipt.consoleId ||
      query.console.state !== "ready" || !rollbackMatches(receipt, result)) return true;
  const previous = receipt.auditStatus;
  if (receipt.outcome !== "rolled_back") {
    // The stream can beat the POST, or be the only surviving receipt.
    if (!settleRollback(query, receipt, result, true)) return false;
    if (query.closeActivity !== "rollback") {
      const owner = programOwner(query);
      if (owner) finishProgramTransaction(owner, "rolled_back", true);
      if (receipt.auditStatus === "pending" && result.audit_status) reportRollbackAudit(query, receipt);
    }
    return true;
  }
  mergeRollbackAudit(receipt, result);
  if (receipt.auditStatus !== previous) reportRollbackAudit(query, receipt, previous);
  return true;
}

async function followRollbackAudit(query: QueryWorkspaceTab, receipt: CloseReceipt, current: () => boolean) {
  const signal = AbortSignal.timeout(1600);
  const pending = () => current() && receipt.auditStatus === "pending";
  for (const delay of [0, 120, 300, 600]) {
    if (!pending() || signal.aborted) break;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (!pending() || signal.aborted) break;
    try {
      const update = await api.execution(receipt.executionId!, signal);
      if (!pending() || signal.aborted || !rollbackMatches(receipt, update)) break;
      acceptRollbackEvent(query, update);
    } catch {
      // A lost audit response cannot undo the already confirmed ROLLBACK.
      break;
    }
  }
  if (pending()) reportRollbackAudit(query, receipt);
}

// Apply the same identity and transaction checks to the POST response and a later lookup.
function settleRollback(query: QueryWorkspaceTab, receipt: CloseReceipt, result: GoExecution, fromEvent = false) {
  const tx = result.transaction;
  const confirmed = mergeRollbackAudit(receipt, result);
  if (!confirmed && fromEvent) return false;
  rollbackPolicies.delete(query);
  if (!rollbackMatches(receipt, result)) {
    receipt.outcome = "unknown";
    return false;
  }
  receipt.executionId = result.id;
  if (confirmed && tx) {
    receipt.outcome = "rolled_back";
    receipt.error = undefined;
    query.error = "";
    if (query.rows && tx.revision > (query.resultTransactionRevision ?? -1)) finishResultTransaction(query, "rolled_back");
    acceptConsole(query, { ...query.console!, transaction: tx });
    if (receipt.auditStatus !== "pending" || !result.audit_status) reportRollbackAudit(query, receipt);
    return true;
  }
  const originalActive = tx?.action === "rollback" && tx.manual && tx.state === "active" &&
    !tx.outcome && tx.revision === receipt.revision;
  if (result.status === "waiting_review" && originalActive &&
      (result.confirmation?.id ? result.confirmation.id !== answeredRollback.get(receipt) : result.review?.state === "pending"))
    rollbackPolicies.set(query, result);
  const canceled = result.status === "canceled" && originalActive;
  receipt.outcome = (canceled || result.status === "failed") && tx?.outcome !== "unknown" &&
    !ambiguousCloseErrors.has(result.error?.code || "") ? "failed" : "unknown";
  receipt.error = result.error?.message;
  return false;
}

// A close intent sends one rollback. Only GET may be repeated while waiting for that receipt.
async function rollbackForClose(query: QueryWorkspaceTab): Promise<number | false> {
  const c = query.console;
  if (!c || c.state !== "ready" || !c.transaction || !["active", "failed"].includes(c.transaction.state) ||
      query.pending || query.busy || query.closeActivity === "rollback" || executionActive(query.execution) ||
      (query.closeReceipt?.rollbackRevision ?? -1) >= c.transaction.revision) return false;
  const retry = query.closeReceipt?.outcome === "unknown";
  if (retry && !retryableRollback(query)) return false;
  const sessionId = session.value?.id;
  if (!sessionId) return false;
  const scope = connection;
  query.closeReceipt = { sessionId, consoleId: c.id, revision: c.transaction.revision,
    requestId: retry ? query.closeReceipt!.requestId : newChenRequestId(), outcome: "pending" };
  const receipt = query.closeReceipt;
  query.closeActivity = "rollback";
  const current = () => isCurrent(query) && session.value?.id === sessionId && session.value.state !== "closed" &&
    connection === scope && query.console?.id === c.id && query.console.state === "ready" &&
    query.closeReceipt === receipt;
  const signal = AbortSignal.timeout(12_000);
  const closeApi = api;
  const confirmed = async () => {
    if (receipt.auditStatus === "pending") await followRollbackAudit(query, receipt, current);
    return current() && receipt.rollbackRevision!;
  };
  let submitted = false;
  try {
    let result = await closeApi.execute(c.id, "ROLLBACK", 0, receipt.requestId, false, false, false,
      { action: "rollback", revision: receipt.revision }, false, session.value?.exclusive_execution === true, signal);
    submitted = true;
    if (!current() || !rollbackMatches(receipt, result)) throw new Error(t("Chen.CloseLifecycle.RollbackUnknown"));
    receipt.executionId = result.id;
    while (current() && !receipt.rollbackRevision && executionActive(result) && result.status !== "waiting_review" && !signal.aborted) {
      await new Promise(resolve => setTimeout(resolve, 150));
      if (receipt.rollbackRevision || !current() || signal.aborted) break;
      result = await closeApi.execution(receipt.executionId, signal);
      if (!rollbackMatches(receipt, result)) throw new Error(t("Chen.CloseLifecycle.RollbackUnknown"));
    }
    if (receipt.rollbackRevision !== undefined) return confirmed();
    if (!current() || signal.aborted) throw new Error(t("Chen.CloseLifecycle.RollbackUnknown"));
    if (settleRollback(query, receipt, result)) {
      if (receipt.auditStatus === "pending" && result.audit_status) await followRollbackAudit(query, receipt, current);
      return current() && result.transaction!.revision;
    }
    if (rollbackPolicies.has(query)) return false;
  } catch (cause) {
    if (!current()) return false;
    if (receipt.rollbackRevision !== undefined) return confirmed();
    receipt.outcome = !retry && !submitted && cause instanceof ChenGoError && cause.status >= 400 && cause.status < 500 &&
      ![404, 410].includes(cause.status) && !ambiguousCloseErrors.has(cause.code) ? "failed" : "unknown";
    receipt.error = failureText(cause);
  }
  if (current()) {
    query.error = [t(receipt.outcome === "unknown" ? "Chen.CloseLifecycle.RollbackUnknown" : "Chen.CloseLifecycle.RollbackFailed"), receipt.error].filter(Boolean).join(" · ");
    appendLog(query.id, query.title, "error", query.error);
  }
  return false;
}

async function verifyCloseReceipt(query: QueryWorkspaceTab) {
  const receipt = query.closeReceipt;
  const auditOnly = receipt?.outcome === "rolled_back" && receipt.auditStatus === "pending" && !!receipt.executionId;
  if (!receipt || (!auditOnly && receipt.outcome !== "unknown") || query.busy || query.closeActivity || query.console?.id !== receipt.consoleId ||
      session.value?.id !== receipt.sessionId || !sessionReady.value) return;
  const scope = connection;
  const current = () => isCurrent(query) && scope === connection && sessionReady.value &&
    query.closeReceipt === receipt && session.value?.id === receipt.sessionId &&
    query.console?.id === receipt.consoleId && query.console.state === "ready";
  query.busy = true;
  receipt.notReceived = false;
  try {
    if (auditOnly) return await followRollbackAudit(query, receipt, current);
    const signal = AbortSignal.timeout(4000);
    const lookup: { execution?: GoExecution; not_received?: boolean } = receipt.executionId
      ? { execution: await api.execution(receipt.executionId, signal) }
      : await api.rollbackReceipt(receipt.consoleId, receipt.requestId, receipt.revision, signal);
    if (!current() || receipt.rollbackRevision !== undefined) return;
    const result = lookup.execution;
    if (!result) {
      if (lookup.not_received === true && !receipt.executionId &&
          query.console.transaction?.revision === receipt.revision &&
          query.console.transaction.manual && query.console.transaction.state === "active") {
        receipt.notReceived = true;
        query.error = "";
      }
      return;
    }
    if (settleRollback(query, receipt, result)) {
      const owner = programOwner(query);
      if (owner) finishProgramTransaction(owner, "rolled_back", true);
      if (receipt.auditStatus === "pending" && result.audit_status) await followRollbackAudit(query, receipt, current);
    } else if (query.closeReceipt?.outcome !== "unknown") {
      query.error = [t("Chen.CloseLifecycle.RollbackFailed"), result.error?.message].filter(Boolean).join(" · ");
    }
  } catch (cause) {
    if (current() && receipt.rollbackRevision === undefined) query.error = failureText(cause);
  } finally {
    if (isCurrent(query) && query.closeReceipt === receipt) query.busy = false;
  }
}

async function confirmClose(list: QueryWorkspaceTab[], options: CloseOptions = {}) {
  if (programPrompt.value || list.some(query => query.closeActivity)) return false;
  if (saveFollowup && list.includes(saveFollowup.tab.data)) {
    if (programIntent.value) return false;
    endSaveFollowup(false);
  }
  const focused = typeof document !== "undefined" && typeof HTMLElement !== "undefined" && document.activeElement instanceof HTMLElement
    ? document.activeElement : null;
  for (const q of list) q.closeActivity = "review";
  try {
    const review = await reviewClose(list, options);
    if (!review || closeResolver) return false;
    if (review.messages.length) {
      closeFocus = focused;
      closeDialogPortal.value = options.portal === true;
      closeDialog.value = {
        title: options.keepConnection ? "Chen.UnpinResult" : options.disconnect ? "Chen.CloseLifecycle.DisconnectTitle"
          : options.target === "program" ? "Chen.CloseLifecycle.ObjectTitle" : closeTitles[options.target ?? "connection"],
        messages: review.messages, confirm: review.confirm
      };
      if (!(await new Promise<boolean>(resolve => { closeResolver = resolve; }))) return false;
    }
    return await review.finalize();
  } finally {
    for (const q of list) delete q.closeActivity;
  }
}
function finishClose(value: boolean) {
  closeDialog.value = null;
  closeResolver?.(value);
  closeResolver = undefined;
}
function pinResult(source: QueryWorkspaceTab, sql: string, title: string, view?: QueryWorkspaceTab["gridView"]) {
  if (!source.rows || editDirty(source.edit) || source.edit.busy || source.loadingRows) return;
  const query = createQueryTab(title, source.context, sql);
  query.kind = "preview";
  query.console = source.console;
  query.readOnly = source.readOnly;
  query.browseObject = source.browseObject;
  query.loadingSettings = { ...source.loadingSettings };
  query.browseDraft = JSON.parse(JSON.stringify(source.browseDraft));
  query.rows = source.rows;
  query.resultId = source.resultId;
  query.resultSql = sql;
  query.resultViewId = source.resultViewId || source.rows.id;
  query.resultTransactionRevision = source.resultTransactionRevision;
  query.gridView = view;
  query.edit.metadata = source.edit.metadata;
  if (source.edit.refreshRequired) {
    query.edit.refreshRequired = true;
    query.edit.status = source.edit.status;
    query.edit.transactionStale = source.edit.transactionStale;
  }
  query.resultExecution = source.resultExecution;
  query.resultTabs = source.resultExecution ? [{ id: source.rows.id, execution: source.resultExecution, sql }] : [];
  query.pinnedSource = true;
  query.loadedExecutionId = source.resultExecution?.id;
  query.execution = query.resultExecution;
  query.executionSql = query.resultSql;
  query.executionVersion = source.executionVersion;
  query.cachedResult = source.cachedResult;
  source.pinnedResults.push(query);
  source.pinnedResultId = query.id;
}
async function closePinned(owner: QueryWorkspaceTab, query: QueryWorkspaceTab) {
  if (
    !owner.pinnedResults.includes(query) ||
    query.busy ||
    query.exportBusy ||
    !(await confirmClose([query], { keepConnection: true }))
  )
    return;
  try {
    if (executionActive(query.execution)) await api.cancel(query.execution!.id);
    for (const job of query.exportJobs.filter(exportActive)) await api.cancelExport(job.id);
  } catch (cause) {
    query.error = failureText(cause);
    return;
  }
  query.closed = true;
  query.loadGeneration++;
  owner.pinnedResults = owner.pinnedResults.filter((item) => item !== query);
  if (owner.pinnedResultId === query.id) owner.pinnedResultId = null;
  if (query.console)
    retireResults(api, queries, query.console.id, [
      query.rows?.id, query.cachedResult?.id, ...query.resultTabs.map((result) => result.id),
      ...(query.resultLoadError?.execution.result_ids || []),
      ...(query.execution && query.execution.id !== query.loadedExecutionId && executionRowsReady(query.execution)
        ? query.execution.result_ids : [])
    ]);
}
// A tab still waiting for its console may close: connectQuery releases a console that arrives for a closed owner.
function closeBlocked(query: QueryWorkspaceTab) {
  const connecting = query.busy && !query.console && !executionActive(query.execution);
  return (connecting ? !!query.exportBusy : query.busy || !!query.exportBusy) ||
    query.pinnedResults.some((item) => item.busy || item.exportBusy);
}
async function closeTabs(list: ChenWorkspaceTab[]) {
  const queries = workspaceQueries(list);
  if (queries.some(closeBlocked) || !(await confirmClose(queries, { target: "tabs" }))) return;
  // Another tab can change while a preceding console is being released.
  const targets = list.map(tab => ({ tab, unchanged: tabDraftGuard(tab) }));
  for (const { tab, unchanged } of targets) {
    if (!unchanged()) break;
    await closeTab(tab, true);
  }
}
function tabDraftGuard(tab: ChenWorkspaceTab) {
  const query = workspaceQuery(tab);
  const sql = query?.sql;
  const snapshot = () => JSON.stringify(workspaceQueries([tab]).map(q => [...queryCloseState(q), q.console?.transaction?.revision]));
  const state = snapshot();
  const definition = tab.kind === "program" ? tab.source.draft : undefined;
  return () => query === workspaceQuery(tab) && query?.sql === sql && state === snapshot() &&
    (tab.kind !== "program" || tab.source.draft === definition);
}
// A single table can use the revision-checked idle DELETE before its first
// metadata response. confirmClose still prompts for unvalidated input. Waiting
// for the same console here could let the response invalidate that prompt.
function checkedTableRelease(tab: ChenWorkspaceTab, q: QueryWorkspaceTab) {
  const c = q.console;
  const tx = c?.transaction;
  const owner = session.value;
  const scope = connection;
  const execution = q.execution;
  if (tab.kind !== "object" || tab.object.kind !== "table" || !owner || !scope ||
      !c?.id || c.idle_release_checked !== true || !tx || !Number.isSafeInteger(tx.revision) ||
      tx.revision <= 0 || !execution) return;
  const { id } = c;
  const { revision } = tx;
  const owns = () =>
    connection === scope && scope.api === api && session.value?.id === tab.sessionId &&
    tab.data === q && q.console === c && c.id === id;
  const current = () =>
    owns() && ownerActive() && owner === session.value && sessionReady.value &&
    eventConnected.value && !eventController.signal.aborted && !scope.controller.signal.aborted &&
    tab.section === "data" && q.kind === "preview" && q.browseObject === tab.object && !q.pinnedSource &&
    !q.pinnedResults.length && !queries.value.some(other => other !== q && other.console?.id === id) &&
    c.state === "ready" && c.idle_release_checked === true && c.transaction === tx &&
    tx.supported === (c.purpose !== "browse") && tx.manual === false && tx.state === "idle" && tx.revision === revision && !tx.notice &&
    q.resultTransactionRevision === revision && !q.closeReceipt && !q.history?.length && !q.error &&
    q.execution === execution && execution.console_id === id && execution.status === "succeeded" &&
    execution.audit_status === "recorded" && !pendingRunReceipts(q).length && !execution.edit &&
    !!q.executionBrowse && q.executionBrowse.table === tab.object.name && q.executionBrowse.schema === tab.object.schema &&
    !q.executionBrowse.source_result_id && !q.executionRefresh && q.loadedExecutionId === execution.id &&
    q.rows?.browse?.supported === true && q.rows.id === q.resultId && execution.result_ids.length === 1 &&
    execution.result_ids[0] === q.resultId && !q.loadingRows && !q.resultLoadError && q.sql === q.baselineSql &&
    !q.edit.busy && !q.edit.status && !q.edit.metadata && !q.edit.plan && !q.edit.refreshRequired &&
    !q.exportJobs.length && !Object.keys(q.exportActions).length &&
    Object.entries(closeWarnings([q])).every(([kind, active]) =>
      !active || (kind === "data" && q.edit.pendingInputs > 0 && !hasStagedEdits(q.edit))
    );
  if (current()) return { id, revision, owns, current };
}
async function closeTab(tab: ChenWorkspaceTab, confirmed = false) {
  const query = workspaceQuery(tab);
  if (query) {
    const checked = confirmed ? undefined : checkedTableRelease(tab, query);
    if (
      closeBlocked(query) ||
      (!confirmed &&
        !(await confirmClose([query, ...query.pinnedResults], {
          checkIdleOnRelease: checked?.current,
          target:
            tab.kind === "program"
              ? "program"
              : tab.kind === "object" || query.kind === "preview"
                ? "table"
                : query.kind
        }))) ||
      (checked && !checked.current()) ||
      !isCurrent(query)
    )
      return;
    if (
      session.value?.can_cancel === false &&
      executionActive(query.execution) &&
      query.execution?.status !== "waiting_review"
    ) {
      query.error = t("Chen.GoV1CloseCancelUnsupported");
      return;
    }
    query.busy = true;
    // Locking the grid synchronously releases explicitly discarded input.
    const unchanged = tabDraftGuard(tab);
    const queryApi = api;
    try {
      for (const item of [query, ...query.pinnedResults]) {
        if (item.execution && executionActive(item.execution)) await queryApi.cancel(item.execution.id);
        for (const job of item.exportJobs.filter(exportActive)) await queryApi.cancelExport(job.id);
      }
      if (checked) await queryApi.closeConsole(checked.id, checked.revision);
      else if (query.console && query.console.state !== "closed" && session.value?.state !== "closed")
        await releaseConsole(queryApi, query.console);
    } catch (cause) {
      // Never retry an ambiguous DELETE. The next explicit attempt must probe.
      if (checked && checked.owns() && query.console) query.console.idle_release_checked = false;
      query.error = failureText(cause);
      query.busy = false;
      return;
    }
    if (!isCurrent(query)) return;
    if (checked && !checked.owns()) {
      query.busy = false;
      return;
    }
    if (!unchanged()) {
      // The server released the console, but the user edited the buffer after confirming.
      for (const item of [query, ...query.pinnedResults]) closeWorkspaceQuery(item);
      query.error = t("Chen.GoV1SessionClosedDraft");
      return;
    }
    for (const item of [query, ...query.pinnedResults]) {
      item.closed = true;
      item.loadGeneration++;
    }
  }
  const index = tabs.value.indexOf(tab);
  if (index < 0) return;
  tabs.value.splice(index, 1);
  if (activeId.value !== tab.id) return;
  // Activate through selectTab so a neighbouring data or program tab loads exactly as if clicked.
  const next = tabs.value[Math.max(0, index - 1)];
  if (next) selectTab(next);
  else activeId.value = "";
}
// Allocate a fresh local owner as well as a fresh pinned console. Old async handlers retain only the retired owner.
function retireQueryOwner(query: QueryWorkspaceTab, sessionId: string): QueryWorkspaceTab {
  archiveConnection(query, sessionId);
  const history = [...(query.history || [])];
  for (const pin of query.pinnedResults) {
    archiveConnection(pin, sessionId);
    for (const entry of pin.history || []) if (entry.columns.length) history.push(entry);
    pin.closed = true;
    pin.loadGeneration++;
  }
  query.closed = true;
  query.loadGeneration++;
  const restored = reactive({
    ...newQueryTab(query.title, query.context, query.sql),
    id: query.id, kind: query.kind, baselineSql: query.baselineSql,
    browseObject: query.browseObject, readOnly: query.readOnly, loadingSettings: { ...query.loadingSettings },
    browseDraft: structuredClone(toRaw(query.browseDraft)), history, runs: query.runs, sqlHistory: query.sqlHistory
  });
  return restored;
}
function replaceQueryOwner(query: QueryWorkspaceTab, sessionId: string) {
  const index = tabs.value.findIndex(tab => workspaceQuery(tab) === query);
  if (index < 0) return;
  const tab = tabs.value[index]!;
  const restored = retireQueryOwner(query, sessionId);
  if (tab.kind === "program") {
    submittedPrograms.delete(tab);
    stagedPrograms.delete(tab);
    sourceReads.delete(tab);
    createdInTransaction.delete(tab);
    panelState(tab).allowed = undefined;
    panelState(tab).effectiveVersion = undefined;
    tab.data = restored;
    if (tab.dropState === "staged") tab.dropState = undefined;
    tab.revision++;
  } else if (tab.kind === "object") tab.data = restored;
  else tabs.value[index] = restored;
  return restored;
}
function releaseConsole(client: typeof api, console: GoConsole) {
  const lost = console.state === "lost" && confirmedLost.has(console);
  // A logical table still owns a revision even though it has no manual transaction controls.
  const checked = console.purpose === "browse" || console.transaction?.supported === true;
  const revision = checked ? console.transaction?.revision : undefined;
  // Never turn an incomplete checked release into an unconditional DELETE.
  if (!lost && (console.idle_release_checked === true || checked) &&
      (revision === undefined || !Number.isSafeInteger(revision) || revision <= 0))
    throw new Error(t("Chen.CloseLifecycle.PendingVerification", { connection: console.id }));
  return client.closeConsole(console.id, lost ? undefined : revision);
}
async function reconnect(query: QueryWorkspaceTab): Promise<void> {
  const parent = queries.value.find(item => item.pinnedResults.includes(query));
  if (parent) return reconnect(parent);
  if (!sessionReady.value || !session.value || query.busy || query.closeActivity ||
      !(await confirmClose([query, ...query.pinnedResults], { preserveSqlDrafts: true, target: "reconnect" })) ||
      !isCurrent(query)) return;
  const scope = connection;
  const sessionId = session.value.id;
  const console = query.console;
  query.busy = true;
  try {
    // A ready original must pass the idle/revision check. On failure keep its owner accessible.
    // A physically lost console has no reusable transport. Its unresolved outcome stays in history.
    if (console && (console.state === "ready" || (console.state === "lost" && confirmedLost.has(console))))
      await releaseConsole(api, console);
    if (!isCurrent(query) || connection !== scope || session.value?.id !== sessionId) return;
    const restored = replaceQueryOwner(query, sessionId);
    if (!restored) return;
    await connectQuery(restored);
    if (restored.browseObject && isCurrent(restored) && restored.console?.state === "ready" &&
        tabs.value.some(tab => tab.kind === "object" && tab.data === restored && tab.section === "data"))
      await browseTable(restored);
  } catch (cause) {
    if (isCurrent(query)) query.error = failureText(cause);
  } finally {
    if (isCurrent(query)) query.busy = false;
  }
}
async function replaceConnection(nextEndpoint: string, nextCredential: string, force = false) {
  if (props.tab?.protocol === "mongodb" && !ownerActive()) return;
  const identity = JSON.stringify([nextEndpoint, nextCredential]);
  const request = ++replacement;
  if (!nextCredential || (!force && connection?.identity === identity)) return;
  // The managed identity belongs to Core. A different gateway can serve the same
  // authorized asset. Standalone selectors, in contrast, are local to one endpoint.
  const tab = props.tab;
  const assetKey = single ? identity : tab?.assetId && tab.account
    ? JSON.stringify([userInfo?.currentSite, userInfo?.currentAccountId, tab.orgId || "", tab.assetId, tab.account, tab.protocol])
    : "";
  const sameAsset = !!assetKey && connection?.assetKey === assetKey;
  if (connection) {
    const confirmation = (replacementConfirmation ||= confirmClose(queries.value, {
      preserveSqlDrafts: sameAsset, includeSchema: true, target: "reconnect"
    }));
    const confirmed = await confirmation;
    if (replacementConfirmation === confirmation) replacementConfirmation = null;
    if (!confirmed || disposed || request !== replacement) return;
  }
  const previous = connection?.session;
  const previousIdentity = sameAsset ? previous ?? connection?.previous : undefined;
  retireConnection(connection);
  closeSqlAi();
  if (previous) {
    for (const q of [...queries.value]) if (!q.closed && !q.pinnedSource) replaceQueryOwner(q, previous.id);
  }
  programIntent.value = null;
  restoredProgram.value = undefined;
  programSourceBaseline.value = undefined;
  catalogCapabilities.value.clear();
  recentObjects.value = [];
  session.value = null;
  schemaEdit.value = null;
  renameTarget.value = null;
  eventConnected.value = false;
  sequence = 0;
  api = createChenGoApi(nextEndpoint, fetch, { mode: single ? "single" : "managed" });
  eventController = new AbortController();
  connection = { identity, assetKey, credential: nextCredential, api, controller: eventController, session: null,
    previous: previousIdentity };
  await startSession();
}
function startSession(): Promise<void> {
  const scope = connection;
  if (!scope || disposed || scope.session) return Promise.resolve();
  if (scope.connecting) return scope.connecting;
  busy.value = true;
  error.value = "";
  authenticationUnknown.value = false;
  sessionCapacityReached.value = false;
  // A retry after an unknown response must reuse this API's authentication request_id.
  scope.connecting = (async () => {
    try {
      const authenticated = single
        ? await scope.api.authenticateSelector(scope.credential)
        : await scope.api.authenticate(scope.credential);
      scope.session = authenticated;
      if (!isConnectionCurrent(scope)) {
        retireConnection(scope);
        return;
      }
      const previous = scope.previous;
      if (!previous || previous.asset !== authenticated.asset || previous.account !== authenticated.account ||
          previous.dialect !== authenticated.dialect) {
        // A different authorized asset or account gets its own empty workspace.
        tabs.value = [];
        activeId.value = "";
        logs.value = [];
        unreadLogErrors.value = 0;
        loggedExecutions.clear();
        defaultContext.value = { database: "", schema: "" };
      }
      session.value = authenticated;
      if (authenticated.data_model !== "document") {
        for (const tab of tabs.value) if (tab.kind === "object" || tab.kind === "program") tab.sessionId = authenticated.id;
        // Only SQL pages reconnect eagerly. Object data connects on its next explicit visit.
        const sqlQueries = tabs.value.filter(isQueryWorkspaceTab);
        if (sqlQueries.length) await Promise.all(sqlQueries.map((query) => connectQuery(query)));
        else if (!tabs.value.length) await newQuery();
        const active = activeTab.value;
        if (active?.kind === "program" && active.ownsConsole) await ensureProgramConsole(active);
      }
      if (!isConnectionCurrent(scope)) return;
      if (props.tab) workspace?.markSessionConnected(props.tab.id);
      void watchEvents(scope);
    } catch (cause) {
      if (isConnectionCurrent(scope)) {
        sessionCapacityReached.value = !session.value && cause instanceof ChenGoError && cause.status === 429 && cause.code === "session_limit";
        authenticationUnknown.value = !session.value && (!(cause instanceof ChenGoError) || cause.status >= 500);
        error.value = failureText(cause);
        markDisconnected(error.value);
      }
    } finally {
      scope.connecting = undefined;
      if (isConnectionCurrent(scope)) busy.value = false;
    }
  })();
  return scope.connecting;
}
async function closeSession() {
  const scope = connection;
  if (!scope?.session || busy.value || !(await confirmSessionLeave({ disconnect: true })) || !isConnectionCurrent(scope)) return;
  busy.value = true;
  try {
    await scope.api.closeSession(scope.session.id);
    if (!isConnectionCurrent(scope)) return;
    if (session.value) session.value.state = "closed";
    scope.controller.abort();
    for (const query of queries.value) closeWorkspaceQuery(query);
    markDisconnected(t("Chen.GoV1SessionClosed"));
  } catch (cause) {
    if (isConnectionCurrent(scope)) error.value = failureText(cause);
  } finally {
    if (isConnectionCurrent(scope)) busy.value = false;
  }
}
function closeStandaloneDocumentSession(event: PageTransitionEvent) {
  const scope = connection;
  if (event.persisted || scope?.session?.data_model !== "document" || session.value?.state === "closed") return;
  void scope.api.closeSession(scope.session.id, true).catch(() => {});
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (
    programEditor.value?.dirty ||
    schemaEditor.value?.dirty ||
    tabs.value.some((tab) => tab.kind === "program" && programDirty(tab)) ||
    Object.values(closeWarnings(queries.value)).some(Boolean)
  ) {
    event.preventDefault();
    event.returnValue = "";
  }
}
function preventCopy(event: ClipboardEvent) {
  if (session.value && !session.value.permissions.can_copy) event.preventDefault();
}
const unregisterCloseGuard = props.tab
  ? registerWorkspaceSessionCloseGuard(
      props.tab.id,
      () => confirmSessionLeave({ portal: true }),
      () => reviewClose(queries.value, { includeSchema: true })
    )
  : undefined;
onMounted(() => {
  window.addEventListener("beforeunload", beforeUnload);
  if (single) window.addEventListener("pagehide", closeStandaloneDocumentSession);
});
watch(
  [endpoint, credential],
  ([nextEndpoint, nextCredential]) => {
    void replaceConnection(nextEndpoint, nextCredential);
  },
  { immediate: true }
);
onBeforeUnmount(() => {
  disposed = true;
  endSaveFollowup(false);
  answerProgram("cancel");
  closeSqlAi();
  finishClose(false);
  unregisterCloseGuard?.();
  window.removeEventListener("beforeunload", beforeUnload);
  if (single) window.removeEventListener("pagehide", closeStandaloneDocumentSession);
  eventController.abort();
  resultsController.abort();
  for (const query of queries.value) {
    query.closed = true;
    query.loadGeneration++;
  }
  retireConnection(connection);
});
defineExpose({ focus: () => queryPanes.get(activeId.value)?.focus() });
</script>

<template>
  <section
    :data-chen-session-state="session?.state || 'connecting'"
    :data-pane-close-confirmation="closeDialog && !portalCloseDialog ? '' : undefined"
    class="relative flex h-full min-h-0 flex-col bg-[var(--workspace-surface-main)] text-[var(--app-fg)]"
    @copy.capture="preventCopy"
    @cut.capture="preventCopy"
  >
    <div
      v-if="error && session"
      role="alert"
      class="shrink-0 border-b border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
    >
      {{ error }}
    </div>
    <div
      v-if="session && session.state !== 'ready'"
      role="status"
      class="shrink-0 border-b border-default px-3 py-2 text-xs text-warning"
    >
      {{ sessionNotice(session) }}
    </div>
    <div
      v-if="!session"
      v-show="!tab?.connectionProgress"
      class="grid min-h-0 flex-1 place-items-center overflow-auto p-6"
    >
      <span v-if="busy" role="status" class="inline-flex items-center gap-2 text-sm text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        {{ t("Chen.GoV1Connecting") }}
      </span>
      <div
        v-else
        class="w-full min-w-0 max-w-lg space-y-3 rounded-xl border border-default bg-default p-5 shadow-[var(--theme-shadow-soft)]"
      >
        <h2 class="flex items-center gap-2.5 text-base font-semibold text-highlighted">
          <UIcon name="i-lucide-circle-alert" class="size-5 shrink-0 text-error" />
          {{ t("Chen.GoV1ConnectionFailed") }}
        </h2>
        <p
          v-if="error"
          role="alert"
          class="max-h-40 overflow-y-auto rounded-lg bg-elevated px-3.5 py-3 font-ui-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere"
        >
          {{ error }}
        </p>
        <div v-if="canRetryAuthentication" class="flex flex-wrap items-center justify-end gap-3">
          <span v-if="authenticationUnknown" class="min-w-40 flex-1 text-xs text-muted">
            {{ t("Chen.GoV1RecoverAuthenticationHint") }}
          </span>
          <UButton
            :label="t(authenticationUnknown ? 'Chen.GoV1RecoverAuthentication' : 'Chen.GoV1Retry')"
            color="primary"
            icon="i-lucide-rotate-cw"
            @click="startSession"
          />
        </div>
      </div>
    </div>
    <MongoSessionWorkspace
      v-else-if="session.data_model === 'document'"
      :key="session.id"
      ref="mongoWorkspace"
      :api="api"
      :session="session"
      :selector="selector"
      :asset-id="tab?.assetId"
      :workspace-tab="tab"
      :owner-active="ownerActive"
    />
    <div v-else :key="session.id" ref="workspaceBody" class="relative flex min-h-0 flex-1">
      <button
        v-if="drawer && !desktopTree"
        class="absolute inset-0 z-10 bg-[var(--workspace-surface-main)] opacity-60"
        :aria-label="t('Chen.GoV1CloseObjects')"
        @click="drawer = false"
      />
      <aside
        :id="sidebarId"
        class="shrink-0 flex-col bg-[var(--workspace-surface-sidebar)]"
        :class="
          desktopTree
            ? 'relative flex'
            : drawer
              ? 'absolute inset-y-0 left-0 z-20 flex max-w-[90%] border-r border-default shadow-xl'
              : 'hidden'
        "
        :style="{ width: `${desktopTree ? sidebarWidth : 360}px` }"
        @keydown.esc="!desktopTree && (drawer = false)"
      >
        <GoCatalogTree
          :api="api"
          :session-id="session.id"
          :dialect="session.dialect"
          :database="defaultContext.database"
          :schema="defaultContext.schema"
          :asset="session.asset || selector || ''"
          :ready="sessionReady"
          :can-paste="session.permissions.can_paste"
          :can-copy="session.permissions.can_copy"
          :can-insert="!!insertTarget"
          :recent-objects="recentObjects"
          :revision="programRevision"
          :active-object="activeTab?.kind === 'object' || activeTab?.kind === 'program' ? activeTab.object : undefined"
          :active-scope="activeTab ? tabContext(activeTab, defaultContext) : undefined"
          @capabilities="(database, caps) => catalogCapabilities.set(database, caps)"
          @program="openCatalogProgram"
          @object-action="programAction($event)"
          @default-context="defaultContext = $event"
          @remove-recent="
            (object) =>
              (recentObjects = recentObjects.filter(
                (item) => objectWorkspaceKey(session!.id, item) !== objectWorkspaceKey(session!.id, object)
              ))
          "
          @clear-recent="recentObjects = []"
          @insert="insertName"
          @object="openRelation"
          @overview="openOverview"
          @create-table="(context) => openSchemaEditor('create', undefined, context)"
          @query="(context, object) => newQuery(context, object)"
        />
      </aside>
      <div
        v-if="desktopTree"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        :aria-label="t('Chen.ResizeDatabaseSidebar')"
        :aria-controls="sidebarId"
        :aria-valuenow="Math.round(sidebarWidth)"
        :aria-valuemin="220"
        :aria-valuemax="Math.round(sidebarMax)"
        :aria-valuetext="`${Math.round(sidebarWidth)} px`"
        :title="`${t('Chen.ResizeDatabaseSidebar')} · ${t('Chen.GoV1ResizeHint')}`"
        class="relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-[var(--workspace-surface-border)] outline-none focus-visible:bg-primary"
        v-on="sidebarResize.listeners"
      >
        <span class="absolute inset-y-0 -left-1.5 -right-1.5" />
      </div>
      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <div ref="tabStrip" class="shrink-0" @keydown="tabKeydown">
          <WorkspaceSubTabStrip
            :tabs="tabDefinitions"
            :active-id="activeId"
            :close-label="t('Common.Close')"
            context-menu
            @select="selectTabById"
            @close="closeTabById"
            @contextmenu="openTabMenu"
            @pin="
              (id) => {
                const tab = tabs.find((item) => item.id === id);
                if (tab) renameTab(tab);
              }
            "
          >
            <template #after-tabs="{ buttonClass }">
              <UDropdownMenu
                :items="createTabItems"
                :content="{ align: 'end', side: 'bottom', sideOffset: 6 }"
                :ui="{ content: 'w-40 p-1' }"
              >
                <UButton
                  icon="i-lucide-plus"
                  :aria-label="t('Chen.CreateTab')"
                  :title="t('Chen.CreateTab')"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :class="buttonClass"
                  :disabled="!sessionReady"
                />
              </UDropdownMenu>
            </template>
            <template #trailing="{ buttonClass }">
              <UButton
                v-if="!desktopTree"
                :icon="drawer ? 'i-lucide-panel-left-close' : 'i-lucide-panel-left-open'"
                :aria-label="t('Chen.ObjectNavigator')"
                :title="t('Chen.ObjectNavigator')"
                :aria-expanded="drawer"
                :aria-controls="sidebarId"
                size="xs"
                color="neutral"
                variant="ghost"
                class="aria-expanded:bg-(--app-selected-soft) aria-expanded:text-(--app-fg)"
                :class="buttonClass"
                @click="drawer = !drawer"
              />
              <UButton
                v-if="!tab"
                :icon="session.state === 'closed' ? 'i-lucide-plug' : 'i-lucide-unplug'"
                :aria-label="t(session.state === 'closed' ? 'Chen.GoV1NewConnection' : 'Chen.CloseLifecycle.Disconnect')"
                :title="t(session.state === 'closed' ? 'Chen.GoV1NewConnection' : 'Chen.CloseLifecycle.Disconnect')"
                size="xs"
                color="neutral"
                variant="ghost"
                :class="buttonClass"
                :disabled="busy"
                @click="session.state === 'closed' ? replaceConnection(endpoint, credential, true) : closeSession()"
              />
              <div class="relative shrink-0">
                <UButton
                  size="xs"
                  icon="i-lucide-scroll-text"
                  color="neutral"
                  variant="ghost"
                  class="aria-pressed:bg-(--app-selected-soft) aria-pressed:text-(--app-fg)"
                  :class="buttonClass"
                  :aria-pressed="logsOpen"
                  :aria-label="t('Chen.ToggleLogConsole')"
                  :title="
                    unreadLogErrors ? t('Chen.LogConsoleNewErrors', { count: unreadLogErrors }) : t('Chen.LogConsole')
                  "
                  @click="logsOpen = !logsOpen"
                />
                <span
                  v-if="unreadLogErrors"
                  class="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-error ring-1 ring-[var(--workspace-surface-main)]"
                />
              </div>
            </template>
          </WorkspaceSubTabStrip>
          <UDropdownMenu
            v-model:open="tabMenuOpen"
            :items="contextTab ? tabMenu(contextTab) : []"
            :content="{ align: 'start' }"
          >
            <div
              class="pointer-events-none fixed h-px w-px"
              :style="{ left: `${tabMenuPosition.x}px`, top: `${tabMenuPosition.y}px` }"
            />
          </UDropdownMenu>
        </div>
        <div v-if="!tabs.length" class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-sm text-muted">
          <p>{{ t("Chen.GoV1EmptyWorkspace") }}</p>
          <UButton :label="t('Chen.NewQuery')" size="sm" :disabled="!sessionReady" @click="newQuery()" />
        </div>
        <div v-for="item in tabs" v-show="activeId === item.id" :key="item.id" class="flex min-h-0 flex-1 flex-col">
          <GoConnectionHistory
            v-if="workspaceQuery(item)"
            :query="workspaceQuery(item)!"
            :policy="rollbackPolicies.get(workspaceQuery(item)!)"
            @decide="(policy, accepted) => respondToRollback(workspaceQuery(item)!, policy, accepted)"
            @verify="verifyCloseReceipt(workspaceQuery(item)!)"
            @reconnect="reconnect(workspaceQuery(item)!)"
          />
          <div
            v-if="activeId === item.id && capacityConnections(item).length"
            class="shrink-0 border-b border-default px-3 py-1"
          >
            <UDropdownMenu :items="capacityConnections(item)">
              <UButton icon="i-lucide-panels-top-left" size="xs" color="neutral" variant="ghost" :label="t('Chen.QueryCloseIdleRetry')" />
            </UDropdownMenu>
          </div>
          <GoOverviewPane
            v-if="item.kind === 'overview'"
            :api="api"
            :session-id="session.id"
            :scope="item.context"
            :section="item.section"
            :dialect="session.dialect"
            :ready="sessionReady && eventConnected && !authenticationUnknown"
            :visible="activeId === item.id"
            :can-copy="session.permissions.can_copy"
            @section="item.section = $event"
            @object="openRelation"
            @diagram-object="openRelation($event, 'diagram')"
          />
          <section v-else-if="item.kind === 'program' && item.dropState === 'removed'" class="overflow-auto p-3 text-sm">
            <p role="status">{{ t("Chen.CloseLifecycle.Removed") }}</p>
            <p v-if="item.data.execution?.audit_status === 'failed'" role="alert" class="text-error">
              {{ t("Chen.ProgramOutcome.committed") }} · {{ t("Chen.GoV1Audit_failed") }}
            </p>
            <p v-if="item.data.error" role="alert" class="text-error">{{ item.data.error }}</p>
            <pre v-if="item.source.draft" class="my-2 whitespace-pre-wrap">{{ item.source.draft }}</pre>
            <pre v-if="item.data.sql" class="my-2 whitespace-pre-wrap">{{ item.data.sql }}</pre>
            <code v-if="item.data.executionSql">{{ item.data.executionSql }}</code>
          </section>
          <template v-else-if="item.kind === 'program'">
            <p v-if="item.section !== 'execution' && item.data.error" class="px-3 py-2 text-xs text-error" role="alert">
              {{ item.data.error }}
              <UButton
                v-if="!item.data.console"
                size="xs"
                variant="ghost"
                :label="t('Chen.GoV1Retry')"
                :disabled="item.data.busy || !sessionReady"
                @click="ensureProgramConsole(item)"
              />
            </p>
            <p v-if="item.readError" class="px-3 py-2 text-xs text-warning" role="alert">
              {{ item.readError }}
              <UButton
                v-if="sourceReads.has(item)"
                size="xs"
                variant="ghost"
                :label="t('Chen.GoV1Refresh')"
                :disabled="!sessionReady || !item.data.console || item.data.console.state !== 'ready'"
                @click="readAppliedProgram(item)"
              />
            </p>
            <GoProgramPane
              v-show="item.section !== 'execution'"
              :ref="(pane) => setDefinitionPane(item.id, pane)"
              :visible="activeId === item.id && item.section !== 'execution'"
              :section="item.section === 'execution' ? panelState(item).consoleReturnSection || 'definition' : item.section"
              :query="item.ownsConsole ? item.data : undefined"
              :panel="panelState(item).panel"
              :invoke-draft="panelState(item).inputs"
              :invoke-allowed="canInvokeDefinition(item)"
              :logs="logs.filter((entry) => entry.sourceId === item.id)"
              :can-cancel="session.can_cancel"
              :action-busy="programEditorLocked(item.data) || sourceReads.has(item)"
              :object="item.object"
              :create-state="item.createState"
              :source="item.source"
              :read-definition="(id, signal) => readProgramDefinition(item, id, signal)"
              :console-id="
                item.data.console?.state === 'ready' && item.data.console.database === item.object.ref.database
                  ? item.data.console.id
                  : undefined
              "
              :can-paste="session.permissions.can_paste"
              :dialect="session.dialect"
              :api="api"
              :session-id="item.sessionId"
              :ready="sessionReady && eventConnected && !authenticationUnknown"
              :revision="item.revision"
              :catalog-revision="programRevision"
              :can-copy="session.permissions.can_copy"
              :trigger-catalog="supportsTriggers(item.object.ref.database)"
              @panel="panelState(item).panel = $event"
              @invoke-draft="panelState(item).inputs = $event"
              @detail="rememberProgramDetail(item, $event)"
              @preflight-error="rejectedInvocation(item, $event)"
              @invoke="
                (plan, request, signature, confirmed) => runProgramInvocation(item, plan, request, signature, confirmed)
              "
              @transaction="transactionAction(item.data, $event)"
              @cancel="cancel(item.data)"
              @clear-logs="logs = logs.filter((entry) => entry.sourceId !== item.id)"
              @relation="openRelation($event, 'basic')"
              @program="openCatalogProgram"
              @definition="acceptProgramDefinition(item, $event)"
              @restore="acceptProgramDefinition(item, $event, true)"
              @draft="updateProgramDraft(item, $event)"
              @object-action="programAction($event, item)"
            >
              <template #sections>
                <nav v-if="item.ownsConsole && item.section !== 'execution'" class="flex shrink-0 items-center gap-1">
                  <UButton
                    size="xs"
                    color="neutral"
                    :variant="item.section === 'definition' ? 'soft' : 'ghost'"
                    :aria-pressed="item.section === 'definition'"
                    :label="t('Chen.Definition')"
                    @click="item.section = 'definition'"
                  />
                  <UButton
                    size="xs"
                    color="neutral"
                    :variant="item.section === 'properties' ? 'soft' : 'ghost'"
                    :aria-pressed="item.section === 'properties'"
                    :disabled="!!item.createState"
                    :label="t('Chen.GoOverviewProperties')"
                    @click="item.section = 'properties'"
                  />
                  <span v-if="stagedPrograms.has(item)" class="px-2 text-xs text-muted" role="status">
                    {{ t("Chen.ProgramOutcome.staged") }}
                  </span>
                </nav>
              </template>
              <template #query-entry>
                <UButton
                  v-if="item.ownsConsole"
                  :id="`${item.id}-bound-entry`"
                  icon="i-lucide-terminal"
                  size="xs"
                  color="neutral"
                  variant="soft"
                  :aria-controls="`${item.id}-sql-console`"
                  :label="t('Chen.BoundQueryOpen')"
                  @click="toggleProgramConsole(item)"
                />
              </template>
              <template #results><ReuseQueryPane :query="item.data" :item="item" :results-only="true" /></template>
            </GoProgramPane>
          </template>
          <GoObjectPane
            v-else-if="item.kind === 'object'"
            :object="item.object"
            :section="item.section"
            :trigger-catalog="supportsTriggers(item.object.database)"
            :revision="programRevision"
            :create-trigger="
              catalogCapabilities.get(item.object.database)?.collections.trigger?.actions.includes('create') &&
              (session.dialect !== 'mysql' || !supportsTriggerEditor(item.object.database) || item.object.can_create_trigger === true)
            "
            :diagram-ready="eventConnected && !authenticationUnknown"
            :active="activeId === item.id"
            :dialect="session.dialect"
            :api="api"
            :session-id="session.id"
            :ready="sessionReady"
            :can-copy="session.permissions.can_copy"
            :can-paste="session.permissions.can_paste"
            @program="openCatalogProgram"
            @object-action="programAction($event, undefined, item.object)"
            @object="openRelation($event, 'diagram')"
            @section="objectSection(item, $event)"
            @query="newQuery({ database: item.object.database, schema: item.object.schema }, item.object)"
            @schema-edit="openSchemaEditor($event, item.object)"
          />
          <template v-for="query in [workspaceQuery(item)]" :key="query?.id">
            <ReuseQueryPane
              v-if="query && (item.kind !== 'program' || panelState(item).boundQueryOpened)"
              :query="query"
              :item="item"
            />
          </template>
        </div>
        <LogConsolePanel
          v-if="logsOpen"
          :entries="logs"
          @clear="
            logs = [];
            unreadLogErrors = 0;
          "
          @close="logsOpen = false"
        />
      </div>
    </div>
    <DefineQueryPane v-slot="{ query, item, resultsOnly }">
      <GoQueryPane
        v-if="session && session.data_model !== 'document'"
        v-show="queryVisible(query) && (item.kind !== 'program' || !!resultsOnly === (item.section !== 'execution'))"
        :id="item.kind === 'program' && !resultsOnly ? `${item.id}-sql-console` : undefined"
        :ref="(value) => !resultsOnly && setQueryPane(item.id, value)"
        :results-only="resultsOnly"
        :can-locate-definition="item.kind === 'program' && canLocateDefinition(query)"
        :role="item.kind === 'program' && !resultsOnly ? 'region' : undefined"
        :aria-label="item.kind === 'program' && !resultsOnly ? t('Chen.BoundQueryOpen') : undefined"
        :query-source="!resultsOnly && (item.kind === 'program' || item.kind === 'query') ? {
          label: t(item.kind === 'program' ? 'Chen.BoundQuerySource' : 'Chen.IndependentQuery'),
          target: queryTarget(query, item.kind === 'program' ? item : undefined),
          bound: item.kind === 'program'
        } : undefined"
        :tabindex="item.kind === 'program' && !resultsOnly ? -1 : undefined"
        :mysql-procedure-editor="item.kind === 'program' && mysqlProcedureTab(item)"
        :mysql-function-ref="
          item.kind === 'program' && item.object.ref.kind === 'function' && mysqlRoutineTab(item)
            ? item.object.ref
            : undefined
        "
        :data-only="item.kind === 'object'"
        :query="query"
        :session="session"
        :api="api"
        :single="single"
        :visible="workspaceWidth > 0 && queryVisible(query) && (item.kind !== 'program' || !!resultsOnly === (item.section !== 'execution'))"
        :review-core-site="reviewCoreSite"
        :org-id="tab?.orgId"
        :owner-active="ownerActive"
        :ai-available="aiAvailable"
        :sql-keyword-case="workspacePreferences.sqlKeywordCase"
        @ai="requestSqlAi"
        @apply-edits="(plan, target) => applyEdits(target || query, plan)"
        @refresh-data="(target) => refreshData(target || query)"
        @browse="(request, target) => browseTable(target || query, request)"
        @query-page="(request, target) => pageQuery(target || query, request)"
        @cached-result="(target) => restoreCachedResult(target || query)"
        @loading-settings="(settings, target) => changeLoading(target || query, settings)"
        @load-more="(automatic, target) => loadMore(target || query, automatic)"
        @return-to-owner="item.kind === 'program' && toggleProgramConsole(item)"
        @sql="updateQuerySql(query, $event)"
        @restore="(sql: string) => restoreQuery(query.context, sql)"
        @upload-sql="restoreQuery(query.context, $event, true)"
        @run="(sql, version) => submit(query, sql, version)"
        @explain="(sql, version) => explainQuery(query, sql, version)"
        @cancel="(target) => cancel(target || query)"
        @review="(id, confirmationId, target) => requestReview(target || query, id, confirmationId)"
        @confirm-warning="(id, confirmationId, target) => confirmWarning(target || query, id, confirmationId)"
        @policy-cancel="(id, confirmationId, target) => confirmPolicy(target || query, id, confirmationId, false)"
        @transaction="(request, target) => transactionAction(target || query, request)"
        @confirm-implicit="(id, target) => confirmImplicitCommit(target || query, id)"
        @export="(mode, format, snapshot, target) => startExport(target || query, mode, format, snapshot)"
        @export-action="(id, action, target) => handleExportAction(target || query, id, action)"
        @recover="(target) => recoverSubmission(target || query)"
        @reconnect="(target) => reconnect(target || query)"
        @rows="(id, offset, target) => loadRows(target || query, id, offset)"
        @retry-rows="(target) => retryRows(target || query)"
        @cursor="programIntent = $event"
        @restore-program="restoreProgram(query)"
        @close-plan="(number, target) => closeQueryPlan(target || query, number)"
        @pane="(pane, target) => ((target || query).resultPane = pane)"
        @close-pinned="(target) => closePinned(query, target)"
        @pin="(sql, title, view) => pinResult(query, sql, title, view)"
        @select-pinned="(id) => (query.pinnedResultId = id)"
      />
    </DefineQueryPane>
    <GoTriggerTablePicker
      v-if="triggerTablePicker && triggerTablePicker.sessionId === session?.id"
      :api="api"
      :session-id="triggerTablePicker.sessionId"
      :database="triggerTablePicker.database"
      :schema="triggerTablePicker.schema"
      :ready="sessionReady"
      @select="openTriggerDraft"
      @close="triggerTablePicker = undefined"
    />
    <GoObjectActionDialog
      v-if="programIntent && session && session.data_model !== 'document'"
      :key="JSON.stringify([session.id, programIntent])"
      ref="programEditor"
      :intent="programIntent"
      :restored="restoredProgram"
      :session="session"
      :api="api"
      :queries="dialogQueries"
      :query-locked="objectPlanLocked"
      :source-baseline="programSourceBaseline"
      :comment-only="
        programIntent.action === 'edit' &&
        !!programIntent.consoleId &&
        tabs.some(
          (tab) => tab.kind === 'program' && mysqlRoutineTab(tab) && tab.data.console?.id === programIntent!.consoleId
        )
      "
      :source-create="
        programIntent.action === 'create' && !!programIntent.consoleId && !programIntent.ref.name && !!restoredProgram
      "
      :create-console="(context) => newQuery(context)"
      :apply-plan="applyObjectPlan"
      @reopen="reopenProgram"
      @locate-draft="returnToSourceDraft"
      @close="dismissProgramPreview"
    />
    <GoSchemaEditor
      v-if="schemaEdit && session && session.data_model !== 'document'"
      :key="schemaEdit.id"
      ref="schemaEditor"
      :session="session"
      :api="api"
      :context="schemaEdit.context"
      :object="schemaEdit.object"
      :mode="schemaEdit.mode"
      :transfer-sql="schemaEdit.transferSql"
      @close="schemaEdit.close"
    />
    <UModal
      :open="!!renameTarget"
      :title="t('Chen.GoV1RenameTab')"
      @update:open="
        (value) => {
          if (!value) renameTarget = null;
        }
      "
    >
      <template #body>
        <form @submit.prevent="finishRename">
          <UInput v-model="renameTitle" autofocus maxlength="80" class="w-full" :aria-label="t('Chen.GoV1TabName')" />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton :label="t('Common.Cancel')" color="neutral" variant="soft" @click="renameTarget = null" />
          <UButton :label="t('Chen.GoV1RenameTab')" :disabled="!renameTitle.trim()" @click="finishRename" />
        </div>
      </template>
    </UModal>
    <ChenWorkspaceModal
      :open="!!refreshPrompt"
      :title="t('Chen.GoQueryReexecuteTitle')"
      :description="t('Chen.GoQueryReexecuteHint')"
      @update:open="!$event && (refreshPrompt = undefined)"
    >
      <template #body>
        <div v-if="refreshPrompt" class="space-y-2 text-sm">
          <p>{{ queryTarget(refreshPrompt.query) }}</p>
          <pre
            class="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere font-ui-mono text-xs"
            :class="{ 'select-none': !session?.permissions.can_copy }"
            @copy="preventCopy"
            @cut="preventCopy"
            >{{ refreshPrompt.sql }}</pre>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="refreshPrompt = undefined" />
          <UButton :label="t('Chen.GoQueryReexecuteConfirm')" :disabled="!sessionReady" @click="confirmRefresh" />
        </div>
      </template>
    </ChenWorkspaceModal>
    <ChenWorkspaceModal
      :open="!!programPrompt"
      :portal="!!programPrompt?.portal || portalCloseDialog"
      :title="programPrompt?.tab.title"
      :description="t('Chen.ProgramChooseDefinition')"
      @update:open="!$event && answerProgram('cancel')"
    >
      <template #footer>
        <div v-if="programPrompt" class="flex w-full flex-wrap justify-end gap-2">
          <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="answerProgram('cancel')" />
          <UButton
              v-if="!programPrompt.tab.createState && programPrompt.tab.source.baseline"
              color="neutral"
              variant="soft"
              :label="t('Chen.ProgramInvokeExisting')"
              @click="answerProgram('existing')"
            />
            <UButton
              :label="t('Chen.ProgramSaveAndInvoke')"
              :disabled="
                !sessionReady ||
                !!programPrompt.tab.readError ||
                (programPrompt.tab.createState !== 'draft' && !programPrompt.tab.source.baseline)
              "
              @click="answerProgram('save')"
            />
        </div>
      </template>
    </ChenWorkspaceModal>
    <ChenWorkspaceModal
      :open="!!closeDialog"
      :portal="portalCloseDialog"
      :title="closeDialog ? t(closeDialog.title) : ''"
      :content="{ 'aria-describedby': closeDescriptionId, onCloseAutoFocus: restoreCloseFocus }"
      @update:open="!$event && finishClose(false)"
    >
      <template #body>
        <div :id="closeDescriptionId" class="space-y-2 text-sm text-muted">
          <p v-for="message in closeDialog?.messages" :key="message">{{ message }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full flex-wrap justify-end gap-2">
          <UButton :label="t('Common.Cancel')" color="neutral" variant="soft" @click="finishClose(false)" />
          <UButton
            :label="closeDialog ? t(closeDialog.confirm) : ''"
            :color="closeDestructive ? 'error' : 'primary'"
            :icon="closeDestructive ? 'i-lucide-trash-2' : undefined"
            @click="finishClose(true)"
          />
        </div>
      </template>
    </ChenWorkspaceModal>
  </section>
</template>
