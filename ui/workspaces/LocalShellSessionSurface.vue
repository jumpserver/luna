<script setup lang="ts">
import type { WorkspaceSessionTab } from "~/composables/useWorkspaceTabs";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { writeText } from "clipboard-polyfill";
import {
  appTerminalTheme,
  createTerminalCopyInterruptHandler,
  getDefaultTerminalConfig,
  KeyboardKey,
  registerLocalShellTerminalSession,
  syncXtermBackground,
  unregisterLocalShellTerminalSession,
  useKokoHostAdapter,
  watchTerminalAlarms,
  watchTerminalHighlights
} from "#koko";
import { registerWorkspaceClipboardSurface } from "~/composables/useWorkspaceClipboardPaste";
import { desktopLocalShell } from "~/shared/desktop/bridge";

const props = defineProps<{ tab: WorkspaceSessionTab }>();
const { markSessionConnected, markSessionDisconnected, markSessionFailed } = useWorkspaceTabs();
const { t } = useI18n();
const { codeFontSize, terminalHighlightRules, terminalThemePreset } = useSettingManager();
const hostAdapter = useKokoHostAdapter();
const terminalConfig = getDefaultTerminalConfig();
const containerRef = shallowRef<HTMLElement | null>(null);
const terminal = shallowRef<Terminal | null>(null);
const fitAddon = new FitAddon();
const unlisteners: Array<() => void> = [];
let resizeObserver: ResizeObserver | null = null;
let started = false;

function fitTerminal() {
  if (!terminal.value || !containerRef.value) return false;
  const { width, height } = containerRef.value.getBoundingClientRect();
  if (width <= 0 || height <= 0) return false;
  fitAddon.fit();
  return true;
}

const debouncedFitTerminal = useDebounceFn(fitTerminal, 80);

async function resize(cols: number, rows: number) {
  if (!started) return;
  await desktopLocalShell.resize(props.tab.id, cols, rows).catch(() => {});
}

async function start() {
  if (!containerRef.value || !isDesktopRuntime()) return;

  const instance = new Terminal({
    fontFamily: terminalConfig.fontFamily,
    fontSize: codeFontSize.value,
    lineHeight: terminalConfig.lineHeight,
    cursorBlink: true,
    cursorStyle: "block",
    rightClickSelectsWord: true,
    scrollback: 5000,
    scrollOnUserInput: true,
    theme: appTerminalTheme(),
    minimumContrastRatio: 4.5,
    allowProposedApi: true,
    customGlyphs: true
  });
  instance.loadAddon(fitAddon);
  instance.open(containerRef.value);
  syncXtermBackground(instance);
  terminal.value = instance;
  unlisteners.push(watchTerminalHighlights(instance, () => terminalHighlightRules.value));
  const alarmHost = hostAdapter.terminalAlarms;
  const alarms =
    alarmHost &&
    watchTerminalAlarms(instance, alarmHost.rules, (rule, line) => alarmHost.report(props.tab.id, rule, line));
  if (alarms) unlisteners.push(alarms.stop);
  fitTerminal();

  unlisteners.push(
    await desktopLocalShell.onOutput(({ payload }) => {
      if (payload.sessionId === props.tab.id) {
        instance.write(new Uint8Array(payload.data));
      }
    }),
    await desktopLocalShell.onExit(({ payload }) => {
      if (payload.sessionId === props.tab.id) {
        started = false;
        unregisterLocalShellTerminalSession(props.tab.id);
        markSessionDisconnected(props.tab.id, t("ConnectError.SessionClosed"), { dismissible: true });
        instance.write("\r\n\x1B[90m[Process exited]\x1B[0m\r\n");
      }
    })
  );

  let lastInputWrite: Promise<void> | undefined;
  const handleCopyInterrupt = createTerminalCopyInterruptHandler({
    hasSelection: () => instance.hasSelection(),
    clearSelection: () => instance.clearSelection(),
    copySelection: () => {
      const text = instance.getSelection();
      if (!text) return;
      void writeText(text).catch((error) => {
        console.error("Failed to write terminal selection to clipboard:", error);
      });
    },
    sendInterrupt: () => {
      if (!started) return;
      lastInputWrite = desktopLocalShell.write(props.tab.id, "\x03");
    }
  });
  instance.attachCustomKeyEventHandler((event) => {
    if (event.key === KeyboardKey.Enter && event.isComposing) return false;
    const handledCopyInterrupt = handleCopyInterrupt(event);
    if (handledCopyInterrupt !== undefined) return handledCopyInterrupt;
    return !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === KeyboardKey.V);
  });
  instance.onData((data) => {
    alarms?.noteInput(data);
    lastInputWrite = desktopLocalShell.write(props.tab.id, data);
  });
  instance.onResize(({ cols, rows }) => {
    void resize(cols, rows);
  });

  resizeObserver = new ResizeObserver(() => void debouncedFitTerminal());
  resizeObserver.observe(containerRef.value);

  try {
    await desktopLocalShell.start(props.tab.id, instance.cols, instance.rows);
    started = true;
    fitTerminal();
    await resize(instance.cols, instance.rows);
    registerLocalShellTerminalSession(
      props.tab.id,
      (data) => {
        alarms?.noteInput(data);
        void desktopLocalShell.write(props.tab.id, data);
      },
      instance
    );
    markSessionConnected(props.tab.id);
    unlisteners.push(
      registerWorkspaceClipboardSurface(containerRef.value!, () => {
        const available = () => started && terminal.value === instance;
        return {
          terminal: true,
          mode: "paste",
          async paste(text) {
            if (!available() || !text) return "unavailable";
            const previousWrite = lastInputWrite;
            // xterm emits onData synchronously, preserving its bracketed-paste handling.
            instance.paste(text);
            const pasteWrite = lastInputWrite;
            if (!pasteWrite || pasteWrite === previousWrite) return "unavailable";
            await pasteWrite;
            return "pasted";
          },
          focus: () => {
            if (available()) instance.focus();
          }
        };
      })
    );
    instance.focus();
  } catch (error) {
    markSessionFailed(
      {
        tabId: props.tab.id,
        assetId: props.tab.assetId,
        protocol: props.tab.protocol,
        account: props.tab.account
      },
      error instanceof Error ? error.message : String(error)
    );
    instance.write(`\x1B[31m${String(error)}\x1B[0m\r\n`);
  }
}

function focus() {
  terminal.value?.focus();
}

watch(
  terminalThemePreset,
  () => {
    if (!terminal.value) return;
    terminal.value.options.theme = appTerminalTheme();
    syncXtermBackground(terminal.value);
  },
  { flush: "post" }
);

watch(codeFontSize, (size) => {
  if (!terminal.value) return;
  terminal.value.options.fontSize = size;
  nextTick(() => void debouncedFitTerminal());
});

onMounted(() => void start());

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  unregisterLocalShellTerminalSession(props.tab.id);
  for (const unlisten of unlisteners) unlisten();
  if (started) {
    void desktopLocalShell.close(props.tab.id);
  }
  terminal.value?.dispose();
  terminal.value = null;
});

defineExpose({ focus });
</script>

<template>
  <div ref="containerRef" class="local-shell-terminal h-full min-h-0 w-full" />
</template>

<style scoped>
.local-shell-terminal {
  background: var(--terminal-background);
  --xterm-scrollbar-top: 4px;
  --xterm-scrollbar-bottom: 4px;
}

.local-shell-terminal :deep(.terminal) {
  height: 100%;
  /* xterm 另行预留滚动条宽度，右侧只补少量留白。 */
  padding: 8px 2px 4px 8px;
}
</style>
