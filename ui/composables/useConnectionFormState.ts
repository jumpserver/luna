import type { ConnectionFormInfo } from "~/composables/useAssetConnection";
import type {
  AssetItem,
  ConnectionInfo,
  ConnectionPreferenceInfo,
  PermedAccount,
  PermedProtocol,
  PersonalAssetCredential
} from "~/types";

import { ApiRequestError, getAssetDetailRequest } from "~/composables/useApiRequest";
import { useConnectionAccess } from "~/composables/useConnectionAccess";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { sortPermedProtocols, sortProtocolNames } from "~/utils";
import {
  findMatchingPersonalCredential,
  getConnectionAccounts,
  getVisibleConnectionProtocols,
  hasConnectionAccess,
  isAutoPushAccount,
  resolvePersonalCredentialSecretType,
  supportsPersonalCredential
} from "~/utils/connection";

export interface ConnectionFormDraft {
  protocol: string;
  account: string;
  accountId?: string;
  manualUsername: string;
  manualPassword: string;
  hostedSecret: string;
  inputSecretType: string;
  personalCredentialId: string;
  personalCredentialVersion?: number;
  personalCredentialSecretType: string;
  savePersonalCredential: boolean;
  dynamicPassword: string;
  rememberSecret: boolean;
  rememberSelection: boolean;
  connectMethod: string;
  connectOptions: Record<string, any>;
}

export function resolveConnectionSetupLoadError(error: unknown, translate: (key: string) => string) {
  if (error instanceof ApiRequestError && error.data?.code === "vault_unavailable") {
    return translate("ConnectError.CredentialServiceUnavailable");
  }
  const detail = error instanceof Error ? error.message : String(error || "");
  return detail || translate("Asset.GetAssetFailed");
}

export function resolveConnectionAttemptError(error: unknown, translate: (key: string) => string) {
  const detail = error instanceof Error ? error.message : String(error || "");
  const code =
    error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code || "") : "";
  const normalized = `${code} ${detail}`.toLowerCase();

  if (/panel_(?:closed|expired)|session[^\n]*closed|会话已关闭|會話已關閉/.test(normalized)) {
    return translate("ConnectError.SessionClosed");
  }
  if (/\b(?:etimedout|timeout)\b|timed out|request aborted|请求超时|請求逾時/.test(normalized)) {
    return translate("ConnectError.RequestTimeout");
  }
  return detail || translate("ConnectError.ConnectFailed");
}

export function useConnectionFormState() {
  const { t } = useI18n();
  const userInfoStore = useUserInfoStore();
  const { loadConnectionAsset } = useConnectionAccess();
  const draft = ref<ConnectionFormDraft>({
    protocol: "",
    account: "",
    accountId: undefined,
    manualUsername: "",
    manualPassword: "",
    hostedSecret: "",
    inputSecretType: "password",
    personalCredentialId: "",
    personalCredentialVersion: undefined,
    personalCredentialSecretType: "password",
    savePersonalCredential: false,
    dynamicPassword: "",
    rememberSecret: false,
    rememberSelection: false,
    connectMethod: "",
    connectOptions: {}
  });
  const personalCredentials = ref<PersonalAssetCredential[]>([]);
  const personalCredentialsLoading = ref(false);
  const personalCredentialsLoaded = ref(false);
  const personalCredentialsLoadFailed = ref(false);
  const activeAsset = ref<AssetItem | null>(null);
  const accountStatus = ref<"ready" | "loading" | "error">("ready");
  let accountLoadSequence = 0;
  const scope = getCurrentScope();
  let personalCredentialLoadSequence = 0;
  let personalCredentialScope = "";

  const preferredConnectMethod = computed(
    () => userInfoStore.getConnectionPreferenceForProtocol(draft.value.protocol)?.connectMethod || ""
  );

  const getManualInputLabel = () => t("Account.ManualInput");
  const getAnonymousLabel = () => t("Account.Anonymous");
  const getPersonalCredentialScope = (asset: AssetItem, protocol: string) =>
    [asset.org_id || userInfoStore.currentUser?.org?.id || "", asset.id, protocol.trim().toLowerCase()].join(":");
  const resetPersonalCredentialSelection = (protocol = draft.value.protocol) => {
    draft.value.personalCredentialId = "";
    draft.value.personalCredentialVersion = undefined;
    draft.value.personalCredentialSecretType = resolvePersonalCredentialSecretType(protocol);
    draft.value.savePersonalCredential = false;
  };
  const getDynamicAccountLabel = (account?: PermedAccount) => {
    if (!account) return "";
    const base = t("Account.DynamicUser");
    return account.username ? `${base}(${account.username})` : base;
  };
  const resolvePreferredProtocol = (
    source: ConnectionPreferenceInfo | ConnectionInfo | undefined,
    protocols: PermedProtocol[],
    explicit = ""
  ) => {
    const available = sortPermedProtocols(protocols).map((item) => item.name);
    const match = (candidate: string) =>
      available.find((protocol) => protocol.toLowerCase() === candidate.trim().toLowerCase());
    return match(explicit) || match(source?.protocol || "") || available[0] || "";
  };

  const resolvePreferredAccount = (
    source: ConnectionPreferenceInfo | ConnectionInfo | undefined,
    accounts: PermedAccount[]
  ) => {
    const mode = source?.accountMode || "hosted";
    const username = (source?.username || "").trim();
    if (mode === "manual" && accounts.some((account) => account.alias === "@INPUT")) return getManualInputLabel();
    if (mode === "dynamic") {
      const dynamic = accounts.find((account) => account.alias === "@USER");
      if (dynamic) return getDynamicAccountLabel(dynamic);
    }
    if (mode === "anonymous" && accounts.some((account) => account.alias === "@ANON")) return "@ANON";
    if (mode === "hosted" && username) {
      const hosted =
        accounts.find((account) => account.id === source?.accountId) ||
        accounts.find(
          (account) => account.name === username || account.username === username || account.alias === username
        );
      if (hosted) return hosted.name;
    }

    const hosted = accounts.find((account) => !account.alias?.startsWith("@"));
    if (hosted) return hosted.name;
    const dynamic = accounts.find((account) => account.alias === "@USER");
    if (dynamic) return getDynamicAccountLabel(dynamic);
    if (accounts.some((account) => account.alias === "@INPUT")) return getManualInputLabel();
    if (accounts.some((account) => account.alias === "@ANON")) return "@ANON";
    return "";
  };

  const loadPersonalCredentials = async (asset: AssetItem, protocol: string) => {
    const sequence = ++personalCredentialLoadSequence;
    const nextScope = getPersonalCredentialScope(asset, protocol);
    if (personalCredentialScope !== nextScope) {
      personalCredentials.value = [];
      personalCredentialsLoaded.value = false;
      personalCredentialsLoadFailed.value = false;
      resetPersonalCredentialSelection(protocol);
    }
    personalCredentialScope = nextScope;
    const supportsCredentials = (asset.permedAccounts || []).some(supportsPersonalCredential);
    if (!supportsCredentials || !protocol) {
      personalCredentials.value = [];
      personalCredentialsLoading.value = false;
      personalCredentialsLoaded.value = true;
      personalCredentialsLoadFailed.value = false;
      resetPersonalCredentialSelection(protocol);
      return;
    }

    personalCredentialsLoading.value = true;
    personalCredentialsLoaded.value = false;
    personalCredentialsLoadFailed.value = false;
    try {
      const credentials = await getPersonalAssetCredentials(asset.id, protocol, asset.org_id);
      if (sequence !== personalCredentialLoadSequence) return;
      personalCredentials.value = credentials;
    } catch {
      if (sequence !== personalCredentialLoadSequence) return;
      personalCredentials.value = [];
      personalCredentialsLoadFailed.value = true;
    } finally {
      if (sequence === personalCredentialLoadSequence) {
        personalCredentialsLoading.value = false;
        personalCredentialsLoaded.value = true;
      }
    }
  };

  const initialSelection = (asset: AssetItem, explicitProtocol?: string) => {
    const source = { ...asset.savedConnection, ...userInfoStore.getConnectionPreferenceForAsset(asset.id) };
    const protocol = resolvePreferredProtocol(
      source,
      getVisibleConnectionProtocols(asset.permedProtocols),
      explicitProtocol
    );
    return { source, protocol };
  };

  const selectAccount = (source: ConnectionPreferenceInfo, accounts: PermedAccount[]) => {
    const account = resolvePreferredAccount(source, accounts);
    const hosted = accounts.filter((item) => !item.alias.startsWith("@") && item.name === account);
    return { account, accountId: (hosted.find((item) => item.id === source.accountId) || hosted[0])?.id };
  };

  const setDraft = (asset: AssetItem, value: ConnectionFormDraft) => {
    // The initial accounts already belong to this protocol. Only watch subsequent switches.
    activeAsset.value = null;
    accountLoadSequence++;
    accountStatus.value = "ready";
    draft.value = value;
    activeAsset.value = asset;
    void loadPersonalCredentials(asset, value.protocol);
  };

  const initDraft = (asset: AssetItem, explicitProtocol = "") => {
    const saved = asset.savedConnection;
    const { source, protocol } = initialSelection(asset, explicitProtocol);
    const selection = selectAccount(source, getConnectionAccounts(asset.permedAccounts, protocol));
    const savedMatches =
      saved?.protocol?.toLowerCase() === protocol.toLowerCase() &&
      (!saved.accountId || saved.accountId === selection.accountId);
    const savedCredentialMatchesProtocol = !!saved?.personalCredentialId && savedMatches;
    const nextPersonalCredentialScope = getPersonalCredentialScope(asset, protocol);
    if (personalCredentialScope !== nextPersonalCredentialScope) {
      personalCredentialLoadSequence += 1;
      personalCredentials.value = [];
      personalCredentialsLoading.value = false;
      personalCredentialsLoaded.value = false;
      personalCredentialsLoadFailed.value = false;
    }
    personalCredentialScope = nextPersonalCredentialScope;

    const methodMatches = source.protocol?.toLowerCase() === protocol.toLowerCase();
    setDraft(asset, {
      protocol,
      ...selection,
      manualUsername: source.manualUsername || "",
      manualPassword: "",
      hostedSecret: "",
      inputSecretType: "password",
      personalCredentialId: savedCredentialMatchesProtocol ? saved?.personalCredentialId || "" : "",
      personalCredentialVersion: savedCredentialMatchesProtocol ? saved?.personalCredentialVersion : undefined,
      personalCredentialSecretType:
        savedCredentialMatchesProtocol && saved?.personalCredentialSecretType
          ? saved.personalCredentialSecretType
          : resolvePersonalCredentialSecretType(protocol),
      savePersonalCredential: false,
      dynamicPassword: savedMatches ? saved.dynamicPassword || "" : "",
      rememberSecret: savedMatches && source.accountMode !== "manual" && !!saved.rememberSecret,
      rememberSelection: !!saved,
      connectMethod: methodMatches ? source.connectMethod || "" : "",
      connectOptions: methodMatches ? { ...source.connectOptions } : {}
    });
  };

  const restoreDraft = (asset: AssetItem, value: ConnectionFormDraft) => {
    const accounts = getConnectionAccounts(asset.permedAccounts, value.protocol);
    const available = accounts.some((item) => {
      if (value.accountId) return item.id === value.accountId;
      if (item.alias === "@INPUT") return value.account === getManualInputLabel() || value.account === "@INPUT";
      if (item.alias === "@USER") return value.account === getDynamicAccountLabel(item) || value.account === "@USER";
      return item.name === value.account || item.alias === value.account;
    });
    if (!available || initialSelection(asset, value.protocol).protocol !== value.protocol)
      return initDraft(asset, value.protocol);
    setDraft(asset, {
      ...value,
      hostedSecret: value.hostedSecret || "",
      inputSecretType: value.inputSecretType || "password",
      connectOptions: { ...value.connectOptions }
    });
  };

  const clearEnteredSecrets = () => {
    draft.value.manualPassword = "";
    draft.value.dynamicPassword = "";
    draft.value.hostedSecret = "";
  };

  const buildConnectionInfo = (asset: AssetItem): ConnectionFormInfo => {
    let accountMode: ConnectionFormInfo["accountMode"] = "hosted";
    let account = draft.value.account || "";
    let accountId: string | undefined;
    if (account === "@INPUT" || account === getManualInputLabel()) accountMode = "manual";
    if (account.includes("@ANON") || account === getAnonymousLabel()) {
      accountMode = "anonymous";
      account = "@ANON";
    }
    if (account === "@USER" || account.startsWith(t("Account.DynamicUser"))) {
      accountMode = "dynamic";
      const dynamic = asset.permedAccounts?.find((item) => item.alias === "@USER");
      account = dynamic?.name || account.replace(/\(.+\)/, "");
    }
    if (accountMode === "hosted") {
      accountId =
        asset.permedAccounts?.find((item) => item.id === draft.value.accountId)?.id ||
        asset.permedAccounts?.find(
          (item) => item.name === account || item.username === account || item.alias === account
        )?.id;
    }
    const selectedAccount = asset.permedAccounts?.find((item) =>
      accountMode === "dynamic" ? item.alias === "@USER" : item.id === accountId
    );
    const autoPushAccount = isAutoPushAccount(selectedAccount, draft.value.protocol);
    const canUsePersonalCredential =
      !autoPushAccount && (accountMode === "manual" || supportsPersonalCredential(selectedAccount));
    const inputSecretType =
      accountMode === "hosted" || accountMode === "dynamic"
        ? ["ssh", "sftp"].includes(draft.value.protocol.toLowerCase())
          ? draft.value.inputSecretType === "ssh_key"
            ? "ssh_key"
            : "password"
          : resolvePersonalCredentialSecretType(draft.value.protocol, selectedAccount?.secret_type || "password")
        : undefined;
    const personalCredentialSecretType = resolvePersonalCredentialSecretType(
      draft.value.protocol,
      accountMode === "manual" ? draft.value.personalCredentialSecretType : inputSecretType
    );
    const matchingPersonalCredential =
      canUsePersonalCredential && draft.value.savePersonalCredential && !draft.value.personalCredentialId
        ? findMatchingPersonalCredential(
            personalCredentials.value,
            accountMode === "manual" ? draft.value.manualUsername : selectedAccount?.username || "",
            personalCredentialSecretType
          )
        : undefined;

    const availableProtocols = sortProtocolNames(
      getVisibleConnectionProtocols(asset.permedProtocols)
        .map((protocol) => protocol.name?.trim())
        .filter((protocol): protocol is string => !!protocol)
    );
    return {
      protocol: draft.value.protocol,
      account,
      accountId,
      accountMode,
      manualUsername: draft.value.manualUsername,
      manualPassword: draft.value.manualPassword,
      hostedSecret: draft.value.hostedSecret,
      inputSecretType,
      personalCredentialId: canUsePersonalCredential
        ? draft.value.personalCredentialId || matchingPersonalCredential?.id
        : undefined,
      personalCredentialVersion: canUsePersonalCredential
        ? draft.value.personalCredentialId
          ? draft.value.personalCredentialVersion
          : matchingPersonalCredential?.version
        : undefined,
      personalCredentialSecretType,
      savePersonalCredential: canUsePersonalCredential && draft.value.savePersonalCredential,
      dynamicPassword: autoPushAccount ? "" : draft.value.dynamicPassword,
      rememberSecret:
        draft.value.rememberSecret &&
        !(canUsePersonalCredential && (draft.value.personalCredentialId || draft.value.savePersonalCredential)) &&
        !(accountMode === "dynamic" && inputSecretType === "ssh_key"),
      rememberSelection: draft.value.rememberSelection,
      connectMethod: draft.value.connectMethod,
      connectOptions: { ...draft.value.connectOptions },
      availableProtocols
    };
  };

  const reloadAccounts = async () => {
    const asset = activeAsset.value;
    const protocol = draft.value.protocol;
    if (!asset || !protocol) return;
    const sequence = ++accountLoadSequence;
    accountStatus.value = "loading";
    asset.permedAccounts = [];
    draft.value.account = "";
    draft.value.accountId = undefined;
    clearEnteredSecrets();
    void loadPersonalCredentials(asset, protocol);
    try {
      const detail = await getAssetDetailRequest(asset.id, asset.org_id || userInfoStore.orgId, protocol);
      if (sequence !== accountLoadSequence || scope?.active === false) return;
      asset.permedProtocols = detail.permed_protocols ?? asset.permedProtocols;
      const { source, protocol: selected } = initialSelection(asset, protocol);
      if (detail.permed_protocols && selected !== protocol) {
        accountStatus.value = "ready";
        draft.value.protocol = selected;
        return;
      }
      asset.permedAccounts = detail.permed_accounts ?? [];
      const available = getConnectionAccounts(asset.permedAccounts, protocol);
      Object.assign(draft.value, selectAccount(source, available));
      accountStatus.value = "ready";
      void loadPersonalCredentials(asset, protocol);
    } catch {
      if (sequence === accountLoadSequence) accountStatus.value = "error";
    }
  };

  watch([() => draft.value.protocol, () => userInfoStore.orgId, () => userInfoStore.currentAccountId], reloadAccounts, {
    flush: "sync"
  });

  const loadAssetDetails = async (asset: AssetItem, protocol?: string) => {
    const account = userInfoStore.currentAccountId;
    const orgId = userInfoStore.orgId;
    const hasDetails = asset.permedAccounts?.length && asset.permedProtocols?.length;
    const updated = { ...asset };
    if (!hasDetails || hasConnectionAccess(asset.permedAccounts, asset.permedProtocols) === false) {
      const loaded = await loadConnectionAsset(
        asset.id,
        asset.org_id || userInfoStore.currentUser?.org?.id || "",
        protocol
      );
      if (!loaded) return null;
      const { detail, grantedProtocol } = loaded;
      updated.org_id = detail.org_id || asset.org_id;
      updated.permedAccounts = detail.permed_accounts ?? [];
      updated.permedProtocols = detail.permed_protocols ?? asset.permedProtocols ?? [];
      if (grantedProtocol) return { asset: updated, protocol: grantedProtocol, approved: true };
    }
    const initial = initialSelection(updated, protocol).protocol;
    const loadProtocol = async (name: string) => {
      const detail = await getAssetDetailRequest(asset.id, updated.org_id || orgId, name);
      if (scope?.active === false || account !== userInfoStore.currentAccountId || orgId !== userInfoStore.orgId)
        return false;
      updated.permedAccounts = detail.permed_accounts ?? [];
      updated.permedProtocols = detail.permed_protocols ?? updated.permedProtocols;
      return true;
    };
    let selected = initial;
    if (initial && updated.permedAccounts?.length) {
      if (!(await loadProtocol(initial))) return null;
      // Recent and batch entries can predate a grant change. Recheck the original preference once.
      selected = initialSelection(updated, protocol).protocol;
      if (selected && selected !== initial) {
        if (!(await loadProtocol(selected))) return null;
        if (!getVisibleConnectionProtocols(updated.permedProtocols).some((p) => p.name === selected))
          throw new Error(t("ConnectError.ProtocolUnavailable"));
      }
    }
    if (!selected) updated.permedAccounts = [];
    return { asset: updated, protocol: selected, approved: false };
  };

  return {
    accountStatus,
    reloadAccounts,
    buildConnectionInfo,
    draft,
    initDraft,
    restoreDraft,
    clearEnteredSecrets,
    loadAssetDetails,
    personalCredentials,
    personalCredentialsLoaded,
    personalCredentialsLoading,
    personalCredentialsLoadFailed,
    preferredConnectMethod
  };
}
