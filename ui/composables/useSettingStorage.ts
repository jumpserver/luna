import type { CompletionSources } from "~/shared/terminalCompletion";
import type { TerminalAlarmRule } from "~/shared/terminalAlarms";
import type { TerminalHighlightRule } from "~/shared/terminalHighlights";
import type { ShortcutOverrides } from "~/shared/shortcuts";
import { normalizeShortcutOverrides } from "~/shared/shortcuts";
import type { ThemePresetId } from "~/composables/useThemePresets";
import type { DesktopStore, DesktopUnlistenFn } from "~/shared/desktop/bridge";
import type { CodeMirrorThemePresetId } from "~/shared/theme/presets/codemirror";
import type {
  AppConfigType,
  AssetTreeOrder,
  CharsetType,
  LanguagePreference,
  ResolutionType,
  SidebarSectionVisibility,
  SortType
} from "~/types";

import { DEFAULT_SIDEBAR_SECTIONS, normalizeSidebarSections } from "~/composables/useSidebarSections";
import { DEFAULT_DARK_THEME_PRESET, DEFAULT_LIGHT_THEME_PRESET } from "~/composables/useThemePresets";
import { desktopStore } from "~/shared/desktop/bridge";
import { normalizeTerminalAlarmRules } from "~/shared/terminalAlarms";
import { normalizeTerminalHighlightRules } from "~/shared/terminalHighlights";

export type ThemeType = "light" | "dark" | "withSystem" | "";
export type LayoutsType = "grid" | "table";
export type UiRadius = "none" | "small" | "large";
export const UI_RADIUS_PX: Record<UiRadius, string> = {
  none: "0px",
  small: "5px",
  large: "10px"
};
export const isUiRadius = (value: unknown): value is UiRadius =>
  value === "none" || value === "small" || value === "large";

export const applyUiRadius = (radius: UiRadius) => {
  if (!import.meta.client) return;
  const value = UI_RADIUS_PX[radius];
  const root = document.documentElement;
  root.style.setProperty("--app-radius", value);
  root.style.setProperty("--workspace-island-radius", value);
  root.dataset.uiRadius = radius;
};
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 420;
export const DEFAULT_SIDEBAR_WIDTH = 220;
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 24;
export const DEFAULT_FONT_SIZE = 13;

export const normalizeSidebarWidth = (width: unknown) => {
  const value = typeof width === "number" && Number.isFinite(width) ? Math.round(width) : DEFAULT_SIDEBAR_WIDTH;

  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, value));
};

export const normalizeFontSize = (size: unknown) => {
  const value = typeof size === "number" && Number.isFinite(size) ? Math.round(size) : DEFAULT_FONT_SIZE;

  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, value));
};

const normalizeSidebarOpenPanel = (value: unknown): UserSettingPersistedState["sidebarOpenPanel"] =>
  value === "favorites" || value === "snippets" || value === "credentials" ? value : null;

export interface UserSettingPersistedState {
  language: LanguagePreference;
  collapse: boolean;
  statusBarVisible: boolean;
  sort: SortType;
  theme: ThemeType;
  themeMode: ThemeType;
  followSystem: boolean;
  layouts: LayoutsType;
  fontFamily: string;
  uiFontSize: number;
  codeFontSize: number;
  primaryColor: string;
  primaryColorLight: string;
  primaryColorDark: string;
  lightThemePreset: ThemePresetId;
  darkThemePreset: ThemePresetId;
  terminalThemePreset: string;
  codeMirrorThemePreset: CodeMirrorThemePresetId;
  appConfig: AppConfigType | null;
  charset: CharsetType;
  rdpResolution: ResolutionType;
  backspaceAsCtrlH: boolean;
  rightClickQuickPaste: boolean;
  terminalCompletionSources: CompletionSources;
  terminalCompletionMode: "inline" | "list";
  terminalCommandSuggestionsEnabled: boolean;
  /** Marks background tabs whose terminals print output; off by default. */
  terminalUnreadOutput: boolean;
  terminalHighlightRules: TerminalHighlightRule[];
  terminalAlarmRules: TerminalAlarmRule[];
  terminalAlarmNotifications: boolean;
  terminalOscNotifications: boolean;
  terminalInputCompatibility: boolean;
  /** Seconds a terminal stays hidden before its WebGL renderer is released; 0 keeps it. */
  terminalHibernateDelay: number;
  keyboardLayout: string;
  rdpClientOption: string[];
  rdpColorQuality: string;
  rdpSmartSize: string;
  recentSites: string[];
  hiddenRecentSites: string[];
  sidebarWidth: number;
  sidebarSections: SidebarSectionVisibility;
  assetTreeOrder: AssetTreeOrder;
  showAssetAddress: boolean;
  showAssetNodesInSearch: boolean;
  sidebarBottomIcons: boolean;
  sidebarAssetsOpen: boolean;
  sidebarOpenPanel: "favorites" | "snippets" | "credentials" | null;
  modernIsland: boolean;
  uiRadius: UiRadius;
  debugLog: boolean;
  shortcutOverrides: ShortcutOverrides;
  sessionDigitShortcuts: boolean;
  restoreWorkspaceOnStartup: boolean;
}

const STORE_PATH = "user-setting.json";
const STORE_KEY = "state";
const WEB_STORE_KEY = "jumpserver-client:user-setting";

export const DEFAULT_STATE: UserSettingPersistedState = {
  language: "system",
  collapse: false,
  statusBarVisible: true,
  sort: "name",
  theme: "dark",
  themeMode: "" as ThemeType,
  followSystem: false,
  layouts: "grid",
  fontFamily: "system-ui, sans-serif",
  uiFontSize: DEFAULT_FONT_SIZE,
  codeFontSize: DEFAULT_FONT_SIZE,
  primaryColor: "#1ab394",
  primaryColorLight: "#1a73e8",
  primaryColorDark: "#34d399",
  lightThemePreset: DEFAULT_LIGHT_THEME_PRESET,
  darkThemePreset: DEFAULT_DARK_THEME_PRESET,
  terminalThemePreset: "follow-app",
  codeMirrorThemePreset: "follow-app",
  appConfig: null,
  charset: "default",
  rdpResolution: "auto",
  backspaceAsCtrlH: false,
  rightClickQuickPaste: true,
  terminalCompletionSources: {},
  terminalCompletionMode: "inline",
  terminalCommandSuggestionsEnabled: true,
  terminalUnreadOutput: false,
  terminalHighlightRules: [],
  terminalAlarmRules: [],
  terminalAlarmNotifications: false,
  terminalOscNotifications: false,
  terminalInputCompatibility: false,
  terminalHibernateDelay: 30,
  keyboardLayout: "en-us-qwerty",
  rdpClientOption: [],
  rdpColorQuality: "32",
  rdpSmartSize: "0",
  recentSites: [],
  hiddenRecentSites: [],
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  sidebarSections: DEFAULT_SIDEBAR_SECTIONS,
  assetTreeOrder: "name",
  showAssetAddress: false,
  showAssetNodesInSearch: true,
  sidebarBottomIcons: true,
  sidebarAssetsOpen: true,
  sidebarOpenPanel: null,
  modernIsland: false,
  uiRadius: "small",
  shortcutOverrides: {},
  sessionDigitShortcuts: true,
  restoreWorkspaceOnStartup: false,
  debugLog: false
};

let storeInstance: DesktopStore | null = null;
let storePromise: Promise<DesktopStore> | null = null;

const loadWebState = () => {
  if (!import.meta.client) return DEFAULT_STATE;

  try {
    const raw = globalThis.localStorage?.getItem(WEB_STORE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = { ...DEFAULT_STATE, ...(JSON.parse(raw) as Partial<UserSettingPersistedState>) };
    return {
      ...parsed,
      uiFontSize: normalizeFontSize(parsed.uiFontSize),
      codeFontSize: normalizeFontSize(parsed.codeFontSize),
      sidebarWidth: normalizeSidebarWidth(parsed.sidebarWidth),
      sidebarSections: normalizeSidebarSections(parsed.sidebarSections),
      sidebarBottomIcons: parsed.sidebarBottomIcons !== false,
      sidebarAssetsOpen: parsed.sidebarAssetsOpen !== false,
      sidebarOpenPanel: normalizeSidebarOpenPanel(parsed.sidebarOpenPanel),
      shortcutOverrides: normalizeShortcutOverrides(parsed.shortcutOverrides),
      sessionDigitShortcuts: parsed.sessionDigitShortcuts !== false,
      terminalHighlightRules: normalizeTerminalHighlightRules(parsed.terminalHighlightRules),
      terminalAlarmRules: normalizeTerminalAlarmRules(parsed.terminalAlarmRules),
      terminalAlarmNotifications: parsed.terminalAlarmNotifications === true,
      terminalUnreadOutput: parsed.terminalUnreadOutput === true
    };
  } catch {
    return DEFAULT_STATE;
  }
};

const saveWebState = (next: UserSettingPersistedState) => {
  if (!import.meta.client) return;

  globalThis.localStorage?.setItem(WEB_STORE_KEY, JSON.stringify(next));
  globalThis.dispatchEvent(new CustomEvent(WEB_STORE_KEY, { detail: next }));
};

async function ensureStore() {
  if (storeInstance) return storeInstance;

  if (!storePromise) {
    storePromise = desktopStore.load(STORE_PATH, { [STORE_KEY]: DEFAULT_STATE });
  }

  storeInstance = await storePromise;
  return storeInstance;
}

export const useSettingStorage = () => {
  const load = async (): Promise<UserSettingPersistedState> => {
    if (!isDesktopRuntime()) {
      return loadWebState();
    }

    const store = await ensureStore();
    const saved = (await store.get<UserSettingPersistedState>(STORE_KEY)) || DEFAULT_STATE;
    return {
      ...DEFAULT_STATE,
      ...saved,
      uiFontSize: normalizeFontSize(saved.uiFontSize),
      codeFontSize: normalizeFontSize(saved.codeFontSize),
      sidebarWidth: normalizeSidebarWidth(saved.sidebarWidth),
      sidebarSections: normalizeSidebarSections(saved.sidebarSections),
      sidebarBottomIcons: saved.sidebarBottomIcons !== false,
      sidebarAssetsOpen: saved.sidebarAssetsOpen !== false,
      sidebarOpenPanel: normalizeSidebarOpenPanel(saved.sidebarOpenPanel),
      shortcutOverrides: normalizeShortcutOverrides(saved.shortcutOverrides),
      sessionDigitShortcuts: saved.sessionDigitShortcuts !== false,
      terminalHighlightRules: normalizeTerminalHighlightRules(saved.terminalHighlightRules),
      terminalAlarmRules: normalizeTerminalAlarmRules(saved.terminalAlarmRules),
      terminalAlarmNotifications: saved.terminalAlarmNotifications === true,
      terminalUnreadOutput: saved.terminalUnreadOutput === true
    };
  };

  const save = async (next: UserSettingPersistedState) => {
    if (!isDesktopRuntime()) {
      saveWebState(next);
      return;
    }

    const store = await ensureStore();
    await store.set(STORE_KEY, next);
    await store.save();
  };

  const patch = async (partial: Partial<UserSettingPersistedState>) => {
    const current = await load();
    const next = { ...current, ...partial };
    await save(next);
  };

  const reset = async () => {
    if (!isDesktopRuntime()) {
      saveWebState(DEFAULT_STATE);
      return;
    }

    const store = await ensureStore();
    await store.set(STORE_KEY, DEFAULT_STATE);
    await store.save();
  };

  const subscribe = async (cb: (state: UserSettingPersistedState) => void): Promise<DesktopUnlistenFn> => {
    if (!isDesktopRuntime()) {
      const handler = (event: Event) => {
        const next = { ...DEFAULT_STATE, ...((event as CustomEvent<UserSettingPersistedState>).detail || {}) };
        cb({
          ...next,
          uiFontSize: normalizeFontSize(next.uiFontSize),
          codeFontSize: normalizeFontSize(next.codeFontSize),
          sidebarWidth: normalizeSidebarWidth(next.sidebarWidth),
          sidebarSections: normalizeSidebarSections(next.sidebarSections),
          sidebarBottomIcons: next.sidebarBottomIcons !== false,
          sidebarAssetsOpen: next.sidebarAssetsOpen !== false,
          sidebarOpenPanel: normalizeSidebarOpenPanel(next.sidebarOpenPanel),
          shortcutOverrides: normalizeShortcutOverrides(next.shortcutOverrides),
          sessionDigitShortcuts: next.sessionDigitShortcuts !== false,
          terminalHighlightRules: normalizeTerminalHighlightRules(next.terminalHighlightRules),
          terminalAlarmRules: normalizeTerminalAlarmRules(next.terminalAlarmRules),
          terminalAlarmNotifications: next.terminalAlarmNotifications === true,
          terminalUnreadOutput: next.terminalUnreadOutput === true
        });
      };

      const onStorage = (event: StorageEvent) => {
        if (event.key === WEB_STORE_KEY || event.key === null) {
          handler(new CustomEvent(WEB_STORE_KEY, { detail: loadWebState() }));
        }
      };
      globalThis.addEventListener(WEB_STORE_KEY, handler);
      globalThis.addEventListener("storage", onStorage);
      return () => {
        globalThis.removeEventListener(WEB_STORE_KEY, handler);
        globalThis.removeEventListener("storage", onStorage);
      };
    }

    const store = await ensureStore();
    return store.onChange((key, value) => {
      if (key === STORE_KEY && value) {
        const next = { ...DEFAULT_STATE, ...(value as UserSettingPersistedState) };
        cb({
          ...next,
          uiFontSize: normalizeFontSize(next.uiFontSize),
          codeFontSize: normalizeFontSize(next.codeFontSize),
          sidebarWidth: normalizeSidebarWidth(next.sidebarWidth),
          sidebarSections: normalizeSidebarSections(next.sidebarSections),
          sidebarBottomIcons: next.sidebarBottomIcons !== false,
          sidebarAssetsOpen: next.sidebarAssetsOpen !== false,
          sidebarOpenPanel: normalizeSidebarOpenPanel(next.sidebarOpenPanel),
          shortcutOverrides: normalizeShortcutOverrides(next.shortcutOverrides),
          sessionDigitShortcuts: next.sessionDigitShortcuts !== false,
          terminalHighlightRules: normalizeTerminalHighlightRules(next.terminalHighlightRules),
          terminalAlarmRules: normalizeTerminalAlarmRules(next.terminalAlarmRules),
          terminalAlarmNotifications: next.terminalAlarmNotifications === true,
          terminalUnreadOutput: next.terminalUnreadOutput === true
        });
      }
    });
  };

  return {
    load,
    save,
    patch,
    reset,
    subscribe,
    defaults: DEFAULT_STATE
  };
};
