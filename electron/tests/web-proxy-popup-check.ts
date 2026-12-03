import assert from "node:assert/strict";
import { createServer } from "node:http";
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
  const host = new BrowserWindow({ show: true, webPreferences: { sandbox: true } });
  const event = { sender: host.webContents };
  const states: any[] = [];
  let sessions = 0;
  const sources: number[] = [];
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
      allowedUrls: [base],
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
    manager.setHostLocked(host.webContents.id, true);
    assert.equal(managed.tabs.current.getVisible(), false);
    await assert.rejects(invoke("select_web_proxy_page", { pageId: root.id }), /NavigationBlocked/);
    manager.setHostLocked(host.webContents.id, false);
    managed.autofillPending = true;
    await form.executeJavaScript("void open('/must-not-open')", true);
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
    await until(() => form.isDestroyed() && root.isDestroyed());
    console.log(
      "Website popup checks passed: opener, cookies, postMessage, named targets, blank writes, links/forms, source switching, navigation policy, locking and cleanup"
    );
  } finally {
    manager.disposeHost(host.webContents.id);
    host.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
