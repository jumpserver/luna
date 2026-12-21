import {
  apiRequest,
  deferAuthFailureUntil,
  notifyWebSessionClose,
  setWebSessionAuthState
} from "~/composables/useApiRequest";
import { isFaceCaptureToken } from "~/utils/faceLive";
import { isDesktopClient, redirectToWebLogin, redirectToWebLogout } from "~/utils/runtime";
import { createWebSessionLock, describeWebSessionError } from "~/utils/webSessionLock";

export interface WebLoginSession {
  scope: string;
  state_version: number;
  unlocked_at: string | null;
  locked: boolean;
  has_password: boolean;
  idle_lock_time: number;
  authenticated_at: string | null;
  expires_at: string | null;
  max_expires_at: string | null;
  session_timeout: number;
  server_time?: string;
  sliding_expiry: boolean;
  expire_at_browser_close: boolean;
  user: { id: string; name: string; username: string };
}

interface WebLockState {
  ready: boolean;
  locked: boolean;
  pending: boolean;
  loggingOut: boolean;
  logoutAt: number;
  attemptsRemaining: number | null;
  idleRemaining: number | null;
  expiryRemaining: number | null;
  error: boolean;
  missingSession?: { loginUrl?: string };
  errorInfo: ReturnType<typeof describeWebSessionError> | null;
  session: WebLoginSession | null;
}
interface WebLockController {
  start: () => Promise<void>;
  sync: () => Promise<void>;
  lock: () => Promise<void>;
  unlock: (password: string) => Promise<void>;
  stop: () => void;
}
let creating: Promise<WebLockController> | null = null;

export function isWebSessionTokenEntry(path: string, token: unknown) {
  if (/^\/facelive\/(capture|monitor)\/?$/.test(path)) return isFaceCaptureToken(token);
  return /^\/(koko|lion)\/connect\/?$/.test(path) && typeof token === "string" && !!token.trim();
}

export function useWebSessionLock() {
  const state = useState<WebLockState>("web-session-lock", () => ({
    ready: false,
    locked: true,
    pending: false,
    loggingOut: false,
    logoutAt: 0,
    attemptsRemaining: null,
    idleRemaining: null,
    expiryRemaining: null,
    error: false,
    errorInfo: null,
    session: null
  }));
  const start = async () => {
    if (!import.meta.client || isDesktopClient()) return null;
    if (!creating) {
      creating = (async () => {
        const controller: WebLockController = createWebSessionLock({
          notifyClose: notifyWebSessionClose,
          request: (method: "GET" | "POST", path: string, body?: unknown, headers?: Record<string, string>) =>
            apiRequest({ method, path, headers, ...(body === undefined ? {} : { body }), timeoutMs: 10000 }),
          onChange: (next: Omit<WebLockState, "error" | "errorInfo"> & { error: unknown }) => {
            setWebSessionAuthState(next);
            if (next.logoutAt) deferAuthFailureUntil(next.logoutAt);
            if (next.error) console.error("Web session status check failed");
            state.value = {
              ...next,
              error: Boolean(next.error),
              errorInfo: next.error ? describeWebSessionError(next.error) : null
            };
          },
          onSessionChanged: () => window.location.reload(),
          onUnauthenticated: (loginUrl?: string, initiallyMissing = false) => {
            if (initiallyMissing) state.value.missingSession = { loginUrl };
            else redirectToWebLogin(loginUrl);
          }
        });
        await controller.start();
        return controller;
      })().catch((error) => {
        console.error("Web session initialization failed:", error instanceof Error ? error.message : "Unknown error");
        creating = null;
        state.value = {
          ...state.value,
          ready: true,
          locked: true,
          idleRemaining: null,
          expiryRemaining: null,
          error: true,
          errorInfo: describeWebSessionError(error)
        };
        throw error;
      });
    }
    return creating;
  };
  return {
    state,
    start,
    lock: async () => (await start())?.lock(),
    unlock: async (password: string) => (await start())?.unlock(password),
    refresh: async () => {
      if (!creating && state.value.error) {
        window.location.reload();
        return;
      }
      await (await start())?.sync();
    },
    logout: () => {
      if (import.meta.client && !isDesktopClient()) redirectToWebLogout();
    }
  };
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    void creating?.then(
      (controller) => controller.stop(),
      () => {}
    );
  });
}
