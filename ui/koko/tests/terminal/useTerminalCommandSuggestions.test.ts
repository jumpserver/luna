import type { Terminal } from "@xterm/xterm";
import type { AiCommandSuggestion, KokoTerminalCommandSuggestionsAdapter } from "#koko/host";
import { connectorSessionKey } from "@jumpserver/connectors-core";
import { describe, expect, it, vi } from "vitest";
import { createApp, ref, shallowRef } from "vue";
import { useKokoTerminalCommandSuggestions } from "#koko/composables/terminal/useTerminalCommandSuggestions";
import { kokoHostAdapterKey } from "#koko/host";

function createFakeTerminal(line: { value: string; cursorX: number }) {
  let writeListener = () => {};
  const terminal = {
    cols: 80,
    rows: 24,
    buffer: {
      active: {
        type: "normal",
        baseY: 0,
        cursorY: 0,
        get cursorX() {
          return line.cursorX;
        },
        getLine: () => ({
          translateToString: (_trim?: boolean, start = 0, end = line.value.length) => line.value.slice(start, end)
        })
      }
    },
    element: null,
    focus: vi.fn(),
    onWriteParsed: vi.fn((listener: () => void) => {
      writeListener = listener;
      return { dispose: vi.fn() };
    })
  };
  return { terminal: terminal as unknown as Terminal, fireWriteParsed: () => writeListener() };
}

const USER_SCOPE = "https://example.test::user-1";

function mountSuggestions(
  terminal: Terminal,
  options: {
    askAi?: KokoTerminalCommandSuggestionsAdapter["askAi"];
  } = {}
) {
  let api!: ReturnType<typeof useKokoTerminalCommandSuggestions>;
  const sent: string[] = [];
  const app = createApp({
    setup() {
      api = useKokoTerminalCommandSuggestions({
        terminal: shallowRef(terminal),
        container: ref(undefined),
        send: (data) => {
          sent.push(data);
          return true;
        },
        disabled: () => false
      });
      return () => null;
    }
  });
  app.provide(kokoHostAdapterKey, {
    terminalCommandSuggestions: {
      enabled: () => true,
      scope: () => USER_SCOPE,
      aiEnabled: () => true,
      askAi: options.askAi,
      loadHistory: async () => [],
      recordHistory: async () => {},
      clearHistory: async () => {},
      subscribeHistory: () => () => {}
    }
  } as never);
  app.provide(connectorSessionKey, {
    terminalCommandHistoryScope: USER_SCOPE,
    terminalProfile: { protocol: "ssh", assetPlatform: "Linux" }
  } as never);
  app.mount(document.createElement("div"));
  return { api, app, sent };
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

function typeEchoed(
  api: ReturnType<typeof useKokoTerminalCommandSuggestions>,
  line: { value: string; cursorX: number },
  fireWriteParsed: () => void,
  text: string
) {
  for (const char of text) {
    api.handleData(char);
    line.value += char;
    line.cursorX += 1;
  }
  fireWriteParsed();
}

function keydown(key: string, extra: Partial<KeyboardEventInit> = {}) {
  return new KeyboardEvent("keydown", { key, ...extra });
}

describe("useKokoTerminalCommandSuggestions", () => {
  it("asks only on Right after selection, cancels on edits and discards late answers", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    let finish!: (value: AiCommandSuggestion[]) => void;
    const askAi = vi.fn<NonNullable<KokoTerminalCommandSuggestionsAdapter["askAi"]>>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const { api, app, sent } = mountSuggestions(terminal, { askAi });
    await flush();
    typeEchoed(api, line, fireWriteParsed, "disk usage?");
    await flush();
    expect(api.suggestions.value.at(-1)?.source).toBe("ask");
    expect(api.handleKeyEvent(keydown("Enter"))).toBeUndefined();
    expect(api.handleKeyEvent(keydown("ArrowRight"))).toBeUndefined();
    api.handleKeyEvent(keydown("ArrowDown"));
    expect(askAi).not.toHaveBeenCalled();
    expect(api.handleKeyEvent(keydown("Enter"))).toBeUndefined();
    expect(askAi).not.toHaveBeenCalled();
    expect(api.handleKeyEvent(keydown("ArrowRight"))).toBe(false);
    const signal = askAi.mock.calls[0]![3];
    typeEchoed(api, line, fireWriteParsed, "!");
    expect(signal.aborted).toBe(true);
    const rows: AiCommandSuggestion[] = [{ command: "df -h", description: "Disk usage", risk: "low" }];
    finish(rows);
    await flush();
    expect(api.suggestions.value.some((row) => row.source === "ai")).toBe(false);
    api.select(api.suggestions.value.length - 1);
    api.handleKeyEvent(keydown("ArrowRight"));
    finish(rows);
    await flush();
    api.accept(api.suggestions.value.findIndex((row) => row.source === "ai"));
    expect(sent).toEqual(["\x15df -h"]);
    app.unmount();
  });

  it("shows catalog suggestions on echo write, not on the keystroke", async () => {
    const line = { value: "root@y4:~# ", cursorX: 11 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const { api, app } = mountSuggestions(terminal);

    api.handleData("l");
    await Promise.resolve();
    expect(api.suggestions.value).toEqual([]);

    line.value = "root@y4:~# l";
    line.cursorX = 12;
    fireWriteParsed();
    await Promise.resolve();
    expect(api.suggestions.value).toContainEqual({ command: "ls", source: "catalog" });

    app.unmount();
  });
});
