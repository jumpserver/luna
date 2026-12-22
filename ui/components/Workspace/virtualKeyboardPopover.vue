<script setup lang="ts">
import type { WorkspacePane } from "~/composables/useWorkspaceTabs";
import { useEventListener, useMediaQuery } from "@vueuse/core";
import { sendKokoTerminalData } from "#koko";
import { dispatchKokoBroadcastInput } from "#koko/composables/terminal/useTerminalBroadcast";
import { getKeyboardCharacter, getKeyboardCharacterRows } from "~/lion/utils/keyboard";
import { getLionWorkspaceSession } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";

type Modifier = "ctrl" | "alt" | "shift" | "win" | "caps" | "altgr";

interface VirtualKey {
  label: string;
  value: string;
  width?: number;
  modifier?: Modifier;
  disabled?: boolean;
}

interface ShortcutKey {
  label: string;
  terminalData?: string;
  windowsKeys?: string[];
}

const props = defineProps<{ session?: Pick<WorkspacePane, "id" | "protocol" | "status"> }>();
const { t } = useI18n();
const toast = useToast();
const { activeTab, activePaneId } = useWorkspaceTabs();
const open = ref(false);
const compactLandscape = useMediaQuery("(max-height: 600px) and (orientation: landscape)");
const narrowPortrait = useMediaQuery("(max-width: 639px) and (orientation: portrait)");
const selectedPanel = ref("shortcuts");
const panelItems = computed(() => [
  { label: t("koko.drawer.shortcutKeys"), value: "shortcuts", slot: "shortcuts", icon: "i-lucide-command" },
  { label: t("koko.terminal.keyboard"), value: "keyboard", slot: "keyboard", icon: "i-lucide-keyboard" }
]);
const modifiers = reactive<Record<Modifier, boolean>>({
  ctrl: false,
  alt: false,
  shift: false,
  win: false,
  caps: false,
  altgr: false
});
const modifierReleases = new Map<Modifier, () => void>();
const pressedKeys = reactive(new Map<number, { value: string; release: () => void }>());
const panelOffset = ref({ x: 0, y: 0 });
const panelDrag = shallowRef<{
  pointerId: number;
  handle: HTMLElement;
  startX: number;
  startY: number;
  x: number;
  y: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
} | null>(null);
const popoverContent = computed(() => ({
  align: "end" as const,
  side: "top" as const,
  sideOffset: 8,
  // Translate the content without replacing the popover's anchor positioning.
  style: { translate: `${panelOffset.value.x}px ${panelOffset.value.y}px` }
}));

function panelMovementBounds(handle: HTMLElement) {
  const panel = handle.closest<HTMLElement>(".virtual-keyboard-popover");
  const viewport = panel?.ownerDocument.defaultView;
  if (!panel || !viewport) return;
  const rect = panel.getBoundingClientRect();
  const visible = viewport.visualViewport;
  const minX = (visible?.offsetLeft || 0) + 8 - rect.left + panelOffset.value.x;
  const minY = (visible?.offsetTop || 0) + 8 - rect.top + panelOffset.value.y;
  return {
    minX,
    minY,
    maxX: minX + Math.max(0, (visible?.width ?? viewport.innerWidth) - rect.width - 16),
    maxY: minY + Math.max(0, (visible?.height ?? viewport.innerHeight) - rect.height - 16)
  };
}

function movePanel(x: number, y: number, bounds: NonNullable<ReturnType<typeof panelMovementBounds>>) {
  panelOffset.value = {
    x: Math.max(bounds.minX, Math.min(x, bounds.maxX)),
    y: Math.max(bounds.minY, Math.min(y, bounds.maxY))
  };
}

function stopPanelDrag(event?: PointerEvent) {
  const current = panelDrag.value;
  if (!current || (event && event.pointerId !== current.pointerId)) return;
  panelDrag.value = null;
  if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
}

function resetPanelPosition() {
  stopPanelDrag();
  panelOffset.value = { x: 0, y: 0 };
}

function startPanelDrag(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary || panelDrag.value) return;
  const handle = event.currentTarget as HTMLElement;
  const bounds = panelMovementBounds(handle);
  if (!bounds) return;
  resetKeyboard();
  handle.focus({ preventScroll: true });
  handle.setPointerCapture(event.pointerId);
  panelDrag.value = {
    pointerId: event.pointerId,
    handle,
    startX: event.clientX,
    startY: event.clientY,
    ...panelOffset.value,
    bounds
  };
  event.preventDefault();
}

function dragPanel(event: PointerEvent) {
  const current = panelDrag.value;
  if (!current || event.pointerId !== current.pointerId) return;
  movePanel(current.x + event.clientX - current.startX, current.y + event.clientY - current.startY, current.bounds);
}

function movePanelWithKeyboard(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const step = event.shiftKey ? 32 : 8;
  const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
  const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
  if (event.key === "Home") resetPanelPosition();
  else {
    if (!dx && !dy) return;
    const bounds = panelMovementBounds(event.currentTarget as HTMLElement);
    if (!bounds) return;
    movePanel(panelOffset.value.x + dx, panelOffset.value.y + dy, bounds);
  }
  event.preventDefault();
  event.stopPropagation();
}

const activePane = computed(
  () => props.session ?? activeTab.value?.panes.find((pane) => pane.id === activePaneId.value)
);
const terminalProtocols = new Set(["ssh", "telnet", "kubernetes", "k8s", "local-shell"]);
const windowsProtocols = new Set(["rdp", "vnc", "svnc"]);
const isWindowsSession = computed(() => windowsProtocols.has(activePane.value?.protocol.toLowerCase() || ""));
const keyboardLayout = computed(() =>
  isWindowsSession.value ? getLionWorkspaceSession(activePane.value?.id || "")?.keyboardLayout.value : undefined
);
const characterRows = computed(() => (keyboardLayout.value ? getKeyboardCharacterRows(keyboardLayout.value) : null));
const available = computed(() => {
  const pane = activePane.value;
  if (pane?.status !== "connected") return false;
  if (isWindowsSession.value) return getLionWorkspaceSession(pane.id)?.canSendKeys.value === true;
  return !props.session && terminalProtocols.has(pane.protocol.toLowerCase());
});

const terminalShortcuts: ShortcutKey[] = [
  { label: "Ctrl+C", terminalData: "\x03" },
  { label: "Ctrl+D", terminalData: "\x04" },
  { label: "Ctrl+Z", terminalData: "\x1a" },
  { label: "Ctrl+R", terminalData: "\x12" },
  { label: "Ctrl+L", terminalData: "\x0c" },
  { label: "Home", terminalData: "\x1b[H" },
  { label: "End", terminalData: "\x1b[F" },
  { label: "PgUp", terminalData: "\x1b[5~" },
  { label: "PgDn", terminalData: "\x1b[6~" },
  { label: "Ctrl+V", terminalData: "\x16" },
  { label: "Ctrl+X", terminalData: "\x18" },
  { label: "Ctrl+S", terminalData: "\x13" },
  { label: "Ctrl+W", terminalData: "\x17" },
  { label: "Ctrl+A", terminalData: "\x01" },
  { label: "Ctrl+E", terminalData: "\x05" }
];
const windowsShortcuts: ShortcutKey[] = [
  { label: "Ctrl+Alt+Del", windowsKeys: ["65507", "65513", "65535"] },
  { label: t("koko.terminal.taskManager"), windowsKeys: ["65507", "65505", "65307"] },
  { label: "Alt+Tab", windowsKeys: ["65513", "65289"] },
  { label: "Alt+F4", windowsKeys: ["65513", "65473"] },
  { label: "Win+R", windowsKeys: ["65515", "114"] },
  { label: "Win+E", windowsKeys: ["65515", "101"] },
  { label: "Win+D", windowsKeys: ["65515", "100"] },
  { label: "Win+L", windowsKeys: ["65515", "108"] },
  { label: "Ctrl+Alt+Backspace", windowsKeys: ["65507", "65513", "65288"] },
  { label: "Ctrl+V", windowsKeys: ["65507", "118"] },
  { label: "Ctrl+X", windowsKeys: ["65507", "120"] },
  { label: "Ctrl+S", windowsKeys: ["65507", "115"] },
  { label: "F11", windowsKeys: ["65480"] },
  { label: "Win", windowsKeys: ["65515"] },
  { label: "Win+Tab", windowsKeys: ["65515", "65289"] },
  { label: "Win+X", windowsKeys: ["65515", "120"] }
];
const commonShortcuts = computed(() => {
  if (!isWindowsSession.value) return terminalShortcuts;
  const controller = getLionWorkspaceSession(activePane.value?.id || "");
  return controller?.isRemoteApp.value ? windowsShortcuts.filter((item) => item.label === "Alt+Tab") : windowsShortcuts;
});

function characterKeys(row: string): VirtualKey[] {
  return [...row].map((value) => ({ label: value.toUpperCase(), value }));
}

const keyboardRows = computed<VirtualKey[][]>(() => [
  [
    { label: "Esc", value: "\x1b", width: 6 },
    ...["\x1bOP", "\x1bOQ", "\x1bOR", "\x1bOS", ...[15, 17, 18, 19, 20, 21, 23, 24].map((code) => `\x1b[${code}~`)].map(
      (value, index) => ({ label: `F${index + 1}`, value })
    ),
    { label: "Del", value: "\x1b[3~", width: 10 }
  ],
  [...characterKeys(characterRows.value?.[0] || "`1234567890-="), { label: "⌫", value: "\x7f", width: 12 }],
  [
    { label: "Tab", value: "\t", width: 6 },
    ...(characterRows.value
      ? characterKeys(characterRows.value[1]!)
      : [...characterKeys("qwertyuiop[]"), { label: "\\", value: "\\", width: 10 }])
  ],
  [
    { label: "CapsLock", value: "caps", modifier: "caps", width: 7 },
    ...characterKeys(characterRows.value?.[2] || "asdfghjkl;'"),
    { label: t("koko.terminal.enter"), value: "\r", width: 13 }
  ],
  [
    { label: "Shift", value: "shift", modifier: "shift", width: 9 },
    ...characterKeys(characterRows.value?.[3] || "zxcvbnm,./"),
    { label: "Shift", value: "shift-right", modifier: "shift", width: 7 },
    { label: "↑", value: "\x1b[A" }
  ],
  [
    { label: "Ctrl", value: "ctrl", modifier: "ctrl", width: 6 },
    // Terminal byte streams cannot transmit a standalone system modifier.
    { label: "Win/Cmd", value: "win", modifier: "win", width: 8, disabled: !isWindowsSession.value },
    { label: "Alt", value: "alt", modifier: "alt", width: 6 },
    { label: t("koko.terminal.space"), value: " ", width: 26 },
    keyboardLayout.value && keyboardLayout.value !== "en-us-qwerty"
      ? { label: "AltGr", value: "altgr", modifier: "altgr", width: 6 }
      : { label: "Alt", value: "alt-right", modifier: "alt", width: 6 },
    { label: "←", value: "\x1b[D" },
    { label: "↓", value: "\x1b[B" },
    { label: "→", value: "\x1b[C" }
  ]
]);

const shiftedCharacters: Record<string, string> = {
  "`": "~",
  "1": "!",
  "2": "@",
  "3": "#",
  "4": "$",
  "5": "%",
  "6": "^",
  "7": "&",
  "8": "*",
  "9": "(",
  "0": ")",
  "-": "_",
  "=": "+",
  "[": "{",
  "]": "}",
  "\\": "|",
  ";": ":",
  "'": '"',
  ",": "<",
  ".": ">",
  "/": "?"
};

function graphicalCharacter(value: string) {
  return keyboardLayout.value
    ? getKeyboardCharacter(keyboardLayout.value, value, { ...modifiers, "alt-gr": modifiers.altgr })
    : undefined;
}

function characterValue(value: string) {
  const character = graphicalCharacter(value);
  if (character) return character.title;
  if (/^[a-z]$/i.test(value)) return modifiers.caps !== modifiers.shift ? value.toUpperCase() : value.toLowerCase();
  return modifiers.shift ? shiftedCharacters[value] || value : value;
}

function keyLabel(key: VirtualKey) {
  const character = graphicalCharacter(key.value);
  if (character) return character.title;
  if (/^[a-z]$/i.test(key.value)) return characterValue(key.value);
  return modifiers.shift ? shiftedCharacters[key.value] || key.label : key.label;
}

function resetKeyboard() {
  for (const release of new Set([...pressedKeys.values()].reverse().map((key) => key.release))) release();
  pressedKeys.clear();
  for (const release of [...modifierReleases.values()].reverse()) release();
  modifierReleases.clear();
  for (const modifier of Object.keys(modifiers) as Modifier[]) modifiers[modifier] = false;
}

const modifierKeysyms = { ctrl: 65507, alt: 65513, shift: 65505, win: 65515, altgr: 65027 };

function toggleModifier(modifier: Modifier) {
  if (!available.value || (modifier === "win" && !isWindowsSession.value)) return;
  if (modifiers[modifier]) {
    modifierReleases.get(modifier)?.();
    modifierReleases.delete(modifier);
  } else if (modifier !== "caps" && isWindowsSession.value) {
    const controller = getLionWorkspaceSession(activePane.value?.id || "");
    if (!controller) return;
    const keysym = modifierKeysyms[modifier];
    controller.sendKeyEvent(1, keysym);
    modifierReleases.set(modifier, () => controller.sendKeyEvent(0, keysym));
  }
  modifiers[modifier] = !modifiers[modifier];
}

function encodedKey(value: string) {
  const modifierCode = Number(modifiers.shift) + Number(modifiers.alt) * 2 + Number(modifiers.ctrl) * 4;
  const escapeSequence = value.startsWith("\x1b") ? value.slice(1) : "";
  if (/^(?:\[[A-DFH]|O[P-S])$/.test(escapeSequence) && modifierCode) {
    return `\x1b[1;${modifierCode + 1}${value.at(-1)}`;
  }
  if (/^\[\d+~$/.test(escapeSequence) && modifierCode) {
    return `${value.slice(0, -1)};${modifierCode + 1}~`;
  }
  let data = value;
  if (value === "\t" && modifiers.shift) data = "\x1b[Z";
  else if (value === "\x7f" && modifiers.ctrl) data = "\x08";
  else if (value.length === 1) {
    data = characterValue(value);
    if (modifiers.ctrl) {
      if (data === " " || data === "@") data = "\x00";
      else if (data === "?") data = "\x7f";
      else if (/^[a-z[\]\\^_]$/i.test(data)) data = String.fromCharCode(data.toUpperCase().charCodeAt(0) & 31);
    }
  }
  if (modifiers.alt) data = `\x1b${data}`;
  return data;
}

const windowsSpecialKeys: Record<string, string> = {
  "\x1b": "65307",
  "\t": "65289",
  "\x1b[A": "65362",
  "\x1b[B": "65364",
  "\x1b[D": "65361",
  "\x1b[C": "65363",
  "\x1b[3~": "65535",
  "\x1bOP": "65470",
  "\x1bOQ": "65471",
  "\x1bOR": "65472",
  "\x1bOS": "65473",
  "\x1b[15~": "65474",
  "\x1b[17~": "65475",
  "\x1b[18~": "65476",
  "\x1b[19~": "65477",
  "\x1b[20~": "65478",
  "\x1b[21~": "65479",
  "\x1b[23~": "65480",
  "\x1b[24~": "65481",
  "\x7f": "65288",
  "\r": "65293",
  " ": "32"
};

function sendWindowsKeys(keys: string[]) {
  const paneId = activePane.value?.id || "";
  const controller = getLionWorkspaceSession(paneId);
  if (!controller) return false;
  controller.sendCombinationKeys(keys);
  return true;
}

function sendTerminalKey(paneId: string, data: string) {
  const result = dispatchKokoBroadcastInput(paneId, data);
  return result === "inactive" ? sendKokoTerminalData(paneId, data) : result === "sent";
}

function press(value: string): (() => void) | undefined {
  const paneId = activePane.value?.id;
  if (available.value && paneId) {
    if (isWindowsSession.value) {
      const controller = getLionWorkspaceSession(paneId);
      if (controller) {
        const character = graphicalCharacter(value);
        const keysym = Number(windowsSpecialKeys[value]) || character?.keysym || characterValue(value).charCodeAt(0);
        controller.sendKeyEvent(1, keysym);
        return () => controller.sendKeyEvent(0, keysym);
      }
    } else if (sendTerminalKey(paneId, encodedKey(value))) {
      // Terminal protocols carry keypress bytes, not separate key-down/key-up events.
      return () => {};
    }
  }
  toast.add({ title: t("koko.terminal.noActiveTerminal"), color: "warning" });
}

function send(value: string) {
  press(value)?.();
}

function pressPointer(event: PointerEvent, key: VirtualKey) {
  if (event.button !== 0 || pressedKeys.has(event.pointerId)) return;
  if (key.modifier) {
    toggleModifier(key.modifier);
    return;
  }
  const release = [...pressedKeys.values()].find((pressed) => pressed.value === key.value)?.release || press(key.value);
  if (!release) return;
  pressedKeys.set(event.pointerId, { value: key.value, release });
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function releasePointer(event: PointerEvent) {
  const key = pressedKeys.get(event.pointerId);
  pressedKeys.delete(event.pointerId);
  if (key && ![...pressedKeys.values()].some((pressed) => pressed.release === key.release)) key.release();
}

function activateKey(event: MouseEvent, key: VirtualKey) {
  // Pointer input is handled above; preserve keyboard and assistive-technology activation.
  if (event.detail === 0) key.modifier ? toggleModifier(key.modifier) : send(key.value);
}

function sendShortcut(shortcut: ShortcutKey) {
  resetKeyboard();
  if (!available.value) return;
  const paneId = activePane.value?.id;
  const sent = shortcut.windowsKeys
    ? sendWindowsKeys(shortcut.windowsKeys)
    : Boolean(paneId && shortcut.terminalData && sendTerminalKey(paneId, shortcut.terminalData));
  if (!sent) toast.add({ title: t("koko.terminal.noActiveTerminal"), color: "warning" });
}

watch(
  available,
  (value) => {
    if (!value) {
      resetKeyboard();
      open.value = false;
    }
  },
  { flush: "sync" }
);

watch([open, selectedPanel, activePaneId, keyboardLayout, compactLandscape, narrowPortrait], resetKeyboard, {
  flush: "sync"
});
watch([open, compactLandscape, narrowPortrait], resetPanelPosition, { flush: "sync" });
useEventListener("resize", resetPanelPosition);
useEventListener(() => globalThis.window?.visualViewport, ["resize", "scroll"], resetPanelPosition);
useEventListener("blur", () => {
  resetKeyboard();
  stopPanelDrag();
});
useEventListener(
  () => globalThis.document,
  "visibilitychange",
  () => {
    if (globalThis.document?.hidden) {
      resetKeyboard();
      stopPanelDrag();
    }
  }
);
onScopeDispose(resetKeyboard);
onScopeDispose(stopPanelDrag);
</script>

<template>
  <UPopover
    :open="open"
    :dismissible="false"
    :content="popoverContent"
    :ui="{
      content: [
        'virtual-keyboard-popover',
        compactLandscape ? 'w-[calc(100vw-1rem)] max-w-[60rem] p-2' : 'w-[42rem] max-w-[calc(100vw-1rem)] p-2'
      ]
    }"
  >
    <UTooltip :text="t('koko.terminal.virtualKeyboard')">
      <button
        type="button"
        class="virtual-keyboard-trigger grid size-5 place-items-center rounded text-[var(--app-muted)] transition-colors hover:bg-[var(--app-hover-soft)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-35"
        :disabled="!available"
        :aria-label="t('koko.terminal.virtualKeyboard')"
        :aria-expanded="open"
        @click.stop="open = !open"
      >
        <UIcon name="i-lucide-keyboard" class="size-3.5" />
      </button>
    </UTooltip>

    <template v-if="compactLandscape" #anchor>
      <span class="fixed right-[max(0.5rem,env(safe-area-inset-right))] bottom-[env(safe-area-inset-bottom)]" />
    </template>

    <template #content>
      <UTabs
        v-model="selectedPanel"
        :items="panelItems"
        color="neutral"
        variant="pill"
        size="sm"
        class="virtual-keyboard-panel gap-2 select-none"
        :ui="{
          list: 'p-0.5 bg-[var(--app-surface-canvas)]',
          indicator: 'inset-y-0.5 bg-[var(--app-surface-panel)] shadow-none',
          trigger: 'flex-1 py-0 text-[var(--app-muted)] data-[state=active]:text-[var(--app-fg)]'
        }"
      >
        <template #list-leading>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-grip-vertical"
            class="virtual-keyboard-drag shrink-0 touch-none justify-center"
            :class="panelDrag ? 'cursor-grabbing' : 'cursor-grab'"
            :aria-label="t('RightPanel.MoveVirtualKeyboard')"
            :title="t('RightPanel.MoveVirtualKeyboard')"
            @pointerdown.stop="startPanelDrag"
            @pointermove="dragPanel"
            @pointerup="stopPanelDrag"
            @pointercancel="stopPanelDrag"
            @lostpointercapture="stopPanelDrag"
            @keydown="movePanelWithKeyboard"
            @dblclick="resetPanelPosition"
          />
        </template>
        <template #list-trailing>
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            class="virtual-keyboard-close shrink-0 justify-center"
            :aria-label="t('Common.Close')"
            @click="open = false"
          />
        </template>

        <template #shortcuts>
          <div class="virtual-shortcuts">
            <UButton
              v-for="shortcut in commonShortcuts"
              :key="shortcut.label"
              color="neutral"
              variant="outline"
              size="xs"
              class="virtual-key justify-center font-ui-mono"
              @pointerdown.prevent
              @click="sendShortcut(shortcut)"
            >
              {{ shortcut.label }}
            </UButton>
          </div>
        </template>

        <template #keyboard>
          <div v-if="narrowPortrait" class="virtual-keyboard-rotate">
            <UIcon name="i-lucide-rotate-cw" class="size-7" />
            <p>{{ t("koko.terminal.keyboardLandscapeHint") }}</p>
          </div>
          <div v-else class="virtual-keyboard-layout">
            <p class="virtual-keyboard-hint text-2xs text-[var(--app-muted)]">
              {{ t("koko.terminal.keyboardModifiersHint") }}
            </p>
            <div class="virtual-keyboard-rows">
              <div
                v-for="(row, index) in keyboardRows"
                :key="index"
                class="virtual-keyboard-row"
                :style="{
                  gridTemplateColumns: characterRows
                    ? `repeat(${row.reduce((width, key) => width + (key.width || 4), 0)}, minmax(0, 1fr))`
                    : undefined
                }"
              >
                <UButton
                  v-for="key in row"
                  :key="key.value"
                  color="neutral"
                  variant="outline"
                  size="xs"
                  class="virtual-key min-w-0 justify-center px-0 text-2xs"
                  :class="{ 'is-pressed': [...pressedKeys.values()].some((pressed) => pressed.value === key.value) }"
                  :style="{ gridColumn: `span ${key.width || 4}` }"
                  :disabled="key.disabled"
                  :aria-label="key.value === '\x7f' ? 'Backspace' : keyLabel(key)"
                  :aria-pressed="key.modifier ? modifiers[key.modifier] : undefined"
                  @pointerdown.prevent="pressPointer($event, key)"
                  @pointerup="releasePointer"
                  @pointercancel="releasePointer"
                  @lostpointercapture="releasePointer"
                  @click="activateKey($event, key)"
                >
                  <UIcon
                    v-if="key.modifier === 'win'"
                    name="i-tabler-brand-windows"
                    class="size-3.5"
                    aria-hidden="true"
                  />
                  <span v-else>{{ keyLabel(key) }}</span>
                </UButton>
              </div>
            </div>
          </div>
        </template>
      </UTabs>
    </template>
  </UPopover>
</template>

<style scoped>
.virtual-keyboard-panel {
  --keyboard-key-height: 36px;
  --keyboard-control-height: 32px;
  --keyboard-hint-height: 20px;
  --keyboard-content-height: min(
    calc(6 * var(--keyboard-key-height) + 20px + var(--keyboard-hint-height)),
    max(0px, calc(var(--reka-popover-content-available-height, 100dvh) - var(--keyboard-control-height) - 32px))
  );
}

.virtual-keyboard-panel :deep([data-slot="trigger"]),
.virtual-keyboard-drag,
.virtual-keyboard-close {
  height: var(--keyboard-control-height);
}

.virtual-keyboard-close,
.virtual-keyboard-drag {
  width: var(--keyboard-control-height);
}

.virtual-keyboard-panel :deep([role="tabpanel"]) {
  height: var(--keyboard-content-height);
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.virtual-shortcuts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.virtual-shortcuts .virtual-key {
  min-height: var(--keyboard-key-height);
  white-space: normal;
  touch-action: manipulation;
}

.virtual-keyboard-layout {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.virtual-keyboard-hint {
  height: var(--keyboard-hint-height);
  flex-shrink: 0;
  overflow: hidden;
}

.virtual-keyboard-rows {
  display: grid;
  grid-template-rows: repeat(6, minmax(0, 1fr));
  gap: 4px;
  flex: 1;
  min-height: 0;
}

.virtual-keyboard-rotate {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  padding: 16px;
  color: var(--app-muted);
  text-align: center;
  font-size: 13px;
}

body.mobile .virtual-keyboard-trigger {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  touch-action: manipulation;
}

@media (pointer: coarse), (max-width: 767px) {
  .virtual-keyboard-panel {
    --keyboard-key-height: 44px;
    --keyboard-control-height: 28px;
  }
}

@media (max-width: 639px) and (orientation: portrait) {
  .virtual-shortcuts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-height: 600px) and (orientation: landscape) {
  .virtual-keyboard-panel {
    --keyboard-key-height: clamp(28px, 8dvh, 40px);
    --keyboard-control-height: 28px;
    --keyboard-hint-height: 0px;
  }

  .virtual-shortcuts {
    gap: 4px;
  }
}

.virtual-keyboard-row {
  display: grid;
  grid-template-columns: repeat(64, minmax(0, 1fr));
  column-gap: 1px;
  touch-action: none;
}

.virtual-key {
  margin-inline: 1px;
  background: var(--app-surface-card);
  color: var(--app-fg);
}

.virtual-key:hover {
  background: var(--app-hover-soft);
}

.virtual-key[aria-pressed="true"],
.virtual-key.is-pressed {
  background: var(--app-state-selected);
  box-shadow: inset 0 0 0 1px var(--app-focus-ring);
}
</style>
