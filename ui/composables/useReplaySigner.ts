import type { ComputedRef } from "vue";
import type { PublicSettings } from "~/composables/useApiRequest";
import type { ReplaySignature } from "#online-player/types";
import { createSharedComposable, useEventListener } from "@vueuse/core";
import { computed, shallowReactive, shallowRef, watch } from "vue";
import { isReplayDigest } from "#online-player/utils/replay";
import { desktopInvoke } from "~/shared/desktop/bridge";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { getWebSitePrefix, isDesktopRuntime } from "~/utils/runtime";

type SigningKey = NonNullable<PublicSettings["REPLAY_SIGNING_KEY"]>;
type Pins = NonNullable<PublicSettings["REPLAY_SIGNING_CERTIFICATES"]>;
type SiteSigner = Partial<SigningKey> & { site: string; certificates?: Pins };
type TrustRetry = "refresh" | { remove: string };

// Core keeps microseconds and the recorder may emit nanoseconds. Preserve
// the fraction separately so a date just past retirement cannot round down.
function signingTime(raw?: string) {
  if (typeof raw !== "string") return;
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))? ?(Z|[+-]\d{2}:?\d{2})$/.exec(raw);
  if (!match) return;
  const [, date, clock, fraction = "", zone] = match;
  const wall = `${date}T${clock}`;
  const utc = Date.parse(`${wall}${zone}`);
  if (!Number.isFinite(utc) || new Date(`${wall}Z`).toISOString().slice(0, 19) !== wall) return;
  return { utc, nanos: Number(fraction.padEnd(9, "0")) };
}

function coversSession(retiredAt: string | null | undefined, signature: ReplaySignature) {
  // Only an explicit null designates a current certificate. Old saved pins
  // without a retirement policy need a fresh site configuration.
  if (retiredAt === null) return true;
  if (signature.status !== "matched") return false;
  const started = signingTime(signature.session_start);
  const retired = signingTime(retiredAt);
  if (!started || !retired) return false;
  return started.utc < retired.utc || (started.utc === retired.utc && started.nanos <= retired.nanos);
}

// Neither concurrent response is known to be newer. Until a fresh read
// succeeds, keep only the trust both allow, including any retirement cutoff.
function sharedPins(current: SiteSigner | null, incoming: SiteSigner | null): SiteSigner | null {
  if (!Array.isArray(current?.certificates) || !incoming?.certificates) return null;
  const existing = new Map(current.certificates.map((pin) => [pin?.fingerprint, pin]));
  const certificates: Pins = [];
  for (const pin of incoming.certificates) {
    const other = existing.get(pin.fingerprint);
    if (other?.root_fingerprint !== pin.root_fingerprint) continue;
    if (other.retired_at === null || other.retired_at === pin.retired_at) certificates.push(pin);
    else if (pin.retired_at === null) certificates.push(other);
  }
  return { site: incoming.site, certificates };
}

// Hold the same-site lock only while comparing and saving local state.
async function withLock<R>(target: string, persist: () => R, unavailable: () => false) {
  try {
    if (typeof window === "undefined") return persist();
    const locks = window.navigator?.locks;
    return locks?.request ? await locks.request(target, persist) : unavailable();
  } catch {
    return unavailable();
  }
}

// Reset on every failed read and check ownership on both reads and writes.
function useTrustRecord<T extends { site: string }>(name: string, site: ComputedRef<string>) {
  const key = computed(() => `jumpserver-client:${name}:${site.value}`);
  const record = shallowRef<T | null>(null);
  // Another window can change trust before a retry. Keep the operation only.
  const pending = shallowReactive(new Map<string, TrustRetry>());
  const failed = computed(() => pending.has(key.value));
  const current = computed<T | null>(() => (!failed.value && record.value?.site === site.value ? record.value : null));
  let revision = 0;
  let changes = 0;
  function read() {
    try {
      return typeof window === "undefined" ? null : window.localStorage.getItem(key.value);
    } catch {
      return undefined;
    }
  }
  function load(raw = read()): T | null {
    changes++;
    try {
      if (typeof window !== "undefined") record.value = JSON.parse(raw ?? "null");
    } catch {
      record.value = null;
    }
    return record.value?.site === site.value ? record.value : null;
  }
  watch(
    key,
    () => {
      revision++;
      load();
    },
    { immediate: true, flush: "sync" }
  );
  useEventListener("storage", (event) => {
    if (event.key === null || event.key === key.value) load();
  });
  function save(value: T | null, retry: TrustRetry | null = "refresh") {
    if (value && value.site !== site.value) return false;
    const target = key.value;
    try {
      if (typeof window !== "undefined") {
        if (value) window.localStorage.setItem(target, JSON.stringify(value));
        else window.localStorage.removeItem(target);
      }
      record.value = value;
      pending.delete(target);
      return true;
    } catch {
      // A failed import grants nothing. A failed revocation or rotation must
      // also stop the old record being used on reload, even when storage is full.
      if (!retry) return false;
      pending.set(target, retry);
      record.value = null;
      try {
        window.localStorage.removeItem(target);
      } catch {
        // Keep the site blocked and the retry action visible.
      }
      return false;
    }
  }
  // Queue the operation, never a snapshot of the other roots. A storage
  // event from a peer may arrive after we have acquired the lock.
  function edit(change: (latest: T | null) => T, remove?: string) {
    const target = key.value;
    const started = revision;
    function unavailable(): false {
      if (started === revision && remove && !pending.has(target)) {
        pending.set(target, { remove });
        record.value = null;
      }
      return false;
    }
    function persist() {
      if (started !== revision) return false;
      const previous = pending.get(target);
      if (previous && (previous === "refresh" || previous.remove !== remove)) return false;
      const latest = read();
      if (latest === undefined) return unavailable();
      return save(change(load(latest)), remove ? { remove } : null);
    }
    return withLock(target, persist, unavailable);
  }
  // Track context changes separately from writes made by another window.
  function beginUpdate(isCurrent = () => true) {
    return { revision: ++revision, changes, key: key.value, before: read(), isCurrent };
  }
  function update(
    request: ReturnType<typeof beginUpdate>,
    value: T | null,
    restrict: (a: T | null, b: T | null) => T | null
  ) {
    const active = () => request.revision === revision && request.isCurrent();
    function unavailable(): false {
      if (active()) {
        pending.set(key.value, "refresh");
        record.value = null;
      }
      return false;
    }
    function persist() {
      if (!active()) return false;
      const latest = read();
      if (request.before === undefined || latest === undefined) return unavailable();
      const changed = request.changes !== changes || request.before !== latest;
      if (changed && latest !== (value && JSON.stringify(value))) {
        return save(restrict(load(latest), value)) ? "conflict" : false;
      }
      return save(value);
    }
    return withLock(request.key, persist, unavailable);
  }
  return { current, failed, edit, beginUpdate, update, pendingChange: () => pending.get(key.value) };
}

// Never learn a trust anchor from a recording. Site pins and roots explicitly
// imported by the operator have independent lifetimes.
export const useReplaySigner = createSharedComposable(() => {
  const user = useUserInfoStore();
  const site = computed(() => {
    const address = isDesktopRuntime() ? user.currentSite : (globalThis.location?.origin || "") + getWebSitePrefix();
    try {
      const url = new URL(address);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "";
      const { pathname } = url;
      let end = pathname.length;
      while (end > 0 && pathname[end - 1] === "/") end--;
      return url.origin + pathname.slice(0, end);
    } catch {
      return "";
    }
  });
  const saved = useTrustRecord<SiteSigner>("replay-signer", site);
  const rootSite = computed(() => site.value || "offline");
  const manual = useTrustRecord<{ site: string; fingerprints: string[] }>("replay-roots", rootSite);
  const roots = computed(() => {
    const fingerprints = manual.current.value?.fingerprints;
    return Array.isArray(fingerprints) ? fingerprints.filter(isReplayDigest) : [];
  });

  async function rememberSigner(
    key: PublicSettings["REPLAY_SIGNING_KEY"],
    certificates: Pins = [],
    request = saved.beginUpdate()
  ) {
    const target = site.value;
    if (!target.startsWith("https://")) return;
    if (isDesktopRuntime()) {
      const origin = new URL(target).origin;
      const policy = await desktopInvoke<{
        origin: string;
        verifyCertificate: boolean;
        certificateVerified: boolean | null;
      }>("site_certificate_policy", { site: origin }).catch(() => null);
      if (policy?.origin !== origin || !policy.verifyCertificate || policy.certificateVerified !== true) return;
    }
    const issuer = typeof key?.issuer === "string" && key.issuer.trim();
    const legacy = issuer && isReplayDigest(key?.key_id) ? { key_id: key.key_id, issuer } : null;
    const pins = Array.isArray(certificates)
      ? certificates.filter((pin) => isReplayDigest(pin?.fingerprint) && isReplayDigest(pin?.root_fingerprint))
      : [];
    return saved.update(
      request,
      legacy || pins.length ? { site: target, ...legacy, certificates: pins } : null,
      sharedPins
    );
  }

  function hasRoot(fingerprint: string) {
    return isReplayDigest(fingerprint) && roots.value.includes(fingerprint);
  }

  async function setRootTrust(fingerprint: string, trust: boolean) {
    if (!isReplayDigest(fingerprint)) return false;
    return manual.edit(
      (record) => {
        const latest = record?.fingerprints;
        const others = Array.isArray(latest)
          ? latest.filter((root) => isReplayDigest(root) && root !== fingerprint)
          : [];
        return { site: rootSite.value, fingerprints: trust ? [...others, fingerprint] : others };
      },
      trust ? undefined : fingerprint
    );
  }

  async function retryRootSave() {
    const pending = manual.pendingChange();
    return !!pending && pending !== "refresh" && setRootTrust(pending.remove, false);
  }

  function offlineSignature(signature?: ReplaySignature): ReplaySignature {
    if (!signature) return { status: "unsigned" };
    if (signature.status !== "matched" && signature.status !== "modified") return signature;
    const key = site.value.startsWith("https://") ? saved.current.value : null;
    const cert = signature.certificate;
    if (cert) {
      const pinned =
        Array.isArray(key?.certificates) &&
        key.certificates.some(
          (pin) =>
            pin?.fingerprint === cert.fingerprint &&
            pin.root_fingerprint === cert.root_fingerprint &&
            coversSession(pin.retired_at, signature)
        );
      return { ...signature, issuer: pinned || hasRoot(cert.root_fingerprint) ? cert.organization : undefined };
    }
    const trusted = key && isReplayDigest(key.key_id) && key.key_id === signature.key_id;
    return { ...signature, issuer: trusted && typeof key.issuer === "string" ? key.issuer.trim() : undefined };
  }

  return {
    beginSignerRefresh: saved.beginUpdate,
    rememberSigner,
    offlineSignature,
    hasRoot,
    setRootTrust,
    site,
    siteSaveFailed: saved.failed,
    rootSaveFailed: manual.failed,
    retryRootSave
  };
});
