import type { TerminalAlarmRule } from "~/shared/terminalAlarms";
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalAlarmDetector } from "#koko/utils/terminalAlarms";

const WARMUP_MS = 100;
const rule = (pattern: string): TerminalAlarmRule => ({
  id: pattern,
  pattern,
  caseSensitive: true,
  enabled: true
});

let terminal: Terminal;
let container: HTMLDivElement;
const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  terminal = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  terminal.open(container);
});

afterEach(() => {
  terminal.dispose();
  container.remove();
});

async function connect(rules: TerminalAlarmRule[], onMatch: (rule: TerminalAlarmRule, line: string) => void) {
  const detector = new TerminalAlarmDetector(terminal, rules, onMatch, WARMUP_MS);
  await write("Welcome, last Exception was yesterday\r\n");
  await sleep(WARMUP_MS + 20);
  return detector;
}

it.skipIf(typeof document === "undefined")("reports completed output lines after the warm-up", async () => {
  const onMatch = vi.fn();
  const detector = await connect([rule("Exception")], onMatch);
  try {
    await write("java.io.IOException: closed\r\nok\r\nhalf a line with Exception");
    await sleep(80);
    expect(onMatch.mock.calls.map(([matched, line]) => [matched.pattern, line])).toEqual([
      ["Exception", "java.io.IOException: closed"]
    ]);

    await write("\r\n");
    await vi.waitFor(() =>
      expect(onMatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ pattern: "Exception" }),
        "half a line with Exception"
      )
    );
  } finally {
    detector.dispose();
  }
});

it.skipIf(typeof document === "undefined")("skips command echoes and the alternate screen", async () => {
  const onMatch = vi.fn();
  const detector = await connect([rule("Exception")], onMatch);
  try {
    detector.noteInput("grep Exception app.log\r");
    await write("grep Exception app.log\r\nno match\r\n$ ");
    detector.noteInput("\x1b[200~echo one\recho Exception two\x1b[201~\r");
    await write("echo one\r\n> echo Exception two\r\n$ ");
    await write("\x1b[?1049hException in a full-screen program\r\n");
    await sleep(80);
    await write("\x1b[?1049l");
    await sleep(80);
    expect(onMatch).not.toHaveBeenCalled();

    await write("\r\nException: real\r\n");
    await vi.waitFor(() => expect(onMatch).toHaveBeenCalledTimes(1));
  } finally {
    detector.dispose();
  }
});

it.skipIf(typeof document === "undefined")("follows rule changes and reads wrapped lines whole", async () => {
  const onMatch = vi.fn();
  const detector = await connect([], onMatch);
  try {
    detector.setRules([rule("FAILED")]);
    await write(`${"x".repeat(38)}FAILED\r\n`);
    await vi.waitFor(() =>
      expect(onMatch).toHaveBeenCalledWith(expect.objectContaining({ pattern: "FAILED" }), `${"x".repeat(38)}FAILED`)
    );
  } finally {
    detector.dispose();
  }
});
