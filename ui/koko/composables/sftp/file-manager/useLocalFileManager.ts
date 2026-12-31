import type { SftpFileEntry } from "#koko/composables/sftp/useSftpFileManager";
import { useKokoHostAdapter } from "#koko/host";

const LOCAL_ROOT_STORAGE_KEY = "jumpserver-client:file-manager-local-root";
const METADATA_BATCH_SIZE = 200;

interface UseLocalFileManagerOptions {
  translate: (key: string) => string;
  onPermissionRequired?: () => void;
}

export function useLocalFileManager(options: UseLocalFileManagerOptions) {
  const { localFiles } = useKokoHostAdapter();
  const entries = shallowRef<SftpFileEntry[]>([]);
  const currentPath = ref("");
  const rootPath = ref("");
  const loading = ref(true);
  const error = ref("");
  let activeScopedPath = "";
  let navigation = 0;
  let disposed = false;
  let refreshPending = false;
  const quickPaths = ref<Array<{ key: string; label: string; path: string; icon: string }>>([]);

  const isPermissionError = computed(() =>
    /forbidden path|not allowed on the scope|permission|operation not permitted/i.test(error.value)
  );

  function loadSavedRoot(): string {
    if (!import.meta.client) return "";
    return globalThis.localStorage?.getItem(LOCAL_ROOT_STORAGE_KEY)?.trim() || "";
  }

  function saveRoot(path: string): void {
    if (!import.meta.client) return;
    globalThis.localStorage?.setItem(LOCAL_ROOT_STORAGE_KEY, path);
  }

  async function releaseSecurityScope(targetPath: string): Promise<void> {
    if (!targetPath) return;
    try {
      await localFiles.stopAccessingSecurityScopedResource(targetPath);
    } catch {
      // Scope release is best-effort during teardown and root changes.
    }
  }

  function dispose(): void {
    disposed = true;
    navigation++;
    void releaseSecurityScope(activeScopedPath);
    activeScopedPath = "";
  }

  async function refreshQuickPaths(): Promise<void> {
    if (!localFiles.isAvailable()) {
      quickPaths.value = [];
      return;
    }
    try {
      const [home, desktop, download] = await Promise.all([
        localFiles.homeDir().catch(() => ""),
        localFiles.desktopDir().catch(() => ""),
        localFiles.downloadDir().catch(() => "")
      ]);
      const next: typeof quickPaths.value = [];
      if (home)
        next.push({
          key: "home",
          label: options.translate("koko.localFile.quickHome"),
          path: home,
          icon: "i-lucide-house"
        });
      if (desktop)
        next.push({
          key: "desktop",
          label: options.translate("koko.localFile.quickDesktop"),
          path: desktop,
          icon: "i-lucide-monitor"
        });
      if (download)
        next.push({
          key: "download",
          label: options.translate("koko.localFile.quickDownload"),
          path: download,
          icon: "i-lucide-download"
        });
      if (!disposed) quickPaths.value = next;
    } catch {
      if (!disposed) quickPaths.value = [];
    }
  }

  async function loadDirectory(request: number, root: string, targetPath: string): Promise<boolean> {
    let acquiredScope = "";
    if (root !== activeScopedPath) {
      try {
        await localFiles.startAccessingSecurityScopedResource(root);
        acquiredScope = root;
      } catch {
        // Some desktop builds don't expose security-scoped access.
      }
    }

    function commit(next: SftpFileEntry[]) {
      if (activeScopedPath !== root) {
        void releaseSecurityScope(activeScopedPath);
        activeScopedPath = acquiredScope;
        acquiredScope = "";
      }
      if (rootPath.value !== root) saveRoot(root);
      rootPath.value = root;
      currentPath.value = targetPath;
      entries.value = next;
    }

    try {
      if (request !== navigation) return false;
      const items = await localFiles.readDir(targetPath);
      if (request !== navigation) return false;
      const rows: SftpFileEntry[] = [];
      if (targetPath !== root) {
        rows.push({ name: "..", size: "", perm: "", mod_time: "", type: "", is_dir: true });
      }
      for (let offset = 0; offset < items.length; offset += METADATA_BATCH_SIZE) {
        const batch = items.slice(offset, offset + METADATA_BATCH_SIZE);
        const metadata = await localFiles.statBatch(
          targetPath,
          batch.map((item) => item.name)
        );
        if (request !== navigation) return false;
        batch.forEach((item, index) => {
          const info = metadata[index];
          rows.push({
            name: item.name,
            size: info?.isFile ? String(info.size) : "",
            perm: "",
            mod_time: info?.mtime?.toISOString() || "",
            type: "",
            is_dir: info?.isDirectory ?? item.isDirectory
          });
        });
        // Paint the first batch early, without sorting the growing list on every batch.
        if (offset === 0 && items.length > METADATA_BATCH_SIZE && currentPath.value !== targetPath) {
          commit(rows.slice());
        }
      }
      commit(rows);
      return true;
    } finally {
      // The first published batch takes ownership of the scope.
      if (acquiredScope) void releaseSecurityScope(acquiredScope);
    }
  }

  async function finishNavigation(): Promise<void> {
    loading.value = false;
    if (!refreshPending) return;
    refreshPending = false;
    if (!error.value) await list();
  }

  async function navigate(
    resolvePath: () => string | null | Promise<string | null>,
    replaceRoot = false
  ): Promise<boolean> {
    if (disposed || !localFiles.isAvailable()) return false;
    // Claim the intent before dirname, join, homeDir or a folder picker can yield.
    const interrupted = navigation > 0 && loading.value;
    const request = ++navigation;
    loading.value = true;
    try {
      const requested = await resolvePath();
      if (request !== navigation) return false;
      if (requested === null) {
        // A cancelled picker can interrupt a directory after only its first batch.
        refreshPending ||= interrupted;
        return false;
      }
      error.value = "";
      const root = replaceRoot ? requested : rootPath.value || loadSavedRoot() || (await localFiles.homeDir());
      if (request !== navigation || !root) return false;
      const targetPath = requested || currentPath.value || root;
      return await loadDirectory(request, root, targetPath);
    } catch (cause) {
      if (request !== navigation) return false;
      error.value = cause instanceof Error ? cause.message : String(cause);
      if (isPermissionError.value) options.onPermissionRequired?.();
      return false;
    } finally {
      if (request === navigation) await finishNavigation();
    }
  }

  async function list(path = ""): Promise<void> {
    await navigate(() => path);
  }

  async function refresh(): Promise<void> {
    // A completed transfer should not navigate back to the previously displayed directory.
    if (disposed) return;
    if (loading.value && navigation) refreshPending = true;
    else await list();
  }

  async function entryPath(entry: SftpFileEntry): Promise<string> {
    return localFiles.join(currentPath.value, entry.name);
  }

  async function changeDirectory(entry: SftpFileEntry): Promise<void> {
    await navigate(() => (entry.name === ".." ? localFiles.dirname(currentPath.value) : entryPath(entry)));
  }

  async function goToPath(target: string): Promise<void> {
    if (!target || (target === currentPath.value && !loading.value && !error.value)) return;
    await navigate(() => target, true);
  }

  async function readFile(entry: SftpFileEntry, targetPath?: string): Promise<Blob> {
    const fullPath = targetPath || (await entryPath(entry));
    return new Blob([await localFiles.readFile(fullPath)]);
  }

  async function uploadBlob(fileName: string, blob: Blob, targetPath?: string): Promise<void> {
    const fullPath = targetPath || (await localFiles.join(currentPath.value, fileName));
    await localFiles.writeFile(fullPath, new Uint8Array(await blob.arrayBuffer()));
    await refresh();
  }

  async function createDirectory(name: string): Promise<void> {
    await localFiles.mkdir(await localFiles.join(currentPath.value, name));
    await refresh();
  }

  async function createFileAt(name: string): Promise<void> {
    await uploadBlob(name, new Blob([""]));
  }

  async function renameEntry(entry: SftpFileEntry, nextName: string): Promise<void> {
    const [source, destination] = await Promise.all([entryPath(entry), localFiles.join(currentPath.value, nextName)]);
    await localFiles.rename(source, destination);
    await refresh();
  }

  async function removeEntry(entry: SftpFileEntry): Promise<void> {
    const fullPath = await entryPath(entry);
    if (entry.is_dir) await localFiles.remove(fullPath, { recursive: true });
    else await localFiles.remove(fullPath);
  }

  async function uploadFromEvent(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files || [])];
    input.value = "";
    for (const file of files) await uploadBlob(file.name, file);
  }

  async function chooseFolder(): Promise<boolean> {
    return navigate(async () => {
      const selected = await localFiles.chooseFolder(options.translate("koko.localFile.chooseFolder"));
      return typeof selected === "string" && selected ? selected : null;
    }, true);
  }

  async function resetToDefaultRoot(): Promise<boolean> {
    return navigate(() => localFiles.homeDir(), true);
  }

  async function revealInSystem(entry?: SftpFileEntry | null): Promise<void> {
    if (!localFiles.isAvailable()) return;
    const target = entry && entry.name !== ".." ? await entryPath(entry) : currentPath.value;
    await localFiles.revealItemInDir(target);
  }

  return {
    entries,
    currentPath,
    rootPath,
    loading,
    error,
    quickPaths,
    isPermissionError,
    list,
    refresh,
    changeDirectory,
    goToPath,
    readFile,
    uploadBlob,
    createDirectory,
    createFileAt,
    renameEntry,
    removeEntry,
    uploadFromEvent,
    chooseFolder,
    resetToDefaultRoot,
    revealInSystem,
    refreshQuickPaths,
    dispose
  };
}
