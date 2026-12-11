import { createGlobalState, useLocalStorage } from "@vueuse/core";
import type { AgentApprovalMode } from "#koko/composables/agent/types";

const storageOptions = { writeDefaults: false };

export const useAiPreferences = createGlobalState(() => ({
  enabled: useLocalStorage("jumpserver-client:ai-enabled", true, storageOptions),
  commandCompletion: useLocalStorage("jumpserver-client:ai-command-completion", true, storageOptions),
  approvalMode: useLocalStorage<AgentApprovalMode>("jumpserver-client:ai-default-approval", "auto", storageOptions),
  executionMode: useLocalStorage<"auto" | "pty" | "background">(
    "jumpserver-client:ai-default-terminal-execution",
    "auto",
    storageOptions
  )
}));
