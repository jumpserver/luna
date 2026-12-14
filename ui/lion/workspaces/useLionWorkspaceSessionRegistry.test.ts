import type { LionWorkspaceSessionController } from "~/lion/workspaces/useLionWorkspaceSessionRegistry";
import type { WorkspacePane } from "~/composables/useWorkspaceTabs";
import { describe, expect, it } from "vitest";
import {
  closeLionUploads,
  getLionWorkspaceSession,
  registerLionWorkspaceSession,
  useLionUploadHistory
} from "~/lion/workspaces/useLionWorkspaceSessionRegistry";

describe("lion workspace session registry", () => {
  it("keeps only upload history on reconnect and leaves other panes running", () => {
    const pane = { id: "desktop" } as WorkspacePane;
    const history = useLionUploadHistory(pane);
    const other = useLionUploadHistory({ id: "other" } as WorkspacePane);
    const file = new File(["test"], "test.txt");
    history.value.push(
      { id: "done", name: file.name, status: "finished", file },
      { id: "current", name: file.name, status: "uploading", percentage: 25, file },
      { id: "next", name: file.name, status: "pending", file },
      { id: "failed", name: file.name, status: "error", error: "Permission denied" }
    );
    other.value.push({ id: "other", name: file.name, status: "uploading", file });

    closeLionUploads(history.value);
    expect(useLionUploadHistory(pane).value).toMatchObject([
      { status: "finished", size: 4, file: null },
      { status: "error", error: "endpoint_unavailable", percentage: 25, size: 4, file: null },
      { status: "error", error: "endpoint_unavailable", file: null },
      { status: "error", error: "Permission denied" }
    ]);
    expect(other.value[0]).toMatchObject({ status: "uploading", file });
    expect(useLionUploadHistory({ ...pane }).value).toEqual([]);
  });

  it("keeps a newer pane controller when an older registration is cleaned up", () => {
    const paneId = "pane:lion-registry-test";
    const first = {} as LionWorkspaceSessionController;
    const second = {} as LionWorkspaceSessionController;
    const unregisterFirst = registerLionWorkspaceSession(paneId, first);
    const unregisterSecond = registerLionWorkspaceSession(paneId, second);

    unregisterFirst();
    expect(getLionWorkspaceSession(paneId)).toBe(second);

    unregisterSecond();
    expect(getLionWorkspaceSession(paneId)).toBeNull();
  });
});
