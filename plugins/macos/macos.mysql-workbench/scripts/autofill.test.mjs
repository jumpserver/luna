import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("./autofill.js", import.meta.url), "utf8");
const bootstrap = await readFile(new URL("../../../shared/macos-db/autofill.js", import.meta.url), "utf8");
const session = { username: "token-id", host: "gateway.test", port: "5525" };
const prompt = "Save password for 'token-id@gateway.test:5525'?";

function node(role, attrs = {}, children = []) {
  const item = { AXRole: role, ...attrs, children };
  for (const child of children) child.AXParent = item;
  return item;
}

const group = (...children) => node("AXGroup", {}, children);
const button = (id, label) => node("AXButton", { AXDOMIdentifier: id, AXTitle: label });
const find = (root, match) => {
  if (match(root)) return root;
  for (const child of root.children) {
    const result = find(child, match);
    if (result) return result;
  }
};

function fixture({ text = prompt, preference, footer, active = true, connection = session, connected = false } = {}) {
  const title = group(button("closeButton", "Close"));
  const message = node("AXGroup", { AXDOMIdentifier: "dialogMessage" }, [node("AXStaticText", { AXValue: text })]);
  const actions = footer ?? group(button("alternative", "No"), button("accept", "Yes"), button("refuse", "Never"));
  const unrelated = button("other", "Yes");
  const window = node("AXWindow", {}, [node("AXWebArea", {}, [unrelated, title, group(message), actions])]);
  const $ = Object.assign((s) => s, {
    CFEqual: (a, b) => a === b,
    CFPreferencesCopyAppValue: (key, domain) => {
      assert.equal(key, "WorkbenchSaveJumpServerPasswords");
      assert.equal(domain, "com.jumpserver.client");
      // JXA returns a CFPropertyListRef, not the unwrapped JavaScript value.
      return { pointee: preference };
    }
  });
  const context = { $, ObjC: { castRefToObject: (ref) => ref.pointee, unwrap: (v) => v } };
  const answer = vm.runInNewContext(`${source}\nanswerPasswordStoragePrompt`, context);
  const pressed = [];
  const ui = {
    role: (item, role) => item.AXRole === role,
    named: (item, labels) => labels.includes(item.AXTitle),
    attribute: (item, key) => item[key],
    value: (item, key) => item[key],
    children: (item) => item.children,
    find,
    press: (item) => pressed.push(item),
    waitFor(probe, seconds, status) {
      assert.equal(seconds, 10);
      if (!probe()) throw new Error(status);
    }
  };
  return { pressed, ui, message, context, run: () => answer(window, { active }, connection, ui, () => connected) };
}

for (const { label, clipped, expanded, noPrompt, stale, blurAfter } of [
  { label: "new tile clipped at the window edge", clipped: true },
  { label: "expanded selector and exact title", expanded: true },
  { label: "new workspace connects without a prompt", noPrompt: true },
  { label: "old workspace alone cannot signal success", noPrompt: true, stale: true },
  { label: "focus lost before opening", blurAfter: "ok" },
  { label: "focus lost before filling the password", blurAfter: "new" }
]) {
  test(`Workbench second connection: ${label}`, () => {
    const { context, ui } = fixture();
    const autofill = vm.runInNewContext(`${source}\nautofill`, { ...context, Date: { now: () => 123 } });
    const app = { active: true };
    const name = `user%40mysql%20ssl%5B${"a".repeat(72)}%5D`;
    const title = `JumpServer - ${name} - 123`;
    const previous = `JumpServer - ${name} - 122`;
    const selector = node("AXGroup", { AXDOMIdentifier: "workspaceSelector", AXValue: previous });
    const status = node("AXStaticText", { AXValue: "Connected" });
    const home = button("__workspace_home__", "Home");
    const window = node(
      "AXWindow",
      { AXTitle: "MySQL Workbench" },
      expanded ? [selector, home, status] : [selector, status]
    );
    const add = button("newConnectionButton", "New Connection");
    const ok = button("ok", "OK");
    const fields = ["caption", "hostName", "port", "userName", "defaultSchema"].map((AXDOMIdentifier) =>
      node("AXTextField", { AXDOMIdentifier })
    );
    const oldTile = button("old", `${previous} A new Database Connection`);
    const tile = button("new", expanded ? title : `${title} A new Database Connection`);
    tile.AXFrame = { x: 1312, y: 1130, width: 270, height: clipped ? 1 : 120 };
    const password = node("AXTextField", { AXSubrole: "AXSecureTextField" });
    const confirm = button("ok", "OK");
    const steps = new Map([
      [selector, [selector, home, status]],
      [home, [add]],
      [add, [...fields, ok]],
      [ok, [node("AXGroup", { AXDOMIdentifier: "tilesHost" }, [oldTile, tile])]],
      [tile, noPrompt ? [selector, status] : [selector, status, password, confirm]],
      [confirm, [selector, status]]
    ]);
    const pressed = [];
    const driver = {
      ...ui,
      windows: () => [window],
      secureField: (item) => item.AXSubrole === "AXSecureTextField",
      waitFor(probe) {
        const item = probe();
        if (!item) throw new Error("Timed out");
        return item;
      },
      fill: (field, text) => (field.AXValue = text),
      clickPoint: (item) => item,
      click: (_, item) => {
        // A coordinate click at a clipped frame misses the actual button.
        if (item.AXFrame?.height !== 1) driver.press(item);
      },
      press(item) {
        assert.ok(steps.has(item), "Never open a previously saved connection");
        pressed.push(item.AXDOMIdentifier);
        window.children = steps.get(item);
        if (item.AXDOMIdentifier === blurAfter) app.active = false;
        if (item === confirm || (item === tile && noPrompt && !stale)) selector.AXValue = title;
      }
    };
    const connection = { ...session, name, database: "test", password: "fixture" };
    const run = () => autofill({ app }, connection, driver);
    if (stale) assert.throws(run, /Timed out/);
    else if (blurAfter) assert.throws(run, /Unexpected UI state/);
    else run();
    assert.deepEqual(
      fields.map((item) => item.AXValue),
      [title, session.host, session.port, session.username, "test"]
    );
    assert.deepEqual(pressed, [
      ...(expanded ? [] : ["workspaceSelector"]),
      "__workspace_home__",
      "newConnectionButton",
      "ok",
      ...(blurAfter === "ok" ? [] : ["new"]),
      ...(!noPrompt && !blurAfter ? ["ok"] : [])
    ]);
    assert.equal(password.AXValue, noPrompt || blurAfter ? undefined : connection.password);
  });
}

test("Workbench declines storage by default; only an explicit local boolean opts in", () => {
  for (const [preference, label] of [
    [undefined, "No"],
    [false, "No"],
    [1, "No"],
    ["true", "No"],
    [true, "Yes"]
  ]) {
    const f = fixture({ preference, connection: { ...session, WorkbenchSaveJumpServerPasswords: true } });
    f.run();
    assert.deepEqual(
      f.pressed.map((item) => item.AXTitle),
      [label]
    );
  }
});

test("matches the caption even when Workbench changes the order and meaning of action IDs", () => {
  const footer = group(button("refuse", "No"), button("alternative", "Never"), button("accept", "Yes"));
  const f = fixture({
    footer,
    connection: { ...session, host: "2001:db8::1" },
    text: "Save password for 'token-id@[2001:db8::1]:5525'?"
  });
  f.run();
  assert.equal(f.pressed[0], footer.children[0]);
});

test("Workbench 26.10 places a spacer before the footer and can leave a password prompt underneath", () => {
  for (const preference of [false, true]) {
    const f = fixture({ preference });
    const page = f.message.AXParent.AXParent;
    const [, title, content, actions] = page.children;
    const dialog = group(group(), group(), title.children[0], content, group(), actions);
    page.children = [group(button("ok", "OK"), button("cancel", "Cancel")), dialog];
    dialog.AXParent = page;
    f.run();
    assert.deepEqual(
      f.pressed.map((item) => item.AXTitle),
      [preference ? "Yes" : "No"]
    );
  }
});

test("does not combine actions from different groups or look past the dialog", () => {
  const f = fixture({ preference: true });
  const page = f.message.AXParent.AXParent;
  const [, title, content, actions] = page.children;
  const dialog = group(title, content, group(actions.children[0]), group(...actions.children.slice(1)));
  page.children = [dialog, actions];
  dialog.AXParent = page;
  f.run();
  assert.deepEqual(f.pressed, []);
});

test("other endpoints, confirmations and incomplete dialogs remain untouched", () => {
  for (const options of [
    { text: prompt.replace("token-id", "other-user") },
    { text: prompt.replace("gateway.test", "gateway.test.evil") },
    { text: prompt.replace("5525", "3306") },
    { text: "Delete this connection?" },
    { footer: group(button("ok", "Yes"), button("cancel", "No")) },
    { active: false }
  ]) {
    const f = fixture({ preference: true, ...options });
    f.run();
    assert.deepEqual(f.pressed, []);
  }
});

test("waits for a delayed prompt and answers it only once", () => {
  const f = fixture({ preference: true });
  f.ui.waitFor = (probe) => {
    f.message.AXDOMIdentifier = undefined;
    assert.equal(probe(), false);
    f.message.AXDOMIdentifier = "dialogMessage";
    assert.equal(probe(), true);
  };
  f.run();
  assert.deepEqual(
    f.pressed.map((item) => item.AXTitle),
    ["Yes"]
  );
});

test("a missing prompt is optional; a failed accessibility action is not", () => {
  for (const connected of [false, true]) {
    const f = fixture({ connected });
    f.message.AXDOMIdentifier = undefined;
    f.run();
    assert.deepEqual(f.pressed, []);
  }
  const f = fixture();
  f.ui.press = () => {
    throw new Error("AXPress failed");
  };
  assert.throws(f.run, /AXPress failed/);
});

for (const scenario of [
  "8.0.47 focused alert over the password dialog",
  "delayed warning over the submitted password dialog",
  "delayed query panel",
  "version sheet",
  "version sheet attached to the password dialog",
  "legacy dialog",
  "ready editor",
  "other connection",
  "server error",
  "another password prompt"
]) {
  test(`Classic Workbench: ${scenario}`, () => {
    const { ui } = fixture();
    const home = node("AXMenuItem", { AXTitle: "Home" });
    const ax = { AXMenuBar: group(home) };
    const add = button("add", "Add Connection");
    const main = node("AXWindow", { AXTitle: "MySQL Workbench" }, [add]);
    const setup = node("AXWindow", { AXTitle: "Setup New Connection" });
    const password = node("AXTextField", { AXSubrole: "AXSecureTextField" });
    const submit = button("submit", "OK");
    const prompt = node("AXWindow", { AXTitle: "Connect to MySQL Server" }, [password, submit]);
    const tile = button("tile", "JMS-3f demo");
    const alert = node("AXWindow", { AXSubrole: "AXSystemDialog", AXDescription: "alert" }, [
      group(
        node("AXUnknown", { AXValue: "Connection Warning (JMS-3f demo)" }),
        node("AXUnknown", { AXIdentifier: "action-button-1", AXValue: "Continue Anyway" })
      )
    ]);
    let windows = [main];
    let now = 0;
    let loginReadyAt;
    const pressed = [];
    const $ = Object.assign((s) => s, {
      NSThread: {
        sleepForTimeInterval(seconds) {
          now += seconds * 1000;
          if (!loginReadyAt || now < loginReadyAt) return;
          if (scenario === "delayed query panel") {
            windows = [main];
            main.children = [node("AXSplitGroup", { AXTitle: "Query Panel" })];
          } else windows = [prompt, alert, main];
        }
      },
      CGEventCreateKeyboardEvent() {},
      CGEventSetFlags() {},
      CGEventPost() {},
      AXUIElementPerformAction(item) {
        pressed.push(item);
        if (item === add) windows = [setup, main];
        else if (item === tile) windows = [prompt, main];
        else if (item === submit) {
          windows = [main];
          if (scenario.startsWith("8.0.47")) {
            windows.unshift(prompt);
            ax.AXFocusedWindow = alert;
          } else if (scenario.startsWith("delayed")) {
            windows.unshift(prompt);
            loginReadyAt = now + 12_000;
          } else if (scenario === "version sheet") {
            main.children = [node("AXSheet", {}, alert.children)];
          } else if (scenario === "version sheet attached to the password dialog") {
            windows.unshift(prompt);
            prompt.children.push(node("AXSheet", {}, alert.children));
          } else if (scenario === "legacy dialog") {
            windows.unshift(node("AXWindow", { AXSubrole: "AXDialog" }, [button("continue", "仍然继续")]));
          } else if (scenario === "ready editor") {
            main.children = [node("AXSplitGroup", { AXTitle: "Query Panel" })];
          } else if (scenario === "other connection") {
            alert.AXSubrole = "AXDialog";
            alert.children[0].children[0].AXValue = "Connection Warning (JMS-other demo)";
            windows.unshift(alert);
          } else if (scenario === "server error") {
            windows.unshift(node("AXWindow", { AXSubrole: "AXDialog" }, [button("ok", "OK")]));
          } else windows.unshift(prompt);
        }
        return -25204;
      }
    });
    const autofill = vm.runInNewContext(`${source}\nautofillClassic`, { $, Date: { now: () => 123 } });
    const driver = {
      ...ui,
      windows: () => windows,
      button: (root) => (root === main ? add : root === prompt ? submit : button("ok", "OK")),
      field: () => node("AXTextField"),
      clickPoint() {},
      click() {},
      secureField: (item) => item.AXSubrole === "AXSecureTextField",
      fill: (item, text) => (item.AXValue = text),
      press() {
        main.children.push(tile);
        windows = [main];
      },
      waitFor: vm.runInNewContext(`${bootstrap}\nwaitFor`, {
        $,
        Date: { now: () => now },
        ObjC: { import() {}, bindFunction() {} }
      })
    };
    const run = () =>
      autofill(
        { app: { active: true }, ax },
        { ...session, name: "demo", password: "fixture", database: "fixture" },
        driver
      );
    if (["other connection", "server error", "another password prompt"].includes(scenario)) {
      assert.throws(run, { message: "1" });
    } else run();
    if (loginReadyAt) assert.ok(now >= loginReadyAt, "wait for the warning or query panel before returning");
    assert.equal(password.AXValue, "fixture");
    assert.deepEqual(pressed, [add, tile, submit]);
  });
}
