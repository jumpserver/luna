import { WebContentsView } from "electron";
import { WebProxyError } from "./control";
import { INTERACTION_WORLD } from "./interaction";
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
  // Keep each page's WebContents: a view's webContents reads undefined once destroyed.
  const rootContents = root.webContents;
  const pages = new Map([[rootContents.id, { view: root, contents: rootContents, error: "", favicon: "" }]]);
  const session = rootContents.session;
  let current = root;
  let recordingSource = root;
  let visible = false;
  let disposed = false;
  let pending = Promise.resolve();
  const snapshot = () =>
    [...pages]
      .filter(([, page]) => !page.contents.isDestroyed())
      .map(([id, page]) => ({
        id,
        title: page.contents.getTitle(),
        url: page.contents.getURL(),
        favicon: page.favicon,
        closable: page.view !== root
      }));
  const publish = () => {
    if (!disposed) changed();
  };
  function sync() {
    const show = visible && current === recordingSource;
    for (const { view } of pages.values()) view.setVisible(show && view === current);
    const contents = current.webContents;
    if (show && contents && !contents.isDestroyed()) contents.focus();
  }
  function setError(contents, message) {
    const page = pages.get(contents.id);
    if (page) page.error = message;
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
  async function restoreSource() {
    const view = current;
    if (view === recordingSource) return;
    const contents = view.webContents;
    if (!contents || contents.isDestroyed()) throw new WebProxyError("WebProxy.PageClosed");
    await switchSource(contents);
    if (disposed) return;
    // Current can change again while capture opens. Only show the page
    // whose recording source has been acknowledged.
    recordingSource = view;
    sync();
    publish();
  }
  async function activate(view) {
    const contents = view.webContents;
    if (view === current || !contents || contents.isDestroyed()) return;
    // Keep the old page displayed and alive until its recording source is replaced.
    await switchSource(contents);
    if (disposed) return;
    recordingSource = view;
    if (contents.isDestroyed()) {
      sync();
      await restoreSource();
      return;
    }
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
      // The destroyed handler already removed a page that went away meanwhile.
      if (!pages.delete(id)) return;
      if (!host.isDestroyed()) host.contentView.removeChildView(page.view);
      if (!page.contents.isDestroyed()) page.contents.close({ waitForBeforeUnload: false });
      publish();
    });
  }
  // Chromium closes a popup whose navigation became a download. Do the same, so
  // the download does not leave an empty page selected. Wait until the download
  // has a save location, so the popup outlives a save dialog; closing it after
  // that does not interrupt the download.
  const closeDownloadPopup = (_event, item, contents) => {
    if (!contents || contents === rootContents || contents.isDestroyed()) return;
    if (!pages.has(contents.id) || contents.getURL()) return;
    let closing = false;
    const closePopup = () => {
      if (closing) return;
      closing = true;
      void close(contents.id).catch(() => {});
    };
    item.once("updated", closePopup);
    item.once("done", closePopup);
  };
  session.on("will-download", closeDownloadPopup);
  function install(view) {
    const contents = view.webContents;
    const id = contents.id;
    const page = pages.get(id);
    let iconRevision = 0;
    contents.on("did-navigate", () => {
      iconRevision++;
      if (page.favicon) {
        page.favicon = "";
        publish();
      }
    });
    contents.on("page-favicon-updated", async (_event, urls: string[]) => {
      const revision = ++iconRevision;
      const url = urls.find((src) => src.length <= 128 * 1024 && (src.startsWith("data:image/") || canNavigate(src)));
      // Load inside the page's proxy session. Only a small raster image crosses into the client UI.
      let favicon = "";
      if (url) {
        const code = `(async () => {
          const image = new Image();
          image.crossOrigin = "anonymous";
          image.src = ${JSON.stringify(url)};
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 32;
          canvas.getContext("2d").drawImage(image, 0, 0, 32, 32);
          return canvas.toDataURL();
        })()`;
        favicon = await contents.executeJavaScriptInIsolatedWorld(INTERACTION_WORLD, [{ code }]).catch(() => "");
      }
      if (revision !== iconRevision || !pages.has(id) || page.favicon === favicon) return;
      page.favicon = favicon;
      publish();
    });
    const reportBlocked = (message) => blocked(contents, message);
    contents.setWindowOpenHandler(({ url }) => {
      if (disposed || !canOpen()) return { action: "deny" };
      // ponytail: bound popup resources to 16 pages per session; make this a
      // server policy if deployments need larger browser workspaces.
      if (pages.size >= 16) {
        reportBlocked("WebProxy.PopupLimitReached");
        return { action: "deny" };
      }
      if (url !== "about:blank" && !canNavigate(url)) {
        reportBlocked("WebProxy.AddressNotAllowed");
        return { action: "deny" };
      }
      return {
        action: "allow",
        outlivesOpener: true,
        overrideBrowserWindowOptions: {
          webPreferences: {
            session,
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
          const childContents = options.webContents;
          const child = new WebContentsView({ webContents: childContents });
          child.setVisible(false);
          child.setBounds(root.getBounds());
          // Keep the popup below the native input shield and client overlays.
          const index = host.contentView.children.indexOf(root);
          host.contentView.addChildView(child, index >= 0 ? index + 1 : undefined);
          pages.set(childContents.id, { view: child, contents: childContents, error: "", favicon: "" });
          prepare(childContents);
          install(child);
          // Activate after Chromium finishes creating the popup.
          setImmediate(() => {
            if (disposed || childContents.isDestroyed()) return;
            publish();
            void select(childContents.id).catch(() => {});
          });
          return childContents;
        }
      };
    });
    contents.on("focus", () => {
      if (visible && current !== view && canOpen()) void select(contents.id).catch(() => {});
    });
    if (view === root) return;
    installWebProxyNavigationGuard(contents, reportBlocked, (url) => url === "about:blank" || canNavigate(url), true);
    // The opener page's handlers apply the session's input and safe mode rules.
    const forward = (name) => (event, input) => {
      if (!rootContents.isDestroyed()) rootContents.emit(name, event, input);
    };
    contents.on("before-input-event", forward("before-input-event"));
    contents.on("before-mouse-event", forward("before-mouse-event"));
    contents.on("context-menu", forward("context-menu"));
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    contents.on("content-bounds-updated", (event) => event.preventDefault());
    // window.close() arrives as this event, which Electron's typings do not list.
    // The destroyed handler below also covers a page that is destroyed directly.
    contents.on("close", (event) => {
      if (disposed || !pages.has(contents.id)) return;
      event.preventDefault();
      void close(contents.id).catch(() => {});
    });
    for (const event of ["did-start-loading", "did-stop-loading", "page-title-updated", "did-navigate-in-page"]) {
      contents.on(event, publish);
    }
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame && !event.isSameDocument) setError(contents, "");
    });
    contents.on("did-fail-load", (_event, code, description, _url, mainFrame) => {
      if (!mainFrame || code === -3) return;
      // Keep URLs out of the message, as the opener page's load failures do.
      const failure = /^ERR_[A-Z0-9_]{1,64}$/.test(description) ? description : "";
      setError(contents, failure ? `WebProxy.PageLoadFailed: ${failure}` : "WebProxy.PageLoadFailed");
      publish();
    });
    contents.on("render-process-gone", () => {
      setError(contents, "WebProxy.PageClosed");
      publish();
    });
    contents.once("destroyed", () => {
      if (disposed || !pages.has(contents.id)) return;
      pages.delete(contents.id);
      if (!host.isDestroyed()) host.contentView.removeChildView(view);
      if (current === view) {
        current = root;
        sync();
        void enqueue(restoreSource).catch(() => {});
      }
      publish();
    });
  }
  install(root);
  return {
    get current() {
      return current;
    },
    get error() {
      const contents = current.webContents;
      return (contents && pages.get(contents.id)?.error) || "";
    },
    snapshot,
    setError,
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
      for (const { contents } of pages.values()) {
        if (!contents.isDestroyed()) callback(contents);
      }
    },
    dispose() {
      disposed = true;
      current = root;
      session.removeListener("will-download", closeDownloadPopup);
      for (const { view, contents } of pages.values()) {
        if (view === root) continue;
        if (!host.isDestroyed()) host.contentView.removeChildView(view);
        if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      }
      pages.clear();
    }
  };
}
