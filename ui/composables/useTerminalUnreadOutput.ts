import { shallowRef } from "vue";

// Module state: the host adapter records output and the tab header reads it. Holds pane ids only, never output.
const unreadPaneIds = shallowRef<ReadonlySet<string>>(new Set());

export const hasUnreadTerminalOutput = (paneId: string) => unreadPaneIds.value.has(paneId);

export function markTerminalOutputUnread(paneId: string) {
  if (!unreadPaneIds.value.has(paneId)) unreadPaneIds.value = new Set([...unreadPaneIds.value, paneId]);
}

export function markTerminalOutputRead(paneIds: Iterable<string>) {
  const read = new Set(paneIds);
  if (![...unreadPaneIds.value].some((id) => read.has(id))) return;
  unreadPaneIds.value = new Set([...unreadPaneIds.value].filter((id) => !read.has(id)));
}

export function clearTerminalUnreadOutput() {
  if (unreadPaneIds.value.size) unreadPaneIds.value = new Set();
}
