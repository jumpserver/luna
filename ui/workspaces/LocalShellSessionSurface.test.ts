import type { WorkspaceClipboardSurfaceTarget } from "~/composables/useWorkspaceClipboardPaste";
import { createTerminalCopyInterruptHandler, KeyboardKey } from "#koko/constants/keyboard";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { shallowRef } from "vue";
import source from "./LocalShellSessionSurface.vue?raw";

async function setupSurface(options: { selection?: string; isMacOS?: boolean } = {}) {
  let input!: (data: string) => void;
  let capture!: () => WorkspaceClipboardSurfaceTarget;
  let keyHandler!: (event: KeyboardEvent) => boolean;
  let selection = options.selection ?? "";
  const writeText = vi.fn(async () => undefined);
  const terminal = {
    cols: 80,
    rows: 24,
    loadAddon() {},
    open() {},
    focus() {},
    onResize() {},
    attachCustomKeyEventHandler(handler: typeof keyHandler) {
      keyHandler = handler;
    },
    getSelection: vi.fn(() => selection),
    hasSelection: vi.fn(() => Boolean(selection)),
    clearSelection: vi.fn(() => {
      selection = "";
    }),
    onData(handler: typeof input) {
      input = handler;
    },
    paste: vi.fn((text: string) => input(`\x1B[200~${text}\x1B[201~`))
  };
  const write = vi.fn(async (_sessionId: string, _data: string) => {});
  const services = {
    Terminal: class {
      constructor() {
        return terminal;
      }
    },
    FitAddon: class {
      fit() {}
    },
    ResizeObserver: class {
      observe() {}
    },
    desktopLocalShell: {
      start: async () => {},
      resize: async () => {},
      onOutput: async () => vi.fn(),
      onExit: async () => vi.fn(),
      write
    },
    registerWorkspaceClipboardSurface: (_element: HTMLElement, getTarget: typeof capture) => {
      capture = getTarget;
      return vi.fn();
    },
    registerLocalShellTerminalSession: vi.fn(),
    getDefaultTerminalConfig: () => ({}),
    appTerminalTheme: () => ({}),
    applyXtermTheme: vi.fn(),
    observeAppTerminalTheme: () => () => {},
    syncXtermBackground: vi.fn(),
    watchTerminalHighlights: vi.fn(() => vi.fn()),
    watchTerminalAlarms: vi.fn(() => ({ noteInput: vi.fn(), stop: vi.fn() })),
    watchTerminalNotifications: vi.fn(() => vi.fn()),
    useKokoHostAdapter: () => ({ terminalAlarms: { rules: () => [], report: vi.fn() } }),
    createTerminalCopyInterruptHandler: (opts: Parameters<typeof createTerminalCopyInterruptHandler>[0]) =>
      createTerminalCopyInterruptHandler({
        ...opts,
        isMacOS: options.isMacOS === undefined ? opts.isMacOS : () => options.isMacOS!
      }),
    KeyboardKey,
    writeText,
    defineProps: () => ({ tab: { id: "local-pane" } }),
    defineExpose: vi.fn(),
    useWorkspaceTabs: () => ({ markSessionConnected: vi.fn() }),
    useI18n: () => ({ t: (key: string) => key }),
    useSettingManager: () => ({ codeFontSize: shallowRef(14), terminalHighlightRules: shallowRef([]) }),
    isDesktopRuntime: () => true,
    useDebounceFn: (fn: () => void) => fn,
    onMounted: vi.fn(),
    onBeforeUnmount: vi.fn(),
    watch: vi.fn(),
    shallowRef
  };
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1]!;
  const { outputText } = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const surface = new Function(
    "require",
    ...Object.keys(services),
    `const exports = {};\n${outputText}\nreturn { start, containerRef };`
  )(() => services, ...Object.values(services));
  surface.containerRef.value = { getBoundingClientRect: () => ({ width: 800, height: 600 }) };
  await surface.start();
  return { target: capture(), input, terminal, write, writeText, keyHandler };
}

it.each([false, true])("waits for the history paste's own IPC write (reject: %s)", async (reject) => {
  const { target, input, terminal, write } = await setupSurface();
  input("ordinary typing before paste");
  const pendingWrite = Promise.withResolvers<void>();
  write.mockReturnValueOnce(pendingWrite.promise);
  const completed = vi.fn();
  const paste = Promise.resolve(target.paste("history text")).then(completed);
  input("ordinary typing while paste is pending");
  await Promise.resolve();
  expect(completed).not.toHaveBeenCalled();
  expect(terminal.paste).toHaveBeenCalledExactlyOnceWith("history text");
  expect(write).toHaveBeenNthCalledWith(2, "local-pane", "\x1B[200~history text\x1B[201~");

  if (reject) {
    const rejected = expect(paste).rejects.toThrow("Shell session closed");
    pendingWrite.reject(new Error("Shell session closed"));
    await rejected;
    expect(completed).not.toHaveBeenCalled();
  } else {
    pendingWrite.resolve();
    await paste;
    expect(completed).toHaveBeenCalledExactlyOnceWith("pasted");
  }
});

it("copies selection on Ctrl+C on non-macOS and sends interrupt when empty", async () => {
  const { keyHandler, terminal, write, writeText } = await setupSurface({
    selection: "copied output",
    isMacOS: false
  });
  const makeCtrlC = () =>
    ({
      type: "keydown",
      key: "c",
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: vi.fn()
    }) as unknown as KeyboardEvent;

  expect(keyHandler(makeCtrlC())).toBe(false);
  expect(writeText).toHaveBeenCalledExactlyOnceWith("copied output");
  expect(terminal.clearSelection).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();

  expect(keyHandler(makeCtrlC())).toBe(false);
  expect(write).toHaveBeenCalledExactlyOnceWith("local-pane", "\x03");
});
