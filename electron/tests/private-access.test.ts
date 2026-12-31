import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { isIP } from "node:net";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspectBundle, installSnapshot, signingTeam } from "../src/auth/enrollment-bundle.ts";
import ts from "typescript";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PrivateAccess } from "../src/auth/private-access.ts";
import { decodeClientProtocolPayload } from "../src/shared/client-protocol.ts";

const profile = {
  auth_origin: "https://login.example.test",
  service_origin: "https://10.203.77.1",
  endpoint: "192.0.2.14:443",
  client_pool: "10.203.77.0/24",
  vip: "10.203.77.1",
  server_public_key: Buffer.alloc(32, 1).toString("base64")
};
const publicKey = Buffer.alloc(32, 2).toString("base64");
const url = (protocol = "ssh") =>
  `jms2://${Buffer.from(
    JSON.stringify({
      token: { id: "id", value: "unchanged" },
      endpoint: { host: "old.example.test", port: 22 },
      protocol
    })
  ).toString("base64")}`;

function setup(change: Record<string, unknown> = {}, stallRenewal = false, date?: string) {
  const operations: string[] = [];
  const applied: unknown[] = [];
  let terminate: () => void;
  const transport = async (target: string, init: RequestInit) => {
    if (target.startsWith(`${profile.service_origin}/`)) {
      assert.equal(init.headers, undefined);
      operations.push("ready");
      return new Response("ok");
    }
    assert.equal(target, `${profile.auth_origin}/api/v1/authentication/private-access/lease/`);
    assert.equal(init.redirect, "manual");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture");
    operations.push(init.method);
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    assert.deepEqual(JSON.parse(String(init.body)), { public_key: publicKey });
    return Response.json(
      {
        address: "10.203.77.2/32",
        lease_id: "fixture",
        expires_at: new Date(Date.now() + 90_000).toISOString(),
        endpoint: profile.endpoint,
        service_url: profile.service_origin,
        server_public_key: profile.server_public_key,
        allowed_ips: [`${profile.vip}/32`],
        ...change
      },
      date ? { headers: { date } } : undefined
    );
  };
  const tunnel = new PrivateAccess(profile, transport, (onStop) => {
    terminate = onStop;
    return {
      read: async () => ({ public_key: publicKey }),
      apply: async (grant) => {
        applied.push(grant);
        if (stallRenewal && applied.length > 1) await new Promise(() => {});
      },
      close() {
        operations.push("close");
      }
    };
  });
  const connect = () =>
    tunnel.open(
      "a",
      "fixture",
      async () => "fixture",
      () => operations.push("lost")
    );
  return { tunnel, connect, operations, applied, exitHandler: () => terminate };
}

test("relative lifetime survives clock offsets and older servers can still use Date or expires_at", async () => {
  const server = new Date(Date.now() + 3600_000);
  for (const fixture of [
    setup({ ttl_seconds: 300, expires_at: new Date(Date.now() - 3600_000).toISOString() }),
    setup({ ttl_seconds: 300, expires_at: new Date(Date.now() + 3600_000).toISOString() }),
    setup({ expires_at: new Date(server.getTime() + 300_000).toISOString() }, false, server.toUTCString()),
    setup({ expires_at: new Date(Date.now() + 302_000).toISOString() })
  ]) {
    await fixture.connect();
    const { ttl_seconds } = fixture.applied[0] as { ttl_seconds: number };
    assert.ok(ttl_seconds > 295 && ttl_seconds <= 300);
    await fixture.tunnel.close("a");
  }
});

test("a stalled helper acknowledgement ends the renewal and releases exactly once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { connect, tunnel, operations, applied } = setup({ ttl_seconds: 90 }, true);
  await connect();
  assert.equal(tunnel.activate("a"), true);
  t.mock.timers.tick(30_010);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(applied.length, 2);
  t.mock.timers.tick(5_010);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tunnel.active("a"), false);
  assert.deepEqual(operations, ["POST", "ready", "POST", "close", "DELETE", "lost"]);
});

test("private SSH and SFTP use the tunnel regardless of smart-endpoint selection", async () => {
  const { tunnel, connect, applied, operations } = setup();
  await connect();
  assert.throws(() => tunnel.clientUrl("a", url()));
  assert.equal(tunnel.activate("b"), false);
  assert.equal(tunnel.activate("a"), true);
  assert.deepEqual(Object.keys(applied[0] as object).sort(), ["address", "ttl_seconds"]);
  assert.throws(() => tunnel.clientUrl("b", url()));
  assert.throws(() => tunnel.clientUrl("a", url(), "different"));
  assert.throws(() => tunnel.clientUrl("a", url("rdp")));
  for (const proto of ["ssh", "sftp"]) {
    const data = decodeClientProtocolPayload(tunnel.clientUrl("a", url(proto), "id"));
    assert.deepEqual(data.endpoint, { host: profile.vip, port: 2222 });
    assert.equal(data.site_url, profile.service_origin);
    assert.deepEqual(data.token, { id: "id", value: "unchanged" });
  }
  await assert.rejects(connect());
  await tunnel.close("b");
  tunnel.cancelPending();
  assert.equal(tunnel.active("a"), true);
  await tunnel.close("a");
  assert.equal(tunnel.active("a"), false);
  assert.deepEqual(operations, ["POST", "ready", "close", "DELETE"]);
});

test("an abandoned or failed helper cannot retain or revoke someone else's active route", async () => {
  const { tunnel, connect, operations, exitHandler } = setup();
  await connect();
  const first = exitHandler();
  first();
  assert.equal(tunnel.active("a"), false);
  assert.deepEqual(operations, ["POST", "ready", "close", "DELETE", "lost"]);
  await connect();
  first(); // A late exit notification from the first child cannot close its replacement.
  assert.equal(tunnel.active("a"), true);
  assert.equal(operations.filter((op) => op === "lost").length, 1);
  tunnel.cancelPending();
  assert.equal(tunnel.active("a"), false);
  assert.equal(operations.filter((op) => op === "DELETE").length, 2);
});

test("a lease cannot redirect, widen or outlive the site profile", async () => {
  for (const override of [
    { allowed_ips: ["0.0.0.0/0"] },
    { allowed_ips: [`${profile.vip}/32`, "10.1.1.1/32"] },
    { service_url: "https://other.example.test" },
    { endpoint: "192.0.2.15:443" },
    { server_public_key: publicKey },
    { expires_at: new Date(Date.now() + 3600_000).toISOString() },
    { expires_at: "2000-01-01T00:00:00Z" },
    { ttl_seconds: null },
    { ttl_seconds: 301 },
    { ttl_seconds: 1.5 },
    { ttl_seconds: 0 },
    { ttl_seconds: 120, expires_at: "not a date" },
    { address: "10.203.77.1/32" },
    { address: "10.203.77.2/24" },
    { address: "10.203.78.2/32" },
    { address: "10.203.77.0/32" },
    { address: "10.203.77.255/32" },
    { lease_id: "" }
  ]) {
    const { tunnel, connect, operations, applied } = setup(override);
    await assert.rejects(connect());
    assert.deepEqual(applied, []);
    assert.deepEqual(operations, ["POST", "close", "DELETE"]);
    assert.equal(tunnel.active("a"), false);
  }
});

test("the configured issuer must be an HTTPS origin distinct from the private address", () => {
  for (const invalid of [
    { auth_origin: profile.service_origin },
    { auth_origin: "https://user:pass@other.test" },
    { auth_origin: "http://login.example.test" },
    { auth_origin: "https://login.example.test/path" },
    { client_pool: "10.203.77.1/24" },
    { client_pool: "10.203.77.0/16" },
    { endpoint: "10.203.77.16:443" },
    { endpoint: "127.1.2.3:443" },
    { endpoint: "169.254.1.3:443" },
    { endpoint: "10.203.77.0:443" },
    { endpoint: "10.203.77.255:443" },
    { endpoint: "10.203.77.3:443", client_pool: "10.203.77.0/30" },
    { vip: "8.8.8.8" },
    { server_public_key: "invalid" }
  ])
    assert.throws(() => new PrivateAccess({ ...profile, ...invalid }, async () => new Response("unused")));
});

test("privileged enrollment requires a team signature and hardened helper", () => {
  const signed = "Authority=Developer ID Application: Test\nTeamIdentifier=ABCDEFGHIJ\n";
  assert.throws(() => signingTeam("Signature=adhoc", false));
  assert.throws(() => signingTeam(signed, true));
  assert.equal(signingTeam(`${signed}flags=0x10000(runtime)`, true), "ABCDEFGHIJ");
});

test(
  "enrollment rejects unsafe assets and checks the staged snapshot after the prompt",
  {
    skip: process.platform !== "darwin"
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "jms-bundle-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const resources = path.join(root, "Contents", "Resources");
    const dir = path.join(resources, "private-access");
    await mkdir(dir, { recursive: true });
    const script = path.join(dir, "install-macos.sh");
    const helper = path.join(dir, "private-access-helper");
    await writeFile(script, 'cat "$2"', { mode: 0o644 });
    await writeFile(helper, "fixture", { mode: 0o755 });
    const { scriptHash, helperHash } = await inspectBundle(resources);
    const config = JSON.stringify({ site: "test with 'quotes'" });
    // Run a harmless fixture as the current user, without AppleScript or sudo.
    const run = () =>
      execFileSync(
        "/bin/sh",
        ["-c", installSnapshot, "fixture", script, helper, scriptHash, helperHash, config, "test"],
        { encoding: "utf8", stdio: "pipe" }
      );
    assert.ok(run().endsWith(config));
    await writeFile(helper, "modified");
    assert.throws(run);
    await chmod(helper, 0o777);
    await assert.rejects(inspectBundle(resources));
    await rm(helper);
    await symlink(script, helper);
    await assert.rejects(inspectBundle(resources));
  }
);

// Keep this at the Electron boundary. Exercise the real policy with an old
// preference file and isolated session partitions, without changing OS trust.
test("only the private service uses a direct API partition and neither origin can disable TLS", async () => {
  const ordinary = "https://normal.example.test";
  const saved = [ordinary, profile.auth_origin, profile.service_origin];
  const direct = new Set<string>();
  const requests: string[] = [];
  const session = {
    fromPartition(key: string) {
      return {
        async setProxy({ mode }: { mode: string }) {
          assert.equal(mode, "direct");
          await Promise.resolve();
          direct.add(key);
        },
        webRequest: { onBeforeRequest() {} },
        setCertificateVerifyProc() {},
        async fetch(url: string) {
          assert.equal(direct.has(key), new URL(url).origin === profile.service_origin);
          requests.push(url);
          return new Response("ok");
        }
      };
    }
  };
  const source = readFileSync(new URL("../src/shared/site-certificates.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("export function certificateSiteOrigin")).replaceAll("export ", "");
  const { outputText } = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const service = runInNewContext(`${outputText}\nnew SiteCertificateService('fixture', undefined, profile)`, {
    URL,
    session,
    profile,
    createHash,
    randomUUID,
    toFetchUrl: String,
    readFile: async () => JSON.stringify({ disabledOrigins: saved })
  });
  await service.initialize();
  assert.equal(service.policy(ordinary).verifyCertificate, false);
  assert.equal(service.rendererCertificateAllowed(ordinary), true);
  for (const origin of [profile.auth_origin, profile.service_origin]) {
    assert.equal(service.policy(origin).verifyCertificate, true);
    assert.equal(service.rendererCertificateAllowed(origin), false);
    assert.equal(service.rendererCertificateAllowed(origin.replace("https:", "wss:")), false);
    assert.throws(() => service.setVerification(origin, false), /verified HTTPS/);
  }
  for (const url of saved) await service.fetch(url);
  assert.deepEqual(requests, saved);
  assert.equal(direct.size, 1);
});

test("enrollment selects only fixed fields from the original, authenticated site", async () => {
  const { discoverProfile } = await import("../src/auth/enroll.ts");
  const origin = profile.auth_origin;
  const request = async (url: string, init: RequestInit) => {
    assert.equal(url, `${origin}/api/v1/authentication/private-access/lease/`);
    assert.equal(init.redirect, "manual");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer test");
    return Response.json({
      ...profile,
      version: 1,
      auth_origin: "https://other.test",
      direct_udp: true,
      extra: "not accepted"
    });
  };
  assert.deepEqual(await discoverProfile(origin, "test", request, false), profile);
  const denied = async () => new Response("", { status: 403 });
  assert.equal(await discoverProfile(origin, "test", denied, false), undefined);
  await assert.rejects(discoverProfile(origin, "test", denied, true));
  await assert.rejects(discoverProfile("http://login.example.test", "test", request, false));
  for (const change of [
    { vip: "127.0.0.1" },
    { endpoint: "127.0.0.1:0" },
    { client_pool: "0.0.0.0/0" },
    { version: 2 },
    { service_origin: "https://other.test" }
  ]) {
    await assert.rejects(
      discoverProfile(origin, "test", async () => Response.json({ ...profile, version: 1, ...change }), true)
    );
  }
});

test(
  "administrator-installed leaf trust is exact and scoped to the two HTTPS origins",
  { skip: process.platform !== "darwin" },
  () => {
    const fixture = () =>
      execFileSync(
        "openssl",
        [
          "req",
          "-new",
          "-x509",
          "-nodes",
          "-newkey",
          "rsa:2048",
          "-subj",
          "/CN=login.example.test",
          "-keyout",
          "/dev/null",
          "-days",
          "1",
          "-addext",
          "subjectAltName=DNS:login.example.test,IP:10.203.77.1,IP:127.0.0.1",
          "-addext",
          "basicConstraints=critical,CA:FALSE",
          "-addext",
          "extendedKeyUsage=serverAuth"
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
      );
    const ca_pem = fixture();
    const source = readFileSync(new URL("../src/shared/site-certificates.ts", import.meta.url), "utf8");
    const body = source.slice(source.indexOf("export function certificateSiteOrigin")).replaceAll("export ", "");
    const { outputText } = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    const matches = runInNewContext(`${outputText}\nprivateLeafMatches`, { URL, isIP, X509Certificate });
    const site = { ...profile, ca_pem };
    const failure = "net::ERR_CERT_AUTHORITY_INVALID";
    for (const origin of [site.auth_origin, site.service_origin]) {
      assert.equal(matches(site, origin, ca_pem, failure), true);
      assert.equal(matches(profile, origin, ca_pem, failure), false);
      assert.equal(matches(site, origin, ca_pem, "net::ERR_CERT_REVOKED"), false);
      assert.equal(matches(site, origin, "invalid", failure), false);
      assert.equal(matches(site, `${origin}:444`, ca_pem, failure), false);
    }
    assert.equal(matches(site, site.service_origin, fixture(), failure), false);
    assert.equal(matches(site, "https://127.0.0.1", ca_pem, failure), false);
    assert.equal(matches({ ...site, service_origin: "https://10.0.0.1" }, "https://10.0.0.1", ca_pem, failure), false);
  }
);

test("business protocols stay on the VIP and signed RDP content is preserved", async () => {
  const { tunnel, connect } = setup();
  await connect();
  assert.ok(tunnel.activate("a"));
  try {
    for (const [proto, port] of Object.entries({
      telnet: 2222,
      http: 5001,
      https: 5001,
      svnc: 15900,
      vnc: 15900,
      mysql: 5525,
      mariadb: 5525,
      postgresql: 5525,
      redis: 5525,
      oracle: 5525,
      sqlserver: 5525,
      mongodb: 5525,
      dameng: 5525,
      clickhouse: 5525,
      db2: 5525
    })) {
      const data = decodeClientProtocolPayload(tunnel.clientUrl("a", url(proto), "id"));
      assert.deepEqual(data.endpoint, { host: profile.vip, port });
      assert.equal(data.site_url, profile.service_origin);
    }
    const file = (content: string) =>
      `jms2://${Buffer.from(
        JSON.stringify({
          ...decodeClientProtocolPayload(url("rdp")),
          file: { content }
        })
      ).toString("base64")}`;
    const valid =
      "full address:s:10.203.77.1:3389\r\nalternate full address:s:10.203.77.1:3389\r\nsignature:s:test\r\n";
    assert.equal(decodeClientProtocolPayload(tunnel.clientUrl("a", file(valid))).file?.content, valid);
    for (const content of [
      "",
      valid.replace(profile.vip, "bad.test"),
      `${valid}alternate full address:s:a`,
      `${valid}gatewayhostname:s:bad.test`,
      `${valid}server port:i:444`,
      valid + valid
    ]) {
      assert.throws(() => tunnel.clientUrl("a", file(content)));
    }
    assert.throws(() => tunnel.clientUrl("a", url("unknown")));
  } finally {
    await tunnel.close("a");
  }
});
