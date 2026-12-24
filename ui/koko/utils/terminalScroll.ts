import type { Terminal } from "@xterm/xterm";

/**
 * Calls `onChange` with whether the viewport is above the latest output, now and whenever that changes.
 * Output that arrives while the user reads history keeps the viewport where it is, so it stays "scrolled up".
 */
export function watchTerminalScrolledUp(terminal: Terminal, onChange: (scrolledUp: boolean) => void) {
  let scrolledUp: boolean | undefined;
  const update = () => {
    const buffer = terminal.buffer.active;
    const next = buffer.viewportY < buffer.baseY;
    if (next === scrolledUp) return;
    scrolledUp = next;
    onChange(next);
  };
  const listeners = [terminal.onScroll(update), terminal.onResize(update), terminal.buffer.onBufferChange(update)];
  update();
  return () => {
    for (const listener of listeners) listener.dispose();
  };
}
