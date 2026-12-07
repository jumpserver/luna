import type { AssetItem, PermedAccount } from "~/types";
import { describe, expect, it } from "vitest";
import {
  getConnectionAccounts,
  getJumpVncRequestUrl,
  hasReusableSavedConnection,
  isManualCredentialReady,
  isSavedConnectionAvailable,
  needsInputSecret,
  supportsPersonalCredential
} from "./connection";

it("opens the scoped asset request under the active site and preserves the asset organization", () => {
  const url = new URL(getJumpVncRequestUrl("https://jump.test/dept/", "asset-id", "org-id"));
  expect(url.pathname).toBe("/dept/ui/");
  expect(url.hash).toBe("#/tickets/tickets/request-host-perm/create?asset=asset-id&protocol=svnc&oid=org-id");
  expect(getJumpVncRequestUrl("jms-app://local", "asset-id", "org-id")).toBe("");
  expect(getJumpVncRequestUrl("invalid site", "asset-id", "org-id")).toBe("");
  expect(getJumpVncRequestUrl("https://jump.test", "asset-id", "")).toBe("");
});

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

  it("keeps stored-secret and anonymous accounts available", () => {
    expect(hasReusableSavedConnection({ ...asset, permedAccounts: [{ ...account, has_secret: true }] })).toBe(true);
    expect(isSavedConnectionAvailable({ ...asset, permedAccounts: [{ ...account, has_secret: true }] })).toBe(true);
    expect(needsInputSecret({ ...account, alias: "@ANON" })).toBe(false);
  });
});

it("keeps the transport key out of SVNC desktop account choices", () => {
  const key = { ...account, id: "transport", secret_type: "ssh_key" };
  const manual = { ...account, id: "@INPUT", alias: "@INPUT", secret_type: "" };
  const accounts = [key, account, manual];
  expect(getConnectionAccounts(accounts, "svnc")).toEqual([account, manual]);
  expect(getConnectionAccounts(accounts, "ssh")).toEqual(accounts);
});
