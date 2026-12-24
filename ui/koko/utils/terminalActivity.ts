import type { Terminal } from "@xterm/xterm";

// Output right after connecting (banner, MOTD, first prompt) is not reported.
const WARMUP_MS = 3000;
const REPORT_INTERVAL_MS = 500;

/**
 * Calls `onOutput` when the terminal renders output after a warm-up that starts with its first output.
 * Calls are at most one per interval; output during an interval is reported when it ends. Only the fact that output
 * arrived is reported, never the output itself.
 */
export function watchTerminalActivity(
  terminal: Terminal,
  onOutput: () => void,
  { warmupMs = WARMUP_MS, intervalMs = REPORT_INTERVAL_MS } = {}
) {
  let warmupEnds: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;

  const report = () => {
    pending = false;
    onOutput();
    timer = setTimeout(() => {
      timer = undefined;
      if (pending) report();
    }, intervalMs);
  };

  const listener = terminal.onWriteParsed(() => {
    warmupEnds ??= Date.now() + warmupMs;
    if (Date.now() < warmupEnds) return;
    if (timer) pending = true;
    else report();
  });

  return () => {
    listener.dispose();
    clearTimeout(timer);
  };
}
