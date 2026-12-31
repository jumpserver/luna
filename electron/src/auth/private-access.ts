import type { Stats } from "node:fs";
import type { PrivateEvent, PrivateOptions, PrivateSnapshot, TunnelCounters } from "../../../ui/shared/privateAccess";
import { spawn } from "node:child_process";
import { constants, unwatchFile, watchFile } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isIPv4 } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { CLIENT_PROTOCOL, decodeClientProtocolPayload } from "../shared/client-protocol";

const PROFILE = "/Library/Application Support/JumpServer/private-access.json";
export const HELPER = "/Library/PrivilegedHelperTools/org.jumpserver.private-access";
const LEASE = "/api/v1/authentication/private-access/lease/";

type Transport = (url: string, options: RequestInit) => Promise<Response>;
export interface Profile {
  direct_udp?: boolean;
  auth_origin: string;
  service_origin: string;
  vip: string;
  endpoint: string;
  client_pool: string;
  server_public_key: string;
}
interface Helper {
  read: () => Promise<unknown>;
  status?: () => Promise<TunnelCounters | undefined>;
  apply: (grant: { address: string; ttl_seconds: number; direct_udp?: boolean }) => Promise<void>;
  close: () => void | Promise<void>;
}
interface Connection {
  id: symbol;
  stop: AbortController;
  probe?: { at: number; result: Promise<number | null> };
  owner: string;
  helper: Helper;
  bearer: string;
  publicKey?: string;
  started: number;
  direct: boolean;
  supportsStatus: boolean;
  retryCount: number;
  sample?: { at: number; result: Promise<TunnelCounters | undefined> };
  lease?: { id: string; address: string };
  timer?: NodeJS.Timeout;
  activated: boolean;
  expires: number;
  lost: () => void;
}

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid private access configuration or lease");
}

// Use server time and a monotonic deadline. Deduct the full round trip,
// including for older issuers that provide HTTP Date but no relative lifetime.
function leaseDeadline(seconds: unknown, expiry: string, date: string | null, started: number) {
  const absolute = Date.parse(expiry);
  requireValid(Number.isFinite(absolute));
  if (seconds !== undefined) {
    requireValid(typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= 300);
    return started + seconds * 1000;
  }
  const server = Date.parse(date ?? "");
  if (Number.isFinite(server)) return started + absolute - server;
  const remaining = absolute - Date.now();
  // Old proxies may omit Date. Tolerate small skew without granting > 300s.
  requireValid(remaining <= 305_000);
  return performance.now() + Math.min(remaining, 300_000);
}

async function bounded(operation: Promise<void>, timeout: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Private access renewal timed out")), timeout);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function keyValid(key: unknown): key is string {
  if (typeof key !== "string" || key.length !== 44) return false;
  const bytes = Buffer.from(key, "base64");
  return bytes.length === 32 && bytes.some(Boolean) && bytes.toString("base64") === key;
}

function inPool(pool: string, ip: string, hostsOnly = false) {
  if (!isIPv4(ip)) return false;
  const [network, bits] = pool.split("/");
  const size = 2 ** (32 - Number(bits));
  const addr = ip.split(".").map(Number);
  const net = network.split(".").map(Number);
  const offset = addr[3] - net[3];
  if (!addr.slice(0, 3).every((octet, i) => octet === net[i])) return false;
  return hostsOnly ? offset > 0 && offset < size - 1 : offset >= 0 && offset < size;
}

export function validateProfile(profile: Profile) {
  const { auth_origin, service_origin, vip, client_pool, endpoint, server_public_key } = profile;
  requireValid(profile.direct_udp === undefined || typeof profile.direct_udp === "boolean");
  const auth = new URL(auth_origin);
  requireValid(
    auth.protocol === "https:" && auth.origin === auth_origin && !auth.port && auth_origin !== service_origin
  );
  const [network, prefix] = client_pool.split("/");
  const bits = Number(prefix);
  requireValid(
    isIPv4(network) && client_pool === `${network}/${bits}` && Number.isInteger(bits) && bits >= 24 && bits <= 30
  );
  const [a, b, , last] = network.split(".").map(Number);
  requireValid(
    (a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)) &&
      last % 2 ** (32 - bits) === 0 &&
      inPool(client_pool, vip, true) &&
      service_origin === `https://${vip}`
  );
  const [ip, port] = endpoint.split(":");
  const [first, second] = ip.split(".").map(Number);
  requireValid(
    isIPv4(ip) &&
      first > 0 &&
      first < 224 &&
      first !== 127 &&
      !(first === 169 && second === 254) &&
      Number.isInteger(Number(port)) &&
      Number(port) > 0 &&
      Number(port) <= 65535 &&
      endpoint === `${ip}:${Number(port)}` &&
      !inPool(client_pool, ip) &&
      keyValid(server_public_key)
  );
}

export async function installedProfile(): Promise<Profile | undefined> {
  if (process.platform !== "darwin") return;
  const file = await open(PROFILE, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!file) return;
  try {
    const dir = await lstat(path.dirname(PROFILE));
    const info = await file.stat();
    requireValid(
      dir.isDirectory() &&
        !dir.uid &&
        !(dir.mode & 0o022) &&
        !info.uid &&
        info.isFile() &&
        !(info.mode & 0o022) &&
        info.size <= 64 * 1024
    );
    const profile = JSON.parse(await file.readFile("utf8"));
    validateProfile(profile);
    return profile;
  } finally {
    await file.close();
  }
}

// Fixed, administrator-installed helper. No shell, renderer arguments, OAuth
// credentials or server-selected routes ever cross the privilege boundary.
function startHelper(onStop: () => void): Helper {
  const child = spawn("/usr/bin/sudo", ["-n", "--", HELPER, "serve"], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }
  });
  child.once("error", onStop);
  child.once("exit", onStop);
  child.stdin.on("error", onStop);
  // A Mac app can be moved to Trash while still running. Fail closed if
  // this executable disappears or is replaced, even if the window is hidden.
  const watchExecutable = (now: Stats, before: Stats) => {
    if (!now.nlink || now.ino !== before.ino || now.dev !== before.dev) onStop();
  };
  watchFile(process.execPath, { interval: 3000, persistent: false }, watchExecutable);
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => {
      unwatchFile(process.execPath, watchExecutable);
      resolve();
    })
  );
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => {
    const result = await lines.next();
    if (result.done || result.value.length > 1024) throw new Error("Private access helper unavailable");
    return JSON.parse(result.value);
  };
  // One request per reply. Do not let telemetry steal a lease acknowledgement.
  let pending: Promise<void> = Promise.resolve();
  const request = (payload: unknown) => {
    const reply = pending.then(async () => {
      if (!child.stdin.writable) throw new Error("Private access helper unavailable");
      child.stdin.write(`${JSON.stringify(payload)}\n`);
      return read();
    });
    pending = reply.then(
      () => {},
      () => {}
    );
    return reply;
  };
  return {
    read,
    async apply(grant) {
      requireValid((await request(grant)).ready === true);
    },
    async status() {
      const { rx, tx, handshake } = await request({ status: true });
      if (![rx, tx, handshake].every((v) => Number.isSafeInteger(v) && v >= 0)) return;
      return { rx, tx, handshake };
    },
    close() {
      child.stdin.end();
      return bounded(closed, 3000);
    }
  };
}

// ponytail: a single macOS helper owns one site route. A second private
// account needs its own isolated network context before parallel activation.
// The tunnel targets JumpGate container listeners. Never use a public port
// or host from a smart endpoint, a deep link or the site's NAT configuration.
function privatePort(protocol: string | undefined): number {
  if (!protocol) return 0;
  if (["ssh", "sftp", "telnet"].includes(protocol)) return 2222;
  if (["http", "https", "web_proxy"].includes(protocol)) return 5001;
  if (["vnc", "svnc"].includes(protocol)) return 15900;
  if (
    [
      "mysql",
      "mariadb",
      "postgresql",
      "redis",
      "sqlserver",
      "oracle",
      "mongodb",
      "dameng",
      "db2",
      "clickhouse",
      "oceanbase"
    ].includes(protocol)
  )
    return 5525;
  return 0;
}

// RDP files may be signed by Core. Check destinations without changing a byte.
function validateRdp(content: unknown, vip: string) {
  requireValid(typeof content === "string" && !content.includes("\0"));
  let primary = 0;
  for (const raw of content.split(/[\r\n]+/)) {
    const line = raw.trim().toLowerCase();
    const key = line.split(":", 1)[0].trim();
    if (key === "full address" || key === "alternate full address") {
      requireValid(line === `${key}:s:${vip}:3389`);
      if (key === "full address") primary++;
    }
    if (key === "server port") requireValid(line === "server port:i:3389");
    if (key === "gatewayhostname") requireValid(line === "gatewayhostname:s:");
  }
  requireValid(primary === 1);
}

class TemporaryGatewayError extends Error {}

export class PrivateAccess {
  options: PrivateOptions;
  private readonly events: PrivateSnapshot["events"] = [];

  private record(kind: PrivateEvent) {
    this.events.unshift({ kind, at: Date.now() });
    if (this.events.length > 40) this.events.pop();
  }

  async snapshot(): Promise<Omit<PrivateSnapshot, "available" | "managed"> | undefined> {
    const c = this.current;
    let counters: TunnelCounters | undefined;
    if (c?.activated && c.supportsStatus && c.helper.status && this.active(c.owner)) {
      if (!c.sample || performance.now() - c.sample.at >= 1500) {
        const result = c.helper.status().catch(() => undefined);
        c.sample = { at: performance.now(), result };
      }
      const sample = c.sample;
      counters = await Promise.race([sample.result, delay(1000).then(() => undefined)]);
    }
    if (c !== this.current) return;
    const live = c?.activated && this.active(c.owner);
    return {
      issuer: this.profile.auth_origin,
      origin: this.profile.service_origin,
      endpoint: this.profile.endpoint,
      pool: this.profile.client_pool,
      address: live ? c.lease?.address : undefined,
      direct: live ? c.direct : undefined,
      started: live ? c.started : undefined,
      status: live ? (c.retryCount ? "retrying" : "connected") : c && !c.activated ? "connecting" : "offline",
      remaining: live ? Math.max(0, Math.floor((c.expires - performance.now()) / 1000)) : 0,
      options: { ...this.options },
      events: this.events.slice(),
      counters: live ? counters : undefined
    };
  }

  async checkIssuer() {
    try {
      const r = await this.fetch(`${this.profile.auth_origin}/api/v1/settings/client/compatibility/`, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(4000)
      });
      await r.body?.cancel();
      return r.status === 200;
    } catch {
      return false;
    }
  }

  private current?: Connection;
  constructor(
    readonly profile: Profile,
    private readonly fetch: Transport,
    private readonly helper = startHelper
  ) {
    validateProfile(profile);
    this.options = { auto: false, retry: true, direct: profile.direct_udp === true };
  }

  matches(site: string) {
    return site === this.profile.auth_origin || site === this.profile.service_origin;
  }

  get busy() {
    return Boolean(this.current);
  }

  connectedSite() {
    const current = this.current;
    if (!current?.activated || !this.active(current.owner)) return;
    return {
      id: current.id,
      owner: current.owner,
      origin: this.profile.service_origin,
      address: current.lease?.address
    };
  }

  // A short burst on the pinned, direct HTTPS partition estimates the
  // private gateway round trip. Never probe renderer-supplied hosts or
  // refresh the lease from a status check. Coalesce menu and footer reads.
  async latency(owner: string) {
    const connection = this.current;
    if (!connection?.activated || !this.active(owner)) return;
    const now = performance.now();
    if (!connection.probe || now - connection.probe.at >= 3000) {
      connection.probe = { at: now, result: this.measure(connection).catch(() => null) };
    }
    const milliseconds = await connection.probe.result;
    if (this.current === connection && this.active(owner)) return { milliseconds };
  }

  private async measure(connection: Connection) {
    const signal = AbortSignal.any([connection.stop.signal, AbortSignal.timeout(2500)]);
    const samples: number[] = [];
    for (let i = 0; i < 3; i++) {
      signal.throwIfAborted();
      if (!this.active(connection.owner)) throw new Error("Private session ended");
      const start = performance.now();
      const response = await this.fetch(`${this.profile.service_origin}/web/health/`, {
        method: "GET",
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal
      });
      samples.push(performance.now() - start);
      await response.body?.cancel();
      if (response.status !== 200) throw new Error("Private gateway unavailable");
    }
    return Math.max(1, Math.round(samples.sort((a, b) => a - b)[1]));
  }

  active(owner: string) {
    const current = this.current;
    return !!current && current.owner === owner && !!current.lease && current.expires > performance.now();
  }

  clientUrl(owner: string, raw: string, expectedTokenId?: string) {
    requireValid(this.active(owner) && this.current?.activated);
    const payload = decodeClientProtocolPayload(raw);
    requireValid(
      typeof payload.token?.id === "string" &&
        payload.token.id.length > 0 &&
        (!expectedTokenId || payload.token.id === expectedTokenId)
    );
    const rdp = payload.protocol === "rdp";
    const port = rdp ? 3389 : privatePort(payload.protocol);
    requireValid(port > 0);
    if (rdp) validateRdp(payload.file?.content, this.profile.vip);
    else requireValid(!payload.file?.content);
    payload.endpoint = { host: this.profile.vip, port };
    payload.site_url = this.profile.service_origin;
    return `${CLIENT_PROTOCOL}://${Buffer.from(JSON.stringify(payload)).toString("base64")}`;
  }

  activate(owner: string) {
    if (!this.active(owner)) return false;
    if (!this.current!.activated) this.record("up");
    this.current!.activated = true;
    return true;
  }

  cancelPending() {
    if (this.current && !this.current.activated) void this.close(this.current.owner);
  }

  async close(owner: string) {
    const connection = this.current;
    if (connection?.owner !== owner) return;
    this.current = undefined;
    this.record("closed");
    clearTimeout(connection.timer);
    connection.stop.abort();
    // Cleanup cannot wait forever for sudo. The helper also enforces an
    // independent deadline and holds the install lock until the route is gone.
    const stopped = Promise.resolve(connection.helper.close()).catch(() => {});
    if (connection.publicKey) {
      try {
        await this.fetch(this.profile.auth_origin + LEASE, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${connection.bearer}` },
          signal: AbortSignal.timeout(3000),
          redirect: "manual"
        });
      } catch {
        // Core and the gateway also enforce short expiry independently.
      }
    }
    await stopped;
  }

  async open(owner: string, bearer: string, fresh: () => Promise<string>, lost: () => void) {
    if (this.current) throw new Error("A private access session is already active");
    const connection: Connection = {
      id: Symbol("private connection"),
      started: Date.now(),
      direct: this.options.direct,
      supportsStatus: false,
      retryCount: 0,
      stop: new AbortController(),
      owner,
      bearer,
      lost,
      helper: this.helper(() => this.fail(connection)),
      activated: false,
      expires: 0
    };
    this.current = connection;
    this.record("opening");
    const timeout = AbortSignal.timeout(20_000);
    const establish = async () => {
      const reply = (await connection.helper.read()) as { public_key: string; control?: string };
      requireValid(this.current === connection && keyValid(reply.public_key));
      connection.supportsStatus = reply.control === "v1";
      if (!connection.supportsStatus && connection.direct !== !!this.profile.direct_udp)
        throw new Error("Update the private access helper first");
      connection.publicKey = reply.public_key;
      await this.grant(connection, fresh);
      // The host's peer list is refreshed asynchronously. Wait for a TLS
      // response before sending the first authenticated business requests.
      while (this.current === connection && !timeout.aborted) {
        try {
          const res = await this.fetch(`${this.profile.service_origin}/api/v1/settings/client/compatibility/`, {
            signal: AbortSignal.any([connection.stop.signal, AbortSignal.timeout(2000)]),
            cache: "no-store",
            redirect: "manual"
          });
          await res.body?.cancel();
          if (res.ok && this.active(owner) && this.current === connection) return;
        } catch {
          /* WireGuard handshake pending */
        }
        await delay(250, undefined, { signal: timeout });
      }
      throw new Error("Private service unavailable");
    };
    try {
      await Promise.race([
        establish(),
        new Promise<never>((_, reject) => {
          timeout.addEventListener("abort", () => reject(new Error("Private connection timed out")), { once: true });
        })
      ]);
    } catch (error) {
      if (this.current === connection) {
        this.record("failed");
        await this.close(owner);
      }
      throw error;
    }
  }

  private fail(connection: Connection) {
    if (this.current !== connection) return;
    void this.close(connection.owner);
    connection.lost();
  }

  private async renew(connection: Connection, fresh: () => Promise<string>) {
    if (this.current !== connection) return;
    const remaining = connection.expires - performance.now();
    if (!connection.activated || remaining <= 0) {
      this.record("expired");
      return this.fail(connection);
    }
    if (connection.retryCount && !this.options.retry) {
      this.record("failed");
      return this.fail(connection);
    }
    try {
      await bounded(
        (async () => {
          const bearer = await fresh();
          if (this.current !== connection) return;
          requireValid(this.active(connection.owner));
          connection.bearer = bearer;
          await this.grant(connection, fresh);
        })(),
        Math.min(15_000, remaining)
      );
    } catch (error) {
      if (this.current !== connection) return;
      const retryMs = Math.min(15000, 2000 * 2 ** connection.retryCount);
      // A retry may not outlive the existing local grant. Invalid grants,
      // auth failures, helper errors and revocations always fail closed.
      if (
        error instanceof TemporaryGatewayError &&
        this.options.retry &&
        connection.expires - performance.now() > retryMs + 1000
      ) {
        connection.retryCount++;
        this.record("retry");
        connection.timer = setTimeout(() => void this.renew(connection, fresh), retryMs);
        connection.timer.unref();
        return;
      }
      this.record(connection.expires <= performance.now() ? "expired" : "failed");
      this.fail(connection);
    }
  }

  private async grant(connection: Connection, fresh: () => Promise<string>) {
    const p = this.profile;
    const started = performance.now();
    const res = await this.fetch(p.auth_origin + LEASE, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.any([connection.stop.signal, AbortSignal.timeout(6000)]),
      headers: { Authorization: `Bearer ${connection.bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({ public_key: connection.publicKey })
    }).catch((error) => {
      if (connection.stop.signal.aborted) throw error;
      throw new TemporaryGatewayError();
    });
    if (res.status >= 500 && res.status <= 599) throw new TemporaryGatewayError();
    if (!res.ok) {
      this.record("denied");
      throw new Error(`Private access denied (${res.status})`);
    }
    const grant = (await res.json()) as Record<string, unknown>;
    const { allowed_ips, address, lease_id, expires_at } = grant;
    requireValid(
      this.current === connection &&
        typeof address === "string" &&
        typeof expires_at === "string" &&
        typeof lease_id === "string" &&
        lease_id.length > 0 &&
        grant.service_url === p.service_origin &&
        grant.endpoint === p.endpoint &&
        grant.server_public_key === p.server_public_key &&
        Array.isArray(allowed_ips) &&
        allowed_ips.length === 1 &&
        allowed_ips[0] === `${p.vip}/32` &&
        address.endsWith("/32") &&
        inPool(p.client_pool, address.slice(0, -3), true) &&
        address !== allowed_ips[0]
    );
    if (connection.lease) requireValid(connection.lease.id === lease_id && connection.lease.address === address);
    const expires = leaseDeadline(grant.ttl_seconds, expires_at, res.headers.get("date"), started);
    const ttl = Math.floor((expires - performance.now()) / 1000);
    requireValid(ttl >= 1 && ttl <= 300);
    const first = !connection.lease;
    if (!first) requireValid(this.active(connection.owner));
    const mode =
      first && connection.supportsStatus && connection.direct !== !!p.direct_udp
        ? { direct_udp: connection.direct }
        : {};
    await bounded(connection.helper.apply({ address, ttl_seconds: ttl, ...mode }), Math.min(5000, ttl * 1000));
    if (!first) requireValid(this.active(connection.owner));
    requireValid(this.current === connection && expires > performance.now());
    connection.lease = { id: lease_id, address };
    connection.expires = expires;
    connection.retryCount = 0;
    if (!first) this.record("renew");
    connection.timer = setTimeout(
      () => void this.renew(connection, fresh),
      Math.max(500, Math.floor((expires - performance.now()) / 3))
    );
    connection.timer.unref();
  }
}
