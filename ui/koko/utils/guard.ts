// Constructing a local shell or a second pane must not reset an existing terminal's input preferences.
export function getDefaultTerminalConfig() {
  return {
    lineHeight: 1.2,
    // 与 main.css --font-mono 一致（xterm 不解析 CSS 变量，写具体字体串）
    fontFamily: '"SFMono-Regular", "JetBrains Mono", "Cascadia Code", "Fira Code", "Menlo", "Consolas", monospace'
  };
}
