import type { SftpFileEntry, useSftpFileManager } from "#koko/composables/sftp/useSftpFileManager";
import { useLocalStorage } from "@vueuse/core";
import { joinSftpPath } from "#koko/composables/sftp/core/codec";
import { sftpOperationErrorMessage } from "#koko/composables/sftp/protocol";
import { kokoHostAdapterKey } from "#koko/host";
import { formatSftpFileSize } from "./filePresentation";
import { safeLocalDownloadName } from "./selectors";
import { pickBrowserDownload } from "./useBrowserDownloadTransferEndpoint";

/**
 * One zip for a folder or several items, streamed by Koko while it walks SFTP. Web saves the
 * zip; desktop writes it to disk as it arrives and can restore the original layout instead.
 */
export function useSftpArchiveDownload(options: {
  manager: ReturnType<typeof useSftpFileManager>;
  translate: (key: string, params?: Record<string, unknown>) => string;
}) {
  const t = options.translate;
  const toast = useToast();
  const host = inject(kokoHostAdapterKey, null);
  const localFiles =
    host?.isDesktopRuntime() && host.localFiles.isAvailable() && host.localFiles.extractZip ? host.localFiles : null;
  const desktop = Boolean(localFiles);
  const destination = ref("");
  const extract = useLocalStorage("jumpserver-client:sftp-archive-extract", true);
  const conflicts = ref<string[]>([]);
  const downloading = ref(false);

  const available = computed(() => options.manager.capabilities.value?.download_archive === true);

  async function prepare() {
    conflicts.value = [];
    if (localFiles && !destination.value) destination.value = await localFiles.downloadDir().catch(() => "");
  }

  async function chooseDestination() {
    const selected = await localFiles?.chooseFolder(t("koko.localFile.chooseFolder"));
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (!path) return;
    destination.value = path;
    conflicts.value = [];
  }

  /** Desktop extraction never merges: report selected names that already exist at the destination. */
  async function findConflicts(entries: SftpFileEntry[]) {
    conflicts.value = [];
    if (!localFiles || !extract.value || !destination.value) return false;
    for (const entry of entries) {
      if (await localFiles.exists(await localFiles.join(destination.value, entry.name)))
        conflicts.value.push(entry.name);
    }
    return conflicts.value.length > 0;
  }

  async function uniqueZipPath(directory: string, name: string) {
    const safe = safeLocalDownloadName(name || "download.zip");
    const stem = safe.replace(/\.zip$/i, "");
    for (let index = 0; ; index++) {
      const candidate = await localFiles!.join(directory, index ? `${stem} (${index}).zip` : `${stem}.zip`);
      if (!(await localFiles!.exists(candidate))) return candidate;
    }
  }

  async function start(entries: SftpFileEntry[]) {
    const paths = entries.map((entry) => joinSftpPath(options.manager.currentPath.value, entry.name));
    const label = entries.length === 1 ? entries[0]!.name : t("koko.fileManagement.items", { count: entries.length });
    const toastId = `sftp-archive-${Date.now()}`;
    let lastUpdate = 0;
    const onProgress = (received: number) => {
      if (Date.now() - lastUpdate < 250) return;
      lastUpdate = Date.now();
      toast.update(toastId, {
        description: t("koko.fileManagement.archiveReceived", { size: formatSftpFileSize(String(received)) })
      });
    };
    toast.add({
      id: toastId,
      title: t("koko.fileManagement.archiveDownloading", { name: label }),
      icon: "i-lucide-loader-circle",
      duration: 0,
      close: false
    });
    downloading.value = true;
    const directory = destination.value;
    const extractHere = extract.value;
    let temporary = "";
    try {
      if (!localFiles || !directory) {
        const handle = !host?.isDesktopRuntime() && (await pickBrowserDownload(safeLocalDownloadName(`${label}.zip`)));
        const writer = handle ? await handle.createWritable() : undefined;
        try {
          await options.manager.operations.downloadArchive(paths, {
            onProgress,
            write: writer ? (bytes) => writer.write(bytes as Uint8Array<ArrayBuffer>) : undefined
          });
          await writer?.close();
        } catch (error) {
          await writer?.abort().catch(() => undefined);
          throw error;
        }
        toast.add({ title: t("koko.fileManagement.entryDownloaded", { name: label }), color: "success" });
        return;
      }
      temporary = await localFiles.join(directory, `.jumpserver-download-${toastId}.zip.part`);
      await localFiles.writeFile(temporary, new Uint8Array());
      let offset = 0;
      const name = await options.manager.operations.downloadArchive(paths, {
        onProgress,
        write: async (chunk) => {
          await localFiles.writeFile(temporary, chunk, { offset });
          offset += chunk.byteLength;
        }
      });
      let revealPath = directory;
      if (extractHere) {
        await localFiles.extractZip!(temporary, directory);
        revealPath = await localFiles.join(directory, entries[0]!.name);
      } else {
        revealPath = await uniqueZipPath(directory, name);
        await localFiles.rename(temporary, revealPath);
        temporary = "";
      }
      toast.add({
        title: t("koko.fileManagement.entryDownloaded", { name: label }),
        color: "success",
        actions: [
          {
            label: t("koko.fileManagement.showInFolder"),
            icon: "i-lucide-folder-open",
            onClick: () => void localFiles.revealItemInDir(revealPath)
          }
        ]
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast.add({
        title: t("koko.fileManagement.operationFailed"),
        description: sftpOperationErrorMessage(error, t),
        color: "error"
      });
    } finally {
      toast.remove(toastId);
      downloading.value = false;
      if (temporary) await localFiles?.remove(temporary).catch(() => undefined);
    }
  }

  return {
    available,
    desktop,
    destination,
    extract,
    conflicts,
    downloading,
    prepare,
    chooseDestination,
    findConflicts,
    start
  };
}
