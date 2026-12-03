import { WebContentsView } from "electron";
import { installWebProxyNavigationGuard } from "./script";

// One browser session owns all popup contexts. Chromium creates the contexts so
// opener, named targets, form submissions and about:blank document writes survive.
export function createWebsiteTabs({
  root,
  host,
  canOpen,
  canNavigate,
  blocked,
  prepare,
  changed,
  switchSource,
  failed
}) {
  const pages = new Map([[root.webContents.id, { view: root, error: "" }]]);
  let current = root;
  let visible = false;
  let disposed = false;
  let pending = Promise.resolve();
  const snapshot = () =>
    [...pages].map(([id, page]) => ({
      id,
      title: page.view.webContents.getTitle(),
      url: page.view.webContents.getURL(),
      closable: page.view !== root
    }));
  const publish = () => {
    if (!disposed) changed();
  };
  function sync() {
    for (const { view } of pages.values()) view.setVisible(visible && view === current);
    if (visible && !current.webContents.isDestroyed()) current.webContents.focus();
  }
  function enqueue(action) {
    const operation = pending.then(() => {
      if (!disposed) return action();
    });
    pending = operation.catch((error) => {
      if (!disposed) failed(error);
    });
    return operation;
  }
  async function activate(view) {
    if (view === current) return;
    // Keep the old page displayed and alive until its recording source is replaced.
    await switchSource(view.webContents);
    if (disposed || view.webContents.isDestroyed()) return;
    current = view;
    sync();
    publish();
  }
  function select(id) {
    return enqueue(async () => {
      const page = pages.get(id);
      if (!page) return;
      await activate(page.view);
    });
  }
  function close(id) {
    return enqueue(async () => {
      const page = pages.get(id);
      if (!page || page.view === root) return;
      if (current === page.view) await activate(root);
      pages.delete(id);
      if (!host.isDestroyed()) host.contentView.removeChildView(page.view);
      page.view.webContents.close({ waitForBeforeUnload: false });
      publish();
    });
  }
  function install(view) {
    const contents = view.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      if (disposed || !canOpen()) return { action: "deny" };
      // ponytail: bound popup resources to 16 pages per session; make this a
      // server policy if deployments need larger browser workspaces.
      if (pages.size >= 16) {
        blocked("WebProxy.PopupLimitReached");
        return { action: "deny" };
      }
      if (url !== "about:blank" && !canNavigate(url)) {
        blocked("WebProxy.AddressNotAllowed");
        return { action: "deny" };
      }
      return {
        action: "allow",
        outlivesOpener: true,
        overrideBrowserWindowOptions: {
          webPreferences: {
            session: root.webContents.session,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            devTools: false,
            webSecurity: true,
            allowRunningInsecureContent: false
          }
        },
        createWindow: (options) => {
          // Adopt Chromium's guest, which carries the opener and POST data.
          const child = new WebContentsView({ webContents: options.webContents });
          child.setVisible(false);
          child.setBounds(root.getBounds());
          host.contentView.addChildView(child);
          pages.set(child.webContents.id, { view: child, error: "" });
          prepare(child.webContents);
          install(child);
          // Activate after Chromium finishes creating the popup.
          setImmediate(() => {
            if (disposed || child.webContents.isDestroyed()) return;
            publish();
            void select(child.webContents.id).catch(() => {});
          });
          return child.webContents;
        }
      };
    });
    contents.on("focus", () => {
      if (visible && current !== view && canOpen()) void select(contents.id).catch(() => {});
    });
    if (view === root) return;
    installWebProxyNavigationGuard(contents, blocked, (url) => url === "about:blank" || canNavigate(url), true);
    contents.on("before-input-event", (event, input) => root.webContents.emit("before-input-event", event, input));
    contents.on("before-mouse-event", (event, input) => root.webContents.emit("before-mouse-event", event, input));
    contents.on("context-menu", (event) => root.webContents.emit("context-menu", event));
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    contents.on("content-bounds-updated", (event) => event.preventDefault());
    contents.on("close", (event) => {
      if (disposed || !pages.has(contents.id)) return;
      event.preventDefault();
      void close(contents.id).catch(() => {});
    });
    for (const event of ["did-start-loading", "did-stop-loading", "page-title-updated", "did-navigate-in-page"]) {
      contents.on(event, publish);
    }
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame) pages.get(contents.id).error = "";
    });
    contents.on("did-fail-load", (_event, code, description, _url, mainFrame) => {
      if (mainFrame && code !== -3) {
        pages.get(contents.id).error = `WebProxy.PageLoadFailed: ${description}`;
        publish();
      }
    });
    contents.on("render-process-gone", () => {
      pages.get(contents.id).error = "WebProxy.PageClosed";
      publish();
    });
    contents.once("destroyed", () => {
      if (disposed || !pages.has(contents.id)) return;
      // An unexpected source loss must end audited interaction rather than
      // leaving a usable page whose recording is still bound to a dead source.
      pages.delete(contents.id);
      if (current === view) {
        current = root;
        failed(new Error("WebProxy.PageClosed"));
      }
      if (!host.isDestroyed()) host.contentView.removeChildView(view);
      publish();
    });
  }
  install(root);
  return {
    get current() {
      return current;
    },
    get error() {
      return pages.get(current.webContents.id)?.error || "";
    },
    snapshot,
    select,
    close,
    setVisible(value) {
      visible = value;
      sync();
    },
    setBounds(bounds) {
      for (const { view } of pages.values()) view.setBounds(bounds);
    },
    forEach(callback) {
      for (const { view } of pages.values()) callback(view.webContents);
    },
    dispose() {
      disposed = true;
      current = root;
      for (const { view } of pages.values()) {
        if (view === root) continue;
        if (!host.isDestroyed()) host.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
      }
      pages.clear();
    }
  };
}
