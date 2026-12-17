// eslint-disable-next-line no-unused-vars -- osascript bootstrap calls this function.
function configureApplication(id) {
  if (id === "com.oracle.mysqlworkbench") return { args: ["--args", "--force-renderer-accessibility"], autofill };
  if (id === "com.oracle.workbench.MySQLWorkbench") return { args: [], autofill: autofillClassic };
}

function passwordStorageButton(window, session, save, ui) {
  const { attribute, children, find, named, role, value } = ui;
  const byId = (id) => (item) => value(item, "AXDOMIdentifier") === id;
  const message = find(window, byId("dialogMessage"));
  if (!message) return;
  const host = session.host.includes(":") ? `[${session.host}]` : session.host;
  const prompt = `Save password for '${session.username}@${host}:${session.port}'?`;
  if (!find(message, (item) => value(item, "AXValue") === prompt || named(item, [prompt]))) return;

  // Chromium may flatten the dialog itself. Locate its title and action row next to
  // the message's content row, not an arbitrary Yes/No elsewhere in the window.
  let content = message;
  for (let depth = 0; depth < 8; depth++) {
    const parent = attribute(content, "AXParent");
    if (!parent || role(parent, "AXWindow")) return;
    const rows = children(parent);
    const i = rows.findIndex((row) => $.CFEqual(row, content));
    if (i > 0 && rows[i + 1] && find(rows[i - 1], byId("closeButton"))) {
      // 26.10.0.1 can insert a spacer between the message and the actions.
      // Skip only a button-free row inside this dialog, never a sibling dialog.
      let footer = rows[i + 1];
      if (role(parent, "AXGroup") && rows[i + 2] && !find(footer, (item) => role(item, "AXButton"))) {
        footer = rows[i + 2];
      }
      const controls = ["accept", "refuse", "alternative"].map((id) => find(footer, byId(id)));
      if (controls.every((item) => item && role(item, "AXButton"))) {
        const choices = ["Yes", "No", "Never"].map((label) => controls.find((item) => named(item, [label])));
        if (choices.every(Boolean)) return choices[save ? 0 : 1];
      }
    }
    if (role(parent, "AXWebArea")) return;
    content = parent;
  }
}

function autofill({ app, ax }, session, ui) {
  const { value, find, waitFor, windows, role, secureField, named, fill } = ui;

  function byId(root, id) {
    return find(root, (element) => value(element, "AXDOMIdentifier") === id);
  }

  function press(element) {
    if (!app.active) throw new Error("Unexpected UI state");
    ui.press(element);
  }

  const window = waitFor(() => windows(ax).find((item) => named(item, ["MySQL Workbench"])), 25, 4);
  waitFor(() => byId(window, "newConnectionButton") || byId(window, "workspaceSelector"), 12, 5);
  if (byId(window, "caption") || find(window, secureField)) throw new Error("Unexpected UI state");
  if (!byId(window, "newConnectionButton")) {
    const home = () => byId(window, "__workspace_home__");
    if (!home()) press(waitFor(() => byId(window, "workspaceSelector")));
    press(waitFor(home));
  }
  press(waitFor(() => byId(window, "newConnectionButton")));

  const caption = waitFor(() => byId(window, "caption"));
  const name = `JumpServer - ${session.name} - ${Date.now()}`;
  fill(caption, name);
  for (const [id, text] of Object.entries({
    hostName: session.host,
    port: session.port,
    userName: session.username,
    defaultSchema: session.database
  }))
    fill(byId(window, id), text);
  press(byId(window, "ok"));
  const tile = waitFor(() => {
    if (byId(window, "caption")) return;
    const tiles = byId(window, "tilesHost");
    if (!tiles) return;
    return find(tiles, (element) => {
      if (!role(element, "AXButton")) return false;
      const title = value(element, "AXTitle");
      return title === name || title?.startsWith(`${name} `);
    });
  });
  // Workbench 26.x clips offscreen tiles to a one-pixel AXFrame at the window edge.
  // AXPress activates the matching tile even when its center cannot be clicked.
  press(tile);

  const connected = () => {
    const workspace = byId(window, "workspaceSelector");
    return (
      workspace &&
      find(workspace, (item) => value(item, "AXValue") === name) &&
      find(window, (item) => role(item, "AXStaticText") && ["Connected", "已连接"].includes(value(item, "AXValue")))
    );
  };
  const password = waitFor(() => find(window, secureField) || (connected() && true));
  if (password === true) return;
  const ok = byId(window, "ok");
  if (!ok || !app.active) throw new Error("Unexpected UI state");
  fill(password, session.password);
  press(ok);

  answerPasswordStoragePrompt(window, app, session, ui, connected);
}

function answerPasswordStoragePrompt(window, app, session, ui, connected) {
  // Only the user's local preference can opt in to storing a JumpServer credential.
  const pref = $.CFPreferencesCopyAppValue($("WorkbenchSaveJumpServerPasswords"), $("com.jumpserver.client"));
  // JXA exposes the CFPropertyListRef as a reference, even for a Boolean.
  const save = ObjC.unwrap(ObjC.castRefToObject(pref)) === true;
  const timeout = "optional-save-prompt";
  try {
    ui.waitFor(
      () => {
        if (!app.active) return true;
        const control = passwordStorageButton(window, session, save, ui);
        if (!control) return connected();
        if (app.active) ui.press(control);
        return true;
      },
      10,
      timeout
    );
  } catch (error) {
    if (error.message === timeout) return; // Some Workbench configurations never prompt.
    throw error;
  }
}

function classicVersionWarning(ax, name, ui) {
  const { attribute, value, find, windows, role, named, children } = ui;
  const titles = [`Connection Warning (${name})`, `连接警告 (${name})`];
  const actions = ["Continue Anyway", "仍然继续"];
  const matches = (item, labels) => named(item, labels) || labels.includes(value(item, "AXValue"));
  const warning = (window) => {
    // 8.0.47 can expose an untitled system alert with the connection name and
    // action in child elements, even while the password dialog is still listed.
    if (named(window, ["MySQL Workbench", "Connect to MySQL Server", "连接到 MySQL 服务器"])) {
      return children(window).some((item) => role(item, "AXSheet") && warning(item));
    }
    if (!find(window, (item) => matches(item, actions))) return false;
    const title = find(window, (item) =>
      ["AXTitle", "AXDescription", "AXValue"].some((key) => {
        const text = value(item, key);
        return typeof text === "string" && /^(Connection Warning|连接警告) \(/.test(text);
      })
    );
    if (title) return matches(title, titles);
    return role(window, "AXWindow") && value(window, "AXSubrole") === "AXDialog";
  };
  const focused = attribute(ax, "AXFocusedWindow");
  return (focused && warning(focused)) || windows(ax).some(warning);
}

function autofillClassic({ app, ax }, session, ui) {
  const {
    attribute,
    value,
    find,
    waitFor,
    windows,
    role,
    secureField,
    named,
    field,
    button,
    press,
    fill,
    clickPoint,
    click
  } = ui;

  const setup = () => windows(ax).find((window) => named(window, ["Setup New Connection", "设置新连接"]));
  const passwordPrompt = () =>
    windows(ax).find((window) => named(window, ["Connect to MySQL Server", "连接到 MySQL 服务器"]));
  const homeMenu = waitFor(
    () => {
      const menuBar = attribute(ax, "AXMenuBar");
      return menuBar && find(menuBar, (item) => role(item, "AXMenuItem") && named(item, ["Home", "主页"]));
    },
    25,
    4
  );
  const main = () => windows(ax).find((window) => named(window, ["MySQL Workbench"]));
  const addConnection = () => {
    const window = main();
    return window && button(window, ["Add Connection", "添加连接"]);
  };
  if (setup() || passwordPrompt()) throw new Error("Unexpected UI state");
  if (!addConnection()) press(homeMenu);
  // The AX action can time out while the native modal is open. Wait for the dialog before editing.
  const openModal = (element) => {
    if (!app.active) throw new Error("Unexpected UI state");
    const result = $.AXUIElementPerformAction(element, $("AXPress"));
    if (result !== 0 && result !== -25204) throw new Error("Unexpected UI state");
  };
  openModal(waitFor(addConnection));
  const dialog = waitFor(setup);
  const connectionId = `JMS-${Date.now().toString(36)}`;
  const name = `${connectionId} ${session.name.replaceAll("/", "-")}`;

  // ponytail: AXValue sets the Cocoa field without notifying Workbench's connection model.
  // Trigger its text-change callback with a reversible edit until Workbench commits AX writes itself.
  for (const [labels, text] of [
    [["Connection Name", "连接名称"], name],
    [["Host Name", "Hostname", "主机名"], session.host],
    [["Port", "端口"], session.port],
    [["User Name", "Username", "用户名"], session.username],
    [["Default Schema", "默认架构"], session.database]
  ]) {
    const control = field(dialog, labels);
    fill(control, text);
    click(app, clickPoint(control));
    $.NSThread.sleepForTimeInterval(0.12);
    // Command-Right, Space, Backspace and Tab.
    for (const [key, flags] of [
      [124, $.kCGEventFlagMaskCommand],
      [49, 0],
      [51, 0],
      [48, 0]
    ]) {
      if (!app.active) throw new Error("Unexpected UI state");
      for (const down of [true, false]) {
        const event = $.CGEventCreateKeyboardEvent(null, key, down);
        $.CGEventSetFlags(event, flags);
        $.CGEventPost($.kCGHIDEventTap, event);
      }
      $.NSThread.sleepForTimeInterval(0.06);
    }
    waitFor(() => (value(control, "AXValue") ?? "") === text, 2);
  }
  press(button(dialog, ["OK"]));
  // A named connection also avoids the legacy editor crash when showing a server-version warning.
  openModal(
    waitFor(() => {
      const window = main();
      // Workbench exposes the tile's shortened caption through Accessibility.
      return (
        !setup() &&
        window &&
        find(window, (item) => role(item, "AXButton") && value(item, "AXTitle")?.startsWith(`${connectionId} `))
      );
    })
  );

  const editor = () => {
    const window = main();
    return window && find(window, (item) => role(item, "AXSplitGroup") && named(item, ["Query Panel"]));
  };
  // Leave the compatibility decision to the user, including when the alert
  // overlays the just-submitted password dialog.
  const versionWarning = () => classicVersionWarning(ax, name, ui);
  const opened = waitFor(() => {
    if (versionWarning()) return {};
    const prompt = passwordPrompt();
    if (prompt) return { prompt };
    if (editor()) return {};
  });
  if (!opened.prompt) return;
  const remember = find(opened.prompt, (item) => role(item, "AXCheckBox"));
  if (remember && value(remember, "AXValue") !== 0) throw new Error("Unexpected password storage state");
  const password = find(opened.prompt, secureField);
  fill(password, session.password);
  openModal(button(opened.prompt, ["OK"]));
  // Cold starts can take more than eight seconds to finish login and expose
  // the version warning through Accessibility, even after selecting a schema.
  waitFor(() => versionWarning() || (!passwordPrompt() && editor()), 25);
}
