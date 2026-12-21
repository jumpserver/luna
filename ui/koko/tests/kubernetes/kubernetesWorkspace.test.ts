import { describe, expect, it } from "vitest";
import kubernetesWorkspace from "../../workspaces/KubernetesWorkspace.vue?raw";

describe("kubernetes workspace click typing", () => {
  it("enables drag reordering on the terminal tab strip", () => {
    const strip = kubernetesWorkspace.match(/<WorkspaceSubTabStrip\b[\s\S]*?\/>/)?.[0];
    expect(strip).toContain("reorderable");
    expect(strip).toContain('@reorder="reorderTabs"');
  });

  it("wraps UButton assignment clicks so they do not return boolean", () => {
    expect(kubernetesWorkspace).toContain('@click="void (resourceTreeOpen = false)"');
    expect(kubernetesWorkspace).toContain('@click="void (resourceTreeOpen = true)"');
  });

  it("hides the idle empty placeholder while the connection progress overlay is showing", () => {
    expect(kubernetesWorkspace).toContain('v-if="!terminalTabs.length && !connectingOverlay"');
    expect(kubernetesWorkspace).toContain("koko.kubernetes.empty");
  });

  it("keeps the themed terminal edge-to-edge with FitAddon-aware text spacing", () => {
    expect(kubernetesWorkspace).toMatch(
      /\.kubernetes-terminal :deep\(\.terminal\)\s*\{[^}]*height:\s*100%;[^}]*padding:\s*8px 2px 4px 8px;/
    );
    expect(kubernetesWorkspace).not.toMatch(/\.xterm-scrollable-element\s*\{[^}]*padding:/);
    expect(kubernetesWorkspace).not.toContain("background-color: transparent !important");
  });

  it("uses the shared Windows Terminal Ctrl+C copy/interrupt handler", () => {
    expect(kubernetesWorkspace).toContain("createTerminalCopyInterruptHandler");
    expect(kubernetesWorkspace).toContain("clearSelection: () => terminal.clearSelection()");
  });

  it("marks post-connection protocol and transport failures as dismissible", () => {
    expect(kubernetesWorkspace).toContain("const connectorConnected = ref(false)");
    expect(kubernetesWorkspace).toContain("{ dismissible: connectorConnected.value }");
    expect(kubernetesWorkspace).toContain("const stopFailureListener = terminalSocket.onFailure((failure) =>");
  });

  it("reports virtual keyboard input to the terminal alarm detector", () => {
    expect(kubernetesWorkspace).toContain("noteAlarmInput: alarms?.noteInput");
    expect(kubernetesWorkspace).toContain("terminals.get(item.id)?.noteAlarmInput?.(data);");
  });
});
