import type { SftpFileEntry } from "#koko/composables/sftp/useSftpFileManager";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, reactive, ref } from "vue";
import {
  changedLineCounts,
  comparisonWindow,
  decodeText,
  encodeText,
  expectedLanguage,
  formatFileSize,
  joinPath,
  normalizePath,
  parentPath,
  pathHasPrefix,
  rewriteTreePaths
} from "#koko/components/SftpIde/sftpIdeShared";
import { useSftpIdeTree } from "#koko/components/SftpIde/useSftpIdeTree";
import { useSftpIdeWorkspace } from "#koko/components/SftpIde/useSftpIdeWorkspace";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubIdeAutoImports() {
  vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
  vi.stubGlobal("useToast", () => ({ add: vi.fn() }));
  vi.stubGlobal("useMediaQuery", () => ref(false));
  vi.stubGlobal("useEventListener", () => () => undefined);
  vi.stubGlobal("useDebounceFn", <T extends (...args: never[]) => unknown>(fn: T) => fn);
}

describe("sftpIdeShared", () => {
  it("joins, normalizes, and splits posix editor paths", () => {
    expect(joinPath("/home/user", "notes.txt")).toBe("/home/user/notes.txt");
    expect(joinPath("/home/user/", "notes.txt")).toBe("/home/user/notes.txt");
    expect(joinPath("/", "etc")).toBe("/etc");
    expect(normalizePath("")).toBe("/");
    expect(normalizePath("///")).toBe("/");
    expect(normalizePath("/home/user/")).toBe("/home/user");
    expect(normalizePath("/root/../etc/./nginx")).toBe("/etc/nginx");
    expect(parentPath("/home/user/notes.txt")).toBe("/home/user");
    expect(parentPath("/home/user/")).toBe("/home");
    expect(parentPath("/notes.txt")).toBe("/");
    expect(parentPath("/")).toBe("/");
    expect(pathHasPrefix("/etc", "/")).toBe(true);
    expect(pathHasPrefix("/", "/")).toBe(true);
    expect(pathHasPrefix("/root/app", "/root")).toBe(true);
    expect(pathHasPrefix("/root2", "/root")).toBe(false);
    expect(pathHasPrefix("/etc", "")).toBe(false);
  });

  it("rewrites tree keys and expanded paths on rename", () => {
    const rewritten = rewriteTreePaths(
      {
        "/a/b": { entries: [], loading: false, error: "" },
        "/a/b/x": { entries: [], loading: false, error: "" },
        "/a/d": { entries: [], loading: false, error: "" }
      },
      ["/a/b", "/a/b/x", "/a/d"],
      "/a/b",
      "/a/c"
    );
    expect(Object.keys(rewritten.tree).sort()).toEqual(["/a/c", "/a/c/x", "/a/d"]);
    expect([...rewritten.expanded].sort()).toEqual(["/a/c", "/a/c/x", "/a/d"]);
  });

  it("detects languages and formats sizes", () => {
    expect(expectedLanguage("main.ts")).toBe("typescript");
    expect(formatFileSize("1536")).toBe("1.5 KB");
  });

  it("round-trips utf-8 text with CRLF", () => {
    const encoded = encodeText("a\nb", "utf-8", "CRLF");
    expect([...encoded]).toEqual([...new TextEncoder().encode("a\r\nb")]);
    expect(decodeText(encoded.buffer)).toEqual({ content: "a\nb", encoding: "utf-8", lineEnding: "CRLF" });
  });

  it("windows a diff around the changed hunk", () => {
    const local = ["keep", "old", "tail"].join("\n");
    const remote = ["keep", "new", "tail"].join("\n");
    const window = comparisonWindow(local, remote);
    expect(window.local.map((line) => line.text)).toEqual(["keep", "old", "tail"]);
    expect(window.remote.find((line) => line.changed)?.text).toBe("new");
    expect(changedLineCounts(local, remote)).toEqual({ added: 1, removed: 1 });
  });
});

describe("sftp file editor directory navigation", () => {
  it("allows navigating up from an initial home directory to root and back", async () => {
    stubIdeAutoImports();
    const rootEntries: SftpFileEntry[] = [
      { name: "etc", size: "", perm: "drwxr-xr-x", mod_time: "", type: "directory", is_dir: true },
      { name: "root", size: "", perm: "drwx------", mod_time: "", type: "directory", is_dir: true }
    ];
    const homeEntries: SftpFileEntry[] = [
      { name: ".bashrc", size: "128", perm: "-rw-r--r--", mod_time: "", type: "file", is_dir: false }
    ];
    const etcEntries: SftpFileEntry[] = [
      { name: "hosts", size: "64", perm: "-rw-r--r--", mod_time: "", type: "file", is_dir: false }
    ];
    const listDirectory = vi.fn(async (path: string) => {
      if (path === "/") return rootEntries;
      if (path === "/root") return homeEntries;
      if (path === "/etc") return etcEntries;
      return [];
    });

    const scope = effectScope();
    const rootPath = ref("/root");
    const treeState = scope.run(() =>
      useSftpIdeTree({
        manager: {
          operations: {
            listDirectory,
            createFileAt: vi.fn(),
            createDirectoryAt: vi.fn(),
            renamePath: vi.fn(),
            downloadPath: vi.fn(),
            uploadFile: vi.fn()
          }
        },
        fileEditorSupported: ref(true),
        rootPath,
        activePath: ref(""),
        explorerRef: ref(null),
        editorLayout: ref(null),
        formatError: (cause) => String(cause),
        onOpenEntry: vi.fn(),
        onPinTab: vi.fn(),
        onCreatedFile: vi.fn(),
        onOpenToSide: vi.fn(),
        onRenamed: vi.fn(),
        onRequestDelete: vi.fn()
      })
    )!;

    treeState.explorerRootPath.value = "/root";
    treeState.selectedDirectory.value = "/root";
    treeState.expanded.value = new Set(["/root"]);
    treeState.tree.value = { "/root": { entries: homeEntries, loading: false, error: "", updatedAt: Date.now() } };

    expect(treeState.canGoToParent.value).toBe(true);
    expect(treeState.canRestoreDefaultRoot.value).toBe(false);

    const rootDirEntry: SftpFileEntry = { name: "/root", size: "", perm: "", mod_time: "", type: "", is_dir: true };
    treeState.openContextMenu(rootDirEntry, "/root", new MouseEvent("contextmenu"));
    expect(treeState.contextMenuItems.value.map((item) => item.label)).toContain("koko.sftpEditor.goToParentDirectory");
    expect(treeState.contextMenuItems.value.map((item) => item.label)).not.toContain(
      "koko.sftpEditor.setAsRootDirectory"
    );

    treeState.goToParentDirectory();
    await vi.waitFor(() => expect(treeState.tree.value["/"]?.entries).toHaveLength(2));

    expect(treeState.explorerRootPath.value).toBe("/");
    expect(treeState.canGoToParent.value).toBe(false);
    expect(treeState.canRestoreDefaultRoot.value).toBe(true);
    expect(treeState.expanded.value.has("/")).toBe(true);
    expect(treeState.expanded.value.has("/root")).toBe(true);

    treeState.openContextMenu({ ...rootDirEntry, name: "/" }, "/", new MouseEvent("contextmenu"));
    expect(treeState.contextMenuItems.value.map((item) => item.label)).toContain(
      "koko.sftpEditor.restoreRootDirectory"
    );
    expect(treeState.contextMenuItems.value.map((item) => item.label)).not.toContain(
      "koko.sftpEditor.goToParentDirectory"
    );

    treeState.setExplorerRoot("/etc");
    await vi.waitFor(() => expect(treeState.tree.value["/etc"]?.entries).toHaveLength(1));
    expect(treeState.explorerRootPath.value).toBe("/etc");
    expect(treeState.canGoToParent.value).toBe(true);
    expect(treeState.canRestoreDefaultRoot.value).toBe(true);

    treeState.setExplorerRoot("/home/user/logs ");
    expect(listDirectory).toHaveBeenLastCalledWith("/home/user/logs ", { background: true });

    treeState.restoreExplorerRoot();
    expect(treeState.explorerRootPath.value).toBe("/root");
    expect(treeState.canGoToParent.value).toBe(true);
    expect(treeState.canRestoreDefaultRoot.value).toBe(false);
    scope.stop();
  });

  it.each(["/", "/home/user/logs "])("restores the saved explorer root %j", async (savedRoot) => {
    const child = joinPath(savedRoot, "etc");
    stubIdeAutoImports();
    const loadDirectory = vi.fn();
    const rootPath = ref("/root");
    const explorerRootPath = ref("/root");
    const selectedDirectory = ref("/root");
    const expanded = ref(new Set(["/root"]));
    const tree = ref({});

    const scope = effectScope();
    const workspace = scope.run(() =>
      useSftpIdeWorkspace({
        manager: { operations: { listDirectory: vi.fn(async () => []) } },
        drafts: {
          save: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
          list: vi.fn(async () => []),
          saveWorkspace: vi.fn(async () => undefined),
          loadWorkspace: vi.fn(async () => ({
            rootPath: "/root",
            explorerRootPath: savedRoot,
            tabs: [],
            activePane: "left" as const,
            paneActivePaths: { left: "", right: "" },
            splitOpen: false,
            splitRatio: 50,
            explorerWidth: 280,
            expanded: [savedRoot, child],
            treeIncludesRoot: true,
            selectedDirectory: child,
            directories: [],
            recentlyClosed: [],
            updatedAt: Date.now()
          }))
        },
        rootPath,
        tabs: ref([]),
        activePath: ref(""),
        paneActivePaths: reactive({ left: "", right: "" }),
        activePane: ref("left" as const),
        splitOpen: ref(false),
        splitRatio: ref(50),
        paneTabs: () => [],
        createEditorTab: vi.fn(),
        focusPane: vi.fn(),
        recentlyClosed: ref([]),
        tree,
        expanded,
        explorerRootPath,
        selectedDirectory,
        explorerWidth: ref(280),
        loadDirectory,
        dirtyTabs: ref([]) as never
      })
    )!;

    await workspace.restoreEditorState();

    expect(explorerRootPath.value).toBe(savedRoot);
    expect(selectedDirectory.value).toBe(child);
    expect(expanded.value).toEqual(new Set([savedRoot, child]));
    expect(loadDirectory).toHaveBeenCalledWith(savedRoot);
    scope.stop();
  });
});
