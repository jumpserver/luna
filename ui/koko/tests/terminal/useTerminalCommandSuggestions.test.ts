import type { Terminal } from "@xterm/xterm";
import type { AiCommandSuggestion, KokoTerminalCommandSuggestionsAdapter } from "#koko/host";
import { connectorSessionKey } from "@jumpserver/connectors-core";
import { describe, expect, it, vi } from "vitest";
import { createApp, ref, shallowRef } from "vue";
import { useKokoTerminalCommandSuggestions } from "#koko/composables/terminal/useTerminalCommandSuggestions";
import { kokoHostAdapterKey } from "#koko/host";

function createFakeTerminal(line: { value: string; cursorX: number }) {
  let writeListener = () => {};
  const element = document.createElement("div");
  const screen = document.createElement("div");
  screen.className = "xterm-screen";
  element.append(screen);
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
    element,
    focus: vi.fn(),
    onWriteParsed: vi.fn((listener: () => void) => {
      writeListener = listener;
      return { dispose: vi.fn() };
    })
  };
  return { terminal: terminal as unknown as Terminal, fireWriteParsed: () => writeListener() };
}

const USER_SCOPE = "https://example.test::user-1";
const ASSET_SCOPE = `${USER_SCOPE}::asset::asset-1`;

function mountSuggestions(
  terminal: Terminal,
  options: {
    enabled?: () => boolean;
    aiEnabled?: () => boolean;
    listMode?: () => boolean;
    sessionId?: () => string;
    askAi?: KokoTerminalCommandSuggestionsAdapter["askAi"];
    histories?: Record<string, string[]>;
    snippets?: Array<{ name: string; command: string }>;
  } = {}
) {
  let api!: ReturnType<typeof useKokoTerminalCommandSuggestions>;
  const sent: string[] = [];
  const recorded: string[] = [];
  const app = createApp({
    setup() {
      api = useKokoTerminalCommandSuggestions({
        terminal: shallowRef(terminal),
        container: shallowRef(terminal.element),
        send: (data) => {
          sent.push(data);
          return true;
        },
        sessionId: options.sessionId,
        disabled: () => false
      });
      return () => null;
    }
  });
  app.provide(kokoHostAdapterKey, {
    terminalCommandSuggestions: {
      listMode: options.listMode,
      enabled: options.enabled ?? (() => true),
      scope: () => USER_SCOPE,
      aiEnabled: options.aiEnabled ?? (() => true),
      askAi: options.askAi,
      loadHistory: async (scope: string) => options.histories?.[scope] || [],
      recordHistory: async (scope: string) => {
        recorded.push(scope);
      },
      clearHistory: async () => {},
      snippets: () => options.snippets || [],
      subscribeHistory: () => () => {}
    }
  } as never);
  app.provide(connectorSessionKey, {
    terminalCommandHistoryScope: USER_SCOPE,
    terminalProfile: { protocol: "ssh", assetPlatform: "Linux", assetId: "asset-1" }
  } as never);
  app.mount(document.createElement("div"));
  return { api, app, sent, recorded };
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
    expect(api.suggestions.value).toEqual([]);
    expect(api.handleKeyEvent(keydown("Enter"))).toBeUndefined();
    expect(api.handleKeyEvent(keydown("ArrowRight"))).toBeUndefined();
    api.openManually();
    expect(api.suggestions.value.at(-1)?.source).toBe("ask");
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
    api.openManually();
    api.select(api.suggestions.value.length - 1);
    api.handleKeyEvent(keydown("ArrowRight"));
    finish(rows);
    await flush();
    api.accept(api.suggestions.value.findIndex((row) => row.source === "ai"));
    expect(sent).toEqual(["\x15df -h"]);
    app.unmount();
  });

  it("disables AI mid-request while keeping local completions for the typed prefix", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const enabled = ref(true);
    let finish!: (rows: AiCommandSuggestion[]) => void;
    const askAi = vi.fn<NonNullable<KokoTerminalCommandSuggestionsAdapter["askAi"]>>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const { api, app } = mountSuggestions(terminal, { askAi, aiEnabled: () => enabled.value });
    try {
      await flush();
      typeEchoed(api, line, fireWriteParsed, "l");
      api.openManually();
      api.select(api.suggestions.value.findIndex((row) => row.source === "ask"));
      api.handleKeyEvent(keydown("ArrowRight"));
      expect(askAi).toHaveBeenCalledOnce();
      enabled.value = false;
      expect(askAi.mock.calls[0]![3].aborted).toBe(true);
      finish([{ command: "ls -a", description: "List all", risk: "low" }]);
      await flush();
      expect(api.suggestions.value).toContainEqual({ command: "ls", source: "catalog" });
      expect(api.suggestions.value.some((row) => row.source === "ask" || row.source === "ai")).toBe(false);
    } finally {
      app.unmount();
    }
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

  it("suggests spec subcommands once the spec chunk loads, after history, and accepts them inline", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const { api, app, sent } = mountSuggestions(terminal, { histories: { [USER_SCOPE]: ["systemctl status nginx"] } });
    await flush();
    typeEchoed(api, line, fireWriteParsed, "systemctl sta");
    await vi.waitFor(() =>
      expect(api.suggestions.value).toContainEqual(
        expect.objectContaining({ command: "systemctl start", source: "spec", description: expect.any(String) })
      )
    );
    expect(api.suggestions.value[0]).toEqual({ command: "systemctl status nginx", source: "history" });
    expect(api.suggestions.value.filter((item) => item.command === "systemctl status")).toHaveLength(1);
    api.select(api.suggestions.value.findIndex((item) => item.command === "systemctl start"));
    expect(api.ghost.value?.text).toBe("rt");
    api.handleKeyEvent(keydown("ArrowRight"));
    expect(sent).toEqual(["rt"]);
    app.unmount();
  });

  it("keeps suggestions collapsed after typing and respects the master switch for manual opening", async () => {
    vi.useFakeTimers();
    const enabled = ref(true);
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const { api, app } = mountSuggestions(terminal, {
      enabled: () => enabled.value,
      histories: { [USER_SCOPE]: ["systemctl status"] }
    });
    try {
      await flush();
      typeEchoed(api, line, fireWriteParsed, "sys");
      await flush();
      vi.advanceTimersByTime(5000);
      expect(api.open.value).toBe(false);
      expect(api.suggestions.value.length).toBeGreaterThan(0);
      api.openManually();
      expect(api.open.value).toBe(true);
      enabled.value = false;
      await flush();
      api.openManually();
      expect(api.open.value).toBe(false);
      expect(api.suggestions.value).toEqual([]);
    } finally {
      app.unmount();
      vi.useRealTimers();
    }
  });

  it("disables completion for the current session and restores it for a new session", async () => {
    const id = ref("first");
    const { terminal } = createFakeTerminal({ value: "$ ", cursorX: 2 });
    const { api, app } = mountSuggestions(terminal, {
      sessionId: () => id.value,
      histories: { [USER_SCOPE]: ["ls"] }
    });
    try {
      await flush();
      api.openManually();
      expect(api.open.value).toBe(true);
      api.disableForSession();
      await flush();
      api.openManually();
      expect(api.open.value).toBe(false);
      expect(api.suggestions.value).toEqual([]);
      id.value = "second";
      await flush();
      api.openManually();
      expect(api.open.value).toBe(true);
    } finally {
      app.unmount();
    }
  });

  it("opens list completion after typing pauses and cancels it when switching modes", async () => {
    vi.useFakeTimers();
    const listMode = ref(true);
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const askAi = vi.fn();
    const { api, app } = mountSuggestions(terminal, {
      listMode: () => listMode.value,
      askAi,
      histories: { [USER_SCOPE]: ["lsof -i"] }
    });
    try {
      await flush();
      typeEchoed(api, line, fireWriteParsed, "l");
      vi.advanceTimersByTime(500);
      expect(api.open.value).toBe(false);
      typeEchoed(api, line, fireWriteParsed, "s");
      await flush();
      vi.advanceTimersByTime(400);
      typeEchoed(api, line, fireWriteParsed, "o");
      await flush();
      vi.advanceTimersByTime(499);
      expect(api.open.value).toBe(false);
      expect(api.ghost.value).toBeNull();
      expect(api.handleKeyEvent(keydown("ArrowRight"))).toBeUndefined();
      vi.advanceTimersByTime(1);
      expect(api.open.value).toBe(true);
      expect(api.suggestions.value.at(-1)?.source).toBe("ask");
      const previous = api.suggestions.value;
      typeEchoed(api, line, fireWriteParsed, "f");
      await flush();
      vi.advanceTimersByTime(400);
      typeEchoed(api, line, fireWriteParsed, " -");
      await flush();
      vi.advanceTimersByTime(499);
      expect(api.open.value).toBe(true);
      expect(api.suggestions.value).toBe(previous);
      expect(api.handleKeyEvent(keydown("ArrowRight"))).toBeUndefined();
      expect(api.handleKeyEvent(keydown("Enter"))).toBeUndefined();
      api.accept(0);
      expect(api.open.value).toBe(true);
      vi.advanceTimersByTime(1);
      expect(api.suggestions.value.at(-1)?.command).toBe("lsof -");
      typeEchoed(api, line, fireWriteParsed, "zzzz");
      await flush();
      vi.advanceTimersByTime(500);
      expect(api.open.value).toBe(false);
      expect(askAi).not.toHaveBeenCalled();
      api.openManually();
      expect(api.open.value).toBe(true);
      expect(api.suggestions.value.map((item) => item.source)).toEqual(["ask"]);
      listMode.value = false;
      expect(api.open.value).toBe(false);
    } finally {
      app.unmount();
      vi.useRealTimers();
    }
  });

  it("ranks this asset's history first, then the user's history and snippets", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const { api, app } = mountSuggestions(terminal, {
      histories: { [USER_SCOPE]: ["tail -f /var/log/messages"], [ASSET_SCOPE]: ["tail -f /opt/app/app.log"] },
      snippets: [{ name: "Syslog", command: "tail -f /var/log/syslog" }]
    });
    await flush();

    typeEchoed(api, line, fireWriteParsed, "tail -f /");
    await flush();
    expect(api.suggestions.value.map((item) => item.command)).toEqual([
      "tail -f /opt/app/app.log",
      "tail -f /var/log/messages",
      "tail -f /var/log/syslog"
    ]);
    expect(api.suggestions.value[2]).toMatchObject({ source: "snippet", label: "Syslog" });

    app.unmount();
  });

  it("records a submitted command in the user and asset scopes", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const { api, app, recorded } = mountSuggestions(terminal);
    await flush();

    typeEchoed(api, line, fireWriteParsed, "uptime");
    api.handleData("\r");
    await flush();
    expect(recorded.sort()).toEqual([ASSET_SCOPE, USER_SCOPE].sort());

    app.unmount();
  });

  it("accepts the next word with Ctrl+→ and the rest with →, leaving Tab to the shell", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const { api, app, sent } = mountSuggestions(terminal, {
      histories: { [ASSET_SCOPE]: ["systemctl restart nginx"] }
    });
    await flush();

    typeEchoed(api, line, fireWriteParsed, "sys");
    await flush();
    expect(api.open.value).toBe(false);
    expect(api.handleKeyEvent(keydown("Tab"))).toBeUndefined();

    expect(api.ghost.value?.text).toBe("temctl restart nginx");
    expect(api.handleKeyEvent(keydown("ArrowRight", { ctrlKey: true }))).toBe(false);
    expect(sent).toEqual(["temctl "]);
    line.value += "temctl ";
    line.cursorX += 7;
    fireWriteParsed();
    await flush();

    expect(api.handleKeyEvent(keydown("ArrowRight"))).toBe(false);
    expect(sent).toEqual(["temctl ", "restart nginx"]);
    expect(api.open.value).toBe(false);

    app.unmount();
  });

  it("opens recent history manually without intercepting Ctrl+Space", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal } = createFakeTerminal(line);
    const { api, app } = mountSuggestions(terminal, { histories: { [ASSET_SCOPE]: ["df -h", "free -m"] } });
    await flush();

    expect(api.open.value).toBe(false);
    expect(api.handleKeyEvent(keydown(" ", { code: "Space", ctrlKey: true }))).toBeUndefined();
    api.openManually();
    expect(api.suggestions.value.map((item) => item.command)).toEqual(["df -h", "free -m"]);

    app.unmount();
  });

  it("inserts a picked command by completing or replacing the typed line", async () => {
    const line = { value: "$ ", cursorX: 2 };
    const { terminal, fireWriteParsed } = createFakeTerminal(line);
    const { api, app, sent } = mountSuggestions(terminal);
    await flush();

    expect(api.insert("df -h")).toBe(true);
    expect(sent).toEqual(["df -h"]);

    api.invalidate();
    typeEchoed(api, line, fireWriteParsed, "jour");
    api.insert("journalctl -xe");
    expect(sent.at(-1)).toBe("nalctl -xe");

    api.invalidate();
    typeEchoed(api, line, fireWriteParsed, "xyz");
    api.insert("uptime");
    expect(sent.at(-1)).toBe("\x15uptime");

    app.unmount();
  });
});
