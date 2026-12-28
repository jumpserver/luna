import type { PublicSettings } from "~/composables/useApiRequest";
import type { AssetItem, PermedAccount, PermedProtocol, PersonalAssetCredential } from "~/types";

export const connectionRequestsEnabled = (settings: PublicSettings) =>
  settings.XPACK_LICENSE_IS_VALID === true && settings.TICKETS_ENABLED === true;

export const getVisibleConnectionProtocols = (protocols?: PermedProtocol[] | null) =>
  (protocols || []).filter(
    (protocol) => typeof protocol?.name === "string" && protocol.name.trim() && protocol.public !== false
  );

// Only a full permission response can establish that an asset is view-only.
// Core also permits an SFTP session with a transfer action alone.
export function hasConnectionAccess(accounts?: PermedAccount[], protocols?: PermedProtocol[]): boolean | undefined {
  if (!accounts || !protocols) return undefined;
  const sftp = protocols.some((protocol) => protocol.name === "sftp");
  const allowed = accounts.some((account) =>
    account.actions?.some(
      ({ value }) => value === "connect" || (sftp && ["upload", "download", "delete"].includes(value))
    )
  );
  if (allowed) return true;
  return accounts.some((account) => !account.actions?.length) ? undefined : false;
}

export const getConnectionAccounts = (accounts: PermedAccount[] = [], protocol: string) =>
  protocol.toLowerCase() === "svnc"
    ? accounts.filter(
        (account) =>
          account.alias === "@INPUT" || (account.username === "vncuser" && account.secret_type === "password")
      )
    : accounts;

export const resolvePersonalCredentialSecretType = (protocol: string, fallback = "password") => {
  const normalizedProtocol = protocol.trim().toLowerCase();
  if (normalizedProtocol === "k8s" || normalizedProtocol === "kubernetes") return "token";
  return fallback || "password";
};

export const isManualCredentialReady = (input: {
  protocol: string;
  manualUsername: string;
  manualPassword: string;
  personalCredentialId?: string;
  personalCredentialVersion?: number;
  personalCredentialSecretType?: string;
  savePersonalCredential?: boolean;
}) => {
  if (
    input.protocol.toLowerCase() === "svnc" &&
    (input.manualUsername.trim() !== "vncuser" ||
      (input.personalCredentialSecretType && input.personalCredentialSecretType !== "password") ||
      (!input.personalCredentialId && !input.manualPassword))
  )
    return false;
  if (input.personalCredentialId && !input.savePersonalCredential) return true;
  if (input.personalCredentialId && input.personalCredentialVersion === undefined) return false;
  if (!input.manualUsername.trim()) return false;
  const secretType = resolvePersonalCredentialSecretType(input.protocol, input.personalCredentialSecretType);
  return (secretType === "password" && !input.savePersonalCredential) || !!input.manualPassword.trim();
};

export const findMatchingPersonalCredential = (
  credentials: PersonalAssetCredential[],
  username: string,
  secretType: string
) =>
  username.trim()
    ? credentials.find(
        (credential) =>
          credential.username === username.trim() &&
          (typeof credential.secret_type === "string" ? credential.secret_type : credential.secret_type.value) ===
            secretType
      )
    : undefined;

export const isAutoPushAccount = (account?: PermedAccount | null, protocol = "") =>
  account?.alias === "@USER" && !!account.auto_push_protocols?.some((item) => item === "all" || item === protocol);

export const needsInputSecret = (account?: PermedAccount | null) =>
  account?.has_secret === false && account.alias !== "@ANON";

export const supportsPersonalCredential = (account?: PermedAccount | null) =>
  !!account &&
  (account.alias === "@INPUT" ||
    account.alias === "@USER" ||
    (!account.alias.startsWith("@") &&
      needsInputSecret(account) &&
      !!account.username?.trim() &&
      account.secret_type !== "ssh_certificate"));

export const hasReusableSavedConnection = (asset: AssetItem) => {
  const saved = asset.savedConnection;
  if (!saved?.protocol || !saved.username) return false;

  const mode = saved.accountMode || "hosted";
  if (mode === "manual") return !!(saved.manualUsername && saved.personalCredentialId);
  if (mode === "dynamic") {
    const account = asset.permedAccounts?.find((item) => item.alias === "@USER");
    return (
      isAutoPushAccount(account, saved.protocol) ||
      !!saved.personalCredentialId ||
      !!(saved.rememberSecret && saved.dynamicPassword)
    );
  }

  if (mode === "hosted" && asset.permedAccounts?.length) {
    const account =
      asset.permedAccounts.find((item) => item.id === saved.accountId) ||
      asset.permedAccounts.find(
        (item) => item.name === saved.username || item.username === saved.username || item.alias === saved.username
      );
    if (needsInputSecret(account)) return supportsPersonalCredential(account) && !!saved.personalCredentialId;
  }

  return true;
};

export const isSavedConnectionAvailable = (asset: AssetItem) => {
  const saved = asset.savedConnection;
  if (!saved || !(asset.permedProtocols || []).some((protocol) => protocol.name === saved.protocol)) return false;
  if (hasConnectionAccess(asset.permedAccounts, asset.permedProtocols) === false) return false;

  const mode = saved.accountMode || "hosted";
  const accounts = getConnectionAccounts(asset.permedAccounts, saved.protocol);
  if (mode === "manual") {
    if (saved.protocol.toLowerCase() === "svnc" && saved.manualUsername?.trim() !== "vncuser") return false;
    return accounts.some((account) => account.alias === "@INPUT");
  }
  if (mode === "dynamic") return accounts.some((account) => account.alias === "@USER");
  if (mode === "anonymous") return accounts.some((account) => account.alias === "@ANON");

  const account = saved.accountId
    ? accounts.find((item) => item.id === saved.accountId)
    : accounts.find(
        (item) => item.name === saved.username || item.username === saved.username || item.alias === saved.username
      );
  return (
    !!account &&
    !account.alias.startsWith("@") &&
    (!needsInputSecret(account) || (supportsPersonalCredential(account) && !!saved.personalCredentialId))
  );
};
