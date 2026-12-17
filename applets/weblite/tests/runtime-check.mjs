import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const applet = fileURLToPath(new URL("..", import.meta.url));
const mode = process.argv[2] || "basic";
const password = mode.endsWith("-empty-password") ? "" : "runtime-secret";
const standaloneErrors = mode === "standalone-errors";
const standalone = mode === "standalone" || mode === "https-standalone" || standaloneErrors;
const secure = mode.startsWith("https");
const addressOnly = mode === "address" || mode === "anonymous" || mode === "popups";
const missingSuccess = mode === "missing-success";
let tls;
if (secure) {
  const certificateDirectory = await mkdtemp(path.join(os.tmpdir(), "weblite-tls-"));
  const key = path.join(certificateDirectory, "key.pem");
  const cert = path.join(certificateDirectory, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1"
    ],
    { stdio: "ignore" }
  );
  tls = { key: await readFile(key), cert: await readFile(cert) };
  await rm(certificateDirectory, { recursive: true, force: true });
}
const requests = [];
const callbackPath = "/signed-in?from=login#done";
const handler = (req, res) => {
  requests.push(req.url);
  if (req.url === "/redirect") return res.writeHead(302, { Location: callbackPath }).end();
  if (req.url === "/disconnect") return res.destroy();
  res.setHeader("content-type", "text/html");
  if (standalone || addressOnly)
    return res.end("<!doctype html><html><body><h1>Standalone browsing works</h1></body></html>");
  res.end(`<!doctype html><html><body>
    <form id="login"><input id="username"><input id="password" type="password"><button id="submit">Login</button></form>
    <h1 id="dashboard" style="display:none">Signed in</h1>
    <script>document.querySelector('form').onsubmit = e => {
      e.preventDefault();
      if (document.querySelector('#username').value === 'tester' && document.querySelector('#password').value === ${JSON.stringify(password)}) {
        document.querySelector('form').remove();document.querySelector('#dashboard').style.display = 'block';
      }
    };</script></body></html>`);
};
const server = secure ? createSecureServer(tls, handler) : createServer(handler);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const protocol = secure ? "https" : "http";
const target = `${protocol}://127.0.0.1:${server.address().port}/${standalone ? "standalone" : "login"}?from=applet&name=%E6%B5%8B%E8%AF%95#entry`;
const executable = process.env.WEBLITE_EXECUTABLE || (await import("electron")).default;
const debugDir = ["basic", "script", "anonymous"].includes(mode)
  ? await mkdtemp(path.join(os.tmpdir(), "weblite-log-"))
  : "";
const flags = ["--remote-debugging-port=0"];
if (mode === "basic") flags.push("--enable-logging=stderr");
const child = spawn(executable, [...flags, ...(process.env.WEBLITE_EXECUTABLE ? [] : [applet])], {
  env: { ...process.env, WEBLITE_DEBUG_DIR: debugDir },
  stdio: [standalone ? "ignore" : "pipe", "pipe", "pipe"]
});
let stderr = "";
child.stdout.on("data", (chunk) => {
  stderr += chunk;
});
child.stderr.on("data", (chunk) => {
  stderr += chunk;
});
if (!standalone) {
  const launch = {
    target_url: target,
    safe_mode: true,
    ...(mode === "legacy"
      ? {
          recording_enabled: true,
          proxy_url: new URL(target).origin,
          token_id: "test-token",
          token_value: "test-token-value"
        }
      : {}),
    login: {
      config:
        mode === "address" || mode === "popups"
          ? { autofill: "no" }
          : mode === "script" || mode === "script-empty-password"
            ? {
                autofill: "script",
                script: [
                  { step: 1, command: "type", target: "id=username", value: "{USERNAME}" },
                  { step: 2, command: "type", target: "id=password", value: "{SECRET}" },
                  { step: 3, command: "interactive", target: "css=div.captcha-field" },
                  { step: 4, command: "click", target: "id=submit" },
                  { step: 5, command: "success", target: "id=dashboard" }
                ]
              }
            : {
                autofill: "basic",
                username_selector: "id=username",
                password_selector: "id=password",
                submit_selector: "id=submit",
                success_selector: missingSuccess ? "id=missing-dashboard" : "id=dashboard"
              },
      username: "tester",
      password,
      secret_type: "password"
    }
  };
  const payload = Buffer.from(
    JSON.stringify(
      mode === "legacy"
        ? launch
        : {
            app_name: "custom-browser",
            protocol,
            asset: { address: target, spec_info: mode === "platform" ? {} : launch.login.config },
            platform: { protocols: [{ name: protocol, setting: { ...launch.login.config, safe_mode: true } }] },
            account:
              mode === "anonymous"
                ? { username: "@ANON" }
                : {
                    username: launch.login.username,
                    secret: launch.login.password,
                    secret_type: { value: "password" }
                  }
          }
    )
  );
  if (mode === "delayed-pipe") {
    child.stdin.write(payload.subarray(0, 17));
    await delay(1_000);
    child.stdin.end(payload.subarray(17));
  } else {
    child.stdin.end(payload);
  }
}
let browser;
async function waitFor(check, message) {
  for (let n = 0; n < 150; n++) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`${message}\n${stderr}`);
}
try {
  const endpoint = await waitFor(
    () => stderr.match(/DevTools listening on (ws:\/\/\S+)/)?.[1],
    "Electron debugging endpoint unavailable"
  );
  browser = await chromium.connectOverCDP(endpoint);
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  const shell = await waitFor(() => pages().find((page) => page.url().startsWith("file:")), "Applet shell not loaded");
  const address = shell.locator('input[autocomplete="off"]').first();
  if (standalone) {
    await address.fill(target);
    await address.press("Enter");
  }
  const page = await waitFor(() => pages().find((page) => page.url() === target), "Direct target never loaded");
  assert.equal(await address.inputValue(), target);
  assert.equal(await address.evaluate((input) => input.readOnly), !standalone);
  if (addressOnly)
    await shell
      .locator('[data-testid="web-proxy-session-status"][data-status="unavailable"]')
      .waitFor({ state: "visible" });
  if (standalone || addressOnly) await page.getByRole("heading", { name: "Standalone browsing works" }).waitFor();
  else {
    await page.locator("#dashboard").waitFor({ state: "visible", timeout: 15_000 });
    const status = shell.locator(
      `[data-testid="web-proxy-session-status"][data-status="${missingSuccess ? "error" : "success"}"]`
    );
    await status.waitFor({ state: "visible", timeout: 30_000 });
    if (missingSuccess) {
      const alert = shell.getByRole("alert");
      await alert.waitFor({ state: "visible" });
      const message = (await alert.textContent()) || "";
      assert.match(message, /success_selector/);
      assert.ok(!message.includes(password), "login diagnostics must not expose credentials");
    }
  }
  const bootstrap = await shell.evaluate(() => window.webApplet.invoke("bootstrap"));
  assert.equal(bootstrap.proxyUrl, "");
  assert.equal(bootstrap.recordingEnabled, false);
  assert.equal(bootstrap.standalone, standalone);
  if (!standalone) assert.equal(bootstrap.targetUrl, target);
  assert.ok(!JSON.stringify(bootstrap).includes("runtime-secret"));
  assert.equal(await page.evaluate(() => typeof window.webApplet), "undefined");
  await assert.rejects(
    shell.evaluate(() => window.webApplet.invoke("start_web_proxy_recording", {})),
    /WebProxy\.AppletRecordingDisabled/
  );
  if (mode === "popups") {
    const strip = shell.getByTestId("web-proxy-pages");
    assert.equal(await strip.count(), 0, "single page needs no tab strip");
    await page.evaluate(() => {
      window.popup = window.open("/popup");
    });
    await strip.waitFor();
    const tabs = strip.locator("button[aria-pressed]");
    await waitFor(async () => (await tabs.count()) === 2, "Popup tab missing");
    const popup = await waitFor(() => pages().find((p) => p.url().endsWith("/popup")), "Popup not loaded");
    assert.equal(await popup.evaluate(() => !!opener), true);
    await tabs.first().locator("svg path").first().waitFor({ state: "attached" });
    const stripBox = await strip.boundingBox();
    assert.ok(stripBox.y + stripBox.height <= (await address.boundingBox()).y, "Tabs must sit above the address");
    const longTitle = "Monitoring dashboard for production services and infrastructure";
    await popup.evaluate((title) => (document.title = title), longTitle);
    await waitFor(async () => (await tabs.last().getAttribute("title")) === longTitle, "Missing full popup title");
    for (const width of [1000, 380]) {
      await strip.evaluate((element, width) => {
        element.style.maxWidth = `${width}px`;
      }, width);
      await delay(200);
      const [first, second] = await tabs.evaluateAll((buttons) =>
        buttons.map((button) => button.parentElement.getBoundingClientRect().toJSON())
      );
      assert.ok(Math.abs(first.width - second.width) < 2, "Tabs must shrink evenly");
      assert.ok(first.width >= 99 && first.width <= 221);
      assert.ok(second.left - first.right >= 4, "Leave space between tabs");
      const title = tabs.last().locator("span.truncate");
      assert.ok(await title.evaluate((el) => el.scrollWidth > el.clientWidth), "Long titles should truncate");
      const text = await title.boundingBox();
      const close = await strip.locator("button:not([aria-pressed])").boundingBox();
      const gap = close.x - text.x - text.width;
      assert.ok(gap >= 8 && gap <= 12, `Unexpected gap between title and close button: ${gap}px`);
    }
    await page.evaluate(() => {
      for (let i = 0; i < 8; i++) window.open(`/popup-${i}`);
    });
    await waitFor(async () => (await tabs.count()) === 10, "Popup tabs missing");
    assert.ok(await strip.evaluate((e) => e.scrollWidth > e.clientWidth), "many tabs must overflow horizontally");
    await waitFor(
      () =>
        strip.evaluate(
          (e) =>
            e.scrollLeft > 0 &&
            e.querySelector('[aria-pressed="true"]').getBoundingClientRect().right <= e.getBoundingClientRect().right
        ),
      "Active popup should scroll into view"
    );
    await strip.hover();
    await shell.mouse.wheel(0, -1000);
    await waitFor(() => strip.evaluate((e) => e.scrollLeft === 0), "Wheel did not reveal the first page");
    await tabs.first().click();
    await waitFor(async () => (await address.inputValue()) === target, "Parent tab did not restore its address");
    await popup.evaluate(() => window.close());
    await waitFor(async () => (await tabs.count()) === 9, "Script-closed tab remains");
    const closeButtons = strip.locator("button:not([aria-pressed])");
    assert.equal(await closeButtons.count(), 8, "Root page must stay open");
    await closeButtons.first().click();
    await waitFor(async () => (await tabs.count()) === 8, "Close button did not remove the popup");
    console.info(
      "WebLite popup UI: parent/opener, one/two/shrinking/overflow states, switching and script close passed"
    );
  }
  if (mode === "address") {
    await page.goto(new URL("/redirect", target).href);
    const callbackUrl = new URL(callbackPath, target).href;
    await waitFor(async () => (await address.inputValue()) === callbackUrl, "Address did not follow the redirect");
  }
  if (standaloneErrors) {
    await address.fill("file:///invalid");
    await address.press("Enter");
    await shell
      .getByRole("alert")
      .filter({ hasText: /HTTP\/HTTPS/ })
      .waitFor({ state: "visible" });
    await address.fill(`${new URL(target).origin}/disconnect`);
    await address.press("Enter");
    await shell
      .getByRole("alert")
      .filter({ hasText: /ERR_EMPTY_RESPONSE|ERR_CONNECTION_CLOSED/ })
      .waitFor({ state: "visible" });
    await address.fill(target);
    await address.press("Enter");
    await page.getByRole("heading", { name: "Standalone browsing works" }).waitFor();
    const debugging = await page.context().newCDPSession(page);
    void debugging.send("Page.crash").catch(() => {});
    await shell
      .getByRole("alert")
      .filter({ hasText: /crashed.*exitCode/ })
      .waitFor({ state: "visible" });
  }
  await shell.screenshot({
    path: fileURLToPath(new URL(`../../../release/applets/${mode}-runtime.png`, import.meta.url))
  });
  // Close the native app through its shell. Windows/macOS then run normal cleanup.
  await shell.evaluate(() => window.close());
  await waitFor(() => child.exitCode !== null, "Applet did not exit after its window closed");
  assert.equal(child.exitCode, 0);
  if (debugDir) {
    const files = await readdir(debugDir);
    assert.equal(files.length, 1);
    const log = await readFile(path.join(debugDir, files[0]), "utf8");
    assert.match(log, /initialize views.*create session.*load page/s);
    if (mode === "basic") assert.match(stderr, /web proxy autofill [^\n]+ release local credentials/);
    assert.doesNotMatch(log, /tester|runtime-secret|127\.0\.0\.1|from=applet|id=username|data:image|X25519|AES-GCM/);
    if (mode === "anonymous") {
      assert.doesNotMatch(log, /capturePage|release local credentials/);
    } else {
      assert.match(log, /capturePage.*hide view.*removeChildView.*close shield.*release local credentials/s);
      assert.match(log, mode === "script" ? /script type.*script click/s : /execute autofill.*autofill returned/s);
      assert.match(log, /status=success.*finished/s);
    }
  }
  assert.ok(
    requests.every((path) => !path.includes("_jumpserver")),
    "Applet contacted a Koko control endpoint"
  );
  console.info(
    `WebLite ${mode}: ${missingSuccess ? "missing success selector diagnostics, " : ""}direct browsing, no Koko communication, IPC isolation and clean exit passed.`
  );
} catch (error) {
  console.error(stderr);
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (child.exitCode === null) child.kill("SIGKILL");
  if (debugDir) await rm(debugDir, { recursive: true, force: true });
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
