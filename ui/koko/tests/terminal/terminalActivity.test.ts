import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchTerminalActivity } from "#koko/utils/terminalActivity";

const WARMUP_MS = 100;
const INTERVAL_MS = 80;

let terminal: Terminal;
let container: HTMLDivElement;
const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  terminal = new Terminal({ cols: 40, rows: 10 });
  terminal.open(container);
});

afterEach(() => {
  terminal.dispose();
  container.remove();
});

it.skipIf(typeof document === "undefined")("ignores output until the warm-up after the first output ends", async () => {
  const onOutput = vi.fn();
  const stop = watchTerminalActivity(terminal, onOutput, { warmupMs: WARMUP_MS, intervalMs: INTERVAL_MS });
  try {
    await sleep(WARMUP_MS + 20);
    await write("Welcome to web-01\r\n");
    await sleep(WARMUP_MS / 2);
    await write("$ ");
    expect(onOutput).not.toHaveBeenCalled();

    await sleep(WARMUP_MS);
    await write("build finished\r\n");
    expect(onOutput).toHaveBeenCalledOnce();
  } finally {
    stop();
  }
});

it.skipIf(typeof document === "undefined")(
  "reports at most once per interval and reports output from its end",
  async () => {
    const onOutput = vi.fn();
    const stop = watchTerminalActivity(terminal, onOutput, { warmupMs: 0, intervalMs: INTERVAL_MS });
    try {
      await write("line 1\r\n");
      await write("line 2\r\n");
      await write("line 3\r\n");
      expect(onOutput).toHaveBeenCalledOnce();

      await vi.waitFor(() => expect(onOutput).toHaveBeenCalledTimes(2));
      await sleep(INTERVAL_MS * 2);
      expect(onOutput).toHaveBeenCalledTimes(2);

      await write("line 4\r\n");
      expect(onOutput).toHaveBeenCalledTimes(3);
    } finally {
      stop();
    }
  }
);

it.skipIf(typeof document === "undefined")("stops reporting after it is stopped", async () => {
  const onOutput = vi.fn();
  const stop = watchTerminalActivity(terminal, onOutput, { warmupMs: 0, intervalMs: INTERVAL_MS });
  await write("line 1\r\n");
  await write("line 2\r\n");
  stop();
  await sleep(INTERVAL_MS * 2);
  await write("line 3\r\n");
  expect(onOutput).toHaveBeenCalledOnce();
});
