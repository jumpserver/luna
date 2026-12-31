import type { Ref } from "vue";
import { computed, ref, shallowRef } from "vue";

interface FilePaneEntry {
  name: string;
  is_dir: boolean;
}

interface UseSftpPaneSelectionOptions<T extends FilePaneEntry> {
  visibleEntries: Ref<T[]>;
  clearAnchorOnClear?: boolean;
}

export function useSftpPaneSelection<T extends FilePaneEntry>(options: UseSftpPaneSelectionOptions<T>) {
  const selectedEntries = shallowRef<T[]>([]);
  const selectionRevision = ref(0);
  // A later batch can reorder rows without changing directories.
  let anchorName: string | undefined;

  const selectableVisibleEntries = computed(() => options.visibleEntries.value.filter((entry) => entry.name !== ".."));
  const selectedEntry = computed(() => selectedEntries.value.at(-1) || null);
  const visibleSelectedCount = computed(
    () => selectableVisibleEntries.value.filter((entry) => isSelected(entry)).length
  );
  const selectAllState = computed<boolean | "indeterminate">(() => {
    if (!visibleSelectedCount.value) return false;
    return visibleSelectedCount.value === selectableVisibleEntries.value.length ? true : "indeterminate";
  });

  function clearSelection() {
    selectedEntries.value = [];
    selectionRevision.value += 1;
    if (options.clearAnchorOnClear ?? true) resetSelectionAnchor();
  }

  function updateSelection(entries: T[]) {
    selectedEntries.value = entries;
    selectionRevision.value += 1;
  }

  function resetSelectionAnchor() {
    anchorName = undefined;
  }

  function isSelected(entry: T) {
    return selectedEntries.value.some((item) => item.name === entry.name);
  }

  function selectRange(from: string | undefined, to: string) {
    if (from === undefined) return false;
    const entries = selectableVisibleEntries.value;
    const anchor = entries.findIndex((item) => item.name === from);
    const target = entries.findIndex((item) => item.name === to);
    if (anchor < 0 || target < 0) return false;
    updateSelection(entries.slice(Math.min(anchor, target), Math.max(anchor, target) + 1));
    return true;
  }

  function selectEntry(entry: T, event?: Pick<MouseEvent, "shiftKey" | "ctrlKey" | "metaKey">) {
    if (entry.name === "..") return;
    if (event?.shiftKey && selectRange(anchorName, entry.name)) return;

    anchorName = entry.name;
    if (event?.ctrlKey || event?.metaKey) {
      updateSelection(
        isSelected(entry)
          ? selectedEntries.value.filter((item) => item.name !== entry.name)
          : [...selectedEntries.value, entry]
      );
      return;
    }

    updateSelection([entry]);
  }

  function toggleEntry(entry: T, selected: boolean) {
    if (entry.name === ".." || isSelected(entry) === selected) return;
    updateSelection(
      selected ? [...selectedEntries.value, entry] : selectedEntries.value.filter((item) => item.name !== entry.name)
    );
  }

  function toggleAllVisible(selected: boolean) {
    const visibleNames = new Set(selectableVisibleEntries.value.map((entry) => entry.name));
    updateSelection(
      selected
        ? [...selectedEntries.value.filter((entry) => !visibleNames.has(entry.name)), ...selectableVisibleEntries.value]
        : selectedEntries.value.filter((entry) => !visibleNames.has(entry.name))
    );
  }

  function selectNavigationTarget(entry: T, extend: boolean) {
    if (extend && selectRange(anchorName ?? selectedEntry.value?.name, entry.name)) return;
    anchorName = entry.name;
    updateSelection([entry]);
  }

  function moveSelection(direction: -1 | 1, extend = false) {
    const entries = selectableVisibleEntries.value;
    if (!entries.length) return;

    const currentIndex = selectedEntry.value
      ? entries.findIndex((entry) => entry.name === selectedEntry.value?.name)
      : direction === 1
        ? -1
        : entries.length;
    const targetIndex = Math.max(0, Math.min(entries.length - 1, currentIndex + direction));
    const target = entries[targetIndex];
    if (!target || (!extend && target.name === selectedEntry.value?.name)) return;
    selectNavigationTarget(target, extend);
  }

  function moveSelectionToBoundary(boundary: "start" | "end", extend = false) {
    const entries = selectableVisibleEntries.value;
    const target = boundary === "start" ? entries[0] : entries.at(-1);
    if (!target || (!extend && target.name === selectedEntry.value?.name)) return;
    selectNavigationTarget(target, extend);
  }

  function clearTransferredSelection(names: string[], sourcePath: string, revision: number, currentPath: string) {
    if (currentPath !== sourcePath || selectionRevision.value !== revision) return;

    const transferredNames = new Set(names);
    const remaining = selectedEntries.value.filter((entry) => !transferredNames.has(entry.name));
    if (remaining.length === selectedEntries.value.length) return;

    selectedEntries.value = remaining;
  }

  return {
    selectedEntries,
    selectedEntry,
    selectionRevision,
    selectableVisibleEntries,
    selectAllState,
    clearSelection,
    updateSelection,
    resetSelectionAnchor,
    clearTransferredSelection,
    isSelected,
    moveSelection,
    moveSelectionToBoundary,
    selectEntry,
    toggleEntry,
    toggleAllVisible
  };
}
