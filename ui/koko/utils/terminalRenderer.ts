import type { Terminal } from "@xterm/xterm";
import type { Ref } from "vue";
import { WebglAddon } from "@xterm/addon-webgl";
import { onScopeDispose, ref, watch } from "vue";

const HIBERNATE_DELAY_MIN_SECONDS = 5;
const HIBERNATE_DELAY_MAX_SECONDS = 600;

/**
 * Becomes true once `visible` has stayed false for `delaySeconds()` (clamped to 5–600; 0 or less never suspends) and
 * false as soon as it is visible again. Must be called inside an effect scope.
 */
export function suspendWhileHidden(visible: Ref<boolean>, delaySeconds: () => number) {
  const suspended = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = watch(
    [visible, delaySeconds],
    ([shown, delay]) => {
      clearTimeout(timer);
      timer = undefined;
      if (shown || !Number.isFinite(delay) || delay <= 0) {
        suspended.value = false;
        return;
      }
      if (suspended.value) return;
      const seconds = Math.min(HIBERNATE_DELAY_MAX_SECONDS, Math.max(HIBERNATE_DELAY_MIN_SECONDS, delay));
      timer = setTimeout(() => (suspended.value = true), seconds * 1000);
    },
    { immediate: true }
  );
  onScopeDispose(() => {
    stop();
    clearTimeout(timer);
  });
  return suspended;
}

/**
 * Uses the WebGL renderer unless the layout is mobile or the terminal is `suspended`.
 *
 * Browsers keep only about 16 live WebGL contexts, so hidden terminals release theirs and fall back to xterm's DOM
 * renderer, which does not render while hidden. The terminal, its buffer and the other addons stay alive, so search,
 * zmodem, broadcast, AI and alarms keep working; showing it again reloads WebGL and refits.
 * ponytail: only the renderer hibernates; xterm still parses output and keeps its scrollback while hidden. Disposing
 * xterm itself needs a serialized snapshot and a rebind of every integration that holds the instance.
 */
export function watchTerminalRenderer(
  terminal: Terminal,
  mobile: Ref<boolean>,
  fit: () => void,
  suspended: Ref<boolean> = ref(false)
) {
  return watch(
    [mobile, suspended],
    ([isMobile, isSuspended], _previous, onCleanup) => {
      // ponytail: WebGL 0.19 can mix emulated DPR with physical canvas pixels and
      // enlarge text. Use xterm's DOM renderer on mobile until upstream fixes it.
      if (!isMobile && !isSuspended) {
        const webgl = new WebglAddon();
        let disposed = false;
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          webgl.dispose();
        };
        onCleanup(dispose);
        webgl.onContextLoss(dispose);
        terminal.loadAddon(webgl);
      }
      fit();
    },
    { immediate: true, flush: "post" }
  );
}
