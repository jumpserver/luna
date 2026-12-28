import type { AssetItem, PermedAccount } from "~/types";
import { describe, expect, it } from "vitest";
import {
  getConnectionAccounts,
  hasConnectionAccess,
  hasReusableSavedConnection,
  isManualCredentialReady,
  isSavedConnectionAvailable,
  needsInputSecret,
  supportsPersonalCredential
} from "./connection";

const account: PermedAccount = {
  id: "account-id",
  alias: "root",
  name: "root",
  username: "root",
  has_secret: false,
  has_username: true,
  secret_type: "password",
  date_expired: "",
  actions: []
};

const asset = {
  permedProtocols: [{ name: "ssh", port: 22, public: true }],
  permedAccounts: [account],
  savedConnection: { protocol: "ssh", username: "root", accountId: "account-id", accountMode: "hosted" }
} as AssetItem;

it("distinguishes view-only access from transfers over SFTP and incomplete data", () => {
  const ssh = { name: "ssh", port: 22, public: true };
  const sftp = { ...ssh, name: "sftp" };
  const transfer = { ...account, actions: [{ value: "upload", label: "Upload" }] };
  expect(hasConnectionAccess([], [ssh])).toBe(false);
  expect(hasConnectionAccess([transfer], [ssh])).toBe(false);
  expect(hasConnectionAccess([transfer], [ssh, sftp])).toBe(true);
  expect(hasConnectionAccess([account], [ssh])).toBeUndefined();
  expect(hasConnectionAccess(undefined, [ssh])).toBeUndefined();
});

describe("manual connection credentials", () => {
  const input = { protocol: "ssh", manualUsername: "user", manualPassword: "" };

  it.each(["ssh", "mysql", "postgresql", "redis"])("allows an empty %s password", (protocol) => {
    expect(isManualCredentialReady({ ...input, protocol })).toBe(true);
  });

  it.each([
    { manualUsername: " " },
    { personalCredentialSecretType: "ssh_key" },
    { personalCredentialSecretType: "token" },
    { protocol: "k8s" },
    { protocol: "kubernetes" },
    { savePersonalCredential: true },
    { savePersonalCredential: true, personalCredentialId: "credential", manualPassword: "replacement" }
  ])("keeps incomplete credentials blocked: %j", (changes) => {
    expect(isManualCredentialReady({ ...input, ...changes })).toBe(false);
  });

  it("preserves saved credentials and nonempty replacement credentials", () => {
    expect(isManualCredentialReady({ ...input, personalCredentialId: "credential" })).toBe(true);
    expect(isManualCredentialReady({ ...input, protocol: "k8s", manualPassword: "token" })).toBe(true);
    expect(isManualCredentialReady({ ...input, savePersonalCredential: true, manualPassword: "replacement" })).toBe(
      true
    );
  });
});

describe("connections requiring a one-time secret", () => {
  it.each(["ssh", "sftp"])("reuses a personal credential for an authorized empty-secret %s account", (protocol) => {
    const savedAsset = {
      ...asset,
      permedProtocols: [{ name: protocol, port: 22, public: true }],
      savedConnection: { ...asset.savedConnection!, protocol, personalCredentialId: "credential" }
    };
    expect(supportsPersonalCredential(account)).toBe(true);
    expect(hasReusableSavedConnection(savedAsset)).toBe(true);
    expect(isSavedConnectionAvailable(savedAsset)).toBe(true);
  });

  it.each([
    { ...account, username: "" },
    { ...account, alias: "@ANON" },
    { ...account, secret_type: "ssh_certificate" }
  ])("rejects personal credentials for an ineligible account: %j", (ineligible) => {
    expect(supportsPersonalCredential(ineligible)).toBe(false);
    const savedAsset = {
      ...asset,
      permedAccounts: [ineligible],
      savedConnection: { ...asset.savedConnection!, personalCredentialId: "credential" }
    };
    if (ineligible.alias !== "@ANON") expect(hasReusableSavedConnection(savedAsset)).toBe(false);
    expect(isSavedConnectionAvailable(savedAsset)).toBe(false);
  });
  it.each(["ssh", "sftp"])("does not quick-connect a hosted %s account without a stored secret", (protocol) => {
    const protocolAsset = {
      ...asset,
      permedProtocols: [{ name: protocol, port: 22, public: true }],
      savedConnection: { ...asset.savedConnection!, protocol }
    };
    expect(needsInputSecret(account)).toBe(true);
    expect(hasReusableSavedConnection(protocolAsset)).toBe(false);
    expect(isSavedConnectionAvailable(protocolAsset)).toBe(false);
  });

  it("only matches a hosted account by name for legacy selections without an ID", () => {
    const scoped = { ...asset, permedAccounts: [{ ...account, id: "another-id", has_secret: true }] };
    expect(isSavedConnectionAvailable(scoped)).toBe(false);
    expect(isSavedConnectionAvailable({ ...scoped, savedConnection: { protocol: "ssh", username: "root" } })).toBe(
      true
    );
  });

  it("keeps stored-secret and anonymous accounts available", () => {
    expect(hasReusableSavedConnection({ ...asset, permedAccounts: [{ ...account, has_secret: true }] })).toBe(true);
    expect(isSavedConnectionAvailable({ ...asset, permedAccounts: [{ ...account, has_secret: true }] })).toBe(true);
    expect(needsInputSecret({ ...account, alias: "@ANON" })).toBe(false);
  });
});

it("offers the vncuser password account and authorized manual input for SVNC", () => {
  const svnc = { ...account, id: "svnc", username: "vncuser", name: "My desktop" };
  const key = { ...svnc, id: "transport", secret_type: "ssh_key", has_secret: true };
  const manual = { ...account, id: "@INPUT", alias: "@INPUT", secret_type: "" };
  const accounts = [key, account, manual, svnc];
  expect(getConnectionAccounts(accounts, "svnc")).toEqual([manual, svnc]);
  expect(getConnectionAccounts([key], "svnc")).toEqual([]);
  expect(getConnectionAccounts([{ ...key, has_secret: false }], "svnc")).toEqual([]);
  expect(getConnectionAccounts(accounts, "ssh")).toEqual(accounts);
});

it("validates the username and password for manual and saved SVNC connections", () => {
  const manual = { protocol: "svnc", manualUsername: "vncuser", manualPassword: "full-connection-password" };
  expect(isManualCredentialReady(manual)).toBe(true);
  expect(isManualCredentialReady({ ...manual, manualUsername: "vnc-desktop" })).toBe(false);
  expect(isManualCredentialReady({ ...manual, manualPassword: "" })).toBe(false);
  expect(
    isManualCredentialReady({ ...manual, personalCredentialId: "saved", personalCredentialSecretType: "ssh_key" })
  ).toBe(false);
  const saved = {
    ...asset,
    permedProtocols: [{ name: "svnc", public: true, port: 5922 }],
    permedAccounts: [{ ...account, alias: "@INPUT" }],
    savedConnection: {
      ...asset.savedConnection!,
      protocol: "svnc",
      accountMode: "manual" as const,
      manualUsername: "vnc-desktop"
    }
  };
  expect(isSavedConnectionAvailable(saved)).toBe(false);
  expect(
    isSavedConnectionAvailable({ ...saved, savedConnection: { ...saved.savedConnection, manualUsername: "vncuser" } })
  ).toBe(true);
});
