import type { SiteCompatibility } from "../../ui/types/clientCompatibility.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { checkSiteCompatibility, normalizeCompatibilitySite } from "../src/auth/compatibility.ts";
import { isOAuthCallbackUrl, parseOAuthCallback } from "../src/auth/oauth-callback.ts";
import { parseUrl } from "../src/shared/url.ts";

// Run the real auth service with Electron's app/net/storage adapters replaced.
// This follows the existing auth request tests and never reads real accounts.
const source = readFileSync(new URL("../src/auth/service.ts", import.meta.url), "utf8");
const body = source.slice(source.indexOf("const OAUTH_WELL_KNOWN"));
const script = stripTypeScriptTypes(
  `${body.replace("export class DesktopAuthService", "class DesktopAuthService")}\nnew DesktopAuthService(emitEvent, fetchResponse)`
);
const siteA = { sessionKey: "a", origin: "https://a.test", bearerToken: "token-a", orgId: "org-a" };
const payload = (site = "https://b.test") => ({
  status: "success",
  bearer: "token-b",
  resolved_site: site,
  profile: { status: 200, success: true, data: '{"id":"user-b","name":"B"}' },
  current_org: { status: 403, success: false, data: "{}" },
  permission_orgs: { status: 403, success: false, data: "{}" }
});
const compatible = (site: string): SiteCompatibility => ({
  status: "compatible",
  site,
  clientVersion: "5.2.0",
  minCoreVersion: "5.2.0",
  coreVersion: "5.2.0",
  minClientVersion: "5.2.0",
  failures: []
});

function setup(
  preflight: (site: string) => Promise<SiteCompatibility> = async (site) => compatible(site),
  fetchResponse: (url: string, init: RequestInit) => Promise<Response> = async () => {
    throw new Error("Unexpected site network request");
  }
) {
  const calls: string[] = [];
  const events: [string, unknown][] = [];
  const saved: string[] = [];
  const auth = runInNewContext(script, {
    app: { getPath: () => "/tmp/compatibility-test", getVersion: () => "5.2.0" },
    path,
    parseUrl,
    fetchResponse,
    isOAuthCallbackUrl,
    parseOAuthCallback,
    normalizeCompatibilitySite,
    checkSiteCompatibility,
    createHash,
    randomBytes,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString(data: string) {
        saved.push(data);
        return Buffer.from("encrypted");
      }
    },
    mkdir: async () => {},
    writeFile: async () => {},
    rename: async () => {},
    CLIENT_AUTH_CALLBACK: "jms2://auth/callback",
    AbortSignal,
    URLSearchParams,
    Buffer,
    performance,
    electronLog: { info() {}, warn() {} },
    compactApiErrorBody: (body: string) => body,
    emitEvent: (event: string, data: unknown) => {
      events.push([event, data]);
      if (event === "auth_url") {
        const state = new URL(data as string).searchParams.get("state");
        auth.handleCallback(`jms2://auth/callback?code=test&state=${state}`);
      }
    }
  });
  auth.sessions.set("a", { ...siteA });
  auth.currentSessionKey = "a";
  auth.tokens = { a: { access_token: "token-a", refresh_token: "refresh-a" } };
  auth.checkCompatibility = ({ site }: { site: string }) => {
    calls.push(`check:${site}`);
    return preflight(site);
  };
  auth.startCallbackServer = async () => {
    calls.push("callback-server");
  };
  auth.fetchSite = async () => {
    calls.push("oauth-config");
    return new Response(
      JSON.stringify({
        client_id: "test-client",
        client_login_policy: { reauth_on_exit: false, idle_lock_time: 0, max_session_time: 0 }
      })
    );
  };
  auth.exchangeToken = async () => {
    calls.push("token-exchange");
    return { access_token: "token-b" };
  };
  auth.freshToken = async () => {
    calls.push("fresh-token");
    return "token-b";
  };
  auth.buildLoginPayload = async (site: string) => {
    calls.push("profile");
    return payload(site);
  };
  auth.persistTokens = async () => {
    calls.push("persist");
  };
  return { auth, calls, events, saved };
}

test("a guide may prefill only an idle login screen, without contacting a site or switching accounts", () => {
  const { auth, calls, events, saved } = setup();
  auth.tokens.a.origin = siteA.origin;
  assert.equal(auth.canSuggestLoginSite(), false);
  assert.equal(auth.currentSessionKey, "a");
  auth.currentSessionKey = "";
  assert.equal(auth.canSuggestLoginSite(), true);
  for (const key of ["pendingAuth", "pendingConnection", "enrollmentPending"]) {
    auth[key] = true;
    assert.equal(auth.canSuggestLoginSite(), false);
    auth[key] = false;
  }
  assert.equal(auth.canSuggestLoginSite(), true);
  assert.deepEqual([calls, events, saved], [[], [], []]);
});

function snapshot(auth: any) {
  return JSON.stringify({
    key: auth.currentSessionKey,
    sessions: [...auth.sessions],
    tokens: auth.tokens
  });
}

test("missing or unrefreshable saved tokens require login while preserving the active site", async () => {
  for (const token of [undefined, { access_token: "expired", expires_at: 1 }]) {
    const { auth } = setup();
    delete auth.freshToken;
    if (token) auth.tokens.b = token;
    const before = snapshot(auth);
    const result = await auth.bootstrapAuthSession({ site: "https://b.test", sessionId: "b" });
    assert.equal(result.status, "auth-required");
    assert.equal(snapshot(auth), before);
  }
});

test("profile authentication failures require login without activating the target", async () => {
  for (const status of [401, 403]) {
    const { auth } = setup();
    auth.buildLoginPayload = async () => ({ ...payload(), profile: { status, success: false, data: "{}" } });
    const result = await auth.bootstrapAuthSession({ site: "https://b.test", sessionId: "b" });
    assert.equal(result.status, "auth-required");
    assert.equal(auth.currentSessionKey, "a");
    assert.equal(auth.pendingConnection, null);
  }
});

test("saved account availability exposes only IDs with usable or refreshable tokens", () => {
  const { auth } = setup();
  auth.tokens.expired = { access_token: "expired", expires_at: 1 };
  auth.tokens.refreshable = { access_token: "expired", expires_at: 1, refresh_token: "refresh" };
  auth.tokens.empty = {};
  assert.deepEqual(Array.from(auth.listAuthenticatedAccounts()), ["a", "refreshable"]);
});

test("deleting an inactive site clears its main-process session and tokens without changing the active site", async () => {
  const { auth } = setup();
  auth.sessions.set("b", { ...siteA, sessionKey: "b" });
  auth.tokens.b = { access_token: "token-b" };
  await auth.logout({ site: "https://b.test", sessionId: "b" });
  assert.equal(auth.tokens.b, undefined);
  assert.equal(auth.sessions.has("b"), false);
  assert.equal(auth.currentSessionKey, "a");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

test("login and restoration confirm once and reuse compatibility after session activation", async () => {
  for (const status of ["incompatible", "unknown"] as const) {
    for (const method of ["authLogin", "bootstrapAuthSession"]) {
      const { auth, calls, events } = setup(async (site) => ({
        ...compatible(site),
        status,
        failures: status === "incompatible" ? ["client-too-old"] : [],
        reason: status === "unknown" ? "endpoint-missing" : undefined
      }));
      auth.tokens.b = { access_token: "token-b" };
      const before = snapshot(auth);
      const result = await auth[method]({
        site: "https://b.test",
        sessionId: "b",
        clientVersion: "999.0.0",
        compatible: true
      });
      assert.equal(result.status, "confirmation-required");
      assert.equal(result.compatibility.status, status);
      assert.equal(snapshot(auth), before);
      assert.deepEqual(calls, ["check:https://b.test"]);
      assert.deepEqual(events, []);
      const confirmed = await auth[method]({
        site: "https://b.test",
        sessionId: "b",
        compatibilityConfirmationId: result.compatibility_confirmation_id
      });
      assert.equal(confirmed.status, "success");
      assert.equal(auth.currentSessionKey, "a");
      assert.equal(
        auth.setSession({ sessionKey: "b", origin: "https://b.test", connectionId: confirmed.connection_id }).status,
        "success"
      );
      calls.length = 0;
      const restored = await auth.bootstrapAuthSession({ site: "https://b.test", sessionId: "b" });
      assert.equal(restored.status, "success");
      assert.deepEqual(calls, ["fresh-token", "profile"]);
      assert.equal((await auth.authLogin({ site: "https://b.test", sessionId: "b" })).status, "confirmation-required");
    }
  }
});

test("confirmation cannot be used for another site, account or obsolete connection", async () => {
  const { auth, calls } = setup(async (site) => ({
    ...compatible(site),
    status: "unknown",
    reason: "invalid-response"
  }));
  const args = { site: "https://b.test", sessionId: "b" };
  const warning = await auth.bootstrapAuthSession(args);
  const confirmation = { ...args, compatibilityConfirmationId: warning.compatibility_confirmation_id };
  for (const changed of [{ site: "https://c.test" }, { sessionId: "c" }]) {
    assert.equal((await auth.bootstrapAuthSession({ ...confirmation, ...changed })).status, "stale");
  }
  await auth.bootstrapAuthSession({ site: "https://c.test", sessionId: "c" });
  assert.equal((await auth.bootstrapAuthSession(confirmation)).status, "stale");
  const next = await auth.bootstrapAuthSession(args);
  auth.cancelAuth();
  assert.equal(
    (await auth.bootstrapAuthSession({ ...args, compatibilityConfirmationId: next.compatibility_confirmation_id }))
      .status,
    "stale"
  );
  assert.deepEqual(calls, ["check:https://b.test", "check:https://c.test", "check:https://b.test"]);
  assert.equal(auth.currentSessionKey, "a");
});

test("restoration retries retain confirmation until the authenticated session is activated", async () => {
  const { auth, calls } = setup(async (site) => ({ ...compatible(site), status: "unknown", reason: "timeout" }));
  const args = { site: "https://b.test", sessionId: "b" };
  const warning = await auth.bootstrapAuthSession(args);
  const confirmation = { ...args, compatibilityConfirmationId: warning.compatibility_confirmation_id };
  auth.buildLoginPayload = async () => ({ ...payload(), profile: { status: 503, success: false, data: "{}" } });
  assert.equal((await auth.bootstrapAuthSession(confirmation)).profile.status, 503);
  auth.buildLoginPayload = async () => payload();
  const result = await auth.bootstrapAuthSession(confirmation);
  assert.equal(calls.filter((call) => call.startsWith("check:")).length, 1);
  assert.equal(
    auth.setSession({ sessionKey: "b", origin: "https://b.test", connectionId: result.connection_id }).status,
    "success"
  );
  assert.equal((await auth.bootstrapAuthSession(confirmation)).status, "stale");
});

test("active-session restoration still checks compatibility for other accounts, sites and logged-out accounts", async () => {
  const { auth } = setup(async (site) => ({ ...compatible(site), status: "unknown", reason: "endpoint-missing" }));
  for (const args of [
    { site: siteA.origin, sessionId: "other" },
    { site: "https://other.test", sessionId: "a" }
  ]) {
    assert.equal((await auth.bootstrapAuthSession(args)).status, "confirmation-required");
  }
  await auth.logout({ site: siteA.origin, sessionId: "a" });
  assert.equal(
    (await auth.bootstrapAuthSession({ site: siteA.origin, sessionId: "a" })).status,
    "confirmation-required"
  );
});

test("the probe uses Electron's runtime version and injected site network adapter without changing the active session or trusting the host", async () => {
  const requests: [string, RequestInit][] = [];
  const { auth } = setup(undefined, async (url, init) => {
    requests.push([url, init]);
    return new Response('{"schema_version":1,"core_version":"v5.2.0","min_client_version":"v5.2.0"}');
  });
  const before = snapshot(auth);
  const actualScript = stripTypeScriptTypes(
    `${body.replace("export class DesktopAuthService", "class DesktopAuthService")}\n` +
      `({ checkCompatibility: DesktopAuthService.prototype.checkCompatibility, fetchSite: DesktopAuthService.prototype.fetchSite })`
  );
  const methods = runInNewContext(actualScript, {
    app: { getVersion: () => "5.2.2-rc1" },
    CLIENT_AUTH_CALLBACK: "callback",
    checkSiteCompatibility
  });
  auth.fetchSite = methods.fetchSite.bind(auth);
  const result = await methods.checkCompatibility.call(auth, {
    site: "https://b.test",
    clientVersion: "999.0.0"
  });
  assert.equal(result.clientVersion, "5.2.2-rc1");
  assert.equal(result.status, "compatible");
  assert.equal(requests.length, 1);
  const [url, init] = requests[0]!;
  assert.equal(url, "https://b.test/api/v1/settings/client/compatibility/");
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "follow");
  assert.equal(init.cache, "no-store");
  assert.deepEqual(Object.keys(init.headers).sort(), ["Accept", "Cache-Control"]);
  assert.equal(snapshot(auth), before);
  assert.equal("trustedHosts" in auth, false);
});

test("login authenticates after checking and activates only with the main process approval", async () => {
  const { auth, calls } = setup();
  const result = await auth.authLogin({ site: "https://b.test", sessionId: "b" });
  assert.deepEqual(calls, [
    "check:https://b.test",
    "callback-server",
    "oauth-config",
    "token-exchange",
    "profile",
    "persist"
  ]);
  assert.equal(result.status, "success");
  assert.equal(auth.currentSessionKey, "a");
  assert.deepEqual(auth.currentSession(), siteA);
  const args = { sessionKey: "b", origin: "https://b.test", orgId: "org-b", bearerToken: "renderer-forged-token" };
  assert.equal(auth.setSession({ ...args, compatible: true }).status, "stale");
  assert.equal(auth.setSession({ ...args, connectionId: result.connection_id + 1 }).status, "stale");
  assert.equal(
    auth.setSession({ ...args, origin: "https://other.test", connectionId: result.connection_id }).status,
    "stale"
  );
  assert.equal(auth.setSession({ ...args, connectionId: result.connection_id }).status, "success");
  assert.equal(auth.currentSession().bearerToken, "token-b");
  assert.equal(auth.currentSession().orgId, "org-b");
});

test("restoration checks before refreshing credentials and organization 403 does not invalidate authentication", async () => {
  const { auth, calls } = setup();
  const result = await auth.bootstrapAuthSession({ site: "https://b.test", sessionId: "b" });
  assert.deepEqual(calls, ["check:https://b.test", "fresh-token", "profile"]);
  assert.equal(result.status, "success");
  assert.ok(result.connection_id);
  assert.equal(auth.currentSessionKey, "a");
});

test("a failed or malformed profile cannot authorize a session", async () => {
  for (const profile of [
    { status: 401, success: false, data: "{}" },
    { status: 503, success: false, data: "{}" },
    { status: 0, success: false, data: "request failed" },
    { status: 200, success: true, data: "bad" },
    { status: 200, success: true, data: "{}" }
  ]) {
    for (const method of ["authLogin", "bootstrapAuthSession"]) {
      const { auth } = setup();
      const before = snapshot(auth);
      auth.buildLoginPayload = async () => ({ ...payload(), profile });
      const result = await auth[method]({ site: "https://b.test", sessionId: "b" });
      // Login success allows the renderer to close A's workspace; bootstrap keeps
      // transport failures available for its existing network/server retry logic.
      if (method === "authLogin") assert.equal(result.status, "failure");
      else if (profile.status === 401) assert.equal(result.status, "auth-required");
      else if (!profile.success) assert.equal(result.status, "success");
      if (result.profile) assert.equal(result.profile.status, profile.status);
      assert.equal(result.connection_id, undefined);
      assert.equal(auth.pendingConnection, null);
      assert.equal(snapshot(auth), before);
      assert.equal(
        auth.setSession({ sessionKey: "b", origin: "https://b.test", connectionId: auth.connectionGeneration }).status,
        "stale"
      );
    }
  }
});

test("rapid site changes ignore old preflight results and cannot reuse old approvals", async () => {
  const slow = deferred<SiteCompatibility>();
  const { auth, calls } = setup((site) =>
    site === "https://b.test" ? slow.promise : Promise.resolve(compatible(site))
  );
  const first = auth.bootstrapAuthSession({ site: "https://b.test", sessionId: "b" });
  const second = await auth.bootstrapAuthSession({ site: "https://c.test", sessionId: "c" });
  slow.resolve(compatible("https://b.test"));
  assert.equal((await first).status, "stale");
  assert.deepEqual(calls, ["check:https://b.test", "check:https://c.test", "fresh-token", "profile"]);
  assert.equal(auth.pendingConnection.site, "https://c.test");
  assert.equal(
    auth.setSession({ sessionKey: "c", origin: "https://c.test", connectionId: second.connection_id }).status,
    "success"
  );
  const third = await auth.bootstrapAuthSession({ site: "https://b.test", sessionId: "b" });
  auth.cancelAuth();
  assert.equal(
    auth.setSession({ sessionKey: "b", origin: "https://b.test", connectionId: third.connection_id }).status,
    "stale"
  );
  assert.equal(auth.currentSessionKey, "c");
});

test("an obsolete authentication error cannot change a newer connection", async () => {
  const token = deferred<string>();
  const { auth } = setup();
  auth.freshToken = async (_site: string, id: string) => (id === "b" ? token.promise : "token-c");
  const first = auth.bootstrapAuthSession({ site: "https://b.test", sessionId: "b" });
  await new Promise((resolve) => setImmediate(resolve));
  const second = await auth.bootstrapAuthSession({ site: "https://c.test", sessionId: "c" });
  token.reject(new Error("old token error"));
  assert.equal((await first).status, "stale");
  assert.equal(auth.pendingConnection.generation, second.connection_id);
  assert.equal(auth.currentSessionKey, "a");
});

const issuer = "https://login.example.test";
const service = "https://10.203.77.1";

function privateLogin(installed = true, required = true, version?: number) {
  const fixture = setup();
  const { auth, calls } = fixture;
  delete auth.checkCompatibility;
  delete auth.exchangeToken;
  delete auth.persistTokens;
  auth.fetchSite = async (target: string, init: RequestInit) => {
    const url = new URL(target);
    assert.equal(url.origin, issuer);
    calls.push(url.pathname);
    if (url.pathname.endsWith("/compatibility/")) {
      assert.equal(init.credentials, "omit");
      return Response.json({ schema_version: 1, core_version: "5.2.0", min_client_version: "5.2.0" });
    }
    if (url.pathname.endsWith("/token/")) return Response.json({ access_token: "token-b" });
    if (url.pathname.endsWith("/revoke/")) return new Response(null, { status: 204 });
    return Response.json({
      client_id: "test-client",
      private_access_required: required,
      private_access_version: version,
      client_login_policy: { reauth_on_exit: false, idle_lock_time: 0, max_session_time: 0 }
    });
  };
  let owner = "";
  const id = Symbol("private connection");
  if (installed)
    auth.privateAccess = {
      get busy() {
        return !!owner;
      },
      connectedSite: () => (owner ? { owner, id, origin: service } : undefined),
      profile: { auth_origin: issuer, service_origin: service },
      matches: (site: string) => site === issuer || site === service,
      active: (key: string) => owner === key,
      activate: (key: string) => owner === key,
      async open(key: string, bearer: string) {
        assert.equal(bearer, "token-b");
        calls.push("open");
        owner = key;
      },
      cancelPending() {
        owner = "";
      },
      async close(key: string) {
        assert.equal(key, owner);
        calls.push("close");
        owner = "";
      }
    };
  return fixture;
}

test("install completion after cancellation updates the profile without starting a tunnel", async () => {
  const { auth, calls } = privateLogin(false, false, 1);
  const entered = deferred<void>();
  const finish = deferred<void>();
  const installed = {
    profile: { auth_origin: issuer, service_origin: service },
    matches: (site: string) => site === issuer || site === service,
    open() {
      calls.push("open");
    }
  };
  let count = 0;
  auth.enableEnrollment(async (_site: string, _bearer: string, _required: boolean, isCurrent: () => boolean) => {
    count++;
    assert.ok(isCurrent());
    entered.resolve();
    await finish.promise;
    assert.equal(isCurrent(), false);
    return installed;
  });
  const login = auth.authLogin({ site: issuer, sessionId: "b" });
  await entered.promise;
  auth.cancelAuth();
  await assert.rejects(auth.authLogin({ site: issuer, sessionId: "c" }), /enrollment in progress/);
  finish.resolve();
  assert.equal((await login).status, "stale");
  assert.equal(count, 1);
  assert.equal(auth.privateAccess, installed);
  assert.equal(auth.tokens.b, undefined);
  assert.equal(calls.includes("open"), false);
});

test("private mode requires both an installed site and a matching discovery response before opening a browser", async () => {
  for (const installed of [true, false]) {
    const { auth, events, calls } = privateLogin(installed, !installed);
    await assert.rejects(auth.authLogin({ site: issuer, sessionId: "b" }), /matching, administrator-installed/);
    assert.equal(
      events.some(([name]) => name === "auth_url"),
      false
    );
    assert.equal(calls.includes("open"), false);
    assert.equal(auth.currentSessionKey, "a");
  }
});

test("pilot sites support ordinary logins and preinstalled profiles without an enrollment bundle", async () => {
  for (const installed of [false, true]) {
    const { auth, calls } = privateLogin(installed, false, 1);
    const result = await auth.authLogin({ site: issuer, sessionId: "b" });
    assert.equal(result.resolved_site, installed ? service : issuer);
    assert.equal(Boolean(auth.tokens.b.private_access), installed);
    assert.equal(calls.includes("open"), installed);
  }
});

test("a private-only site cannot fall back to public access with a missing or incompatible helper", async () => {
  for (const [installed, version] of [
    [false, 1],
    [true, 2]
  ] as const) {
    const { auth, calls } = privateLogin(installed, true, version);
    await assert.rejects(auth.authLogin({ site: issuer, sessionId: "b" }), /matching, administrator-installed/);
    assert.equal(calls.includes("profile"), false);
  }
});

test("private credentials are memory-only and manual lock disconnects the route and publishes a logout", async () => {
  const { auth, calls, events, saved } = privateLogin();
  const args = { site: issuer, sessionId: "b" };
  assert.equal((await auth.bootstrapAuthSession(args)).status, "auth-required");
  const result = await auth.authLogin(args);
  const authUrl = events.find(([name]) => name === "auth_url")?.[1];
  assert.equal(new URL(String(authUrl)).origin, issuer);
  assert.equal(result.resolved_site, service);
  assert.equal(auth.tokens.b.private_access, true);
  assert.ok(calls.includes("open") && calls.indexOf("profile") > calls.indexOf("open"));
  assert.ok(saved.length && saved.every((snapshot) => JSON.parse(snapshot).a && !snapshot.includes("token-b")));
  const login = { sessionKey: "b", origin: service, connectionId: result.connection_id };
  assert.equal(auth.setSession({ ...login, origin: issuer }).status, "stale");
  assert.equal(auth.setSession(login).status, "success");
  const binding = auth.captureSessionBinding();
  auth.lockSessions(true);
  assert.equal(calls.includes("close"), true);
  assert.equal(auth.tokens.b, undefined);
  assert.throws(() => auth.getRequestSession(binding));
  assert.equal(
    events.some(([name]) => name === "auth-session-expired"),
    true
  );
});

test("a failed local save cannot leave a usable bearer or pending private session", async () => {
  const { auth, calls } = privateLogin();
  auth.persistTokens = async () => {
    throw new Error("write failed");
  };
  await assert.rejects(auth.authLogin({ site: issuer, sessionId: "b" }), /write failed/);
  assert.equal(auth.tokens.b, undefined);
  assert.equal(auth.pendingConnection, null);
  assert.equal(auth.privateAccess.active("b"), false);
  assert.equal(calls.includes("close"), true);
  assert.equal(auth.currentSessionKey, "a");
});

test("private settings require the current site's enterprise license and a private session", async () => {
  const ordinary = setup().auth;
  ordinary.currentSessionKey = "";
  assert.equal(ordinary.canShowPrivateAccess(), false);
  for (const [edition, license, visible] of [
    [true, true, true],
    [true, false, false],
    [false, false, false],
    [false, true, false],
    [undefined, undefined, false]
  ] as const) {
    const { auth } = privateLogin();
    assert.equal(auth.canShowPrivateAccess(), false);
    delete auth.buildLoginPayload;
    auth.requestApiResponse = async (site: string, path: string) => {
      assert.equal(site, service);
      if (path === "/api/v1/users/profile/") return payload(site).profile;
      const data =
        path === "/api/v1/settings/public/" ? { XPACK_ENABLED: edition, XPACK_LICENSE_IS_VALID: license } : {};
      return { status: 200, success: true, data: JSON.stringify(data) };
    };
    const { connection_id } = await auth.authLogin({ site: issuer, sessionId: "b" });
    const login = { sessionKey: "b", origin: service, connectionId: connection_id };
    assert.equal(auth.setSession(login).status, "success");
    assert.equal(auth.canShowPrivateAccess(), visible);
    auth.tokens.a = { access_token: "token-a", origin: siteA.origin };
    const next = auth.approveConnection({ generation: auth.connectionGeneration, site: siteA.origin }, "a", {
      ...payload(siteA.origin),
      bearer: "token-a",
      xpack_license_valid: false,
      private_access_edition: false
    });
    assert.equal(auth.setSession({ ...siteA, connectionId: next.connection_id }).status, "success");
    assert.equal(auth.canShowPrivateAccess(), false);
    assert.equal(auth.privateAccess.active("b"), false);
  }
});

test("native disconnect is bound to one private session and removal waits for it", async () => {
  const { auth, calls, events } = privateLogin();
  const { connection_id } = await auth.authLogin({ site: issuer, sessionId: "b" });
  auth.setSession({ sessionKey: "b", origin: service, connectionId: connection_id });
  const id = auth.currentPrivateSite().id;
  assert.equal(await auth.disconnectPrivateSite(Symbol("private connection")), false);
  await assert.rejects(
    auth.removePrivateProfile(async () => assert.fail()),
    /disconnect/
  );
  assert.equal(await auth.disconnectPrivateSite(id), true);
  assert.equal(auth.canShowPrivateAccess(), true);
  assert.equal(await auth.disconnectPrivateSite(id), false);
  assert.equal(calls.filter((c) => c === "close").length, 1);
  assert.ok(events.some(([name]) => name === "auth-session-expired"));
  assert.ok(auth.tokens.a);
  assert.equal(auth.tokens.b, undefined);
  await assert.rejects(
    auth.removePrivateProfile(async () => {
      throw new Error("cancelled");
    }),
    /cancelled/
  );
  assert.ok(auth.privateAccess);
  await auth.removePrivateProfile(async () => {});
  assert.equal(auth.privateAccess, undefined);
  assert.equal(auth.canShowPrivateAccess(), false);
  assert.ok(auth.tokens.a);
});

test("logout disconnects immediately but releases the lease before revoking its OAuth session", async () => {
  const { auth, calls } = privateLogin();
  const { connection_id } = await auth.authLogin({ site: issuer, sessionId: "b" });
  assert.equal(auth.setSession({ sessionKey: "b", origin: service, connectionId: connection_id }).status, "success");
  let finishDelete!: () => void;
  const closed = new Promise<void>((resolve) => {
    finishDelete = resolve;
  });
  const helperClose = auth.privateAccess.close;
  auth.privateAccess.close = async (key: string) => {
    await helperClose(key);
    await closed;
    calls.push("released");
  };
  const revokePath = "/api/v1/authentication/client-login-session/revoke/";
  const loggedOut = auth.logout({ site: service, sessionId: "b" });
  assert.equal(auth.tokens.b, undefined);
  assert.equal(auth.privateAccess.active("b"), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(!calls.includes(revokePath));
  finishDelete();
  await loggedOut;
  assert.ok(calls.indexOf(revokePath) > calls.indexOf("released"));
});
