import type { ClientNoticeSnapshot } from "~/types";
import type {
  FaceEngineConfig,
  FaceEngineStatus,
  FaceFlowEvent,
  FaceFrameResult,
  FacePerson,
  FaceSessionStart,
  FaceSessionStarted
} from "~/types/face";
import { createWebProxyBridge } from "@jumpserver/web-proxy/bridge";
import { getCurrentScope, onScopeDispose } from "vue";
import { getDesktopRuntime, isElectronRuntime } from "~/utils/runtime";
import { cancelHttpLoginConfirmation, requestHttpConnectionConfirmation } from "./httpConfirmation";
import { isLocalAiSettingsCommand, unwrapLocalAiResult } from "../codex/errorProtocol";

export interface DesktopEvent<T> {
  event?: string;
  id?: number;
  payload: T;
}

export type DesktopUnlistenFn = () => void;
export type DesktopTheme = "light" | "dark";

export interface DesktopWindowOptions {
  url?: string;
  title?: string;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  center?: boolean;
  resizable?: boolean;
  fullscreen?: boolean;
  decorations?: boolean;
  transparent?: boolean;
  visible?: boolean;
  [key: string]: unknown;
}

export interface DesktopDialogFilter {
  name: string;
  extensions: string[];
}

export interface DesktopOpenDialogOptions {
  title?: string;
  defaultPath?: string;
  directory?: boolean;
  multiple?: boolean;
  filters?: DesktopDialogFilter[];
}

export interface DesktopSaveDialogOptions {
  title?: string;
  defaultPath?: string;
  filters?: DesktopDialogFilter[];
}

export interface DesktopFileEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymlink: boolean;
}

export interface DesktopFileInfo {
  isFile: boolean;
  isDirectory: boolean;
  isSymlink: boolean;
  size: number;
  mtime: Date | null;
}

interface ElectronSubscription {
  eventId: number;
  callbackId: number;
}

interface ElectronDesktopApi {
  runtime: "electron";
  windowLabel: string;
  platform: string;
  invoke: <T>(command: string, args?: unknown, options?: unknown) => Promise<T>;
  listen: <T>(event: string, handler: (event: DesktopEvent<T>) => void) => Promise<ElectronSubscription>;
  unlisten: (subscription: ElectronSubscription) => Promise<void>;
  emit: <T>(event: string, payload?: T) => Promise<void>;
  convertFileSrc: (filePath: string, protocol?: string) => string;
}

const electronApi = () => (globalThis as typeof globalThis & { __JMS_DESKTOP__?: ElectronDesktopApi }).__JMS_DESKTOP__;

interface ClientNoticeOverlayBridge {
  listen: (handler: (snapshot: ClientNoticeSnapshot) => void) => () => void;
  dismiss: (id: string) => void;
}

export const clientNoticeOverlay = () =>
  (globalThis as typeof globalThis & { __JMS_CLIENT_NOTICES__?: ClientNoticeOverlayBridge }).__JMS_CLIENT_NOTICES__;

const requireElectron = () => {
  const electron = electronApi();
  if (!electron) throw new Error("Electron bridge is unavailable in the web runtime");
  return electron;
};

export const desktopRuntime = getDesktopRuntime;
export const hasDesktopBridge = isElectronRuntime;

let loginGeneration = 0;

export async function desktopInvoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (command === "auth_cancel") {
    loginGeneration += 1;
    cancelHttpLoginConfirmation();
  }
  const generation = loginGeneration;
  const requestArgs = { ...args };
  const result = await requireElectron().invoke<T>(command, requestArgs);
  if (isLocalAiSettingsCommand(command)) return unwrapLocalAiResult(result);
  if (command !== "auth_login" && command !== "bootstrap_auth_session") return result;
  const response = result as { status?: string; origin?: string } | null;
  if (response?.status !== "http-confirmation-required") return result;
  if (command === "auth_login" && generation !== loginGeneration) return { status: "stale" } as T;
  const origin = new URL(String(requestArgs.site)).origin;
  if (!origin.startsWith("http://") || response.origin !== origin) throw new Error("Invalid HTTP confirmation origin");
  const accepted = await requestHttpConnectionConfirmation(origin, command);
  if (!accepted || (command === "auth_login" && generation !== loginGeneration)) return { status: "stale" } as T;
  return requireElectron().invoke<T>(command, { ...requestArgs, httpRiskAccepted: true });
}

export async function desktopListen<T>(
  event: string,
  handler: (event: DesktopEvent<T>) => void
): Promise<DesktopUnlistenFn> {
  const electron = requireElectron();
  const subscription = await electron.listen(event, handler);
  return () => void electron.unlisten(subscription);
}

/**
 * Keep a desktop subscription for the lifetime of the current effect scope (setup or a lifecycle hook).
 * Registration is async, so a scope that ends first still releases it once it resolves. No-op outside Electron.
 */
export function useDesktopSubscription(subscribe: () => Promise<DesktopUnlistenFn>) {
  if (!isElectronRuntime()) return;
  let unlisten: DesktopUnlistenFn | undefined;
  let disposed = false;
  void subscribe().then((off) => {
    if (disposed) off();
    else unlisten = off;
  });
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      unlisten?.();
    });
  }
}

export async function desktopEmit<T>(event: string, payload?: T): Promise<void> {
  if (!isElectronRuntime()) return;
  await requireElectron().emit(event, payload);
}

export const desktopWindow = {
  label: () => electronApi()?.windowLabel || "main",
  isMaximized: () => {
    const electron = requireElectron();
    return electron.invoke<boolean>("plugin:window|is_maximized", { label: electron.windowLabel });
  },
  onResized: (handler: () => void) => desktopListen("desktop://resize", handler),
  onFullscreenChanged: (handler: (fullscreen: boolean) => void) =>
    desktopListen<boolean>("desktop://fullscreen", (event) => handler(Boolean(event.payload))),
  async toggleFullscreen() {
    const electron = requireElectron();
    const fullscreen = await electron.invoke<boolean>("plugin:window|is_fullscreen", {
      label: electron.windowLabel
    });
    await electron.invoke("plugin:window|set_fullscreen", { label: electron.windowLabel, fullscreen: !fullscreen });
  },
  setFullscreen(fullscreen: boolean) {
    const electron = requireElectron();
    return electron.invoke<void>("plugin:window|set_fullscreen", { label: electron.windowLabel, fullscreen });
  },
  setTitle(title: string) {
    const electron = requireElectron();
    return electron.invoke<void>("plugin:window|set_title", { label: electron.windowLabel, title });
  },
  startDragging() {
    const electron = requireElectron();
    return electron.invoke<void>("plugin:window|start_dragging", { label: electron.windowLabel });
  },
  async open(label: string, options: DesktopWindowOptions) {
    await requireElectron().invoke("plugin:webview|create_webview_window", { options: { ...options, label } });
    return { label };
  },
  theme(): Promise<DesktopTheme | null> {
    const electron = requireElectron();
    return electron.invoke<DesktopTheme>("plugin:window|theme", { label: electron.windowLabel });
  },
  onThemeChanged(handler: (event: DesktopEvent<DesktopTheme>) => void) {
    return desktopListen<DesktopTheme>("desktop://theme-changed", handler);
  }
};

export const desktopApp = {
  getVersion: () => requireElectron().invoke<string>("plugin:app|version"),
  getName: () => requireElectron().invoke<string>("plugin:app|name")
};

export const desktopOs = {
  platform: () => Promise.resolve(requireElectron().platform),
  locale: () => requireElectron().invoke<string | null>("plugin:os|locale")
};

export interface DesktopClipboardHistoryItem {
  id: string;
  text: string;
  copiedAt: number;
}

export const desktopClipboard = {
  readText: () => requireElectron().invoke<string>("plugin:clipboard-manager|read_text"),
  writeText: (text: string) => requireElectron().invoke<void>("plugin:clipboard-manager|write_text", { text }),
  history: () => requireElectron().invoke<DesktopClipboardHistoryItem[]>("desktop_clipboard_history"),
  removeHistory: (id: string) => requireElectron().invoke<void>("desktop_clipboard_history_remove", { id }),
  clearHistory: () => requireElectron().invoke<void>("desktop_clipboard_history_clear"),
  historyStatus: () => requireElectron().invoke<{ enabled: boolean }>("desktop_clipboard_history_status"),
  setHistoryEnabled: (enabled: boolean) =>
    requireElectron().invoke<void>("desktop_clipboard_history_set_enabled", { enabled }),
  writeImage: (rgba: Uint8Array, width: number, height: number) =>
    requireElectron().invoke<void>("desktop_clipboard_write_image", { rgba, width, height })
};

export const desktopOpener = {
  openUrl: (url: string) => requireElectron().invoke<void>("plugin:opener|open_url", { url }),
  openPath: (path: string) => requireElectron().invoke<string>("plugin:opener|open_path", { path }),
  revealItemInDir: (path: string) =>
    requireElectron().invoke<void>("plugin:opener|reveal_item_in_dir", { paths: [path] })
};

let lastOpenedAuthUrl = "";
let lastOpenedAuthAt = 0;

export function openDesktopAuthUrl(url: string) {
  if (!url || !isElectronRuntime()) return;
  const now = Date.now();
  if (url === lastOpenedAuthUrl && now - lastOpenedAuthAt < 3000) return;
  lastOpenedAuthUrl = url;
  lastOpenedAuthAt = now;
  void desktopOpener.openUrl(url);
}

export const desktopDialog = {
  open: (options?: DesktopOpenDialogOptions) =>
    requireElectron().invoke<string | string[] | null>("plugin:dialog|open", { options }),
  save: (options?: DesktopSaveDialogOptions) =>
    requireElectron().invoke<string | null>("plugin:dialog|save", { options })
};

export const desktopFs = {
  isAvailable: hasDesktopBridge,
  homeDir: () => requireElectron().invoke<string>("plugin:path|resolve_directory", { directory: 21 }),
  desktopDir: () => requireElectron().invoke<string>("plugin:path|resolve_directory", { directory: 18 }),
  downloadDir: () => requireElectron().invoke<string>("plugin:path|resolve_directory", { directory: 7 }),
  join: (...paths: string[]) => requireElectron().invoke<string>("plugin:path|join", { paths }),
  dirname: (path: string) => requireElectron().invoke<string>("plugin:path|dirname", { path }),
  readDir: (path: string) => requireElectron().invoke<DesktopFileEntry[]>("plugin:fs|read_dir", { path }),
  stat: (path: string) => requireElectron().invoke<DesktopFileInfo>("plugin:fs|stat", { path }),
  statBatch: (path: string, names: string[]) =>
    requireElectron().invoke<(DesktopFileInfo | null)[]>("plugin:fs|stat_batch", { path, names }),
  /** Extracts into `destination`, refusing existing names, unsafe paths and links. */
  extractZip: (archivePath: string, destination: string) =>
    requireElectron().invoke<void>("plugin:fs|extract_zip", { archivePath, destination }),
  async readFile(path: string, range?: { offset: number; length: number }): Promise<Uint8Array<ArrayBuffer>> {
    const data = await requireElectron().invoke<Uint8Array>("plugin:fs|read_file", {
      path,
      ...(range || {})
    });
    return Uint8Array.from(data);
  },
  writeFile: (path: string, data: Uint8Array, range?: { offset: number }) =>
    requireElectron().invoke<void>("plugin:fs|write_file", data, {
      headers: {
        path: encodeURIComponent(path),
        ...(range && Number.isInteger(range.offset) ? { offset: String(range.offset) } : {})
      }
    }),
  exists: (path: string) => requireElectron().invoke<boolean>("plugin:fs|exists", { path }),
  mkdir: (path: string, options?: { recursive?: boolean }) =>
    requireElectron().invoke<void>("plugin:fs|mkdir", { path, options }),
  rename: (oldPath: string, newPath: string) =>
    requireElectron().invoke<void>("plugin:fs|rename", { oldPath, newPath }),
  remove: (path: string, options?: { recursive?: boolean }) =>
    requireElectron().invoke<void>("plugin:fs|remove", { path, options }),
  startAccessingSecurityScopedResource: (path: string) =>
    requireElectron().invoke<void>("plugin:fs|start_accessing_security_scoped_resource", { path }),
  stopAccessingSecurityScopedResource: (path: string) =>
    requireElectron().invoke<void>("plugin:fs|stop_accessing_security_scoped_resource", { path }),
  chooseFolder: (title: string) => desktopDialog.open({ directory: true, multiple: false, title }),
  revealItemInDir: desktopOpener.revealItemInDir
};

export interface DesktopLocalShellOutput {
  sessionId: string;
  data: number[];
}

export interface DesktopLocalShellExit {
  sessionId: string;
}

export const desktopLocalShell = {
  start: (sessionId: string, cols: number, rows: number) =>
    desktopInvoke<{ shell: string }>("start_local_shell", { sessionId, cols, rows }),
  write: (sessionId: string, data: string) =>
    desktopInvoke<void>("write_local_shell", {
      sessionId,
      data: Array.from(new TextEncoder().encode(data))
    }),
  resize: (sessionId: string, cols: number, rows: number) =>
    desktopInvoke<void>("resize_local_shell", { sessionId, cols, rows }),
  close: (sessionId: string) => desktopInvoke<void>("close_local_shell", { sessionId }),
  onOutput: (handler: (event: DesktopEvent<DesktopLocalShellOutput>) => void) =>
    desktopListen("local-shell-output", handler),
  onExit: (handler: (event: DesktopEvent<DesktopLocalShellExit>) => void) => desktopListen("local-shell-exit", handler)
};

export const desktopWebProxy = createWebProxyBridge(desktopInvoke, desktopListen);

export const desktopFace = {
  status: () => desktopInvoke<FaceEngineStatus>("face_engine_status"),
  initialize: () => desktopInvoke<FaceEngineStatus & { people: FacePerson[] }>("face_engine_initialize"),
  configure: (config: FaceEngineConfig) =>
    desktopInvoke<FaceEngineStatus & { people: FacePerson[] }>("face_engine_configure", { config }),
  listPeople: () => desktopInvoke<FacePerson[]>("face_engine_list_people"),
  removePerson: (personId: string) =>
    desktopInvoke<{ removed_samples: number; people: FacePerson[] }>("face_engine_remove_person", { personId }),
  startSession: (request: FaceSessionStart) =>
    desktopInvoke<FaceSessionStarted>("face_engine_start_session", request as unknown as Record<string, unknown>),
  processFrame: (sessionId: string, image: string) =>
    desktopInvoke<FaceFrameResult>("face_engine_process_frame", { sessionId, image }),
  stopSession: (sessionId: string) => desktopInvoke<{ stopped: boolean }>("face_engine_stop_session", { sessionId }),
  onStatus: <T = Record<string, unknown>>(handler: (event: DesktopEvent<T>) => void) =>
    desktopListen<T>("face-engine-status", handler),
  onFlowEvent: (handler: (event: DesktopEvent<FaceFlowEvent>) => void) =>
    desktopListen<FaceFlowEvent>("face-flow-event", handler),
  onRedirect: <T = { url: string; event: FaceFlowEvent }>(handler: (event: DesktopEvent<T>) => void) =>
    desktopListen<T>("face-flow-redirect", handler),
  onMethod: <T = { method: string; event: FaceFlowEvent }>(handler: (event: DesktopEvent<T>) => void) =>
    desktopListen<T>("face-flow-method", handler),
  onActionResult: <T = Record<string, unknown>>(handler: (event: DesktopEvent<T>) => void) =>
    desktopListen<T>("face-flow-action-result", handler)
};

export interface DesktopStore {
  get: <T>(key: string) => Promise<T | null | undefined>;
  set: (key: string, value: unknown) => Promise<void>;
  save: () => Promise<void>;
  onChange: (handler: (key: string, value: unknown) => void) => Promise<DesktopUnlistenFn>;
}

export const desktopStore = {
  async load(path: string, defaults: Record<string, unknown>): Promise<DesktopStore> {
    const electron = requireElectron();
    const rid = await electron.invoke<number>("plugin:store|load", { path, options: { defaults } });
    return {
      async get<T>(key: string) {
        const result = await electron.invoke<[T | null, boolean]>("plugin:store|get", { rid, key });
        return result[1] ? result[0] : null;
      },
      set: (key, value) => {
        const plainValue = value === undefined ? null : JSON.parse(JSON.stringify(value));
        return electron.invoke("plugin:store|set", { rid, key, value: plainValue });
      },
      save: () => electron.invoke("plugin:store|save", { rid }),
      onChange: (handler) =>
        desktopListen<{ resourceId: number; key: string; value: unknown }>("store://change", ({ payload }) => {
          if (payload.resourceId === rid) handler(payload.key, payload.value);
        })
    };
  }
};

export function desktopConvertFileSrc(filePath: string, protocol?: string) {
  return electronApi()?.convertFileSrc(filePath, protocol) || filePath;
}
