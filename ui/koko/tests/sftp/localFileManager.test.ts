import { beforeEach, describe, expect, it, vi } from "vitest";
import { computed } from "vue";
import type { KokoLocalFileInfo } from "#koko/host";
import { sortFileEntries } from "#koko/composables/sftp/file-manager/filePresentation";
import { useSftpPaneSelection } from "#koko/composables/sftp/file-manager/useSftpPaneSelection";

const info: KokoLocalFileInfo = {
  isFile: true,
  isDirectory: false,
  size: 4,
  mtime: new Date("2026-08-17T08:00:00Z")
};
const file = (name: string) => ({ name, isDirectory: false });

const localFiles = {
  isAvailable: vi.fn(() => true),
  homeDir: vi.fn(async () => "/Users/op"),
  desktopDir: vi.fn(async () => "/Users/op/Desktop"),
  downloadDir: vi.fn(async () => "/Users/op/Downloads"),
  join: vi.fn(async (left: string, right: string) => `${left.replace(/\/$/, "")}/${right}`),
  dirname: vi.fn(async (path: string) => path.replace(/\/[^/]+$/, "") || "/"),
  readDir: vi.fn(async (_path: string) => [file("notes.txt")]),
  stat: vi.fn(),
  statBatch: vi.fn(
    async (_path: string, names: string[]): Promise<(KokoLocalFileInfo | null)[]> => names.map(() => info)
  ),
  rename: vi.fn(async () => undefined),
  mkdir: vi.fn(async () => undefined),
  remove: vi.fn(async () => undefined),
  readFile: vi.fn(async () => new Uint8Array()),
  writeFile: vi.fn(async () => undefined),
  startAccessingSecurityScopedResource: vi.fn(async () => undefined),
  stopAccessingSecurityScopedResource: vi.fn(async () => undefined),
  chooseFolder: vi.fn(async (): Promise<string | null> => null),
  revealItemInDir: vi.fn(async () => undefined)
};

vi.mock("#koko/host", () => ({
  useKokoHostAdapter: () => ({ localFiles })
}));

const { useLocalFileManager } = await import("#koko/composables/sftp/file-manager/useLocalFileManager");
const onPermissionRequired = vi.fn();
const createManager = () => useLocalFileManager({ translate: (key) => key, onPermissionRequired });

describe("local file manager", () => {
  beforeEach(() => {
    for (const value of Object.values(localFiles)) value.mockReset();
    onPermissionRequired.mockClear();
  });

  it("lists the home directory and renames a file through the host adapter", async () => {
    const manager = createManager();
    await manager.list();

    expect(manager.currentPath.value).toBe("/Users/op");
    expect(manager.entries.value.map((entry) => entry.name)).toEqual(["notes.txt"]);
    expect(localFiles.readDir).toHaveBeenCalledWith("/Users/op");

    localFiles.readDir.mockResolvedValue([{ name: "hello.txt", isDirectory: false }]);
    await manager.renameEntry(manager.entries.value[0]!, "hello.txt");

    expect(localFiles.rename).toHaveBeenCalledWith("/Users/op/notes.txt", "/Users/op/hello.txt");
    expect(manager.entries.value.map((entry) => entry.name)).toEqual(["hello.txt"]);
  });

  it("keeps the latest directory, scope and rows when an older read finishes last", async () => {
    const manager = createManager();
    const slow = Promise.withResolvers<ReturnType<typeof file>[]>();
    localFiles.readDir.mockReturnValueOnce(slow.promise);
    const first = manager.goToPath("/slow");
    await vi.waitFor(() => expect(localFiles.readDir).toHaveBeenCalledWith("/slow"));
    await manager.goToPath("/fast");
    slow.resolve([file("old")]);
    await first;
    expect(manager.currentPath.value).toBe("/fast");
    expect(manager.rootPath.value).toBe("/fast");
    expect(manager.entries.value.map((entry) => entry.name)).toEqual(["notes.txt"]);
    expect(localFiles.statBatch).toHaveBeenCalledTimes(1);
    expect(localFiles.stopAccessingSecurityScopedResource).toHaveBeenCalledWith("/slow");
    expect(localFiles.stopAccessingSecurityScopedResource).not.toHaveBeenCalledWith("/fast");
  });

  it("ignores obsolete errors and only ends loading for the latest refresh", async () => {
    const manager = createManager();
    await manager.list();
    const slow = Promise.withResolvers<ReturnType<typeof file>[]>();
    const latest = Promise.withResolvers<ReturnType<typeof file>[]>();
    localFiles.readDir.mockReturnValueOnce(slow.promise).mockReturnValueOnce(latest.promise);
    const first = manager.list();
    await vi.waitFor(() => expect(localFiles.readDir).toHaveBeenCalledTimes(2));
    const last = manager.list();
    slow.reject(new Error("permission denied"));
    await first;
    expect(manager.loading.value).toBe(true);
    expect(manager.error.value).toBe("");
    expect(onPermissionRequired).not.toHaveBeenCalled();
    latest.resolve([file("new")]);
    await last;
    expect(manager.loading.value).toBe(false);
    expect(manager.entries.value[0]?.name).toBe("new");
    localFiles.readDir.mockRejectedValueOnce(new Error("permission denied"));
    await manager.goToPath("/denied");
    expect(onPermissionRequired).toHaveBeenCalledOnce();
    expect(manager.rootPath.value).toBe("/Users/op");
    expect(manager.entries.value[0]?.name).toBe("new");
  });

  it("claims navigation before resolving a child path, home or folder selection", async () => {
    const manager = createManager();
    await manager.list();
    const join = Promise.withResolvers<string>();
    const home = Promise.withResolvers<string>();
    const pick = Promise.withResolvers<string>();
    localFiles.join.mockReturnValueOnce(join.promise);
    localFiles.homeDir.mockReturnValueOnce(home.promise);
    localFiles.chooseFolder.mockReturnValueOnce(pick.promise);
    const child = manager.changeDirectory({ ...manager.entries.value[0]!, name: "sub", is_dir: true });
    const reset = manager.resetToDefaultRoot();
    const choose = manager.chooseFolder();
    await manager.goToPath("/latest");
    join.resolve("/Users/op/sub");
    home.resolve("/home");
    pick.resolve("/picked");
    expect(await choose).toBe(false);
    expect(await reset).toBe(false);
    await child;
    expect(manager.currentPath.value).toBe("/latest");
    expect(localFiles.readDir).toHaveBeenCalledTimes(2);
  });

  it("does not let background transfer refreshes undo a pending navigation", async () => {
    const manager = createManager();
    await manager.list();
    const next = manager.goToPath("/target");
    await Promise.all([manager.refresh(), manager.refresh()]);
    await next;
    expect(manager.currentPath.value).toBe("/target");
    expect(localFiles.readDir.mock.calls.map(([path]) => path)).toEqual(["/Users/op", "/target", "/target"]);
  });

  it("keeps both rename paths in the original directory when navigation changes during join", async () => {
    const manager = createManager();
    await manager.list();
    const source = Promise.withResolvers<string>();
    localFiles.join.mockReturnValueOnce(source.promise);
    const rename = manager.renameEntry(manager.entries.value[0]!, "renamed.txt");
    await manager.goToPath("/other");
    source.resolve("/Users/op/notes.txt");
    await rename;
    expect(localFiles.rename).toHaveBeenCalledWith("/Users/op/notes.txt", "/Users/op/renamed.txt");
    expect(manager.currentPath.value).toBe("/other");
  });

  it("finishes a partial listing when the folder picker is cancelled", async () => {
    const manager = createManager();
    const delayed = Promise.withResolvers<KokoLocalFileInfo[]>();
    const items = Array.from({ length: 201 }, (_, index) => file(String(index)));
    localFiles.readDir.mockResolvedValue(items);
    localFiles.statBatch
      .mockResolvedValueOnce(items.slice(0, 200).map(() => info))
      .mockReturnValueOnce(delayed.promise);
    const first = manager.list();
    await vi.waitFor(() => expect(manager.entries.value).toHaveLength(200));
    expect(await manager.chooseFolder()).toBe(false);
    delayed.reject(new Error("permission denied"));
    await first;
    expect(manager.entries.value).toHaveLength(201);
    expect(onPermissionRequired).not.toHaveBeenCalled();
    expect(manager.loading.value).toBe(false);
  });

  it("releases a late scope without touching the current one", async () => {
    const manager = createManager();
    const starting = Promise.withResolvers<undefined>();
    localFiles.startAccessingSecurityScopedResource.mockReturnValueOnce(starting.promise);
    const first = manager.goToPath("/previous");
    await vi.waitFor(() => expect(localFiles.startAccessingSecurityScopedResource).toHaveBeenCalledOnce());
    await manager.goToPath("/current");
    starting.resolve(undefined);
    await first;
    expect(localFiles.stopAccessingSecurityScopedResource.mock.calls).toEqual([["/previous"]]);
    expect(localFiles.readDir.mock.calls).toEqual([["/current"]]);
    manager.dispose();
    expect(localFiles.stopAccessingSecurityScopedResource).toHaveBeenLastCalledWith("/current");
  });

  it("stops after an in-flight batch on disposal, without publishing stale rows", async () => {
    const manager = createManager();
    const batch = Promise.withResolvers<KokoLocalFileInfo[]>();
    localFiles.readDir.mockResolvedValueOnce(Array.from({ length: 401 }, (_, i) => file(String(i))));
    localFiles.statBatch.mockReturnValueOnce(batch.promise);
    const listing = manager.list();
    await vi.waitFor(() => expect(localFiles.statBatch).toHaveBeenCalledOnce());
    manager.dispose();
    batch.resolve(Array.from({ length: 200 }, () => info));
    await listing;
    expect(manager.entries.value).toEqual([]);
    expect(localFiles.statBatch).toHaveBeenCalledOnce();
    expect(localFiles.stopAccessingSecurityScopedResource).toHaveBeenCalledWith("/Users/op");
  });

  it.each(["Shift+click", "Shift+ArrowDown"])(
    "keeps the %s deletion range on the same files after a batch reorders rows",
    async (gesture) => {
      const manager = createManager();
      const visibleEntries = computed(() => sortFileEntries(manager.entries.value, "name", "asc"));
      const selection = useSftpPaneSelection({ visibleEntries });
      const second = Promise.withResolvers<KokoLocalFileInfo[]>();
      const files = Array.from({ length: 200 }, (_, index) => file(`f${index}`));
      localFiles.readDir.mockResolvedValueOnce([...files, { name: "zzz", isDirectory: true }]);
      localFiles.statBatch.mockResolvedValueOnce(files.map(() => info)).mockReturnValueOnce(second.promise);

      const listing = manager.list();
      await vi.waitFor(() => expect(visibleEntries.value).toHaveLength(200));
      selection.selectEntry(visibleEntries.value[0]!);
      second.resolve([{ ...info, isFile: false, isDirectory: true }]);
      await listing;
      expect(visibleEntries.value.slice(0, 3).map((entry) => entry.name)).toEqual(["zzz", "f0", "f1"]);

      if (gesture === "Shift+click")
        selection.selectEntry(visibleEntries.value[2]!, { shiftKey: true, ctrlKey: false, metaKey: false });
      else selection.moveSelection(1, true);
      expect(selection.selectedEntries.value.map((entry) => entry.name)).toEqual(["f0", "f1"]);
      await Promise.all(selection.selectedEntries.value.map(manager.removeEntry));
      expect(localFiles.remove.mock.calls).toEqual([["/Users/op/f0"], ["/Users/op/f1"]]);
    }
  );

  it("shows the first batch early and uses 51 listing calls for 10,000 entries", async () => {
    const manager = createManager();
    const second = Promise.withResolvers<KokoLocalFileInfo[]>();
    const items = Array.from({ length: 10000 }, (_, i) => file(String(i)));
    items[0]!.isDirectory = true;
    localFiles.readDir.mockResolvedValueOnce(items);
    localFiles.statBatch
      .mockResolvedValueOnce([null, ...Array.from({ length: 199 }, () => info)])
      .mockReturnValueOnce(second.promise);
    const listing = manager.list();
    await vi.waitFor(() => expect(manager.entries.value).toHaveLength(200));
    expect(manager.loading.value).toBe(true);
    expect(manager.entries.value[0]).toMatchObject({ is_dir: true, size: "", mod_time: "" });
    second.resolve(Array.from({ length: 200 }, () => info));
    await listing;
    expect(manager.entries.value).toHaveLength(10000);
    expect(manager.entries.value.at(-1)).toMatchObject({
      name: "9999",
      size: "4",
      mod_time: info.mtime?.toISOString()
    });
    expect(localFiles.readDir).toHaveBeenCalledOnce();
    expect(localFiles.statBatch).toHaveBeenCalledTimes(50);
    expect(localFiles.join).not.toHaveBeenCalled();
    expect(localFiles.stat).not.toHaveBeenCalled();
  });
});
