import type { ITheme, Terminal } from "@xterm/xterm";

import xtermTheme from "xterm-theme";
import { getKokoThemeAdapter } from "#koko/host";
import { defaultTheme } from "#koko/utils/config";

/** 跟随项目主题（data-theme-preset / dark-light / Luna 动态预设）的终端配色 */
export function appTerminalTheme(): ITheme {
  return getKokoThemeAdapter().xterm();
}

/** xterm-theme 具名主题，用于显式指定 terminal_theme_name 的场景（独立 /koko/connect 路由） */
export const terminalTheme = (themeName: string) => {
  return (xtermTheme as Record<string, ITheme>)[themeName] || defaultTheme;
};

/** Keep xterm's padded root and legacy viewport aligned with the active renderer theme. */
export function syncXtermBackground(terminal: Terminal, theme: ITheme | undefined = terminal.options.theme) {
  const background = theme?.background;
  if (background) terminal.element?.style.setProperty("--xterm-theme-background", background);
  else terminal.element?.style.removeProperty("--xterm-theme-background");
}

export function applyXtermTheme(terminal: Terminal, theme: ITheme) {
  terminal.options.theme = theme;
  syncXtermBackground(terminal, theme);
}

/**
 * Re-theme xterm when the app theme changes: dark/light toggles `class`, presets toggle
 * `data-theme-preset`, and Luna presets write inline `style`, all on `<html>`.
 */
export function observeAppTerminalTheme(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme-preset", "data-terminal-theme-preset", "style"]
  });
  return () => observer.disconnect();
}
