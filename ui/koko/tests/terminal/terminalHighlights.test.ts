import type { IDecoration, IDecorationOptions } from "@xterm/xterm";
import type { TerminalHighlightRule } from "~/shared/terminalHighlights";
import { Terminal } from "@xterm/xterm";
import { expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { TerminalHighlighter, watchTerminalHighlights } from "#koko/utils/terminalHighlights";
import "@xterm/xterm/css/xterm.css";

const rule = (patch: Partial<TerminalHighlightRule>): TerminalHighlightRule => ({
  id: patch.pattern || "rule",
  pattern: "",
  caseSensitive: false,
  enabled: true,
  foreground: "#ef4444",
  background: null,
  ...patch
});

function openTerminal() {
  const container = document.createElement("div");
  container.style.cssText = "width: 600px; height: 300px";
  document.body.appendChild(container);
  const terminal = new Terminal({ cols: 40, rows: 10, allowProposedApi: true });
  terminal.open(container);
  const register = vi.spyOn(terminal, "registerDecoration");
  const decorations = () =>
    register.mock.calls.map(([options], index) => ({
      options: options as IDecorationOptions,
      decoration: register.mock.results[index]?.value as IDecoration | undefined
    }));
  const live = () => decorations().filter(({ decoration }) => decoration && !decoration.isDisposed);
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  const close = () => {
    terminal.dispose();
    container.remove();
  };
  return { container, terminal, live, write, close };
}

const spans = (items: ReturnType<ReturnType<typeof openTerminal>["live"]>) =>
  items.map(({ options }) => [
    options.marker.line,
    options.x,
    options.width,
    options.foregroundColor,
    options.backgroundColor
  ]);

it.skipIf(typeof document === "undefined")("decorates matches, including ones split across wrapped rows", async () => {
  const { terminal, live, write, close } = openTerminal();
  const highlighter = new TerminalHighlighter(terminal, [
    rule({ pattern: "ERROR" }),
    rule({ pattern: "warn", foreground: null, background: "#1e3a8a" })
  ]);
  try {
    await write(`ok\r\nERROR one WARN\r\n${"a".repeat(37)}ERROR\r\n`);
    await vi.waitFor(() => expect(live()).toHaveLength(4));
    expect(spans(live())).toEqual([
      [1, 0, 5, "#ef4444", undefined],
      [1, 10, 4, undefined, "#1e3a8a"],
      [2, 37, 3, "#ef4444", undefined],
      [3, 0, 2, "#ef4444", undefined]
    ]);

    highlighter.setRules([]);
    await vi.waitFor(() => expect(live()).toHaveLength(0));
  } finally {
    highlighter.dispose();
    close();
  }
});

it.skipIf(typeof document === "undefined")("follows rule changes and releases decorations when stopped", async () => {
  const { terminal, live, write, close } = openTerminal();
  const rules = ref([rule({ pattern: "ERROR" })]);
  const stop = watchTerminalHighlights(terminal, () => rules.value);
  try {
    await write("ERROR\r\n");
    await vi.waitFor(() => expect(spans(live())).toEqual([[0, 0, 5, "#ef4444", undefined]]));

    rules.value = [rule({ pattern: "ERROR", foreground: "#22c55e" })];
    await nextTick();
    await vi.waitFor(() => expect(spans(live())).toEqual([[0, 0, 5, "#22c55e", undefined]]));

    stop();
    expect(live()).toHaveLength(0);
  } finally {
    stop();
    close();
  }
});

it.skipIf(typeof document === "undefined")("decorates only the rows in the viewport", async () => {
  const { terminal, live, write, close } = openTerminal();
  const highlighter = new TerminalHighlighter(terminal, [rule({ pattern: "ERROR" })]);
  try {
    await write(`ERROR at the top\r\n${Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\r\n")}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(live()).toHaveLength(0);

    terminal.scrollToTop();
    await vi.waitFor(() => expect(spans(live())).toEqual([[0, 0, 5, "#ef4444", undefined]]));

    terminal.scrollToBottom();
    await vi.waitFor(() => expect(live()).toHaveLength(0));
  } finally {
    highlighter.dispose();
    close();
  }
});

it.skipIf(typeof document === "undefined")("waits until a hidden terminal is visible", async () => {
  const { container, terminal, live, write, close } = openTerminal();
  const highlighter = new TerminalHighlighter(terminal, [rule({ pattern: "ERROR" })]);
  try {
    container.style.display = "none";
    await new Promise((resolve) => setTimeout(resolve, 100));
    await write("ERROR\r\n");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(live()).toHaveLength(0);

    container.style.display = "block";
    await vi.waitFor(() => expect(live()).toHaveLength(1));
  } finally {
    highlighter.dispose();
    close();
  }
});
