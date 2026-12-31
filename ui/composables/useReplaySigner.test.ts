import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, reactive, shallowRef } from "vue";
import { useWorkspaceFeatures } from "./useWorkspaceFeatures";
import { useReplaySigner } from "./useReplaySigner";

const user = reactive({ currentSite: "", loggedIn: true, setCommandExecutionEnabled: vi.fn() });
const settings = vi.hoisted(() => vi.fn());
vi.mock("~/composables/useApiRequest", () => ({ getPublicSettings: settings }));
vi.mock("~/composables/useClientLockState", () => ({ useClientSessionReady: () => shallowRef(true) }));
vi.mock("~/composables/useLocalCodex", () => ({ useLocalCodex: () => {} }));
const policy = vi.hoisted(() => vi.fn());
vi.mock("~/shared/desktop/bridge", () => ({ desktopInvoke: policy }));
vi.mock("~/store/modules/userInfo", () => ({ useUserInfoStore: () => user }));
vi.mock("~/utils/runtime", () => ({ isDesktopRuntime: () => true, getWebSitePrefix: () => "" }));

const key = { key_id: "a".repeat(64), issuer: "Core organization" };
const signed = { status: "matched", key_id: key.key_id, issuer: "Name from archive" } as const;
let scope: ReturnType<typeof effectScope>;

beforeEach(() => {
  user.currentSite = "https://core.example/one";
  policy.mockResolvedValue({ origin: "https://core.example", verifyCertificate: true, certificateVerified: true });
  scope = effectScope();
});
afterEach(() => scope.stop());

it("takes the issuer only from the current HTTPS site's matching signing key", async () => {
  const player = scope.run(useReplaySigner)!;
  expect(player.offlineSignature(signed).issuer).toBeUndefined();
  await player.rememberSigner(key);
  user.currentSite = "https://core.example/one///";
  expect(player.offlineSignature(signed).issuer).toBe(key.issuer);
  expect(player.offlineSignature({ ...signed, key_id: "f".repeat(64) }).issuer).toBeUndefined();
  expect(player.offlineSignature()).toEqual({ status: "unsigned" });
  user.currentSite = "https://core.example/two";
  expect(player.offlineSignature(signed).issuer).toBeUndefined();
  user.currentSite = "http://core.example/one";
  await player.rememberSigner(key);
  expect(player.offlineSignature(signed).issuer).toBeUndefined();
  user.currentSite = "https://core.example/one";
  await player.rememberSigner(null);
  expect(player.offlineSignature(signed).issuer).toBeUndefined();
});

it.skipIf(typeof window === "undefined")("uses the saved key offline and replaces it on rotation", async () => {
  await scope.run(useReplaySigner)!.rememberSigner(key);
  scope.stop();
  scope = effectScope();
  const player = scope.run(useReplaySigner)!;
  expect(player.offlineSignature(signed).issuer).toBe(key.issuer);
  const settings = scope.run(useReplaySigner)!;
  await settings.rememberSigner({ ...key, key_id: "b".repeat(64) });
  expect(player.offlineSignature(signed).issuer).toBeUndefined();
  await settings.rememberSigner(null);
});

it.skipIf(typeof window === "undefined").each(["empty", "invalid", "unreadable", "wrong site"])(
  "isolates manually trusted roots when switching to a site with %s storage",
  async (condition) => {
    const first = "https://first.example";
    const second = "https://second.example";
    const keyFor = (site: string) => `jumpserver-client:replay-roots:${site}`;
    const a = "1".repeat(64);
    const b = "2".repeat(64);
    user.currentSite = first;
    const player = scope.run(useReplaySigner)!;
    await nextTick();
    await player.setRootTrust(a, true);
    await nextTick();
    await player.setRootTrust(a, false);
    await player.setRootTrust(a, true);
    expect(player.hasRoot(a)).toBe(true);
    const read = Storage.prototype.getItem;
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
      if (condition === "unreadable" && name === keyFor(second)) throw new Error("Read failed");
      return read.call(this, name);
    });
    try {
      if (condition === "invalid") localStorage.setItem(keyFor(second), "{");
      if (condition === "wrong site") localStorage.setItem(keyFor(second), localStorage.getItem(keyFor(first))!);
      user.currentSite = second;
      expect(player.hasRoot(a)).toBe(false);
      spy.mockRestore();
      await player.setRootTrust(b, true);
      expect(player.hasRoot(b)).toBe(true);
      expect(localStorage.getItem(keyFor(second))).not.toContain(a);
      expect(localStorage.getItem(keyFor(second))).toContain(b);
      scope.stop();
      scope = effectScope();
      const reopened = scope.run(useReplaySigner)!;
      expect(reopened.hasRoot(a)).toBe(false);
      expect(reopened.hasRoot(b)).toBe(true);
      user.currentSite = first;
      expect(reopened.hasRoot(a)).toBe(true);
      expect(reopened.hasRoot(b)).toBe(false);
    } finally {
      spy.mockRestore();
      localStorage.removeItem(keyFor(first));
      localStorage.removeItem(keyFor(second));
    }
  }
);

const pin = { fingerprint: "f".repeat(64), root_fingerprint: "c".repeat(64), retired_at: null };
const recording = {
  ...signed,
  certificate: {
    ...pin,
    organization: "Original organization",
    subject: "",
    issuer: "",
    serial: "",
    not_before: "",
    not_after: "",
    path: []
  }
};

it.skipIf(typeof window === "undefined").each(["remove", "import", "switch"])(
  "applies a queued root %s to the latest list after another window revokes a root",
  async (operation) => {
    const site = user.currentSite;
    const storageKey = `jumpserver-client:replay-roots:${site}`;
    const first = pin.root_fingerprint;
    const other = "d".repeat(64);
    const save = (fingerprints: string[]) => localStorage.setItem(storageKey, JSON.stringify({ site, fingerprints }));
    try {
      save(operation === "remove" ? [first, other] : [other]);
      const player = scope.run(useReplaySigner)!;
      let queued!: Promise<boolean>;
      await navigator.locks.request(storageKey, () => {
        queued = player.setRootTrust(first, operation !== "remove");
        if (operation === "switch") {
          user.currentSite = "https://other.example";
          user.currentSite = site;
        }
        save(operation === "remove" ? [first] : []);
      });
      expect(await queued).toBe(operation !== "switch");
      window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
      const check = (signer: typeof player) => {
        expect(signer.hasRoot(other)).toBe(false);
        expect(signer.offlineSignature(recording).issuer).toBe(
          operation === "import" ? recording.certificate.organization : undefined
        );
      };
      check(player);
      scope.stop();
      scope = effectScope();
      check(scope.run(useReplaySigner)!);
    } finally {
      localStorage.removeItem(storageKey);
    }
  }
);

it.skipIf(typeof window === "undefined")("retries a revocation only after it can lock the list again", async () => {
  const player = scope.run(useReplaySigner)!;
  const storageKey = `jumpserver-client:replay-roots:${user.currentSite}`;
  try {
    await player.setRootTrust(pin.root_fingerprint, true);
    const denied = vi.spyOn(navigator.locks, "request").mockRejectedValue(new Error("Access denied"));
    expect(await player.setRootTrust(pin.root_fingerprint, false)).toBe(false);
    expect(player.rootSaveFailed.value).toBe(true);
    expect(player.hasRoot(pin.root_fingerprint)).toBe(false);
    expect(localStorage.getItem(storageKey)).toContain(pin.root_fingerprint);
    denied.mockRestore();
    expect(await player.retryRootSave()).toBe(true);
    expect(localStorage.getItem(storageKey)).not.toContain(pin.root_fingerprint);
  } finally {
    vi.restoreAllMocks();
    localStorage.removeItem(storageKey);
  }
});

it.skipIf(typeof window === "undefined").each(["roots", "signer"])(
  "does not restore stale %s trust when an update fails to persist",
  async (name) => {
    const storageKey = `jumpserver-client:replay-${name}:${user.currentSite}`;
    let player = scope.run(useReplaySigner)!;
    function reopen() {
      scope.stop();
      scope = effectScope();
      player = scope.run(useReplaySigner)!;
      expect(player.offlineSignature(recording).issuer).toBeUndefined();
    }
    const grant = () =>
      name === "roots" ? player.setRootTrust(pin.root_fingerprint, true) : player.rememberSigner(key, [pin]);
    const revoke = () =>
      name === "roots"
        ? player.setRootTrust(pin.root_fingerprint, false)
        : player.rememberSigner(key, [{ ...pin, retired_at: "2026-12-30T10:00:00Z" }]);
    const denyWrites = () =>
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("Storage full");
      });
    try {
      await grant();
      expect(player.offlineSignature(recording).issuer).toBe(recording.certificate.organization);
      denyWrites();
      const result = await revoke();
      vi.restoreAllMocks();
      expect(player.offlineSignature(recording).issuer).toBeUndefined();
      expect(localStorage.getItem(storageKey)).toBeNull();
      expect(result).toBe(false);
      reopen();

      const failed = name === "roots" ? player.rootSaveFailed : player.siteSaveFailed;
      const retry = name === "roots" ? player.retryRootSave : revoke;
      const other = "d".repeat(64);
      if (name === "roots") await player.setRootTrust(other, true);
      await grant();
      expect(player.offlineSignature(recording).issuer).toBe(recording.certificate.organization);
      denyWrites();
      vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
        throw new Error("Access denied");
      });
      expect(await revoke()).toBe(false);
      expect(failed.value).toBe(true);
      expect(await retry()).toBe(false);
      vi.restoreAllMocks();
      if (name === "roots") {
        // A second window revoked the other root while this window's removal was pending.
        localStorage.setItem(
          storageKey,
          JSON.stringify({ site: user.currentSite, fingerprints: [pin.root_fingerprint] })
        );
        window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
      }
      user.currentSite = "https://other.example";
      expect(failed.value).toBe(false);
      user.currentSite = "https://core.example/one";
      expect(failed.value).toBe(true);
      const damaged = player.offlineSignature({ ...recording, parts_issue: "hash_mismatch" });
      expect(damaged.issuer).toBeUndefined();
      expect(damaged.parts_issue).toBe("hash_mismatch");
      expect(await retry()).toBe(true);
      expect(failed.value).toBe(false);
      reopen();
      expect(player.hasRoot(other)).toBe(false);
    } finally {
      vi.restoreAllMocks();
      localStorage.removeItem(storageKey);
    }
  }
);

it.skipIf(typeof window === "undefined")(
  "fetches current pins on retry after another window retires a signer",
  async () => {
    const site = "https://core.example";
    user.currentSite = site;
    const key = `jumpserver-client:replay-signer:${site}`;
    const retired = { ...pin, retired_at: "2026-12-30T10:00:00Z" };

    try {
      const player = scope.run(useReplaySigner)!;
      await nextTick();
      const ready = shallowRef(false);
      const features = scope.run(() => useWorkspaceFeatures(ready))!;
      const failed = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("storage full");
      });
      settings.mockResolvedValueOnce({ REPLAY_SIGNING_CERTIFICATES: [pin] });
      ready.value = true;
      await features.refresh();
      failed.mockRestore();
      expect(player.siteSaveFailed.value).toBe(true);
      const other = JSON.stringify({ site, certificates: [retired] });
      localStorage.setItem(key, other);
      window.dispatchEvent(new StorageEvent("storage", { key }));
      settings.mockRejectedValueOnce(new Error("offline"));
      await features.retrySiteSave();
      expect(player.siteSaveFailed.value).toBe(true);
      expect(player.offlineSignature(recording).issuer).toBeUndefined();
      expect(localStorage.getItem(key)).toBe(other);
      settings.mockResolvedValueOnce({ REPLAY_SIGNING_CERTIFICATES: [retired] });
      await features.retrySiteSave();
      expect(player.siteSaveFailed.value).toBe(false);
      expect(localStorage.getItem(key)).toBe(other);
      scope.stop();
      scope = effectScope();
      const reopened = scope.run(useReplaySigner)!;
      expect(reopened.offlineSignature(recording).issuer).toBeUndefined();
      expect(reopened.offlineSignature({ ...recording, parts_issue: "hash_mismatch" }).parts_issue).toBe(
        "hash_mismatch"
      );
    } finally {
      vi.restoreAllMocks();
      localStorage.removeItem(key);
    }
  }
);

it.skipIf(typeof window === "undefined").each([
  { first: "retired", waitFor: "response", offline: true },
  { first: "retired", waitFor: "policy", offline: false },
  { first: "active", waitFor: "response", offline: false },
  { first: "active", waitFor: "policy", offline: true }
])(
  "rechecks conflicting pins after $first is stored during $waitFor (offline: $offline)",
  async ({ first, waitFor, offline }) => {
    const site = user.currentSite;
    const storageKey = `jumpserver-client:replay-signer:${site}`;
    const retired = { ...pin, retired_at: "2026-12-30T10:00:00Z" };
    const stored = first === "retired" ? retired : pin;
    const incoming = { REPLAY_SIGNING_CERTIFICATES: [first === "retired" ? pin : retired] };
    const player = scope.run(useReplaySigner)!;
    const delay = Promise.withResolvers<void>();
    const check = { origin: "https://core.example", verifyCertificate: true, certificateVerified: true };
    try {
      settings
        .mockReset()
        .mockReturnValueOnce(waitFor === "response" ? delay.promise.then(() => incoming) : Promise.resolve(incoming));
      if (offline) settings.mockRejectedValueOnce(new Error("offline"));
      else settings.mockResolvedValueOnce({ REPLAY_SIGNING_CERTIFICATES: [retired] });
      if (waitFor === "policy") policy.mockReturnValueOnce(delay.promise.then(() => check));
      const features = scope.run(() => useWorkspaceFeatures(shallowRef(true)))!;
      const pending = features.refresh();
      await nextTick();
      localStorage.setItem(storageKey, JSON.stringify({ site, certificates: [stored] }));
      // The policy check can finish before this window receives its storage event.
      if (waitFor === "response") window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
      delay.resolve();
      await pending;
      expect(localStorage.getItem(storageKey)).toBe(JSON.stringify({ site, certificates: [retired] }));
      expect(settings).toHaveBeenCalledTimes(2);
      expect(player.offlineSignature(recording).issuer).toBeUndefined();
      expect(player.offlineSignature({ ...recording, parts_issue: "hash_mismatch" }).parts_issue).toBe("hash_mismatch");
      scope.stop();
      scope = effectScope();
      expect(scope.run(useReplaySigner)!.offlineSignature(recording).issuer).toBeUndefined();
    } finally {
      delay.resolve();
      settings.mockReset();
      localStorage.removeItem(storageKey);
    }
  }
);

it("requires both site pins or a separately trusted root even if the legacy key matches", async () => {
  const player = scope.run(useReplaySigner)!;
  const issuer = () => player.offlineSignature(recording).issuer;
  await player.rememberSigner(key, [{ fingerprint: pin.fingerprint, root_fingerprint: pin.root_fingerprint }]);
  expect(issuer()).toBeUndefined();
  await player.rememberSigner(key, [{ ...pin, fingerprint: "d".repeat(64) }]);
  expect(issuer()).toBeUndefined();
  policy.mockResolvedValueOnce({ origin: "https://core.example", verifyCertificate: false, certificateVerified: true });
  await player.rememberSigner(key, [pin]);
  expect(issuer()).toBeUndefined();
  await player.rememberSigner(key, [pin]);
  expect(issuer()).toBe(recording.certificate.organization);
  const cutoff = "2026-12-30T10:00:00.000123+00:00";
  const current = { ...pin, fingerprint: "5".repeat(64) };
  await player.rememberSigner(null, [current, { ...pin, retired_at: cutoff }]);
  const verify = (session_start: string) =>
    player.offlineSignature({ ...recording, signed_at: "2026-12-30T11:00:00Z", session_start });
  expect(verify("2026-12-30 09:59:59 +0000").issuer).toBe(recording.certificate.organization);
  expect(verify(cutoff).issuer).toBe(recording.certificate.organization);
  expect(verify("2026-12-30T18:00:00.000123001+08:00").issuer).toBeUndefined();
  expect(verify("2026-12-30T10:00:01Z").issuer).toBeUndefined();
  expect(verify("2026-02-31T10:00:00Z").issuer).toBeUndefined();
  expect(verify("2026-12-29T10:00:00").issuer).toBeUndefined();
  expect(verify("invalid").issuer).toBeUndefined();
  expect(player.offlineSignature({ ...recording, parts_issue: "hash_mismatch" }).parts_issue).toBe("hash_mismatch");
  const renewed = { ...recording.certificate, fingerprint: current.fingerprint };
  expect(player.offlineSignature({ ...recording, certificate: renewed }).issuer).toBe(renewed.organization);
  expect(issuer()).toBeUndefined();
  await player.setRootTrust(pin.root_fingerprint, true);
  expect(issuer()).toBe(recording.certificate.organization);
  if (typeof window !== "undefined") {
    user.currentSite = "https://core.example/two";
    expect(issuer()).toBeUndefined();
    user.currentSite = "https://core.example/one";
    expect(issuer()).toBe(recording.certificate.organization);
  }
  await player.setRootTrust(pin.root_fingerprint, false);
  expect(issuer()).toBeUndefined();
});
