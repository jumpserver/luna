// Constructing a local shell or a second pane must not reset an existing terminal's input preferences.
// Shared by SSH, Kubernetes and local shell terminals so they render and scroll alike; callers add fontSize and theme.
export function getDefaultTerminalConfig() {
  return {
    lineHeight: 1.2,
    // 与 main.css --font-mono 一致（xterm 不解析 CSS 变量，写具体字体串）
    fontFamily: '"SFMono-Regular", "JetBrains Mono", "Cascadia Code", "Fira Code", "Menlo", "Consolas", monospace',
    cursorBlink: true,
    cursorStyle: "block" as const,
    rightClickSelectsWord: true,
    scrollback: 5000,
    scrollOnUserInput: true,
    minimumContrastRatio: 4.5,
    allowProposedApi: true,
    customGlyphs: true
  };
}
