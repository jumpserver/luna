import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("./autofill.js", import.meta.url), "utf8");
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
