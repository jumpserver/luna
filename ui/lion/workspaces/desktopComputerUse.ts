import Guacamole from "@jumpserver/guacamole";
import { shallowRef } from "vue";

export type DesktopAction =
  | { kind: "click" | "double_click"; x: number; y: number; button?: "left" | "middle" | "right" }
  | { kind: "scroll"; x: number; y: number; direction: "up" | "down"; steps: number }
  | { kind: "drag"; x: number; y: number; to_x: number; to_y: number }
  | { kind: "key"; keys: string[] }
  | { kind: "type_text"; text: string };

export interface DesktopFrame {
  frameId: string;
  image: Blob;
  width: number;
  height: number;
}

type DesktopInterruption = "pointer" | "wheel" | "keyboard" | "clipboard" | "session" | "manual";

export interface DesktopComputerUse {
  getSessionId: () => string | null;
  getConnectionIdentity: () => object | null;
  getSessionRevision: () => number;
  getInputRevision: () => number;
  getLastInterruption: () => DesktopInterruption | undefined;
  lockInput: (onTakeOver: () => void) => (() => void) | null;
  isLocked: () => boolean;
  takeOver: () => void;
  capture: (signal: AbortSignal) => Promise<DesktopFrame>;
  act: (frameId: string, action: DesktopAction, signal: AbortSignal) => Promise<DesktopFrame>;
}

type MouseButton = "left" | "middle" | "right" | "up" | "down";
interface DesktopSession {
  client: Guacamole.Client;
  id: string;
  ownerId?: string;
  writable: boolean;
  macOS?: boolean;
  textInput?: "keys" | "clipboard";
}

interface DesktopInput {
  getSession: (includeSuspended?: boolean) => DesktopSession | null;
  sendMouseState?: (client: Guacamole.Client, state: Guacamole.Mouse.State) => void;
  allowKey: (keysym: number, held: ReadonlySet<number>) => boolean;
  allowText: (text: string) => boolean;
}

const modifierKeys = {
  ctrl: 0xffe3,
  control: 0xffe3,
  shift: 0xffe1,
  alt: 0xffe9,
  meta: 0xffe7,
  win: 0xffe7,
  super: 0xffeb
};
const modifierCodes = new Set(Object.values(modifierKeys));
const namedKeys: Record<string, number> = {
  ...modifierKeys,
  enter: 0xff0d,
  return: 0xff0d,
  tab: 0xff09,
  escape: 0xff1b,
  esc: 0xff1b,
  backspace: 0xff08,
  delete: 0xffff,
  insert: 0xff63,
  home: 0xff50,
  end: 0xff57,
  pageup: 0xff55,
  pagedown: 0xff56,
  space: 0x20,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  arrowleft: 0xff51,
  arrowup: 0xff52,
  arrowright: 0xff53,
  arrowdown: 0xff54
};

function keysym(key: string) {
  if (typeof key !== "string") throw new Error("Invalid desktop key");
  const ascii = key.charCodeAt(0);
  if (key.length === 1 && ascii >= 0x20 && ascii <= 0x7e) return ascii;
  if (/^F(?:[1-9]|1[0-2])$/i.test(key)) return 0xffbd + Number(key.slice(1));
  if (Object.hasOwn(namedKeys, key.toLowerCase())) return namedKeys[key.toLowerCase()]!;
  throw new Error("Unsupported desktop key");
}

function validateTextChar(char: string) {
  const cp = char.codePointAt(0)!;
  if (char !== "\n" && char !== "\t" && (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0xd800 && cp <= 0xdfff))) {
    throw new Error("Invalid desktop text");
  }
  return char;
}

function pixel(coord: number, extent: number) {
  if (!Number.isInteger(coord) || coord < 0 || coord > 1000) throw new Error("Invalid desktop coordinate");
  return Math.round((coord / 1000) * (extent - 1));
}

// Display.flush and canvas.toBlob have no cancellation API. Drop late callbacks on disconnect or timeout.
function waitFor<T>(signal: AbortSignal, start: (done: (value: T) => void) => void) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      start((value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      });
    } catch (error) {
      signal.removeEventListener("abort", abort);
      reject(error);
    }
  });
}

function delay(signal: AbortSignal, ms: number) {
  return waitFor<void>(signal, (done) => setTimeout(done, ms));
}

// Closing the stream releases its index and drops later ACKs. Silence is not
// confirmation: pasting then could insert whatever was on the remote clipboard.
async function writeClipboard(client: Guacamole.Client, chars: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const stream = client.createClipboardStream("text/plain");
  const chunkSize = 1500;
  let pending = Math.ceil(chars.length / chunkSize);
  let rejected = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await waitFor<void>(signal, (done) => {
      stream.onack = (status) => {
        if (status.isError()) {
          rejected = true;
          done();
        } else if (status.code === Guacamole.Status.Code.SUCCESS && --pending === 0) done();
      };
      const encoder = new TextEncoder();
      // Each blob stays inside the 8192-byte Guacamole element limit, aligned to code point boundaries.
      for (let i = 0; i < chars.length; i += chunkSize) {
        const bytes = encoder.encode(chars.slice(i, i + chunkSize).join(""));
        stream.sendBlob(btoa(String.fromCharCode(...bytes)));
        if (rejected) break;
      }
      timer = setTimeout(done, 2000);
    });
    if (rejected) throw new Error("clipboard_rejected: Remote clipboard is unsupported or rejected the text");
    if (pending)
      throw new Error("clipboard_unconfirmed: Remote clipboard write was not confirmed. No paste shortcut was sent.");
  } finally {
    clearTimeout(timer);
    stream.onack = null;
    // A negative ACK already invalidated the stream index in Guacamole.Client.
    if (!rejected) stream.sendEnd();
  }
}

// Keep a small local sample for just the active frame. Compare the full screen
// and the area under a pointer target without retaining another screenshot.
const sampleWidth = 96;
const sampleHeight = 54;

function sampleScreen(source: HTMLCanvasElement, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = sampleWidth;
  canvas.height = sampleHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Desktop screenshot canvas is unavailable");
  ctx.drawImage(source, 0, 0, width, height, 0, 0, sampleWidth, sampleHeight);
  return ctx.getImageData(0, 0, sampleWidth, sampleHeight).data;
}

function changedPixels(before: Uint8ClampedArray, after: Uint8ClampedArray, x?: number, y?: number) {
  let changed = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (x !== undefined && y !== undefined) {
      const index = i / 4;
      if (Math.abs((index % sampleWidth) - x) > 2 || Math.abs(Math.floor(index / sampleWidth) - y) > 2) continue;
    }
    if (
      Math.abs(before[i]! - after[i]!) > 32 ||
      Math.abs(before[i + 1]! - after[i + 1]!) > 32 ||
      Math.abs(before[i + 2]! - after[i + 2]!) > 32
    )
      changed++;
  }
  return changed;
}

async function screenshot(display: Guacamole.Display, signal: AbortSignal) {
  await waitFor<void>(signal, (done) => display.flush(done));
  signal.throwIfAborted();
  const width = display.getWidth();
  const height = display.getHeight();
  // flatten() allocates a native-size canvas even if the delivered image is smaller.
  if (width < 1 || height < 1 || width * height > 16_777_216 || Math.max(width, height) > 16_384) {
    throw new Error("Desktop dimensions are unavailable or too large to capture");
  }
  const source = display.flatten();
  const output = document.createElement("canvas");
  try {
    let ratio = Math.min(1, 1920 / Math.max(width, height));
    for (let attempt = 0; attempt < 4; attempt++) {
      signal.throwIfAborted();
      output.width = Math.max(1, Math.round(width * ratio));
      output.height = Math.max(1, Math.round(height * ratio));
      const context = output.getContext("2d");
      if (!context) throw new Error("Desktop screenshot canvas is unavailable");
      context.drawImage(source, 0, 0, output.width, output.height);
      const image = await waitFor<Blob | null>(signal, (done) => output.toBlob(done, "image/jpeg", 0.86));
      if (!image || !["image/jpeg", "image/png"].includes(image.type))
        throw new Error("Desktop screenshot encoding failed");
      if (image.size > 0 && image.size <= 1024 * 1024)
        return {
          image,
          width: output.width,
          height: output.height,
          nativeWidth: width,
          nativeHeight: height,
          sample: sampleScreen(source, width, height)
        };
      ratio *= 0.7;
    }
    throw new Error("Desktop screenshot exceeds the image size limit");
  } finally {
    source.width = output.width = 0;
  }
}

export function createDesktopComputerUse(
  input: DesktopInput
): DesktopComputerUse & { interrupt: (reason?: DesktopInterruption) => void; isOperating: () => boolean } {
  const identities = new WeakMap<Guacamole.Client, { id: string; ownerId?: string }>();
  function sendMouse(client: Guacamole.Client, x: number, y: number, button?: MouseButton) {
    const state = new Guacamole.Mouse.State({ x, y });
    if (button) state[button] = true;
    if (input.sendMouseState) input.sendMouseState(client, state);
    else client.sendMouseState(state);
  }
  let lastFrame:
    | { id: string; session: DesktopSession; width: number; height: number; sample: Uint8ClampedArray }
    | undefined;
  let active: AbortController | undefined;
  let sessionRevision = 0;
  const inputRevision = shallowRef(0);
  const lockOwner = shallowRef<(() => void) | null>(null);
  let lastInterruption: DesktopInterruption | undefined;
  const interrupt = (reason: DesktopInterruption = "session") => {
    // Ordinary input is allowed until the first tool call. A pause, permission
    // change or explicit takeover also revokes requests still waiting for it.
    if (reason === "session" || reason === "manual") sessionRevision++;
    lastInterruption = reason;
    inputRevision.value++;
    lastFrame = undefined;
    active?.abort(new Error("Desktop input interrupted. Stop until a new user request."));
    lockOwner.value = null;
  };

  async function run<T>(signal: AbortSignal, operation: (session: DesktopSession, signal: AbortSignal) => Promise<T>) {
    signal.throwIfAborted();
    const session = input.getSession();
    if (!session) throw new Error("Desktop session is unavailable");
    if (active) throw new Error("Desktop operation already in progress");
    const controller = new AbortController();
    active = controller;
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error("Desktop operation timed out")), 10_000);
    try {
      return await operation({ ...session }, controller.signal);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      active = undefined;
    }
  }

  function checkSession(session: DesktopSession, signal: AbortSignal, write = false) {
    signal.throwIfAborted();
    const current = input.getSession();
    if (current?.client !== session.client || current.id !== session.id || current.ownerId !== session.ownerId)
      throw new Error("Desktop session changed");
    if (write && !current.writable) throw new Error("Desktop session is read-only");
  }

  async function capture(session: DesktopSession, signal: AbortSignal): Promise<DesktopFrame> {
    checkSession(session, signal);
    const display = session.client.getDisplay();
    const { image, width, height, nativeWidth, nativeHeight, sample } = await screenshot(display, signal);
    checkSession(session, signal);
    if (nativeWidth !== display.getWidth() || nativeHeight !== display.getHeight())
      throw new Error("Desktop size changed while capturing");
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    lastFrame = { id, session, width: nativeWidth, height: nativeHeight, sample };
    return { frameId: id, image, width, height };
  }

  async function act(id: string, action: DesktopAction, session: DesktopSession, signal: AbortSignal) {
    checkSession(session, signal, true);
    const frame = lastFrame;
    const display = session.client.getDisplay();
    if (
      !frame ||
      frame.id !== id ||
      frame.session.client !== session.client ||
      frame.session.id !== session.id ||
      frame.session.ownerId !== session.ownerId ||
      display.getWidth() !== frame.width ||
      display.getHeight() !== frame.height
    ) {
      throw new Error("Stale desktop frame; read the current screen again");
    }
    lastFrame = undefined;
    const check = () => {
      checkSession(session, signal, true);
      if (display.getWidth() !== frame.width || display.getHeight() !== frame.height)
        throw new Error("Desktop dimensions changed");
    };
    const layer = display.getDefaultLayer();
    const checkFrame = () => {
      check();
      const composite = Object.keys(layer.children).length ? display.flatten() : null;
      try {
        const current = sampleScreen(composite ?? layer.getCanvas(), frame.width, frame.height);
        const covered = (x: number, y: number) =>
          changedPixels(frame.sample, current, pixel(x, sampleWidth), pixel(y, sampleHeight)) >= 8;
        if (
          changedPixels(frame.sample, current) > sampleWidth * sampleHeight * 0.05 ||
          ("x" in action && covered(action.x, action.y)) ||
          (action.kind === "drag" && covered(action.to_x, action.to_y))
        )
          throw new Error("Stale desktop frame; screen changed. No input sent. Call desktop_read_screen again.");
      } finally {
        if (composite) composite.width = 0;
      }
    };
    await waitFor<void>(signal, (done) => display.flush(done));
    checkFrame();
    let sent = false;
    function chord(codes: number[]) {
      check();
      const held = new Set<number>();
      for (const code of codes) {
        if (held.has(code)) throw new Error("Duplicate desktop key");
        held.add(code);
        if (!input.allowKey(code, held)) throw new Error("Desktop key combination is blocked");
      }
      const pressed: number[] = [];
      try {
        for (const code of codes) {
          sent = true;
          pressed.push(code);
          session.client.sendKeyEvent(1, code);
        }
      } finally {
        for (const code of pressed.reverse()) session.client.sendKeyEvent(0, code);
      }
    }

    try {
      if (action.kind === "key") {
        if (!Array.isArray(action.keys) || action.keys.length < 1 || action.keys.length > 6)
          throw new Error("Invalid desktop key chord");
        const codes = Array.from(action.keys, keysym);
        if (codes.slice(0, -1).some((code) => !modifierCodes.has(code))) throw new Error("Invalid desktop key chord");
        chord(codes);
      } else if (action.kind === "type_text") {
        if (typeof action.text !== "string" || !action.text || action.text.length > 4000)
          throw new Error("Invalid desktop text");
        const chars = Array.from(action.text.replace(/\r\n?/g, "\n"), validateTextChar);
        if (chars.length > 2000) throw new Error("Invalid desktop text");
        const validatePaste = () => {
          check();
          if (!input.allowText(action.text)) throw new Error("Desktop text input is restricted by the paste policy");
        };
        validatePaste();
        // Some RDP servers never acknowledge clipboard data. Select the input
        // path up front, never replay a paste as keys. Enter/Tab could submit
        // the form or change focus instead of inserting literal text.
        if (session.textInput === "keys" || (!chars.includes("\n") && !chars.includes("\t"))) {
          for (const [index, char] of chars.entries()) {
            if (index && index % 32 === 0) {
              await delay(signal, 10);
              validatePaste();
            }
            const cp = char.codePointAt(0)!;
            chord([char === "\n" ? 0xff0d : char === "\t" ? 0xff09 : cp <= 0xff ? cp : 0x01000000 + cp]);
          }
        } else {
          const paste = [session.macOS ? 0xffe7 : 0xffe3, 0x76];
          const held = new Set(paste);
          if (paste.some((key) => !input.allowKey(key, held))) throw new Error("Desktop paste shortcut is blocked");
          try {
            await writeClipboard(session.client, chars, signal);
            // The remote clipboard owner must advertise the new format before the application can paste it.
            await delay(signal, 250);
            validatePaste();
            checkFrame();
          } catch (error) {
            if (signal.aborted)
              throw new Error("clipboard_interrupted: Remote clipboard may have changed; no paste shortcut was sent.", {
                cause: error
              });
            throw error;
          }
          chord(paste);
        }
      } else {
        let x = pixel(action.x, frame.width);
        let y = pixel(action.y, frame.height);
        const send = (button?: MouseButton) => {
          check();
          sent = true;
          sendMouse(session.client, x, y, button);
        };
        if (action.kind === "drag") {
          const endX = pixel(action.to_x, frame.width);
          const endY = pixel(action.to_y, frame.height);
          const startX = x;
          const startY = y;
          const release = () => sendMouse(session.client, x, y);
          signal.addEventListener("abort", release, { once: true });
          try {
            send("left");
            for (let i = 1; i <= 8; i++) {
              await delay(signal, 16);
              x = Math.round(startX + ((endX - startX) * i) / 8);
              y = Math.round(startY + ((endY - startY) * i) / 8);
              send("left");
            }
          } finally {
            signal.removeEventListener("abort", release);
            if (!signal.aborted) release();
          }
        } else {
          let count: number;
          let button: MouseButton;
          if (action.kind === "scroll") {
            if (
              !["up", "down"].includes(action.direction) ||
              !Number.isInteger(action.steps) ||
              action.steps < 1 ||
              action.steps > 10
            )
              throw new Error("Invalid desktop scroll");
            count = action.steps;
            button = action.direction;
          } else if (action.kind === "click" || action.kind === "double_click") {
            button = action.button ?? "left";
            if (!["left", "middle", "right"].includes(button)) throw new Error("Invalid desktop button");
            count = action.kind === "double_click" ? 2 : 1;
          } else {
            throw new Error("Unsupported desktop action");
          }
          for (let i = 0; i < count; i++) {
            if (i) await delay(signal, 60);
            try {
              send(button);
            } finally {
              sendMouse(session.client, x, y);
            }
          }
        }
      }
      // A local flush cannot guarantee that the remote application has painted.
      // Wait up to 750 ms for a change followed by a quiet interval. Never resend input.
      let previous = frame.sample;
      for (let i = 0; i < 6; i++) {
        await delay(signal, i === 0 ? 250 : 100);
        checkSession(session, signal);
        if (display.getWidth() !== frame.width || display.getHeight() !== frame.height) break;
        const current = sampleScreen(layer.getCanvas(), frame.width, frame.height);
        if (changedPixels(previous, current) >= 3) previous = current;
        else if (previous !== frame.sample) break;
      }
      return await capture(session, signal);
    } catch (error) {
      if (sent)
        throw new Error(
          "action_outcome_unknown: Input may have reached the desktop. Read the screen and wait for a new user request.",
          { cause: error }
        );
      throw error;
    }
  }

  return {
    getSessionId: () => input.getSession()?.id ?? null,
    getSessionRevision: () => sessionRevision,
    getInputRevision: () => inputRevision.value,
    getLastInterruption: () => lastInterruption,
    lockInput(onTakeOver) {
      if (lockOwner.value) return null;
      lockOwner.value = onTakeOver;
      return () => {
        if (lockOwner.value !== onTakeOver) return;
        if (active) interrupt();
        else lockOwner.value = null;
      };
    },
    isLocked: () => lockOwner.value !== null,
    takeOver() {
      const cancel = lockOwner.value;
      if (!cancel) return;
      interrupt("manual");
      cancel();
    },
    isOperating: () => !!active && !active.signal.aborted,
    getConnectionIdentity() {
      // Pausing revokes tool access, but the same owner still has the same conversation.
      const session = input.getSession(true);
      if (!session) return null;
      const { client, id, ownerId } = session;
      let identity = identities.get(client);
      if (!identity || identity.id !== id || identity.ownerId !== ownerId) {
        identity = { id, ownerId };
        identities.set(client, identity);
      }
      return identity;
    },
    capture: (signal) => run(signal, capture),
    act: (id, action, signal) => run(signal, (session, running) => act(id, action, session, running)),
    interrupt
  };
}
