import type { ConnectionSessionPayload } from "~/composables/useAssetAction";
import type {
  AssetItem,
  ConnectionPreferenceInfo,
  RdpGraphics,
  ConnectionInfo as StoredConnectionInfo
} from "~/types/index";
import { isConnectMethodAvailable } from "~/composables/useConnectMethods";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { sortPermedProtocols } from "~/utils";
import {
  getConnectionAccounts,
  isManualCredentialReady,
  needsInputSecret,
  supportsPersonalCredential
} from "~/utils/connection";

export interface ConnectionFormInfo {
  protocol: string;
  account: string;
  manualUsername: string;
  manualPassword: string;
  hostedSecret?: string;
  inputSecretType?: string;
  personalCredentialId?: string;
  personalCredentialVersion?: number;
  personalCredentialSecretType?: string;
  savePersonalCredential?: boolean;
  dynamicPassword: string;
  rememberSecret: boolean;
  rememberSelection?: boolean;
  preserveStoredSelection?: boolean;
  connectMethod: string;
  downloadFile?: boolean;
  connectOptions?: RdpGraphics;

  accountId?: string;
  availableProtocols?: string[];
  tabId?: string;
  aclBatchId?: string;
  onSessionReady?: (payload: ConnectionSessionPayload) => void;
  onSessionError?: (error: unknown) => void;
  accountMode: "hosted" | "dynamic" | "manual" | "anonymous";
  admin?: boolean;
}

export function useAssetConnection() {
  const { t } = useI18n();
  const { handleAssetConnection, displayUser } = useAssetAction();
  const { getMethodsForProtocol } = useConnectMethods();
  const { appConfig } = useSettingManager();
  const userInfoStore = useUserInfoStore();

  const normalizeConnectionInfo = async (asset: AssetItem, connectionInfo: ConnectionFormInfo) => {
    const assetProtocols = sortPermedProtocols(asset.permedProtocols || [])
      .filter((protocol) => protocol?.public !== false)
      .map((protocol) => protocol.name);
    const protocols = asset.permedProtocols !== undefined ? assetProtocols : connectionInfo.availableProtocols || [];
    const protocol = protocols.includes(connectionInfo.protocol) ? connectionInfo.protocol : protocols[0] || "";
    const accounts = getConnectionAccounts(asset.permedAccounts, protocol);

    let accountMode = connectionInfo.accountMode;
    let account = connectionInfo.account;
    let accountId = connectionInfo.accountId;
    const modeAlias = {
      manual: "@INPUT",
      dynamic: "@USER",
      anonymous: "@ANON"
    } as const;

    if (accountMode === "hosted") {
      const matched =
        accounts.find((item) => item.id === accountId) ||
        accounts.find((item) => item.name === account || item.username === account || item.alias === account);

      if (matched && !matched.alias.startsWith("@")) {
        account = matched.name;
        accountId = matched.id;
      } else {
        const fallback = accounts.find((item) => item.alias && !item.alias.startsWith("@"));
        if (fallback) {
          account = fallback.name;
          accountId = fallback.id;
        } else {
          const special = accounts.find((item) => ["@USER", "@INPUT", "@ANON"].includes(item.alias));
          accountMode = special?.alias === "@USER" ? "dynamic" : special?.alias === "@INPUT" ? "manual" : "anonymous";
          account = special?.name || special?.alias || "";
          accountId = undefined;
        }
      }
    } else if (!accounts.some((item) => item.alias === modeAlias[accountMode as keyof typeof modeAlias])) {
      const fallback = accounts.find((item) => item.alias && !item.alias.startsWith("@"));
      accountMode = "hosted";
      account = fallback?.name || "";
      accountId = fallback?.id;
    }

    let connectMethod = "";
    if (protocol) {
      try {
        const methods = await getMethodsForProtocol(protocol, asset.id);
        connectMethod = isConnectMethodAvailable(connectionInfo.connectMethod, methods, protocol, appConfig.value)
          ? connectionInfo.connectMethod
          : methods[0]?.value || "";
      } catch {
        // The connection layer still has a local protocol default when the
        // method list is temporarily unavailable.
      }
    }

    const sameHostedAccount =
      accountMode === "hosted" &&
      connectionInfo.accountMode === "hosted" &&
      accountId === connectionInfo.accountId &&
      protocol === connectionInfo.protocol;
    const canUsePersonalCredential =
      protocol === connectionInfo.protocol &&
      ((accountMode === "manual" && connectionInfo.accountMode === "manual") ||
        (accountMode === "dynamic" && connectionInfo.accountMode === "dynamic") ||
        (sameHostedAccount && supportsPersonalCredential(accounts.find((item) => item.id === accountId))));

    return {
      ...connectionInfo,
      protocol,
      account,
      accountId,
      accountMode,
      hostedSecret: sameHostedAccount ? connectionInfo.hostedSecret : "",
      connectMethod,
      personalCredentialId: canUsePersonalCredential ? connectionInfo.personalCredentialId : undefined,
      personalCredentialVersion: canUsePersonalCredential ? connectionInfo.personalCredentialVersion : undefined,
      personalCredentialSecretType: canUsePersonalCredential ? connectionInfo.personalCredentialSecretType : undefined,
      savePersonalCredential: canUsePersonalCredential && connectionInfo.savePersonalCredential,
      availableProtocols: protocols
    };
  };

  /**
   * 处理资产连接
   */
  const connectAsset = (asset: AssetItem, protocol?: string) => {
    if (protocol) {
      // 如果有指定协议，直接连接
      handleAssetConnection(
        displayUser(asset.id, asset.permedAccounts!),
        asset.id,
        protocol,
        asset.permedAccounts!,
        undefined,
        {
          accountMode: "hosted",
          manualUsername: "",
          manualPassword: "",
          dynamicPassword: "",
          orgId: asset.org_id,
          asset
        }
      );
    } else {
      // 否则需要打开编辑模态框
      return { needsModal: true, asset };
    }
  };

  const saveConnectionPreference = (asset: AssetItem, connectionInfo: ConnectionFormInfo) => {
    let resolvedAccountId: string | undefined = connectionInfo.accountId;

    if (connectionInfo.accountMode === "hosted" && !resolvedAccountId) {
      const accs = asset.permedAccounts || [];
      const matched = accs.find(
        (a) =>
          a.name === connectionInfo.account ||
          a.username === connectionInfo.account ||
          a.alias === connectionInfo.account
      );

      resolvedAccountId = matched?.id;
    }

    const payload: ConnectionPreferenceInfo = {
      protocol: connectionInfo.protocol,
      username: connectionInfo.account,
      accountId: resolvedAccountId,
      accountMode: connectionInfo.accountMode,
      manualUsername: connectionInfo.manualUsername || "",
      connectMethod: connectionInfo.connectMethod,
      connectOptions: connectionInfo.connectOptions,
      availableProtocols: connectionInfo.availableProtocols
    };

    userInfoStore.setConnectionPreferenceForAsset(asset.id, payload);
    userInfoStore.setConnectionPreferenceForProtocol(connectionInfo.protocol, {
      connectMethod: connectionInfo.connectMethod
    });
  };

  /**
   * 仅保存连接信息（不触发连接）
   */
  const saveConnectionInfo = (asset: AssetItem, connectionInfo: ConnectionFormInfo) => {
    let resolvedAccountId: string | undefined = connectionInfo.accountId;

    const candidateProtocols = (
      connectionInfo.availableProtocols && connectionInfo.availableProtocols.length > 0
        ? connectionInfo.availableProtocols
        : (asset.permedProtocols || []).map((p) => (typeof p?.name === "string" ? p.name.trim() : ""))
    ) as string[];

    const availableProtocols = Array.from(
      new Set(candidateProtocols.map((name) => (typeof name === "string" ? name.trim() : "")).filter((name) => name))
    );

    if (connectionInfo.accountMode === "hosted" && !resolvedAccountId) {
      const accs = asset.permedAccounts || [];
      const matched = accs.find(
        (a) =>
          a.name === connectionInfo.account ||
          a.username === connectionInfo.account ||
          a.alias === connectionInfo.account
      );

      resolvedAccountId = matched?.id;
    }

    const payload: StoredConnectionInfo = {
      protocol: connectionInfo.protocol,
      username: connectionInfo.account,
      accountId: resolvedAccountId,
      accountMode: connectionInfo.accountMode,
      manualUsername: connectionInfo.accountMode === "manual" ? connectionInfo.manualUsername : "",
      personalCredentialId: connectionInfo.personalCredentialId || undefined,
      personalCredentialVersion: connectionInfo.personalCredentialVersion,
      personalCredentialSecretType: connectionInfo.personalCredentialSecretType,
      dynamicPassword: connectionInfo.rememberSecret ? connectionInfo.dynamicPassword : "",
      rememberSecret: connectionInfo.accountMode === "manual" ? false : connectionInfo.rememberSecret,
      connectMethod: connectionInfo.connectMethod,
      connectOptions: connectionInfo.connectOptions,
      availableProtocols
    };

    userInfoStore.setConnectionInfoForAsset(asset.id, payload);
  };

  /**
   * 处理连接确认（从模态框）
   */
  const confirmConnection = async (asset: AssetItem, connectionInfo: ConnectionFormInfo) => {
    const normalized = await normalizeConnectionInfo(asset, connectionInfo);
    const selectedAccount = asset.permedAccounts?.find((account) => account.id === normalized.accountId);
    const noAccounts = !normalized.admin && !getConnectionAccounts(asset.permedAccounts, normalized.protocol).length;
    if (
      !normalized.protocol ||
      noAccounts ||
      (normalized.accountMode === "manual" && !isManualCredentialReady(normalized)) ||
      (normalized.accountMode === "hosted" &&
        needsInputSecret(selectedAccount) &&
        !normalized.hostedSecret &&
        !(normalized.personalCredentialId && !normalized.savePersonalCredential))
    ) {
      const error = new Error(
        t(
          !normalized.protocol
            ? "ConnectError.ProtocolUnavailable"
            : noAccounts
              ? "Account.NoProtocolPermission"
              : "ConnectError.SecretRequired"
        )
      );
      if (normalized.onSessionError) {
        normalized.onSessionError(error);
        return;
      }
      throw error;
    }

    if (!normalized.preserveStoredSelection && !normalized.downloadFile) {
      if (normalized.connectOptions?.svnc_file_reusable !== undefined) {
        normalized.connectOptions = { ...normalized.connectOptions };
        delete normalized.connectOptions.svnc_file_reusable;
      }
      saveConnectionPreference(asset, normalized);
      if (normalized.rememberSelection !== false) {
        saveConnectionInfo(asset, normalized);
      } else {
        userInfoStore.deleteConnectionInfoForAsset(asset.id);
      }
    }

    return handleAssetConnection(normalized.account, asset.id, normalized.protocol, asset.permedAccounts!, undefined, {
      accountMode: normalized.accountMode,
      accountId: normalized.accountId,
      manualUsername: normalized.manualUsername,
      manualPassword: normalized.manualPassword,
      hostedSecret: normalized.hostedSecret,
      inputSecretType: normalized.inputSecretType,
      personalCredentialId: normalized.personalCredentialId,
      personalCredentialVersion: normalized.personalCredentialVersion,
      personalCredentialSecretType: normalized.personalCredentialSecretType,
      savePersonalCredential: normalized.savePersonalCredential,
      dynamicPassword: normalized.dynamicPassword,
      connectMethod: normalized.connectMethod,
      downloadFile: normalized.downloadFile,
      connectOptions: normalized.connectOptions,
      tabId: normalized.tabId,
      aclBatchId: normalized.aclBatchId,
      onSessionReady: normalized.onSessionReady,
      onSessionError: normalized.onSessionError,
      orgId: asset.org_id,
      asset,
      admin: normalized.admin
    });
  };

  return {
    connectAsset,
    confirmConnection,
    saveConnectionInfo,
    saveConnectionPreference
  };
}
