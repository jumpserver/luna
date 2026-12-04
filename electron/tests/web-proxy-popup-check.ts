import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserWindow } from "electron";
import { createWebProxyManager } from "../../packages/web-proxy/src/manager.ts";

export async function runPopupChecks() {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url!);
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "http://127.0.0.1:1/blocked" });
      return response.end();
    }
    if (request.url === "/download") {
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": "attachment; filename=popup.bin"
      });
      return response.end("popup download");
    }
    response.setHeader("content-type", "text/html");
    response.end(`<title>${request.url}</title><body>${request.url}<script>
      document.cookie = 'popup-cookie=shared; path=/';
      window.marker = 'parent-alive';
      window.messages = [];
      addEventListener('message', event => messages.push(event.data));
    </script>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  // An allowed site that refuses connections.
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const unreachable = `http://127.0.0.1:${(closed.address() as any).port}`;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const downloadPath = join(tmpdir(), `luna-popup-download-${process.pid}.bin`);
  const host = new BrowserWindow({ show: true, webPreferences: { sandbox: true } });
  const event = { sender: host.webContents };
  const states: any[] = [];
  let sessions = 0;
  const sources: number[] = [];
  // Delays the recording switch to a page, to interleave it with page events.
  const slowSources = new Map<number, number>();
  let fallbackReady: Promise<void>;
  const manager = createWebProxyManager({
    direct: true,
    labelForWindow: () => "popup-test",
    emit: (name, state) => {
      if (name === "web-proxy-state") states.push(state);
    },
    createSession: async () => {
      sessions++;
      return { autofillAvailable: false };
    }
  });
  const label = "web-proxy-popups";
  const invoke = (command, args = {}, sender: any = event) => manager.invoke(command, sender, host, { label, ...args });
  const until = async (check) => {
    for (let i = 0; i < 300; i++) {
      if (check()) return;
      await delay(20);
    }
    assert.fail("Popup condition timed out");
  };
  try {
    await host.loadURL("data:text/html,<body>Host</body>");
    await invoke("create_web_proxy_view", {
      targetUrl: `${base}/parent`,
      allowedUrls: [base, unreachable],
      safeMode: true,
      width: 640,
      height: 360
    });
    const managed = manager.views.get(label)!;
    await until(() => managed.initialPageReady);
    await invoke("set_web_proxy_view_active", { active: true });
    const root = managed.webContents;
    const originalBounds = managed.view.getBounds();
    const recorder = {
      setSource: async (contents) => {
        sources.push(contents.id);
        const wait = slowSources.get(contents.id);
        if (wait) await delay(wait);
        if (contents === root) await fallbackReady;
      },
      finish: async () => {},
      dispose() {}
    };
    let recordingReady;
    managed.recordingReady = new Promise((resolve) => {
      recordingReady = resolve;
    });
    const open = async (script, count) => {
      await Promise.race([
        root.executeJavaScript(script, true),
        delay(10000).then(() => {
          throw new Error("popup execution timed out");
        })
      ]);
      await until(() => managed.tabs.snapshot().length === count && managed.tabs.current !== managed.view);
      await until(() => !managed.tabs.current.webContents.isLoading());
      return managed.tabs.current.webContents;
    };
    const opening = open(`void (window.child = open('/child', 'console'))`, 2);
    await until(() => managed.tabs.snapshot().length === 2);
    await delay(50);
    assert.equal(managed.tabs.current, managed.view, "a popup stays hidden until recording startup completes");
    managed.recording = recorder;
    recordingReady(recorder);
    const child = await opening;
    assert.equal(await root.executeJavaScript("marker"), "parent-alive");
    assert.equal(root.getURL(), `${base}/parent`);
    assert.equal(child.session, root.session);
    assert.equal(
      await child.executeJavaScript("typeof window.webApplet + '/' + typeof require"),
      "undefined/undefined"
    );
    assert.equal(await child.executeJavaScript("document.cookie"), "popup-cookie=shared");
    assert.equal(await child.executeJavaScript("opener.marker"), "parent-alive");
    await child.executeJavaScript("opener.postMessage('from-child', '*')");
    await delay(50);
    assert.deepEqual(await root.executeJavaScript("messages"), ["from-child"]);
    assert.equal(await root.executeJavaScript("child.opener === window"), true);
    assert.equal(child.getLastWebPreferences().sandbox, true);
    assert.equal(child.getLastWebPreferences().nodeIntegration, false);
    child.openDevTools();
    await delay(100);
    assert.equal(child.isDevToolsOpened(), false);
    assert.deepEqual(managed.tabs.current.getBounds(), originalBounds);
    await invoke("set_web_proxy_view_bounds", { x: 12, y: 50, width: 500, height: 320 });
    assert.deepEqual(managed.tabs.current.getBounds(), managed.view.getBounds());
    await assert.rejects(invoke("select_web_proxy_page", { pageId: root.id }, { sender: { id: -1 } }), /not found/);
    await invoke("select_web_proxy_page", { pageId: root.id });
    assert.equal(managed.tabs.current, managed.view);
    await root.executeJavaScript("void open('/reused', 'console')", true);
    await until(() => child.getURL() === `${base}/reused`);
    assert.equal(managed.tabs.snapshot().length, 2, "named targets must reuse their context");
    await invoke("select_web_proxy_page", { pageId: child.id });
    await child.executeJavaScript("window.close()", true);
    await until(() => managed.tabs.snapshot().length === 1);
    assert.equal(managed.tabs.current, managed.view);
    assert.equal(await root.executeJavaScript("child.closed"), true);
    const blank = await open(
      `void (window.blank = open('about:blank')); blank.document.write('<title>Written popup</title><body>hello'); blank.document.close();`,
      2
    );
    assert.equal(await blank.executeJavaScript("opener.marker"), "parent-alive");
    assert.equal(blank.getTitle(), "Written popup");
    const count = managed.tabs.snapshot().length;
    await blank.executeJavaScript("void open('http://127.0.0.1:1/blocked')", true);
    await delay(80);
    assert.equal(managed.tabs.snapshot().length, count);
    await blank.executeJavaScript(`void (location.href = '${base}/redirect')`);
    await until(() => states.some((state) => state.navigationError === "WebProxy.AddressNotAllowed"));
    assert.ok(!requests.includes("/blocked"));
    await blank.executeJavaScript("void (window.nested = open('/nested'))", true);
    await until(() => managed.tabs.snapshot().length === 3 && managed.tabs.current.webContents !== blank);
    const nested = managed.tabs.current.webContents;
    await invoke("close_web_proxy_page", { pageId: blank.id });
    assert.equal(nested.isDestroyed(), false, "closing an opener must not destroy another session tab");
    await invoke("close_web_proxy_page", { pageId: nested.id });
    // Browser-driven _blank links and POST forms retain their native semantics.
    const link = await open(
      `const a = document.createElement('a'); a.href='/link'; a.target='_blank'; document.body.append(a); a.click();`,
      2
    );
    assert.equal(link.getURL(), `${base}/link`);
    await invoke("close_web_proxy_page", { pageId: link.id });
    const form = await open(
      `const form = document.createElement('form'); form.action='/form'; form.method='POST'; form.target='_blank'; document.body.append(form); form.submit();`,
      2
    );
    assert.equal(form.getURL(), `${base}/form`);
    await invoke("close_web_proxy_page", { pageId: form.id });
    // A popup that fails to load reports a navigation error on its page; the
    // session is not failed and the opener page stays usable.
    // State updates without navigationError keep the alert the page last showed.
    const emittedSince = (mark, check) => states.slice(mark).some((state) => check(state));
    const beforeDown = states.length;
    const down = await open(`void open('${unreachable}/down')`, 2);
    await until(() =>
      emittedSince(beforeDown, (state) => /^WebProxy\.PageLoadFailed/.test(state.navigationError || ""))
    );
    assert.ok(states.slice(beforeDown).every((state) => !state.error));
    assert.equal(managed.connectionFailure, "");
    const beforeSelect = states.length;
    await invoke("select_web_proxy_page", { pageId: root.id });
    await until(() => emittedSince(beforeSelect, (state) => state.navigationError === ""));
    assert.equal(managed.view.getVisible(), true);
    await invoke("close_web_proxy_page", { pageId: down.id });
    // A popup that turns into a download closes itself, as in Chromium.
    let downloadState = "";
    root.session.once("will-download", (_event, item) => {
      item.setSavePath(downloadPath);
      item.once("done", (_doneEvent, state) => {
        downloadState = state;
      });
    });
    await root.executeJavaScript("void open('/download')", true);
    await until(() => downloadState === "completed");
    await until(() => managed.tabs.snapshot().length === 1 && managed.tabs.current === managed.view);
    // A page destroyed without window.close() falls back to the opener once the
    // recording has moved to it, instead of failing the session.
    const doomed = await open("void open('/doomed')", 2);
    (doomed as any).destroy();
    await until(() => managed.tabs.snapshot().length === 1 && managed.view.getVisible());
    assert.equal(managed.tabs.current, managed.view);
    assert.equal(managed.connectionFailure, "");
    assert.equal(sources.at(-1), root.id);
    const openPage = async (path, count) => {
      await root.executeJavaScript(`void open('${path}')`, true);
      await until(
        () => managed.tabs.snapshot().length === count && managed.tabs.current.webContents.getURL() === `${base}${path}`
      );
      await until(() => !managed.tabs.current.webContents.isLoading());
      return managed.tabs.current.webContents;
    };
    // The current page is destroyed while a switch to another page is in
    // flight: the recording follows the page that ends up displayed.
    const first = await openPage("/first", 2);
    const second = await openPage("/second", 3);
    await invoke("select_web_proxy_page", { pageId: first.id });
    slowSources.set(second.id, 200);
    const switching = invoke("select_web_proxy_page", { pageId: second.id });
    await until(() => sources.at(-1) === second.id);
    (first as any).destroy();
    await switching;
    assert.equal(managed.tabs.current.webContents, second);
    assert.equal(sources.at(-1), second.id);
    // A second destruction before recovery settles must keep the opener hidden
    // until its own recording switch completes.
    let resumeFallback: () => void;
    fallbackReady = new Promise<void>((resolve) => {
      resumeFallback = resolve;
    });
    (second as any).destroy();
    try {
      await until(() => sources.at(-1) === root.id);
      assert.equal(managed.view.getVisible(), false, "the opener must stay hidden until recording is ready");
    } finally {
      resumeFallback();
    }
    await until(() => managed.view.getVisible());
    assert.equal(managed.connectionFailure, "");

    // If the next target is destroyed during a switch, recording returns to
    // the page that was displayed.
    const target = await openPage("/target", 2);
    const third = await openPage("/third", 3);
    slowSources.set(target.id, 200);
    const back = invoke("select_web_proxy_page", { pageId: target.id });
    await until(() => sources.at(-1) === target.id);
    (target as any).destroy();
    await back;
    await until(() => managed.tabs.snapshot().length === 2);
    assert.equal(managed.tabs.current.webContents, third);
    assert.equal(managed.tabs.current.getVisible(), true);
    assert.equal(sources.at(-1), third.id);
    assert.equal(managed.connectionFailure, "");
    slowSources.clear();
    await invoke("close_web_proxy_page", { pageId: third.id });
    const form2 = await open(
      `const f = document.createElement('form'); f.action='/form'; f.method='POST'; f.target='_blank'; document.body.append(f); f.submit();`,
      2
    );
    manager.setHostLocked(host.webContents.id, true);
    assert.equal(managed.tabs.current.getVisible(), false);
    await assert.rejects(invoke("select_web_proxy_page", { pageId: root.id }), /NavigationBlocked/);
    manager.setHostLocked(host.webContents.id, false);
    managed.autofillPending = true;
    await form2.executeJavaScript("void open('/must-not-open')", true);
    await delay(80);
    assert.equal(managed.tabs.snapshot().length, 2);
    managed.autofillPending = false;
    await root.executeJavaScript("void (() => { for (let i = 0; i < 14; i++) open('about:blank'); })()", true);
    await until(() => managed.tabs.snapshot().length === 16);
    await root.executeJavaScript("void open('/over-limit')", true);
    await delay(80);
    assert.equal(managed.tabs.snapshot().length, 16);
    assert.ok(!requests.includes("/over-limit"));
    assert.equal(sessions, 1, "popups must not create additional audited/login sessions");
    assert.ok(sources.includes(child.id) && sources.includes(root.id));
    await invoke("close_web_proxy_view");
    await until(() => form2.isDestroyed() && root.isDestroyed());
    console.log(
      "Website popup checks passed: opener, cookies, postMessage, named targets, blank writes, links/forms, failed popups, download popups, destroyed popups, source switching, navigation policy, locking and cleanup"
    );
  } finally {
    await rm(downloadPath, { force: true });
    manager.disposeHost(host.webContents.id);
    host.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
