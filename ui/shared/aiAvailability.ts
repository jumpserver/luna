import { computed, readonly, shallowRef } from "vue";

import { useAiPreferences } from "./aiPreferences";

const serverEnabled = shallowRef(false);
export const serverWorkspaceAiEnabled = readonly(serverEnabled);
export const workspaceAiEnabled = computed(() => serverEnabled.value && useAiPreferences().enabled.value);
export function setWorkspaceAiEnabled(value: boolean) {
  serverEnabled.value = value;
}
