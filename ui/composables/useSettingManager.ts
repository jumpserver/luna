import type { ShortcutOverrides } from "~/shared/shortcuts";
import { normalizeShortcutOverrides } from "~/shared/shortcuts";
import type { CompletionSource } from "~/shared/terminalCompletion";
import type { TerminalAlarmRule } from "~/shared/terminalAlarms";
import type { TerminalHighlightRule } from "~/shared/terminalHighlights";
import type { UiRadius, UserSettingPersistedState } from "~/composables/useSettingStorage";
import type {
  AppConfigType,
  AssetTreeOrder,
  CharsetType,
  LanguagePreference,
  LayoutsType,
  ResolutionType,
  SettingResponse,
  SidebarSectionVisibility,
  SortType,
  ThemeType
} from "~/types";

import { createBatchedPersist } from "~/composables/createBatchedPersist";
import {
  applyUiRadius,
  isUiRadius,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  normalizeFontSize,
  normalizeSidebarWidth,
  useSettingStorage
} from "~/composables/useSettingStorage";
import { DEFAULT_SIDEBAR_SECTIONS, normalizeSidebarSections } from "~/composables/useSidebarSections";
import { DEFAULT_DARK_THEME_PRESET, DEFAULT_LIGHT_THEME_PRESET, isThemePresetId } from "~/composables/useThemePresets";
import { isCodeMirrorThemePresetId } from "~/shared/theme/presets/codemirror";

const storage = useSettingStorage();

const isHydrated = ref(false);
const hydrationPromise = ref<Promise<void> | null>(null);

const state = reactive<UserSettingPersistedState>({
  ...storage.defaults
});

// Account preferences overlay the device settings without persisting one user's values for another.
export type CommandLinePreferences = Partial<SettingResponse["command_line"]>;
export const terminalPreferences = shallowReactive<{
  values: CommandLinePreferences;
  save?: (changes: CommandLinePreferences) => void;
}>({ values: {} });

const terminalFontRange = { min: 1, max: 100 };
const codeFontRange = computed(() =>
  terminalPreferences.save ? terminalFontRange : { min: MIN_FONT_SIZE, max: MAX_FONT_SIZE }
);
const isTerminalFontSize = (size?: number): size is number =>
  size !== undefined && Number.isInteger(size) && size >= terminalFontRange.min && size <= terminalFontRange.max;
const codeFontSize = computed(() => {
  const size = terminalPreferences.values.character_terminal_font_size;
  return isTerminalFontSize(size) ? size : state.codeFontSize;
});
const terminalThemePreset = computed(() => {
  const name = terminalPreferences.values.terminal_theme_name;
  return name === "Default" ? "follow-app" : name || state.terminalThemePreset;
});
const rightClickQuickPaste = computed(
  () => terminalPreferences.values.is_right_click_quickly_paste ?? state.rightClickQuickPaste
);
const backspaceAsCtrlH = computed(() => terminalPreferences.values.is_backspace_as_ctrl_h ?? state.backspaceAsCtrlH);

let isSaving = false;
let unsubscribe: (() => void) | null = null;
let initialized = false;

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unsubscribe?.();
    unsubscribe = null;
  });
}

const { enqueue: enqueuePersist } = createBatchedPersist<UserSettingPersistedState>(
  async (partial) => {
    await storage.patch(partial);
  },
  {
    onStart: () => {
      isSaving = true;
    },
    onEnd: () => {
      isSaving = false;
    },
    onError: (err) => {
      console.error("patch user setting failed", err);
    }
  }
);

const ensureHydration = () => {
  if (hydrationPromise.value) return hydrationPromise.value;

  hydrationPromise.value = (async () => {
    try {
      const saved = await storage.load();
      Object.assign(state, saved);

      const patch: Partial<UserSettingPersistedState> = {};

      const normalizedUiFontSize = normalizeFontSize(state.uiFontSize);
      const normalizedCodeFontSize = normalizeFontSize(state.codeFontSize);

      if (normalizedUiFontSize !== state.uiFontSize) {
        state.uiFontSize = normalizedUiFontSize;
        patch.uiFontSize = normalizedUiFontSize;
      }

      if (normalizedCodeFontSize !== state.codeFontSize) {
        state.codeFontSize = normalizedCodeFontSize;
        patch.codeFontSize = normalizedCodeFontSize;
      }

      const normalizedMode = (() => {
        const raw = (state.themeMode || "") as ThemeType;
        if (raw === "withSystem" || raw === "dark" || raw === "light") return raw;

        const legacyTheme = (state.theme || "") as ThemeType;
        if (legacyTheme === "withSystem") return "withSystem";
        if (state.followSystem) return "withSystem";
        if (legacyTheme === "dark" || legacyTheme === "light") return legacyTheme;

        return "" as ThemeType;
      })();

      if (normalizedMode !== (state.themeMode || "")) {
        state.themeMode = normalizedMode;
        patch.themeMode = normalizedMode;
      }

      const desiredFollowSystem =
        normalizedMode === "withSystem"
          ? true
          : normalizedMode === "dark" || normalizedMode === "light"
            ? false
            : state.followSystem;

      if (desiredFollowSystem !== state.followSystem) {
        state.followSystem = desiredFollowSystem;
        patch.followSystem = desiredFollowSystem;
      }

      const normalizedLightThemePreset = isThemePresetId(state.lightThemePreset)
        ? state.lightThemePreset
        : DEFAULT_LIGHT_THEME_PRESET;
      const normalizedDarkThemePreset = isThemePresetId(state.darkThemePreset)
        ? state.darkThemePreset
        : DEFAULT_DARK_THEME_PRESET;

      if (normalizedLightThemePreset !== state.lightThemePreset) {
        state.lightThemePreset = normalizedLightThemePreset;
        patch.lightThemePreset = normalizedLightThemePreset;
      }

      if (normalizedDarkThemePreset !== state.darkThemePreset) {
        state.darkThemePreset = normalizedDarkThemePreset;
        patch.darkThemePreset = normalizedDarkThemePreset;
      }

      const normalizedTerminalThemePreset =
        typeof state.terminalThemePreset === "string" && state.terminalThemePreset.trim()
          ? state.terminalThemePreset
          : "follow-app";
      const normalizedCodeMirrorThemePreset = isCodeMirrorThemePresetId(state.codeMirrorThemePreset)
        ? state.codeMirrorThemePreset
        : "follow-app";

      if (normalizedTerminalThemePreset !== state.terminalThemePreset) {
        state.terminalThemePreset = normalizedTerminalThemePreset;
        patch.terminalThemePreset = normalizedTerminalThemePreset;
      }

      if (normalizedCodeMirrorThemePreset !== state.codeMirrorThemePreset) {
        state.codeMirrorThemePreset = normalizedCodeMirrorThemePreset;
        patch.codeMirrorThemePreset = normalizedCodeMirrorThemePreset;
      }

      const normalizedUiRadius = isUiRadius(state.uiRadius) ? state.uiRadius : "small";
      if (normalizedUiRadius !== state.uiRadius) {
        state.uiRadius = normalizedUiRadius;
        patch.uiRadius = normalizedUiRadius;
      }
      applyUiRadius(normalizedUiRadius);

      if (Object.keys(patch).length > 0) {
        try {
          await storage.patch(patch);
        } catch (err) {
          console.error("migrate user setting failed", err);
        }
      }
    } catch (err) {
      console.error("load user setting failed", err);
    } finally {
      isHydrated.value = true;
    }

    try {
      unsubscribe = await storage.subscribe((next) => {
        if (isSaving) return;
        Object.assign(state, next);
      });
    } catch (err) {
      console.error("subscribe user setting failed", err);
    }
  })();

  return hydrationPromise.value;
};

const persist = (partial: Partial<UserSettingPersistedState>) => {
  void ensureHydration()
    .then(() => {
      enqueuePersist(partial);
    })
    .catch((err) => {
      console.error("persist user setting failed", err);
    });
};

export function sidebarAssetLabel(name: string, address?: string) {
  const value = address?.trim();
  return state.showAssetAddress && value && value !== name ? `${name} (${value})` : name;
}

export const useSettingManager = () => {
  if (!initialized) {
    initialized = true;
    ensureHydration();
  }

  const setLang = (lang: LanguagePreference) => {
    state.language = lang;
    persist({ language: lang });
  };

  const setTheme = (t: ThemeType) => {
    state.theme = t;
    persist({ theme: t });
  };

  const setThemeMode = (m: ThemeType) => {
    state.themeMode = m;
    persist({ themeMode: m });
  };

  const setFollowSystem = (v: boolean) => {
    state.followSystem = !!v;
    persist({ followSystem: state.followSystem });
  };

  const setFontFamily = (f: string) => {
    state.fontFamily = f;
    persist({ fontFamily: f });
  };

  const setUiFontSize = (size: number) => {
    state.uiFontSize = normalizeFontSize(size);
    persist({ uiFontSize: state.uiFontSize });
  };

  const setCodeFontSize = (size: number) => {
    if (terminalPreferences.save) {
      if (isTerminalFontSize(size) && size !== codeFontSize.value) {
        terminalPreferences.save({ character_terminal_font_size: size });
      }
      return;
    }
    state.codeFontSize = normalizeFontSize(size);
    persist({ codeFontSize: state.codeFontSize });
  };

  const setPrimaryColor = (c: string) => {
    state.primaryColor = c;
    persist({ primaryColor: c });
  };

  const setPrimaryColorLight = (c: string) => {
    state.primaryColorLight = c;
    persist({ primaryColorLight: c });
  };

  const setPrimaryColorDark = (c: string) => {
    state.primaryColorDark = c;
    persist({ primaryColorDark: c });
  };

  const setLightThemePreset = (preset: UserSettingPersistedState["lightThemePreset"]) => {
    state.lightThemePreset = preset;
    persist({ lightThemePreset: preset });
  };

  const setDarkThemePreset = (preset: UserSettingPersistedState["darkThemePreset"]) => {
    state.darkThemePreset = preset;
    persist({ darkThemePreset: preset });
  };

  const setTerminalThemePreset = (preset: string) => {
    if (terminalPreferences.save) {
      return terminalPreferences.save({ terminal_theme_name: !preset || preset === "follow-app" ? "Default" : preset });
    }
    state.terminalThemePreset = preset || "follow-app";
    persist({ terminalThemePreset: state.terminalThemePreset });
  };

  const setCodeMirrorThemePreset = (preset: UserSettingPersistedState["codeMirrorThemePreset"]) => {
    state.codeMirrorThemePreset = preset;
    persist({ codeMirrorThemePreset: preset });
  };

  const setLayouts = (l: LayoutsType) => {
    state.layouts = l;
    persist({ layouts: l });
  };

  const setCollapse = (c: boolean) => {
    state.collapse = !!c;
    persist({ collapse: state.collapse });
  };

  const setStatusBarVisible = (visible: boolean) => {
    state.statusBarVisible = !!visible;
    persist({ statusBarVisible: state.statusBarVisible });
  };

  const setSort = (s: SortType) => {
    state.sort = s;
    useEventBus().emit("setSort", s);
    persist({ sort: s });
  };

  const setAppConfig = (config: AppConfigType | undefined) => {
    // 确保从 store 加载完成，避免默认值覆盖刚写入的配置
    ensureHydration()
      .then(() => {
        state.appConfig = config ?? null;
        enqueuePersist({ appConfig: state.appConfig });
      })
      .catch((err) => {
        console.error("setAppConfig hydration failed", err);
      });
  };

  const setCharsetPreference = (charset: CharsetType) => {
    state.charset = charset;
    persist({ charset });
  };

  const setRdpResolutionPreference = (resolution: ResolutionType) => {
    state.rdpResolution = resolution;
    persist({ rdpResolution: resolution });
  };

  const setBackspacePreference = (enabled: boolean) => {
    if (terminalPreferences.save) return terminalPreferences.save({ is_backspace_as_ctrl_h: enabled });
    state.backspaceAsCtrlH = !!enabled;
    persist({ backspaceAsCtrlH: state.backspaceAsCtrlH });
  };

  const setRightClickQuickPaste = (enabled: boolean) => {
    if (terminalPreferences.save) return terminalPreferences.save({ is_right_click_quickly_paste: enabled });
    state.rightClickQuickPaste = !!enabled;
    persist({ rightClickQuickPaste: state.rightClickQuickPaste });
  };

  const setTerminalCompletionSource = (source: CompletionSource, enabled: boolean) => {
    state.terminalCompletionSources = { ...state.terminalCompletionSources, [source]: enabled };
    persist({ terminalCompletionSources: state.terminalCompletionSources });
  };

  const setTerminalCompletionMode = (mode: "inline" | "list") => {
    state.terminalCompletionMode = mode;
    persist({ terminalCompletionMode: mode });
  };

  const setTerminalCommandSuggestionsEnabled = (enabled: boolean) => {
    state.terminalCommandSuggestionsEnabled = !!enabled;
    persist({ terminalCommandSuggestionsEnabled: state.terminalCommandSuggestionsEnabled });
  };

  const setTerminalUnreadOutput = (enabled: boolean) => {
    state.terminalUnreadOutput = enabled === true;
    persist({ terminalUnreadOutput: state.terminalUnreadOutput });
  };

  const setTerminalHighlightRules = (rules: TerminalHighlightRule[]) => {
    const next = rules.map((rule) => ({ ...rule }));
    state.terminalHighlightRules = next;
    persist({ terminalHighlightRules: next });
  };

  const setTerminalAlarmRules = (rules: TerminalAlarmRule[]) => {
    const next = rules.map((rule) => ({ ...rule }));
    state.terminalAlarmRules = next;
    persist({ terminalAlarmRules: next });
  };

  const setTerminalAlarmNotifications = (enabled: boolean) => {
    state.terminalAlarmNotifications = enabled;
    persist({ terminalAlarmNotifications: enabled });
  };

  const setTerminalOscNotifications = (enabled: boolean) => {
    state.terminalOscNotifications = enabled;
    persist({ terminalOscNotifications: enabled });
  };

  const setTerminalInputCompatibility = (enabled: boolean) => {
    state.terminalInputCompatibility = enabled;
    persist({ terminalInputCompatibility: enabled });
  };

  const setTerminalHibernateDelay = (seconds: number) => {
    state.terminalHibernateDelay = seconds;
    persist({ terminalHibernateDelay: seconds });
  };

  const setKeyboardLayoutPreference = (layout: string) => {
    state.keyboardLayout = layout || "en-us-qwerty";
    persist({ keyboardLayout: state.keyboardLayout });
  };

  const setRdpClientOptionPreference = (options: string[]) => {
    state.rdpClientOption = Array.isArray(options) ? [...options] : [];
    persist({ rdpClientOption: state.rdpClientOption });
  };

  const setRdpColorQualityPreference = (quality: string) => {
    state.rdpColorQuality = quality || "32";
    persist({ rdpColorQuality: state.rdpColorQuality });
  };

  const setRdpSmartSizePreference = (value: string) => {
    state.rdpSmartSize = value || "0";
    persist({ rdpSmartSize: state.rdpSmartSize });
  };

  const setRecentSites = (sites: string[], hiddenSites = state.hiddenRecentSites) => {
    state.recentSites = Array.isArray(sites) ? [...sites] : [];
    state.hiddenRecentSites = Array.isArray(hiddenSites) ? [...hiddenSites] : [];
    persist({ recentSites: state.recentSites, hiddenRecentSites: state.hiddenRecentSites });
  };

  const setSidebarWidth = (width: number) => {
    state.sidebarWidth = normalizeSidebarWidth(width);
  };

  const persistSidebarWidth = () => {
    persist({ sidebarWidth: state.sidebarWidth });
  };

  const setModernIsland = (enabled: boolean) => {
    state.modernIsland = !!enabled;
    persist({ modernIsland: state.modernIsland });
  };

  const setUiRadius = (radius: UiRadius) => {
    state.uiRadius = radius;
    applyUiRadius(radius);
    persist({ uiRadius: radius });
  };

  const setDebugLog = (enabled: boolean) => {
    state.debugLog = !!enabled;
    persist({ debugLog: state.debugLog });
  };

  const setSidebarSections = (sections: Partial<SidebarSectionVisibility>) => {
    state.sidebarSections = normalizeSidebarSections({
      ...state.sidebarSections,
      ...sections
    });
    persist({ sidebarSections: state.sidebarSections });
  };

  const resetSidebarSections = () => {
    state.sidebarSections = { ...DEFAULT_SIDEBAR_SECTIONS };
    persist({ sidebarSections: state.sidebarSections });
  };

  return {
    ...toRefs(state),
    codeFontRange,
    codeFontSize,
    terminalThemePreset,
    rightClickQuickPaste,
    backspaceAsCtrlH,

    setShortcutOverrides: (value: ShortcutOverrides) => {
      state.shortcutOverrides = normalizeShortcutOverrides(value);
      persist({ shortcutOverrides: state.shortcutOverrides });
    },
    setSessionDigitShortcuts: (enabled: boolean) => {
      state.sessionDigitShortcuts = enabled;
      persist({ sessionDigitShortcuts: enabled });
    },
    setRestoreWorkspaceOnStartup: (enabled: boolean) => {
      state.restoreWorkspaceOnStartup = enabled;
      persist({ restoreWorkspaceOnStartup: enabled });
    },
    setLang,
    setSort,
    setTheme,
    setThemeMode,
    isHydrated,
    setLayouts,
    setCollapse,
    setStatusBarVisible,
    setAppConfig,
    setFontFamily,
    setUiFontSize,
    setCodeFontSize,
    setPrimaryColor,
    setFollowSystem,
    hydrationPromise,
    setPrimaryColorDark,
    setPrimaryColorLight,
    setLightThemePreset,
    setDarkThemePreset,
    setTerminalThemePreset,
    setCodeMirrorThemePreset,
    setCharsetPreference,
    setRdpResolutionPreference,
    setBackspacePreference,
    setRightClickQuickPaste,
    setTerminalCompletionSource,
    setTerminalCompletionMode,
    setTerminalCommandSuggestionsEnabled,
    setTerminalUnreadOutput,
    setTerminalHighlightRules,
    setTerminalAlarmRules,
    setTerminalAlarmNotifications,
    setTerminalOscNotifications,
    setTerminalInputCompatibility,
    setTerminalHibernateDelay,
    setKeyboardLayoutPreference,
    setRdpClientOptionPreference,
    setRdpColorQualityPreference,
    setRdpSmartSizePreference,
    setRecentSites,
    setSidebarWidth,
    persistSidebarWidth,
    setModernIsland,
    setUiRadius,
    setDebugLog,
    setSidebarBottomIcons: (enabled: boolean) => {
      state.sidebarBottomIcons = enabled;
      persist({ sidebarBottomIcons: enabled });
    },
    setSidebarAssetsOpen: (open: boolean) => {
      state.sidebarAssetsOpen = open;
      persist({ sidebarAssetsOpen: open });
    },
    setSidebarOpenPanel: (panel: UserSettingPersistedState["sidebarOpenPanel"]) => {
      state.sidebarOpenPanel = panel;
      persist({ sidebarOpenPanel: panel });
    },
    setAssetTreeOrder: (order: AssetTreeOrder) => {
      state.assetTreeOrder = order;
      persist({ assetTreeOrder: order });
    },
    setShowAssetAddress: (show: boolean) => {
      state.showAssetAddress = show;
      persist({ showAssetAddress: show });
    },
    setShowAssetNodesInSearch: (show: boolean) => {
      state.showAssetNodesInSearch = show;
      persist({ showAssetNodesInSearch: show });
    },
    setSidebarSections,
    resetSidebarSections
  };
};
