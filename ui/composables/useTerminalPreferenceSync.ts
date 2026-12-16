import { useEventListener } from "@vueuse/core";
import { computed, onScopeDispose, watch } from "vue";
import type { Ref } from "vue";
import { getLunaPreferences, updateLunaPreferences } from "~/composables/useApiRequest";
import { useClientSessionReady } from "~/composables/useClientLockState";
import { terminalPreferences } from "~/composables/useSettingManager";
import type { CommandLinePreferences } from "~/composables/useSettingManager";
import { useWebSessionLock } from "~/composables/useWebSessionLock";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { isDesktopRuntime } from "~/utils/runtime";

// One subscription per application window, shared by all terminal panes and settings controls.
export function useTerminalPreferenceSync(authReady: Ref<boolean>) {
  const user = useUserInfoStore();
  const clientReady = useClientSessionReady(() => user.currentAccountId);
  const web = isDesktopRuntime() ? null : useWebSessionLock().state;
  const { t } = useI18n();
  const { addErrorToast } = useErrorToast();
  const account = computed(() =>
    authReady.value && user.loggedIn
      ? JSON.stringify([user.currentSite, user.currentAccountId, user.currentUser?.userId])
      : ""
  );
  const ready = computed(() => clientReady.value && (!web || (web.value.ready && !web.value.locked)));
  let channel: BroadcastChannel | undefined;
  let refresh: ((invalidate?: boolean) => void) | undefined;

  // Only signal a change. Each window must read the preferences for its own authenticated user.
  if (typeof window !== "undefined" && window.BroadcastChannel) {
    try {
      channel = new BroadcastChannel("jumpserver:terminal-preferences");
      channel.onmessage = ({ data }) => {
        if (data === "changed") refresh?.(true);
      };
    } catch {
      // Storage-restricted browsers still refresh when the window becomes active.
    }
  }
  onScopeDispose(() => {
    channel?.close();
    terminalPreferences.values = {};
  });
  useEventListener("focus", () => refresh?.());
  useEventListener(
    () => globalThis.document,
    "visibilitychange",
    () => {
      if (document.visibilityState === "visible") refresh?.();
    }
  );

  watch(
    [account, ready],
    ([scope, unlocked], previous, onCleanup) => {
      if (scope !== previous?.[0]) terminalPreferences.values = {};
      if (!scope || !unlocked) return;

      let active = true;
      let revision = 0;
      let loading = false;
      let saving = false;
      let refreshAfterSave = false;
      let confirmed = terminalPreferences.values;
      let queued: CommandLinePreferences = {};

      onCleanup(() => {
        active = false;
        refresh = undefined;
        terminalPreferences.save = undefined;
        terminalPreferences.values = confirmed;
      });

      refresh = async (invalidate = false) => {
        if (saving) {
          refreshAfterSave = true;
          return;
        }
        if (loading && !invalidate) return;
        const request = ++revision;
        loading = true;
        try {
          const { command_line } = await getLunaPreferences();
          if (!active || request !== revision || !command_line) return;
          confirmed = command_line;
          terminalPreferences.values = confirmed;
        } catch {
          // Keep the last working settings. A preference read must not interrupt a connection.
        } finally {
          if (request === revision) loading = false;
        }
      };

      // Apply edits immediately, serialize writes and coalesce repeated font-size steps.
      terminalPreferences.save = async (changes) => {
        terminalPreferences.values = { ...terminalPreferences.values, ...changes };
        queued = { ...queued, ...changes };
        if (saving) return;
        saving = true;
        if (loading) {
          revision++;
          loading = false;
          refreshAfterSave = true;
        }
        while (Object.keys(queued).length) {
          const patch = queued;
          queued = {};
          try {
            // Core can return the pre-update object. Only the submitted fields were committed.
            await updateLunaPreferences({ command_line: patch });
            if (!active) return;
            confirmed = { ...confirmed, ...patch };
            channel?.postMessage("changed");
          } catch (error) {
            if (!active) return;
            terminalPreferences.values = { ...confirmed, ...queued };
            addErrorToast({ title: t("Common.OperationFailed"), error });
          }
        }
        saving = false;
        if (refreshAfterSave) {
          refreshAfterSave = false;
          refresh?.();
        }
      };
      refresh();
    },
    { immediate: true, flush: "sync" }
  );
}
