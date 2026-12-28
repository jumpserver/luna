import { useWebSocket } from "@vueuse/core";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";

import { apiRequest } from "~/composables/useApiRequest";
import { withWebSitePrefix } from "~/utils/runtime";

interface SiteMessage {
  id: string;
  date_created: string;
  has_read: boolean;
  content: { subject: string; message: string; display_mode?: string };
}

const path = "/api/v1/notifications/site-messages/";
const pageSize = 15;

function isUnread(msg: SiteMessage | undefined): msg is SiteMessage {
  return (
    !!msg &&
    typeof msg.id === "string" &&
    !!msg.id &&
    !msg.has_read &&
    typeof msg.content?.subject === "string" &&
    typeof msg.content.message === "string"
  );
}

export function useSiteMessages(refreshSession: () => Promise<void>, onReadError: (error: unknown) => void) {
  const open = ref(false);
  const count = ref(0);
  const page = ref(1);
  const messages = shallowRef<SiteMessage[]>([]);
  const loading = ref(false);
  const failed = ref(false);
  const saving = ref(false);
  const disconnects = ref(0);
  const reconnecting = computed(() => disconnects.value >= 3);
  const selected = shallowRef<SiteMessage>();
  const pending = shallowRef<SiteMessage[]>([]);
  const seen = new Set<string>();
  // A push opens over the drawer, but never replaces a detail already being read.
  const detail = computed(() => selected.value ?? pending.value[0]);
  let revision = 0;
  let pushRevision = 0;
  let disposed = false;
  onScopeDispose(() => {
    disposed = true;
    revision++;
  });

  async function load(target = page.value): Promise<void> {
    page.value = target;
    const request = ++revision;
    const snapshot = pushRevision;
    loading.value = true;
    failed.value = false;
    try {
      const data = await apiRequest<{ count: number; results: SiteMessage[] }>({
        method: "GET",
        path,
        query: { has_read: false, limit: pageSize, offset: (target - 1) * pageSize },
        timeoutMs: 10000
      });
      if (request !== revision) return;
      // A slow list response must not undo a newer badge or dismiss its popup.
      if (snapshot === pushRevision) updateCount(data.count);
      const last = Math.max(1, Math.ceil(data.count / pageSize));
      if (target > last) return load(last);
      messages.value = data.results.filter(isUnread);
    } catch {
      if (request === revision) failed.value = true;
    } finally {
      if (request === revision) loading.value = false;
    }
  }

  function updateCount(total: number) {
    count.value = total;
    if (!total) pending.value = [];
  }

  watch(open, (value) => {
    if (value) void load();
    else {
      revision++;
      messages.value = [];
      loading.value = false;
    }
  });

  const endpoint = new URL(withWebSitePrefix("/ws/notifications/site-msg/"), window.location.origin);
  endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
  const { ws } = useWebSocket(endpoint.href, {
    autoReconnect: { delay: (attempt) => Math.min(1000 * 2 ** (attempt - 1), 30000) },
    onConnected() {
      disconnects.value = 0;
    },
    onDisconnected(socket, event) {
      if (disposed || socket !== ws.value) return;
      disconnects.value++;
      if (event.code === 1008) void refreshSession().catch(() => {});
    },
    onMessage(socket, event) {
      if (disposed || socket !== ws.value) return;
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (Number.isSafeInteger(data?.unread_count) && data.unread_count >= 0) {
        // Update the badge without moving the list under the pointer.
        pushRevision++;
        updateCount(data.unread_count);
      }
      const msg = data?.site_msg;
      if (data?.type !== "display" || !isUnread(msg) || msg.content.display_mode !== "popup" || seen.has(msg.id))
        return;
      seen.add(msg.id);
      pending.value = [...pending.value, msg];
    }
  });

  function showMessage(msg: SiteMessage) {
    // REST rows omit display_mode. A late socket snapshot can still include this id.
    seen.add(msg.id);
    pending.value = pending.value.filter((item) => item.id !== msg.id);
    selected.value = msg;
  }

  function dismiss() {
    if (selected.value) selected.value = undefined;
    else pending.value = pending.value.slice(1);
  }

  async function markRead(target: SiteMessage | "all", keepalive = false) {
    if (saving.value) return false;
    saving.value = true;
    const previousCount = count.value;
    const queued = new Set(pending.value);
    try {
      await apiRequest({
        method: "PATCH",
        keepalive,
        path: path + (target === "all" ? "mark-as-read-all/" : "mark-as-read/"),
        body: target === "all" ? {} : { ids: [target.id] },
        timeoutMs: 10000
      });
      if (disposed) return false;
      if (target === "all") {
        // A later push may have arrived while the PATCH was in flight.
        pending.value = pending.value.filter((msg) => !queued.has(msg));
        selected.value = undefined;
        count.value = pending.value.length;
      } else {
        if (selected.value?.id === target.id) selected.value = undefined;
        pending.value = pending.value.filter((item) => item.id !== target.id);
        seen.add(target.id);
        if (count.value === previousCount && count.value > 0) count.value--;
      }
      await load();
      return true;
    } catch (error) {
      if (!disposed) onReadError(error);
      return false;
    } finally {
      saving.value = false;
    }
  }

  return {
    open,
    count,
    page,
    pageSize,
    messages,
    loading,
    failed,
    reconnecting,
    saving,
    detail,
    load,
    showMessage,
    dismiss,
    markRead
  };
}
