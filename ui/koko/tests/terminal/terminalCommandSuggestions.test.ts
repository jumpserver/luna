import { describe, expect, it, vi } from "vitest";
import {
  getTerminalCommandLineBeforeCursor,
  getTerminalCommandSuggestions,
  isSafeTerminalCommandHistory,
  nextTerminalSuggestionChunk,
  resolveTerminalCommandProfile,
  terminalCommandAssetHistoryScope,
  terminalCommandEchoContainsPrefix,
  TerminalCommandInputTracker,
  terminalCommandSuggestionKeyAction
} from "#koko/composables/terminal/terminalCommandSuggestions";

describe("terminal command suggestions", () => {
  it("resolves SSH platforms and database protocols", () => {
    expect(resolveTerminalCommandProfile({ protocol: "ssh", assetPlatform: "Linux" })).toBe("linux");
    expect(resolveTerminalCommandProfile({ protocol: "ssh", assetPlatform: "Windows Server" })).toBe("windows");
    expect(resolveTerminalCommandProfile({ protocol: "winrm" })).toBe("windows");
    expect(resolveTerminalCommandProfile({ protocol: "mariadb" })).toBe("mysql");
    expect(resolveTerminalCommandProfile({ protocol: "pg" })).toBe("postgresql");
    expect(resolveTerminalCommandProfile({ protocol: "redis" })).toBe("redis");
    expect(resolveTerminalCommandProfile({ protocol: "dameng" })).toBe("dameng");
    expect(resolveTerminalCommandProfile({})).toBe("linux");
  });

  it("ranks profile history before catalog entries and removes exact matches", () => {
    const suggestions = getTerminalCommandSuggestions("linux", "l", ["ls -la", "lsof"]);
    expect(suggestions.slice(0, 2)).toEqual([
      { command: "ls -la", source: "history" },
      { command: "lsof", source: "history" }
    ]);
    expect(suggestions).toContainEqual({ command: "ls", source: "catalog" });
    expect(getTerminalCommandSuggestions("linux", "ls", [])).not.toContainEqual({ command: "ls", source: "catalog" });
  });

  it("filters disabled sources before deduplicating and ranking candidates", () => {
    const suggest = (sources: { history?: boolean; snippet?: boolean; catalog?: boolean }, prefix = "l") =>
      getTerminalCommandSuggestions("linux", prefix, ["ls"], {
        manual: true,
        snippets: [{ name: "List", command: "ls" }],
        sources
      });
    expect(suggest({ history: false, catalog: false })).toEqual([{ command: "ls", source: "snippet", label: "List" }]);
    expect(suggest({ snippet: false, catalog: false })).toEqual([{ command: "ls", source: "history" }]);
    expect(suggest({ history: false, snippet: false })).toContainEqual({ command: "ls", source: "catalog" });
    expect(suggest({ history: false }, "")).toEqual([]);
  });

  it("matches Windows and database commands without case sensitivity", () => {
    expect(getTerminalCommandSuggestions("windows", "g", [])[0]?.command).toBe("get-childitem");
    expect(getTerminalCommandSuggestions("mysql", "s", []).map((item) => item.command)).toContain("select");
    expect(getTerminalCommandSuggestions("mysql", "S", []).map((item) => item.command)).toContain("SELECT");
    expect(getTerminalCommandSuggestions("mongodb", "db.g", [])[0]?.command).toBe("db.getCollectionNames");
  });

  it("drops unsafe loaded history before building candidates", () => {
    expect(getTerminalCommandSuggestions("linux", "e", ["echo safe", "echo bad\necho injected"])).toEqual(
      expect.not.arrayContaining([{ command: "echo bad\necho injected", source: "history" }])
    );
  });

  it("matches history and snippets against the whole line, the catalog only for the first word", () => {
    const history = ["systemctl restart nginx", "systemctl status nginx"];
    const snippets = [{ name: "Reload", command: "systemctl reload nginx" }];
    expect(getTerminalCommandSuggestions("linux", "systemctl re", history, { snippets })).toEqual([
      { command: "systemctl restart nginx", source: "history" },
      { command: "systemctl reload nginx", source: "snippet", label: "Reload" }
    ]);
    expect(getTerminalCommandSuggestions("linux", "ls -", [])).toEqual([]);
  });

  it("lists recent history for an empty line only when opened by hand", () => {
    expect(getTerminalCommandSuggestions("linux", "", ["ls", "pwd"])).toEqual([]);
    expect(getTerminalCommandSuggestions("linux", "", ["ls", "pwd", "ls"], { manual: true })).toEqual([
      { command: "ls", source: "history" },
      { command: "pwd", source: "history" }
    ]);
  });

  it("accepts a suggestion word by word", () => {
    expect(nextTerminalSuggestionChunk("tl restart nginx")).toBe("tl ");
    expect(nextTerminalSuggestionChunk("var/log/syslog")).toBe("var/");
    expect(nextTerminalSuggestionChunk(" -f /var")).toBe(" -f ");
    expect(nextTerminalSuggestionChunk("nginx")).toBe("nginx");
  });

  it("scopes asset history under the user's history scope", () => {
    expect(terminalCommandAssetHistoryScope("https://a.test::u1", "asset-1")).toBe(
      "https://a.test::u1::asset::asset-1"
    );
    expect(terminalCommandAssetHistoryScope("", "asset-1")).toBe("");
    expect(terminalCommandAssetHistoryScope("https://a.test::u1")).toBe("");
  });

  it("intercepts navigation, completion and dismissal only while open, leaving Tab to the shell", () => {
    const key = (key: string, extra: Partial<KeyboardEvent> = {}) => ({ key, type: "keydown", ...extra });
    expect(terminalCommandSuggestionKeyAction(key("ArrowDown"), true)).toBe("next");
    expect(terminalCommandSuggestionKeyAction(key("ArrowUp"), true)).toBe("previous");
    expect(terminalCommandSuggestionKeyAction(key("ArrowRight"), true)).toBe("accept");
    expect(terminalCommandSuggestionKeyAction(key("ArrowRight", { ctrlKey: true }), true)).toBe("acceptWord");
    expect(terminalCommandSuggestionKeyAction(key("ArrowRight", { altKey: true }), true, true)).toBe("acceptWord");
    expect(terminalCommandSuggestionKeyAction(key("ArrowRight", { ctrlKey: true }), true, true)).toBeNull();
    expect(terminalCommandSuggestionKeyAction(key("Escape"), true)).toBe("close");
    expect(terminalCommandSuggestionKeyAction(key("Tab"), true)).toBeNull();
    expect(terminalCommandSuggestionKeyAction(key("Enter"), true)).toBeNull();
    expect(terminalCommandSuggestionKeyAction(key("ArrowDown"), false)).toBeNull();
    expect(terminalCommandSuggestionKeyAction({ key: "ArrowDown", type: "keyup" }, true)).toBeNull();
  });

  it("reads the active Xterm line using the viewport base offset", () => {
    const getLine = vi.fn(() => ({ translateToString: () => "prompt> ls" }));

    expect(getTerminalCommandLineBeforeCursor({ baseY: 40, cursorY: 2, cursorX: 10, getLine })).toBe("prompt> ls");
    expect(getLine).toHaveBeenCalledWith(42);
  });

  it("matches a typed prefix even when the block cursor still sits on that cell", () => {
    const cells = "root@y4:~# l";
    const cursorOnTypedChar = cells.length - 1;
    const getLine = vi.fn(() => ({
      translateToString: (_trim?: boolean, start = 0, end = cells.length) => cells.slice(start, end)
    }));
    const buffer = { baseY: 0, cursorY: 0, cursorX: cursorOnTypedChar, cols: 80, getLine };

    expect(getTerminalCommandLineBeforeCursor(buffer)).toBe("root@y4:~# ");
    expect(terminalCommandEchoContainsPrefix(buffer, "l")).toBe(true);
  });

  it("matches a typed prefix that wrapped onto the next line", () => {
    const previous = "root@y4:~# l";
    const getLine = vi.fn((index: number) => ({
      translateToString: (_trim?: boolean, start = 0, end = index === 0 ? previous.length : 0) =>
        (index === 0 ? previous : "").slice(start, end)
    }));
    const buffer = { baseY: 0, cursorY: 1, cursorX: 0, cols: 12, getLine };

    expect(terminalCommandEchoContainsPrefix(buffer, "l")).toBe(true);
  });

  it("does not match before the typed prefix is echoed", () => {
    const cells = "root@y4:~# ";
    const getLine = vi.fn(() => ({
      translateToString: (_trim?: boolean, start = 0, end = cells.length) => cells.slice(start, end)
    }));
    const buffer = { baseY: 0, cursorY: 0, cursorX: cells.length, cols: 80, getLine };

    expect(terminalCommandEchoContainsPrefix(buffer, "l")).toBe(false);
  });

  it("tracks only a simple visible command line", () => {
    const tracker = new TerminalCommandInputTracker();
    tracker.handleData(" ");
    tracker.handleData("l");
    expect(tracker.prefix).toBe("l");
    expect(tracker.accept("ls")).toBe("s");
    tracker.handleData(" ");
    tracker.handleData("-");
    tracker.handleData("l");
    expect(tracker.prefix).toBe("ls -l");
    expect(tracker.suffix("ls -la")).toBe("a");
    expect(tracker.suffix("lsof")).toBe("");
    expect(tracker.handleData("\r").submitted).toBe("ls -l");
    expect(tracker.line).toBe("");

    tracker.handleData("查看磁盘");
    expect(tracker.prefix).toBe("查看磁盘");
    tracker.handleData("paste\n");
    expect(tracker.valid).toBe(false);
    expect(tracker.handleData("\r").submitted).toBe("");

    tracker.handleData("partial");
    tracker.handleData("\x03");
    expect(tracker.valid).toBe(true);
    expect(tracker.line).toBe("");
  });

  it("rejects sensitive or unsafe persisted history", () => {
    const examplePassword = ["hunter", "2"].join("");
    expect(isSafeTerminalCommandHistory("ls -la")).toBe(true);
    expect(isSafeTerminalCommandHistory(`curl -u admin:${examplePassword} https://example.test`)).toBe(false);
    expect(isSafeTerminalCommandHistory("export API_TOKEN=abc")).toBe(false);
    expect(isSafeTerminalCommandHistory("mysql -psecret")).toBe(false);
    expect(isSafeTerminalCommandHistory("redis-cli -a hunter2")).toBe(false);
    expect(isSafeTerminalCommandHistory("AUTH hunter2")).toBe(false);
    expect(isSafeTerminalCommandHistory("postgresql://alice:hunter2@db.example/app")).toBe(false);
    expect(isSafeTerminalCommandHistory("mongodb+srv://alice:hunter2@db.example/app")).toBe(false);
    expect(isSafeTerminalCommandHistory("CONNECT scott/tiger@orcl")).toBe(false);
    expect(isSafeTerminalCommandHistory("sqlcmd -S db.example -U sa -P hunter2")).toBe(false);
    expect(isSafeTerminalCommandHistory("echo a\necho b")).toBe(false);
    expect(isSafeTerminalCommandHistory("x".repeat(513))).toBe(false);
  });
});
