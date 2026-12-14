import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import type { TerminalCursorAnchor } from "#koko";
import { useTerminalAiHudLayout } from "./useTerminalAiHudLayout";
import { TERMINAL_AI_HINT_IDLE_MS } from "~/utils/terminalAiCommand";

const terminal = vi.hoisted(() => ({
  anchor: null as TerminalCursorAnchor | null,
  element: null as HTMLElement | null,
  cursorListener: (_anchor: TerminalCursorAnchor | null) => {},
  inputListener: () => {}
}));
vi.mock("#koko", () => ({
  getKokoTerminalCursorAnchor: () => terminal.anchor,
  getKokoTerminalElement: () => terminal.element,
  subscribeKokoTerminalCursorAnchor: (_paneId: string, listener: typeof terminal.cursorListener) => {
    terminal.cursorListener = listener;
    return () => {
      terminal.cursorListener = () => {};
    };
  },
  subscribeKokoTerminalUserInput: (_paneId: string, listener: () => void) => {
    terminal.inputListener = listener;
    return () => {
      terminal.inputListener = () => {};
    };
  }
}));

const cleanups: Array<() => void> = [];
beforeEach(() => {
  if (typeof window === "undefined") {
    vi.stubGlobal("window", Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 }));
  } else {
    vi.stubGlobal("innerWidth", 1000);
    vi.stubGlobal("innerHeight", 800);
  }
  terminal.anchor = { left: 140, top: 100, width: 8, height: 18, bufferType: "normal" };
});
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup(sessionInfoReady = false) {
  const area = { left: 100, top: 50, right: 900, bottom: 750, width: 800, height: 700 };
  const terminalInput = {};
  const documentState = { activeElement: terminalInput, hasFocus: vi.fn(() => true), defaultView: window };
  const completion = { open: false };
  terminal.element = {
    getBoundingClientRect: () => area,
    ownerDocument: documentState,
    contains: (node: unknown) => node === terminalInput,
    closest: (selector: string) => (selector === "[data-command-suggestions]" && completion.open ? {} : null)
  } as unknown as HTMLElement;
  const measured = { height: 110, scrollHeight: 110 };
  const captured = new Set<number>();
  const handle = Object.assign(new EventTarget(), {
    closest: () => null,
    focus: vi.fn(),
    setPointerCapture: vi.fn((id: number) => captured.add(id)),
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: vi.fn((id: number) => captured.delete(id))
  });
  const open = ref(false);
  const scope = effectScope();
  const layout = scope.run(() =>
    useTerminalAiHudLayout({ paneId: () => "pane", open, sessionInfoReady: () => sessionInfoReady })
  )!;
  layout.hostRef.value = {
    getBoundingClientRect: () => area,
    ownerDocument: documentState,
    style: { setProperty: vi.fn() }
  } as unknown as HTMLElement;
  layout.panelRef.value = Object.defineProperties(new EventTarget(), {
    getBoundingClientRect: { value: () => measured },
    scrollHeight: { get: () => measured.scrollHeight }
  }) as unknown as HTMLElement;
  layout.dragHandleRef.value = handle as unknown as HTMLElement;
  let resizeHandleEl: EventTarget;
  const resizeHandle = (edge: string) =>
    Object.assign(new EventTarget(), {
      closest: (selector: string) => (selector === "[data-terminal-ai-resize]" ? resizeHandleEl : null),
      focus: vi.fn(),
      setPointerCapture: vi.fn((id: number) => captured.add(id)),
      hasPointerCapture: (id: number) => captured.has(id),
      releasePointerCapture: vi.fn((id: number) => captured.delete(id)),
      dataset: { terminalAiResize: edge }
    });
  resizeHandleEl = resizeHandle("se");
  cleanups.push(() => {
    layout.dispose();
    scope.stop();
  });
  if (!sessionInfoReady) await layout.reveal(terminal.element);
  await nextTick();

  async function dispatch(type: string, properties: Record<string, unknown> = {}, control = false) {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      button: 0,
      isPrimary: true,
      pointerId: 1,
      clientX: 160,
      clientY: 140,
      ...properties
    });
    if (control) Object.defineProperty(event, "target", { value: { closest: () => ({}) } });
    handle.dispatchEvent(event);
    await nextTick();
    return event;
  }
  async function dispatchResize(edge: string, type: string, properties: Record<string, unknown> = {}) {
    resizeHandleEl = resizeHandle(edge);
    const event = Object.assign(new Event(type, { cancelable: true }), {
      button: 0,
      isPrimary: true,
      pointerId: 2,
      clientX: 200,
      clientY: 200,
      ...properties
    });
    Object.defineProperty(event, "target", { value: resizeHandleEl });
    layout.panelRef.value!.dispatchEvent(event);
    await nextTick();
    return event;
  }
  const position = () => ({ left: layout.panelStyle.value.left, top: layout.panelStyle.value.top });
  const size = () => ({ width: layout.panelStyle.value.width, maxHeight: layout.panelStyle.value.maxHeight });
  return {
    area,
    measured,
    handle,
    open,
    layout,
    dispatch,
    dispatchResize,
    position,
    size,
    documentState,
    terminalInput,
    completion
  };
}

it("shows the caret hint only while its terminal has input focus", async () => {
  vi.stubGlobal("getComputedStyle", () => ({ backgroundColor: "rgb(0, 0, 0)" }));
  const { layout, open, documentState, terminalInput } = await setup(true);
  open.value = false;
  documentState.activeElement = {};
  layout.startCursorTracking();
  await nextTick();
  expect(layout.hintVisible.value).toBe(false);

  // Focus changes must update the hint even when the cursor has not moved.
  documentState.activeElement = terminalInput;
  window.dispatchEvent(new Event("focusin"));
  await nextTick();
  expect(layout.hintVisible.value).toBe(true);

  documentState.activeElement = {};
  window.dispatchEvent(new Event("focusout"));
  await nextTick();
  expect(layout.hintVisible.value).toBe(false);

  documentState.activeElement = terminalInput;
  window.dispatchEvent(new Event("focusin"));
  await nextTick();
  expect(layout.hintVisible.value).toBe(false);

  documentState.hasFocus.mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  expect(layout.hintVisible.value).toBe(false);
  await layout.positionHint();
  expect(layout.hintVisible.value).toBe(false);

  documentState.hasFocus.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  await nextTick();
  expect(layout.hintVisible.value).toBe(false);
});

it("expires the shortcut hint once per document", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("getComputedStyle", () => ({ backgroundColor: "rgb(0, 0, 0)" }));
  const { layout } = await setup(true);
  await layout.positionHint();
  expect(layout.hintVisible.value).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  await layout.positionHint();
  expect(layout.hintVisible.value).toBe(false);
});

it("hides the caret hint while command completion draws ghost text at the caret", async () => {
  vi.stubGlobal("getComputedStyle", () => ({ backgroundColor: "rgb(0, 0, 0)" }));
  const { layout, open, completion } = await setup(true);
  open.value = false;
  layout.startCursorTracking();
  await nextTick();
  expect(layout.hintVisible.value).toBe(true);

  completion.open = true;
  await layout.positionHint();
  expect(layout.hintVisible.value).toBe(false);

  completion.open = false;
  await layout.positionHint();
  expect(layout.hintVisible.value).toBe(false);
});

it("reads the current buffer to hide alternate-screen hints after idle and allow manual opening", async () => {
  vi.useFakeTimers();
  if (!window.setTimeout) {
    window.setTimeout = globalThis.setTimeout as unknown as typeof window.setTimeout;
    window.clearTimeout = globalThis.clearTimeout as typeof window.clearTimeout;
  }
  vi.stubGlobal("getComputedStyle", () => ({ backgroundColor: "rgb(0, 0, 0)" }));
  const { layout, open } = await setup(true);
  open.value = false;
  layout.startCursorTracking();
  await nextTick();
  expect(layout.hintVisible.value).toBe(true);

  const pending = layout.positionHint();
  terminal.anchor = { ...terminal.anchor!, bufferType: "alternate" };
  await pending;
  expect(layout.hintVisible.value).toBe(false);

  terminal.inputListener();
  await vi.advanceTimersByTimeAsync(TERMINAL_AI_HINT_IDLE_MS);
  expect(layout.hintVisible.value).toBe(false);

  terminal.anchor = { ...terminal.anchor, bufferType: "normal" };
  terminal.cursorListener(terminal.anchor);
  await nextTick();
  expect(layout.hintVisible.value).toBe(false);

  terminal.inputListener();
  const anchor = terminal.anchor;
  terminal.anchor = null;
  await vi.advanceTimersByTimeAsync(TERMINAL_AI_HINT_IDLE_MS);
  expect(layout.hintVisible.value).toBe(false);

  terminal.anchor = { ...anchor, bufferType: "alternate" };
  await layout.reveal(terminal.element!);
  expect(open.value).toBe(true);
  expect(layout.hintVisible.value).toBe(false);
});

it("moves from the original pointer position without drift and stays moved when the cursor or content changes", async () => {
  const { layout, measured, dispatch, position } = await setup();
  expect(position()).toEqual({ left: "140px", top: "126px" });
  await dispatch("pointerdown");
  await dispatch("pointermove", { clientX: 260, clientY: 240 });
  expect(position()).toEqual({ left: "240px", top: "226px" });
  await dispatch("pointermove", { clientX: 260, clientY: 240 });
  expect(position()).toEqual({ left: "240px", top: "226px" });
  await dispatch("pointermove");
  expect(position()).toEqual({ left: "140px", top: "126px" });
  await dispatch("pointermove", { clientX: 260, clientY: 240 });
  await dispatch("pointerup");
  terminal.anchor!.top = 500;
  measured.height = measured.scrollHeight = 250;
  await layout.positionPanel();
  expect(position()).toEqual({ left: "240px", top: "226px" });
  expect(layout.panelStyle.value.height).toBeUndefined();
});

it("clamps movement and a taller composer to the visible workspace, including a narrow viewport", async () => {
  const { layout, measured, dispatch, position } = await setup();
  await dispatch("pointerdown");
  await dispatch("pointermove", { clientX: -2000, clientY: -2000 });
  expect(position()).toEqual({ left: "108px", top: "58px" });
  await dispatch("pointermove", { clientX: 2000, clientY: 2000 });
  expect(position()).toEqual({ left: "372px", top: "632px" });
  await dispatch("pointerup");
  measured.height = measured.scrollHeight = 300;
  await layout.positionPanel();
  expect(position()).toEqual({ left: "372px", top: "442px" });
  window.innerWidth = 360;
  window.innerHeight = 400;
  await layout.positionPanel();
  expect(position()).toEqual({ left: "108px", top: "92px" });
  expect(layout.panelStyle.value.width).toBe("244px");
});

it("keeps the dragged position when reopened and supports keyboard movement and reset", async () => {
  const { layout, open, dispatch, position } = await setup();
  await dispatch("keydown", { key: "ArrowRight", shiftKey: true });
  await dispatch("keydown", { key: "ArrowDown" });
  expect(position()).toEqual({ left: "172px", top: "134px" });
  open.value = false;
  await nextTick();
  await layout.reveal(terminal.element!);
  expect(position()).toEqual({ left: "172px", top: "134px" });
  await dispatch("keydown", { key: "Home" });
  expect(position()).toEqual({ left: "140px", top: "126px" });
  await dispatch("keydown", { key: "ArrowDown" });
  await dispatch("dblclick");
  expect(position()).toEqual({ left: "140px", top: "126px" });
});

it("does not drag controls, react to another pointer, or capture secondary buttons", async () => {
  const { layout, dispatch, position } = await setup();
  expect((await dispatch("pointerdown", {}, true)).defaultPrevented).toBe(false);
  await dispatch("pointerdown", { button: 2 });
  await dispatch("pointerdown", { isPrimary: false });
  expect(layout.dragging.value).toBe(false);
  await dispatch("pointerdown");
  await dispatch("pointermove", { pointerId: 2, clientX: 500 });
  await dispatch("pointerup", { pointerId: 2 });
  expect(layout.dragging.value).toBe(true);
  expect(position()).toEqual({ left: "140px", top: "126px" });
});

it.each(["pointerup", "pointercancel", "lostpointercapture", "close", "dispose"])(
  "releases capture and stops moving on %s",
  async (action) => {
    const { layout, open, handle, dispatch, position } = await setup();
    await dispatch("pointerdown");
    if (action === "close") open.value = false;
    else if (action === "dispose") layout.dispose();
    else await dispatch(action);
    await nextTick();
    await dispatch("pointermove", { clientX: 500 });
    expect(layout.dragging.value).toBe(false);
    expect(handle.releasePointerCapture).toHaveBeenCalledOnce();
    expect(position()).toEqual({ left: "140px", top: "126px" });
  }
);

it("caps the auto-fit height instead of filling all available room near the cursor", async () => {
  const { size } = await setup();
  // Plenty of room exists below the cursor (spaceBelow ~616px), but the HUD should not grow past
  // the comfortable default cap (this is the exact regression reported in issue #17541).
  expect(size()).toEqual({ width: "520px", maxHeight: "420px" });
});

it("resizes via a corner handle, clamps to the viewport, and resets on Home", async () => {
  const { dispatch, dispatchResize, layout, position, size } = await setup();
  await dispatchResize("se", "pointerdown");
  await dispatchResize("se", "pointermove", { clientX: 400, clientY: 400 });
  expect(size()).toEqual({ width: "640px", maxHeight: "310px" });
  expect(layout.panelStyle.value.height).toBe("310px");
  await dispatchResize("se", "pointerup");
  expect(layout.dragging.value).toBe(false);

  // Resetting via the header's Home shortcut drops the manual size and returns to auto-fit.
  await dispatch("keydown", { key: "Home" });
  expect(size()).toEqual({ width: "520px", maxHeight: "420px" });
  expect(layout.panelStyle.value.height).toBeUndefined();
  expect(position()).toEqual({ left: "140px", top: "126px" });
});

it("smooth-scrolls the live transcript to the bottom, respecting reduced motion", async () => {
  const { layout } = await setup();
  const scrollTo = vi.fn();
  layout.liveRef.value = { scrollTo, scrollHeight: 400 } as unknown as HTMLElement;

  window.matchMedia = ((query: string) => ({ matches: false, media: query })) as typeof window.matchMedia;
  await layout.pinLive();
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 400, behavior: "smooth" });

  window.matchMedia = ((query: string) => ({ matches: true, media: query })) as typeof window.matchMedia;
  await layout.pinLive();
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 400, behavior: "auto" });
});

it("keeps following the bottom through smooth-scroll's own intermediate events, but stops on a real scroll-up", async () => {
  const { layout } = await setup();
  const scrollTo = vi.fn();
  const live = { scrollTo, scrollHeight: 1000, clientHeight: 200, scrollTop: 0 };
  layout.liveRef.value = live as unknown as HTMLElement;

  function scrollEvent(top: number) {
    live.scrollTop = top;
    return { currentTarget: live } as unknown as Event;
  }

  // Our own smooth-scroll animation climbs toward the bottom in steps; none of these
  // intermediate events should look like the user scrolling away from the bottom.
  layout.onLiveScroll(scrollEvent(300));
  layout.onLiveScroll(scrollEvent(600));
  await layout.pinLive();
  expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1000 }));

  // A genuine scroll-up away from the bottom should stop auto-following.
  scrollTo.mockClear();
  layout.onLiveScroll(scrollEvent(400));
  await layout.pinLive();
  expect(scrollTo).not.toHaveBeenCalled();
});
