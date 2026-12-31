import { HOST_MESSAGE_TYPE, MESSAGE_TYPE } from "@jumpserver/connectors-core";
import { readText, writeText } from "clipboard-polyfill";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { computed, ref, shallowRef } from "vue";

import {
  buildJSONEnvelope,
  buildTerminalInput,
  ENVELOPE_TERMINAL_COMMAND,
  ENVELOPE_TERMINAL_X11,
  ENVELOPE_TERMINAL_X11_WATCH,
  parseEnvelope,
  parseJSONPayload,
  parseTerminalPayload
} from "#koko/composables/terminal/envelope";
import { parseTerminalIncomingMessage } from "#koko/composables/terminal/protocol";
import {
  getKokoLinuxMetrics,
  handleKokoLatencyPong,
  handleKokoLinuxMetricsUpdate,
  registerKokoLinuxMetricsSession,
  subscribeKokoLinuxMetrics,
  unregisterKokoLinuxMetricsSession,
  unsubscribeKokoLinuxMetrics
} from "#koko/composables/terminal/useLinuxMetrics";
import {
  getKokoTerminalAiSession,
  handleKokoTerminalAiWireMessage,
  isKokoTerminalAiInputLocked,
  registerKokoTerminalAiSession,
  unregisterKokoTerminalAiSession
} from "#koko/composables/terminal/useTerminalAiSessions";
import { useKokoTerminalInput } from "#koko/composables/terminal/useTerminalInput";
import { useKokoTerminalMessageHandler } from "#koko/composables/terminal/useTerminalMessageHandler";
import { createX11Channel, createX11Watch } from "#koko/composables/terminal/x11Channel";
import { useKokoZmodemTransfer } from "#koko/composables/terminal/useZmodemTransfer";
import { saveZmodemPacketsToDisk, sendZmodemFiles } from "#koko/composables/terminal/zmodemBrowser";
import { installAgentSessionHarness } from "#koko/tests/agent/sessionHarness";
import { resolveClipboardAccess, validateClipboardText } from "#koko/utils/clipboardAcl";
import { MAX_TRANSFER_SIZE } from "#koko/utils/config";
import { registerWorkspaceClipboardSurface } from "~/composables/useWorkspaceClipboardPaste";

vi.mock("clipboard-polyfill", () => ({
  readText: vi.fn(async () => "clipped"),
  writeText: vi.fn(async () => undefined)
}));

vi.mock("~/composables/useWorkspaceClipboardPaste", () => ({
  registerWorkspaceClipboardSurface: vi.fn(() => vi.fn())
}));

it("combines token actions with clipboard policy and text limits", () => {
  const access = resolveClipboardAccess(
    { actions: ["copy"] },
    {
      copy: { enabled: true, acl_action: "allow", text_limit: 2 },
      paste: { enabled: true, acl_action: "allow" }
    }
  );

  expect(validateClipboardText(access, "copy", "中🙂")).toEqual({ allowed: true });
  expect(validateClipboardText(access, "copy", "中🙂A")).toEqual({
    allowed: false,
    reason: "text_limit",
    limit: 2
  });
  expect(validateClipboardText(access, "paste", "x")).toEqual({ allowed: false, reason: "permission" });

  const policyDenied = resolveClipboardAccess({ actions: ["all"] }, { copy: { enabled: false } });
  expect(validateClipboardText(policyDenied, "copy", "x")).toEqual({ allowed: false, reason: "permission" });
});

it("accepts action objects returned by connection token details", () => {
  const access = resolveClipboardAccess({
    actions: [{ value: "connect" }, { value: "copy" }]
  });

  expect(validateClipboardText(access, "copy", "allowed")).toEqual({ allowed: true });
  expect(validateClipboardText(access, "paste", "denied")).toEqual({ allowed: false, reason: "permission" });
});

it("ignores stale limits when no clipboard ACL selected the operation", () => {
  const access = resolveClipboardAccess(
    { actions: ["all"] },
    { copy: { enabled: true, acl_action: null, text_limit: 1 } }
  );

  expect(validateClipboardText(access, "copy", "long text")).toEqual({ allowed: true });
});

it("allows clipboard use for shared sessions without token permissions", () => {
  const access = resolveClipboardAccess(undefined, undefined);

  expect(validateClipboardText(access, "copy", "copy")).toEqual({ allowed: true });
  expect(validateClipboardText(access, "paste", "paste")).toEqual({ allowed: true });
});

it("blocks denied copy and paste events before xterm handles them", () => {
  const container = new EventTarget();
  let keyHandler: ((event: KeyboardEvent) => boolean) | undefined;
  const terminal = {
    attachCustomKeyEventHandler: vi.fn((handler: (event: KeyboardEvent) => boolean) => {
      keyHandler = handler;
    }),
    blur: vi.fn(),
    focus: vi.fn(),
    getSelection: vi.fn(() => "selected text"),
    hasSelection: vi.fn(() => true),
    onData: vi.fn(),
    onResize: vi.fn(),
    onSelectionChange: vi.fn()
  };
  const validate = vi.fn(() => false);
  const onContextMenu = vi.fn();
  const input = useKokoTerminalInput({
    container: shallowRef(container as HTMLElement),
    terminal: ref(terminal as never),
    socket: ref(null),
    terminalId: ref("terminal-1"),
    sessionId: ref("session-1"),
    selectionText: ref(""),
    lastSendTime: ref(new Date()),
    fit: vi.fn(),
    isSocketOpen: vi.fn(() => true),
    isZmodemActive: vi.fn(() => false),
    abortZmodem: vi.fn(),
    onContextMenu,
    getTerminalConfig: vi.fn(() => ({ fontFamily: "monospace" })),
    onResize: vi.fn(),
    inputLocked: vi.fn(() => false),
    sendHostEvent: vi.fn(),
    sendToHost: vi.fn(),
    sendMittEvent: vi.fn(),
    validateClipboardText: validate
  });
  input.start();

  const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(pasteEvent, "clipboardData", { value: { getData: () => "pasted text" } });
  const copyEvent = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
  const contextMenuEvent = new Event("contextmenu", { cancelable: true }) as MouseEvent;
  container.dispatchEvent(pasteEvent);
  container.dispatchEvent(copyEvent);
  container.dispatchEvent(contextMenuEvent);

  expect(pasteEvent.defaultPrevented).toBe(true);
  expect(copyEvent.defaultPrevented).toBe(true);
  expect(contextMenuEvent.defaultPrevented).toBe(true);
  expect(onContextMenu).toHaveBeenCalledWith(contextMenuEvent);
  expect(validate.mock.calls).toEqual([
    ["paste", "pasted text"],
    ["copy", "selected text"]
  ]);
  expect(keyHandler?.({ key: "Enter", isComposing: true } as KeyboardEvent)).toBe(false);

  input.stop();
});

it("keeps xterm focused while reporting content after mouse leave", () => {
  const container = new EventTarget();
  const sendHostEvent = vi.fn();
  const terminal = {
    attachCustomKeyEventHandler: vi.fn(),
    blur: vi.fn(),
    focus: vi.fn(),
    getSelection: vi.fn(() => ""),
    hasSelection: vi.fn(() => false),
    onData: vi.fn(),
    onResize: vi.fn(),
    onSelectionChange: vi.fn(),
    buffer: { active: { length: 0, getLine: vi.fn() } }
  };
  const input = useKokoTerminalInput({
    container: shallowRef(container as HTMLElement),
    terminal: ref(terminal as never),
    socket: ref(null),
    terminalId: ref("terminal-1"),
    sessionId: ref("session-1"),
    selectionText: ref(""),
    lastSendTime: ref(new Date()),
    fit: vi.fn(),
    isSocketOpen: vi.fn(() => true),
    isZmodemActive: vi.fn(() => false),
    abortZmodem: vi.fn(),
    onContextMenu: vi.fn(),
    getTerminalConfig: vi.fn(() => ({})),
    onResize: vi.fn(),
    inputLocked: vi.fn(() => false),
    sendHostEvent,
    sendToHost: vi.fn(),
    sendMittEvent: vi.fn(),
    validateClipboardText: vi.fn(() => true)
  });
  input.start();
  container.dispatchEvent(new Event("mouseleave"));

  expect(terminal.blur).not.toHaveBeenCalled();
  expect(sendHostEvent).toHaveBeenCalledWith(HOST_MESSAGE_TYPE.TERMINAL_CONTENT_RESPONSE, {
    content: "",
    sessionId: "session-1",
    terminalId: "terminal-1"
  });

  input.stop();
});

function keyEvent(partial: Partial<KeyboardEvent> = {}) {
  return {
    type: "keydown",
    key: "c",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault: vi.fn(),
    ...partial
  } as KeyboardEvent;
}

function startContextMenuInput(overrides: {
  getTerminalConfig: () => { quickPaste?: string; ctrlCAsCtrlZ?: string; inputCompatibility?: string };
  socket?: { send: ReturnType<typeof vi.fn> } | null;
  isSocketOpen?: () => boolean;
  inputLocked?: (data?: string) => boolean;
  getSelection?: () => string;
  validateClipboardText?: () => boolean;
  isZmodemActive?: () => boolean;
  routeUserInput?: (data: string, paste: boolean) => boolean;
  isMacOS?: () => boolean;
}) {
  const container = new EventTarget();
  const onContextMenu = vi.fn();
  const send = overrides.socket?.send ?? vi.fn();
  let selectionCleared = false;
  const getSelection = () => (selectionCleared ? "" : (overrides.getSelection?.() ?? ""));
  const clearSelection = vi.fn(() => {
    selectionCleared = true;
  });
  const abortZmodem = vi.fn();
  let onData!: (data: string) => void;
  let onSelectionChange!: () => void;
  let onKey: (event: { key: string }) => void = () => {};
  let keyHandler: (event: KeyboardEvent) => boolean = () => true;
  const paste = vi.fn((text: string) => onData(text));
  const input = useKokoTerminalInput({
    container: shallowRef(container as HTMLElement),
    terminal: ref({
      attachCustomKeyEventHandler: vi.fn((handler: (event: KeyboardEvent) => boolean) => {
        keyHandler = handler;
      }),
      blur: vi.fn(),
      clearSelection,
      focus: vi.fn(),
      getSelection: vi.fn(getSelection),
      hasSelection: vi.fn(() => Boolean(getSelection())),
      onData: (handler: (data: string) => void) => {
        onData = handler;
      },
      onKey: (handler: typeof onKey) => {
        onKey = handler;
        return { dispose: vi.fn() };
      },
      paste,
      onResize: vi.fn(),
      onSelectionChange: (handler: () => void) => {
        onSelectionChange = handler;
      }
    } as never),
    socket: ref(overrides.socket === null ? null : ({ send } as never)),
    terminalId: ref("1"),
    sessionId: ref("session-1"),
    selectionText: ref(""),
    lastSendTime: ref(new Date()),
    fit: vi.fn(),
    isSocketOpen: overrides.isSocketOpen ?? (() => true),
    isZmodemActive: overrides.isZmodemActive ?? (() => false),
    abortZmodem,
    onContextMenu,
    getTerminalConfig: vi.fn(overrides.getTerminalConfig),
    onResize: vi.fn(),
    inputLocked: overrides.inputLocked ?? (() => false),
    sendHostEvent: vi.fn(),
    sendToHost: vi.fn(),
    sendMittEvent: vi.fn(),
    validateClipboardText: vi.fn(overrides.validateClipboardText ?? (() => true)),
    routeUserInput: overrides.routeUserInput,
    isMacOS: overrides.isMacOS
  });
  input.start();
  return {
    container,
    input,
    onContextMenu,
    send,
    paste,
    onData,
    onSelectionChange,
    onKey: (key: string) => onKey({ key }),
    keyHandler: (event: KeyboardEvent) => keyHandler(event),
    abortZmodem,
    clearSelection
  };
}

it("routes only keyboard and committed text for broadcast while keeping terminal replies local", () => {
  const routeUserInput = vi.fn(() => true);
  const { input, send, onData, onKey, container, keyHandler } = startContextMenuInput({
    getTerminalConfig: () => ({}),
    routeUserInput
  });
  onData("\x1B[?1;2c");
  onData("\x1B[I");
  onData("\x1B[<0;12;5M");
  expect(routeUserInput).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(3);
  for (const key of ["a", "\r", "\x04", "\x1A", "\x1B[A"]) {
    onKey(key);
    onData(key);
    expect(routeUserInput).toHaveBeenLastCalledWith(key, false);
  }
  container.dispatchEvent(new Event("compositionend"));
  onData("\x1B[0n");
  onData("中文");
  expect(routeUserInput).toHaveBeenLastCalledWith("中文", false);
  container.dispatchEvent(new Event("input"));
  onData("\x7F");
  expect(routeUserInput).toHaveBeenLastCalledWith("\x7F", false);
  keyHandler(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, cancelable: true }));
  expect(routeUserInput).toHaveBeenLastCalledWith("\x03", false);
  expect(send).toHaveBeenCalledTimes(4);
  input.stop();
});

it("routes raw native and quick paste once so each recipient can apply its own paste mode", async () => {
  const routeUserInput = vi.fn(() => true);
  const { input, send, container } = startContextMenuInput({
    getTerminalConfig: () => ({}),
    routeUserInput
  });
  const data = new DataTransfer();
  data.setData("text/plain", "line1\nline2");
  const event = new ClipboardEvent("paste", { clipboardData: data, cancelable: true });
  container.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(routeUserInput).toHaveBeenCalledExactlyOnceWith("line1\nline2", true);
  await input.pasteClipboard();
  expect(routeUserInput).toHaveBeenLastCalledWith("clipped", true);
  expect(send).not.toHaveBeenCalled();
  input.stop();
});

it.each([false, true])("preserves the terminal interrupt policy while locked (readOnly=%s)", (readOnly) => {
  const { input, send, onData } = startContextMenuInput({
    getTerminalConfig: () => ({ ctrlCAsCtrlZ: "1" }),
    inputLocked: (data) => readOnly || data !== "\x03"
  });
  onData("command\r");
  expect(send).not.toHaveBeenCalled();
  onData("\x03");
  if (readOnly) expect(send).not.toHaveBeenCalled();
  else expect(send).toHaveBeenCalledWith(buildTerminalInput(1, "\x03"));
  input.stop();
});

it("pastes on right-click when quickPaste is enabled", async () => {
  vi.mocked(readText).mockResolvedValue("clipped");
  const { container, input, onContextMenu, send, paste } = startContextMenuInput({
    getTerminalConfig: () => ({ quickPaste: "1" }),
    socket: { send: vi.fn() }
  });
  const event = new Event("contextmenu", { cancelable: true }) as MouseEvent;
  container.dispatchEvent(event);
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  expect(onContextMenu).not.toHaveBeenCalled();
  expect(paste).toHaveBeenCalledWith("clipped");
  input.stop();
});

it("history paste rechecks clipboard permission and input locks without appending Enter", () => {
  let allowed = false;
  let locked = false;
  const { input, send } = startContextMenuInput({
    getTerminalConfig: () => ({}),
    validateClipboardText: () => allowed,
    inputLocked: () => locked
  });
  const target = vi.mocked(registerWorkspaceClipboardSurface).mock.calls.at(-1)![1]()!;
  expect(target.paste("command")).toBe("denied");
  expect(send).not.toHaveBeenCalled();
  allowed = true;
  expect(target.paste("command")).toBe("pasted");
  expect(send).toHaveBeenCalledExactlyOnceWith(buildTerminalInput(1, "command"));
  locked = true;
  expect(target.paste("other command")).toBe("unavailable");
  expect(send).toHaveBeenCalledTimes(1);
  input.stop();
});

it.each([WebSocket.CONNECTING, WebSocket.CLOSING, WebSocket.CLOSED])(
  "ignores repeated right-click paste when the socket is not open (state %s)",
  async (readyState: number) => {
    vi.mocked(readText).mockClear();
    const { container, input, send } = startContextMenuInput({
      getTerminalConfig: () => ({ quickPaste: "1" }),
      isSocketOpen: () => readyState === WebSocket.OPEN
    });
    for (let i = 0; i < 3; i++) {
      container.dispatchEvent(new Event("contextmenu", { cancelable: true }));
    }
    expect(await input.pasteClipboard()).toBe(false);
    expect(readText).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    input.stop();
  }
);

it("drops a pending paste if the socket closes while reading the clipboard", async () => {
  let socketOpen = true;
  let resolveClipboard!: (text: string) => void;
  vi.mocked(readText).mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        resolveClipboard = resolve;
      })
  );
  const { input, send } = startContextMenuInput({
    getTerminalConfig: () => ({ quickPaste: "1" }),
    isSocketOpen: () => socketOpen
  });
  const paste = input.pasteClipboard();
  socketOpen = false;
  resolveClipboard("clipped");
  expect(await paste).toBe(false);
  expect(send).not.toHaveBeenCalled();
  input.stop();
});

it("opens the menu on ctrl+right-click even when quickPaste is enabled", () => {
  const { container, input, onContextMenu, send } = startContextMenuInput({
    getTerminalConfig: () => ({ quickPaste: "1" }),
    socket: { send: vi.fn() }
  });
  const event = new Event("contextmenu", { cancelable: true }) as MouseEvent;
  Object.defineProperty(event, "ctrlKey", { value: true });
  container.dispatchEvent(event);
  expect(onContextMenu).toHaveBeenCalledWith(event);
  expect(send).not.toHaveBeenCalled();
  input.stop();
});

it("opens the menu on right-click when quickPaste is disabled", () => {
  const { container, input, onContextMenu, send } = startContextMenuInput({
    getTerminalConfig: () => ({ quickPaste: "0" }),
    socket: { send: vi.fn() }
  });
  const event = new Event("contextmenu", { cancelable: true }) as MouseEvent;
  container.dispatchEvent(event);
  expect(onContextMenu).toHaveBeenCalledWith(event);
  expect(send).not.toHaveBeenCalled();
  input.stop();
});

it("copies the selection when xterm selection changes", async () => {
  vi.mocked(writeText).mockClear();
  const { input, onSelectionChange } = startContextMenuInput({
    getTerminalConfig: () => ({}),
    getSelection: () => "selected text"
  });
  onSelectionChange();
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("selected text"));
  input.stop();
});

it("does not copy when xterm selection is empty", async () => {
  vi.mocked(writeText).mockClear();
  const { input, onSelectionChange } = startContextMenuInput({
    getTerminalConfig: () => ({})
  });
  onSelectionChange();
  expect(writeText).not.toHaveBeenCalled();
  input.stop();
});

it("does not copy when clipboard ACL denies copy", async () => {
  vi.mocked(writeText).mockClear();
  const validateClipboardText = vi.fn(() => false);
  const { input, onSelectionChange } = startContextMenuInput({
    getTerminalConfig: () => ({}),
    getSelection: () => "selected text",
    validateClipboardText
  });
  onSelectionChange();
  onSelectionChange();
  expect(writeText).not.toHaveBeenCalled();
  expect(validateClipboardText).toHaveBeenCalledOnce();
  input.stop();
});

it("copies and clears selection on Ctrl+C on non-macOS, then interrupts when no selection remains", async () => {
  vi.mocked(writeText).mockClear();
  const remapped = startContextMenuInput({
    getTerminalConfig: () => ({ ctrlCAsCtrlZ: "1" }),
    getSelection: () => "selected text",
    socket: { send: vi.fn() },
    isMacOS: () => false
  });
  const copyEvent = keyEvent({ ctrlKey: true });
  expect(remapped.keyHandler(copyEvent)).toBe(false);
  expect(copyEvent.preventDefault).toHaveBeenCalled();
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("selected text"));
  expect(remapped.clearSelection).toHaveBeenCalledOnce();
  expect(remapped.send).not.toHaveBeenCalled();

  // Holding Ctrl+C after copying must not immediately trigger an interrupt.
  expect(remapped.keyHandler(keyEvent({ ctrlKey: true, repeat: true }))).toBe(false);
  expect(remapped.send).not.toHaveBeenCalled();
  expect(remapped.keyHandler(keyEvent({ type: "keyup", ctrlKey: true }))).toBe(false);

  // Next Ctrl+C with no selection sends the interrupt (respecting ctrlCAsCtrlZ).
  const interruptEvent = keyEvent({ ctrlKey: true });
  expect(remapped.keyHandler(interruptEvent)).toBe(false);
  expect(interruptEvent.preventDefault).toHaveBeenCalled();
  expect(remapped.send).toHaveBeenCalledExactlyOnceWith(buildTerminalInput(1, "\x1A"));
  expect(remapped.keyHandler(keyEvent({ ctrlKey: true, altKey: true }))).toBe(true);
  remapped.input.stop();

  // Denied copy ACL still prevents accidental interrupt and clears selection for a follow-up interrupt.
  vi.mocked(writeText).mockClear();
  const denied = startContextMenuInput({
    getTerminalConfig: () => ({}),
    getSelection: () => "secret",
    socket: { send: vi.fn() },
    validateClipboardText: () => false,
    isMacOS: () => false
  });
  expect(denied.keyHandler(keyEvent({ ctrlKey: true }))).toBe(false);
  expect(writeText).not.toHaveBeenCalled();
  expect(denied.clearSelection).toHaveBeenCalledOnce();
  expect(denied.send).not.toHaveBeenCalled();
  expect(denied.keyHandler(keyEvent({ ctrlKey: true }))).toBe(false);
  expect(denied.send).toHaveBeenCalledExactlyOnceWith(buildTerminalInput(1, "\x03"));
  denied.input.stop();

  const zmodem = startContextMenuInput({
    getTerminalConfig: () => ({}),
    socket: { send: vi.fn() },
    isZmodemActive: () => true,
    isMacOS: () => false
  });
  const zmodemEvent = keyEvent({ ctrlKey: true });
  expect(zmodem.keyHandler(zmodemEvent)).toBe(false);
  expect(zmodemEvent.preventDefault).toHaveBeenCalled();
  expect(zmodem.send).toHaveBeenCalledExactlyOnceWith(buildTerminalInput(1, "\x03"));
  expect(zmodem.abortZmodem).toHaveBeenCalledOnce();
  zmodem.input.stop();
});

it("keeps Ctrl+C as an interrupt on macOS even when text is selected", () => {
  vi.mocked(writeText).mockClear();
  const remapped = startContextMenuInput({
    getTerminalConfig: () => ({ ctrlCAsCtrlZ: "1" }),
    getSelection: () => "selected text",
    socket: { send: vi.fn() },
    isMacOS: () => true
  });
  const event = keyEvent({ ctrlKey: true });
  expect(remapped.keyHandler(event)).toBe(false);
  expect(event.preventDefault).toHaveBeenCalled();
  expect(remapped.keyHandler(keyEvent({ type: "keyup", ctrlKey: true }))).toBe(false);
  expect(remapped.send).toHaveBeenCalledExactlyOnceWith(buildTerminalInput(1, "\x1A"));
  expect(remapped.clearSelection).not.toHaveBeenCalled();
  expect(writeText).not.toHaveBeenCalled();
  remapped.input.stop();
});

it("copies with Cmd+C and Ctrl+Shift+C without sending the chord", async () => {
  vi.mocked(writeText).mockClear();
  const { input, keyHandler, send } = startContextMenuInput({
    getTerminalConfig: () => ({}),
    getSelection: () => "selected text",
    socket: { send: vi.fn() }
  });
  const command = keyEvent({ metaKey: true });
  const shifted = keyEvent({ ctrlKey: true, shiftKey: true, key: "C" });
  expect(keyHandler(command)).toBe(false);
  expect(keyHandler(shifted)).toBe(false);
  expect(keyHandler(keyEvent({ ctrlKey: true, shiftKey: true }))).toBe(false);
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("selected text"));
  expect(command.preventDefault).toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  input.stop();
});

it("does not copy or interrupt on a copy chord without a selection", () => {
  vi.mocked(writeText).mockClear();
  const { input, keyHandler } = startContextMenuInput({
    getTerminalConfig: () => ({})
  });
  expect(keyHandler(keyEvent({ metaKey: true }))).toBe(false);
  expect(keyHandler(keyEvent({ ctrlKey: true, shiftKey: true }))).toBe(false);
  expect(writeText).not.toHaveBeenCalled();
  input.stop();
});

it("copies a drag selection once, after the pointer is released", async () => {
  vi.mocked(writeText).mockClear();
  const { container, input, onSelectionChange } = startContextMenuInput({
    getTerminalConfig: () => ({}),
    getSelection: () => "selected text"
  });
  container.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
  onSelectionChange();
  expect(writeText).not.toHaveBeenCalled();
  window.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
  onSelectionChange();
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith("selected text"));
  input.stop();
});

it("parses terminal wire messages only when they match the protocol", () => {
  expect(parseTerminalIncomingMessage({ id: "terminal-1", type: MESSAGE_TYPE.CONNECT, data: "{}" })).toMatchObject({
    id: "terminal-1",
    type: MESSAGE_TYPE.CONNECT,
    data: "{}"
  });
  expect(parseTerminalIncomingMessage({ id: "terminal-1", type: "created", terminalId: 7 })).toMatchObject({
    type: "created",
    terminalId: 7
  });
  expect(parseTerminalIncomingMessage({ type: "" })).toBeNull();
  expect(parseTerminalIncomingMessage({})).toBeNull();
});

it("dispatches parsed terminal messages and ignores malformed payloads", () => {
  const received: string[] = [];
  const handler = useKokoTerminalMessageHandler({
    [MESSAGE_TYPE.CONNECT]: (message) => received.push(message.id)
  });

  handler.handleRawMessage(JSON.stringify({ id: "terminal-1", type: MESSAGE_TYPE.CONNECT }));
  handler.handleRawMessage("not-json");

  expect(received).toEqual(["terminal-1"]);
});

it("encodes and decodes terminal envelopes", () => {
  const command = buildJSONEnvelope(ENVELOPE_TERMINAL_COMMAND, {
    terminalId: 7,
    command: MESSAGE_TYPE.PING
  });
  const commandEnvelope = parseEnvelope(command);

  expect(commandEnvelope.type).toBe(ENVELOPE_TERMINAL_COMMAND);
  expect(parseJSONPayload(commandEnvelope.payload)).toEqual({
    terminalId: 7,
    command: MESSAGE_TYPE.PING
  });

  const inputEnvelope = parseEnvelope(buildTerminalInput(7, "whoami"));
  expect(parseTerminalPayload(inputEnvelope.payload)).toMatchObject({ terminalId: 7 });
  expect(new TextDecoder().decode(parseTerminalPayload(inputEnvelope.payload).data)).toBe("whoami");
});

it("routes the X11 handshake to its terminal without writing binary data to xterm", async () => {
  const send = vi.fn();
  const closed = vi.fn();
  const channel = createX11Channel({ readyState: WebSocket.OPEN, send } as unknown as WebSocket, 7, closed);
  const onTerminalOutput = vi.fn();
  const handler = useKokoTerminalMessageHandler(
    {},
    {
      onTerminalOutput,
      onX11: (id, data) => {
        expect(id).toBe(7);
        channel.receive(data);
      }
    }
  );
  const greeting = buildTerminalInput(7, "RFB 003.008\n", ENVELOPE_TERMINAL_X11);
  handler.handleEnvelopeMessage(greeting);
  const target = document.body.appendChild(document.createElement("div"));
  const otherPane = document.body.appendChild(document.createElement("input"));
  try {
    otherPane.focus();
    await channel.attach(target);
    expect(document.activeElement).toBe(otherPane);
    expect(onTerminalOutput).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledExactlyOnceWith(greeting);
    channel.focus();
    expect(document.activeElement).toBe(target.querySelector("canvas"));
    channel.receive(new Uint8Array([1, 127])); // Unsupported RFB security type.
    expect(closed).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith(buildTerminalInput(7, "", ENVELOPE_TERMINAL_X11));
  } finally {
    channel.close();
    target.remove();
    otherPane.remove();
  }
});

it("renders only the newest pending X11 watch frame and clears it on close", async () => {
  const target = document.createElement("div");
  const display = createX11Watch();
  const onTerminalOutput = vi.fn();
  const handler = useKokoTerminalMessageHandler(
    {},
    {
      onTerminalOutput,
      onX11(id, data, watch) {
        expect([id, watch]).toEqual([7, true]);
        if (data.length) display.receive(data);
        else display.close();
      }
    }
  );
  const frames = await Promise.all(
    [1, 2, 3].map(async (width) => {
      const source = document.createElement("canvas");
      source.width = width;
      source.height = 1;
      const jpeg = await new Promise<Blob>((resolve) => source.toBlob((blob) => resolve(blob!), "image/jpeg"));
      return buildTerminalInput(7, new Uint8Array(await jpeg.arrayBuffer()), ENVELOPE_TERMINAL_X11_WATCH);
    })
  );
  const decode = vi.spyOn(window, "createImageBitmap");
  frames.forEach(handler.handleEnvelopeMessage);
  display.attach(target);
  await vi.waitFor(() => expect(target.querySelector("canvas")?.width).toBe(3));
  expect(decode).toHaveBeenCalledTimes(2);
  expect(onTerminalOutput).not.toHaveBeenCalled();
  handler.handleEnvelopeMessage(buildTerminalInput(7, "", ENVELOPE_TERMINAL_X11_WATCH));
  expect(target.childElementCount).toBe(0);
});

async function openX11Clipboard() {
  const sent: Uint8Array[] = [];
  const send = (data: Uint8Array) => sent.push(parseTerminalPayload(parseEnvelope(data).payload).data);
  const channel = createX11Channel({ readyState: WebSocket.OPEN, send } as unknown as WebSocket, 7);
  const target = document.body.appendChild(document.createElement("div"));
  target.style.cssText = "width: 100px; height: 100px";
  const other = document.body.appendChild(document.createElement("input"));
  const validate = vi.fn(() => true);
  const paste = (text = "abc") => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
  };
  const copy = () => channel.receive(new Uint8Array([3, 0, 0, 0, 0, 0, 0, 2, 111, 107]));
  onTestFinished(() => {
    channel.close();
    target.remove();
    other.remove();
  });
  await channel.attach(target, undefined, { canUseClipboard: () => true, validateClipboardText: validate });
  // Handshake with the actual noVNC viewer (None, 32-bit true colour).
  channel.receive(new TextEncoder().encode("RFB 003.008\n"));
  channel.receive(new Uint8Array([1, 1]));
  channel.receive(new Uint8Array(4));
  channel.receive(new Uint8Array([0, 80, 0, 80, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 0]));
  channel.focus();
  vi.mocked(writeText).mockClear();
  vi.mocked(readText).mockClear();
  sent.length = 0;
  return { channel, target, other, sent, paste, copy, validate, canvas: target.querySelector("canvas")! };
}

it("exchanges X11 clipboard text only for the focused, permitted display", async () => {
  const { channel, target, other, sent, paste, copy, validate, canvas } = await openX11Clipboard();
  copy();
  expect(writeText).toHaveBeenCalledWith("ok");
  paste();
  expect(sent[0]).toEqual(new Uint8Array([6, 0, 0, 0, 0, 0, 0, 3, 97, 98, 99]));
  expect(readText).not.toHaveBeenCalled();
  sent.length = 0;
  const middleClick = () => userEvent.click(canvas, { button: "middle" });
  const middlePressed = () => sent.some((data) => data[0] === 5 && (data[1]! & 2) !== 0);
  await middleClick();
  expect(readText).toHaveBeenCalledOnce();
  expect(sent.filter((data) => data[0] === 6)).toHaveLength(1);
  expect(middlePressed()).toBe(true);
  sent.length = 0;
  vi.mocked(readText).mockResolvedValueOnce("").mockRejectedValueOnce(new DOMException("Not allowed"));
  await middleClick();
  await middleClick();
  expect(middlePressed()).toBe(false);
  // TigerVNC negotiates extended clipboard and requests UTF-8 text on demand.
  channel.receive(new Uint8Array([3, 0, 0, 0, 255, 255, 255, 248, 31, 0, 0, 1, 0, 0, 0, 0]));
  sent.length = 0;
  paste("中🙂");
  channel.receive(new Uint8Array([3, 0, 0, 0, 255, 255, 255, 252, 2, 0, 0, 1]));
  expect(sent.filter((data) => data[0] === 6).map((data) => data[8])).toEqual([8, 16]);
  validate.mockReturnValue(false);
  sent.length = 0;
  copy();
  paste();
  expect(sent).toHaveLength(0);
  validate.mockReturnValue(true);
  paste("中".repeat(90000));
  expect(sent).toHaveLength(0);
  const read = Promise.withResolvers<string>();
  vi.mocked(readText).mockReturnValueOnce(read.promise);
  await middleClick();
  other.focus();
  copy();
  expect(writeText).toHaveBeenCalledOnce();
  channel.focus();
  read.resolve("stale");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent.some((data) => data[0] === 6)).toBe(false);
  channel.close();
  expect(target.querySelector("canvas")).toBeNull();
});

it("releases X11 mouse capture when clipboard text arrives after the middle click", async () => {
  const { canvas, sent, other, channel } = await openX11Clipboard();
  const read = Promise.withResolvers<string>();
  vi.mocked(readText).mockReturnValueOnce(read.promise);
  await userEvent.click(canvas, { button: "middle" });
  sent.length = 0;
  read.resolve("text");
  await vi.waitFor(() => expect(sent.some((data) => data[0] === 6)).toBe(true));
  expect(sent.filter((data) => data[0] === 5).map((data) => data[1])).toEqual([2, 0]);
  const rect = other.getBoundingClientRect();
  expect(document.elementFromPoint(rect.left + 4, rect.top + 4)).toBe(other);
  channel.setPaused(true);
  await userEvent.click(canvas, { button: "middle" });
  expect(readText).toHaveBeenCalledOnce();
});

it("forwards Ctrl+V and Ctrl+Shift+V to X11 on macOS", async () => {
  vi.spyOn(Navigator.prototype, "platform", "get").mockReturnValue("MacIntel");
  const { sent } = await openX11Clipboard();
  await userEvent.keyboard("{Control>}v{Shift>}v{/Shift}{/Control}");
  const keyDown = sent.filter((data) => data[0] === 4 && data[1] === 1);
  expect(keyDown.filter((data) => data[7] === 0x76 || data[7] === 0x56)).toHaveLength(2);
});

it.each(["MacIntel", "Linux x86_64"])("defers and cancels X11 clipboard pastes on %s", async (platform) => {
  vi.spyOn(Navigator.prototype, "platform", "get").mockReturnValue(platform);
  const { canvas, sent, paste, other, channel } = await openX11Clipboard();
  const shortcut = () => {
    const key = platform === "MacIntel" ? "Meta" : "Control";
    const modifier = { key, code: `${key}Left`, location: 1, bubbles: true };
    const held = { ctrlKey: key === "Control", metaKey: key === "Meta" };
    canvas.dispatchEvent(new KeyboardEvent("keydown", { ...modifier, ...held }));
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", bubbles: true, ...held }));
    paste();
    return () => canvas.dispatchEvent(new KeyboardEvent("keyup", modifier));
  };
  const pasteOnRelease = shortcut();
  expect(sent.map((data) => data[0])).toEqual([4]); // Only the modifier should reach noVNC.
  pasteOnRelease();
  await vi.waitFor(() => expect(sent.some((data) => data[0] === 6)).toBe(true));
  const clip = sent.findIndex((data) => data[0] === 6);
  expect(sent[clip - 1]?.slice(0, 2)).toEqual(new Uint8Array([4, 0]));
  expect(sent.slice(clip + 1).map((data) => data[7])).toEqual([0xe1, 0x63, 0x63, 0xe1]);
  sent.length = 0;
  const resume = shortcut();
  channel.setPaused(true);
  channel.setPaused(false);
  resume();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent.some((data) => data[0] === 6)).toBe(false);
  const release = shortcut();
  other.focus();
  channel.focus();
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent.some((data) => data[0] === 6)).toBe(false);
  shortcut()();
  channel.close();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent.some((data) => data[0] === 6)).toBe(false);
});

it("subscribes to Linux metrics and keeps bounded per-pane history", () => {
  const send = vi.fn();
  const socket = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;
  subscribeKokoLinuxMetrics("metrics-pane", "asset-1");
  registerKokoLinuxMetricsSession("metrics-pane", { socket, terminalId: "7" });

  const envelope = parseEnvelope(send.mock.calls[0]![0]);
  expect(parseJSONPayload(envelope.payload)).toMatchObject({
    terminalId: 7,
    command: "TERMINAL_METRICS_SUBSCRIBE"
  });

  for (let timestamp = 1; timestamp <= 65; timestamp += 1) {
    handleKokoLinuxMetricsUpdate(
      "metrics-pane",
      JSON.stringify({ timestamp, cpuPercent: timestamp, memoryPercent: 50 })
    );
  }
  expect(getKokoLinuxMetrics("metrics-pane")).toMatchObject({
    status: "collecting",
    latest: { timestamp: 65 }
  });
  expect(getKokoLinuxMetrics("metrics-pane")?.history).toHaveLength(60);
  expect(getKokoLinuxMetrics("metrics-pane")?.history[0]?.timestamp).toBe(6);
  handleKokoLatencyPong("metrics-pane", JSON.stringify({ sentAt: Date.now() - 20 }));
  expect(getKokoLinuxMetrics("metrics-pane")?.latencyMs).toBeGreaterThanOrEqual(20);

  unsubscribeKokoLinuxMetrics("metrics-pane");
  unregisterKokoLinuxMetricsSession("metrics-pane", socket);

  subscribeKokoLinuxMetrics("metrics-pane-2", "asset-1");
  expect(getKokoLinuxMetrics("metrics-pane-2")).toMatchObject({
    cached: true,
    latest: { timestamp: 65 }
  });
  registerKokoLinuxMetricsSession("metrics-pane-2", { socket, terminalId: "8" });
  unsubscribeKokoLinuxMetrics("metrics-pane-2");
  unregisterKokoLinuxMetricsSession("metrics-pane-2", socket);
});

it("keeps terminal AI state isolated by active pane", async () => {
  const agentHarness = installAgentSessionHarness();
  const send = vi.fn();
  const socket = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;
  registerKokoTerminalAiSession("pane-1", socket, "11");
  registerKokoTerminalAiSession("pane-2", socket, "22");
  const pane1Resource = await agentHarness.attach(handleKokoTerminalAiWireMessage, "pane-1", "terminal");
  const pane2Resource = await agentHarness.attach(handleKokoTerminalAiWireMessage, "pane-2", "terminal");

  agentHarness.emit(pane2Resource, {
    type: "run.started",
    run_id: "run-pane-2",
    payload: { input_locked: true }
  });
  agentHarness.emit(pane1Resource, {
    type: "message.created",
    resource_session_id: pane2Resource,
    message_id: "wrong-pane",
    payload: { role: "assistant", text: "ignored" }
  });

  expect(getKokoTerminalAiSession("pane-1")).toMatchObject({
    enabled: true
  });
  expect(getKokoTerminalAiSession("pane-1")?.chat.messages.value).toHaveLength(0);
  expect(isKokoTerminalAiInputLocked("pane-1")).toBe(false);
  expect(isKokoTerminalAiInputLocked("pane-2")).toBe(true);

  const session = getKokoTerminalAiSession("pane-1")!;
  const renderedMessages = computed(() => [...session.chat.messages.value]);
  const renderedMessageCount = computed(() => renderedMessages.value.length);
  expect(renderedMessageCount.value).toBe(0);
  const response = session.chat.sendMessage({
    text: "stream status",
    metadata: { terminalId: 11 }
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(agentHarness.sendMessage).toHaveBeenCalledWith(
    `agent:${pane1Resource}`,
    pane1Resource,
    expect.objectContaining({
      role: "user",
      parts: [{ type: "text", text: "stream status" }],
      metadata: { domain: "terminal", terminalId: 11, execution_mode: "auto" }
    })
  );
  expect(agentHarness.sendMessage.mock.calls.some((call) => call[1] === pane2Resource)).toBe(false);
  expect(send).not.toHaveBeenCalled();

  agentHarness.emit(pane1Resource, {
    type: "message.created",
    message_id: "plan-message-1",
    payload: {
      role: "assistant",
      parts: [
        {
          type: "data-plan",
          data: {
            id: "plan-1",
            summary: "Inspect status",
            steps: [{ id: "step-1", title: "Check", objective: "Read status", status: "pending" }]
          }
        }
      ]
    }
  });
  agentHarness.emit(pane1Resource, {
    type: "message.created",
    message_id: "answer-1",
    payload: { role: "assistant", parts: [{ type: "text", text: "ready", state: "done" }] }
  });
  agentHarness.emit(pane1Resource, { type: "run.completed", run_id: "run-pane-1" });
  await response;

  expect(session.chat.status.value).toBe("ready");
  expect(session.chat.messages.value).toHaveLength(2);
  expect(renderedMessageCount.value).toBe(2);
  expect(session.chat.messages.value[0]).toMatchObject({
    role: "user",
    parts: [{ type: "text", text: "stream status" }]
  });
  expect(session.chat.messages.value[1]).toMatchObject({
    role: "assistant",
    parts: [
      { type: "data-plan", data: { id: "plan-1", summary: "Inspect status" } },
      { type: "text", text: "ready", state: "done" }
    ]
  });

  unregisterKokoTerminalAiSession("pane-1", socket);
  unregisterKokoTerminalAiSession("pane-2", socket);
});

it("keeps an Agent manifest that arrives before terminal creation", async () => {
  const agentHarness = installAgentSessionHarness();
  const socket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
  registerKokoTerminalAiSession("pane-early", socket, "");

  await agentHarness.attach(handleKokoTerminalAiWireMessage, "pane-early", "terminal");
  registerKokoTerminalAiSession("pane-early", socket, "7");

  expect(getKokoTerminalAiSession("pane-early")).toMatchObject({
    enabled: true,
    terminalId: "7"
  });

  unregisterKokoTerminalAiSession("pane-early", socket);
});

it("surfaces Terminal AI stream failures through the AI SDK chat state", async () => {
  const agentHarness = installAgentSessionHarness();
  const send = vi.fn();
  const socket = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;
  const session = registerKokoTerminalAiSession("pane-error", socket, "9")!;
  const resourceSessionId = await agentHarness.attach(handleKokoTerminalAiWireMessage, "pane-error", "terminal");

  const response = session.chat.sendMessage({
    text: "fail",
    metadata: { terminalId: 9 }
  });
  await Promise.resolve();
  await Promise.resolve();
  agentHarness.emit(resourceSessionId, {
    type: "error",
    payload: { message: "model unavailable" }
  });
  await response;

  expect(session.chat.status.value).toBe("error");
  expect(session.errorText).toBe("model unavailable");
  session.chat.clearError();
  expect(session.chat.status.value).toBe("ready");

  const retry = session.chat.sendMessage({
    text: "retry",
    metadata: { terminalId: 9 }
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(agentHarness.sendMessage).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
  agentHarness.emit(resourceSessionId, { type: "run.completed", run_id: "run-retry" });
  await retry;
  expect(session.chat.status.value).toBe("ready");

  unregisterKokoTerminalAiSession("pane-error", socket);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("sends zmodem files through the local browser adapter", async () => {
  const sent: Uint8Array[] = [];
  const close = vi.fn(async () => undefined);
  const header = {
    _bytes4: [0, 0, 0, 0],
    to_binary16: vi.fn(function (this: { _bytes4: number[] }) {
      return this._bytes4.slice();
    })
  };
  const offered = vi.fn(async () => ({
    get_details: () => ({ name: "hello.txt", size: 5 }),
    get_offset: () => sent.reduce((total, chunk) => total + chunk.length, 0),
    on: vi.fn(() => undefined) as never,
    send: (payload: Uint8Array) => sent.push(payload),
    end: async (payload?: Uint8Array) => {
      if (payload) sent.push(payload);
    },
    accept: async () => [],
    skip: () => undefined
  }));
  const session = {
    type: "send",
    abort: () => undefined,
    aborted: () => false,
    close,
    has_ended: () => false,
    on: () => undefined as never,
    send_offer: async (offer) => {
      const internal = session as typeof session & {
        _create_header_bytes: (name: string) => [number[], typeof header];
      };
      expect(internal._create_header_bytes("ZFILE")[0][2]).toBe(4);
      void offer;
      return offered();
    },
    _create_header_bytes: () => [[], header],
    _get_header_formatter: () => "to_binary16",
    _zencoder: {}
  } as Parameters<typeof sendZmodemFiles>[0];

  await sendZmodemFiles(session, [new File(["hello"], "hello.txt")]);

  expect(offered).toHaveBeenCalledTimes(1);
  expect(new TextDecoder().decode(sent[0])).toBe("hello");
  expect(close).toHaveBeenCalledTimes(1);
});

it("saves downloaded packets through a temporary anchor element", () => {
  const click = vi.fn();
  const link = { style: { display: "" }, href: "", download: "", click };
  if (typeof document === "undefined") {
    vi.stubGlobal("document", {
      createElement: vi.fn(),
      body: { appendChild: vi.fn(), removeChild: vi.fn() }
    });
  }
  // Electron augments createElement("webview") with a narrower overload even
  // though the application keeps webviewTag disabled. This mock targets the
  // ordinary anchor path, so the overloaded return type is intentionally erased.
  vi.spyOn(document, "createElement").mockReturnValue(link as never);
  const appendChild = vi.spyOn(document.body, "appendChild").mockImplementation(() => link as unknown as Node);
  const removeChild = vi.spyOn(document.body, "removeChild").mockImplementation(() => link as unknown as Node);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

  saveZmodemPacketsToDisk([new Uint8Array([1, 2, 3])], "packet.bin");

  expect(click).toHaveBeenCalledTimes(1);
  expect(appendChild).toHaveBeenCalledWith(link);
  expect(removeChild).toHaveBeenCalledWith(link);
});

it("aborts zmodem upload when the file exceeds the size cap", async () => {
  const addErrorToast = vi.fn();
  const onAbortSession = vi.fn();
  const transfer = useKokoZmodemTransfer({
    t: ((key: string) => key) as never,
    toast: { add: vi.fn() } as never,
    addErrorToast,
    onCleanup: vi.fn(),
    onActivateSession: vi.fn(),
    onAbortSession
  });
  const file = new File(["x"], "huge.bin");
  Object.defineProperty(file, "size", { value: MAX_TRANSFER_SIZE });

  await transfer.uploadFile({} as never, {} as never, file, {} as never);

  expect(onAbortSession).toHaveBeenCalledTimes(1);
  expect(addErrorToast).toHaveBeenCalledTimes(1);
});

it("sends short text and IME commits one code point per write in input compatibility mode", () => {
  let compatibility = "1";
  const { input, send, onData, container } = startContextMenuInput({
    getTerminalConfig: () => ({ inputCompatibility: compatibility })
  });
  onData("ab");
  expect(send).toHaveBeenCalledTimes(2);
  container.dispatchEvent(new Event("compositionend"));
  onData("\x1B[0n");
  onData("中".repeat(40));
  expect(send).toHaveBeenCalledTimes(43);
  onData("x".repeat(40));
  onData("\x1B[200~中文\x1B[201~");
  expect(send).toHaveBeenCalledTimes(45);
  compatibility = "0";
  onData("中文");
  expect(send).toHaveBeenCalledTimes(46);
  input.stop();
});
