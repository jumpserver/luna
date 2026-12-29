export interface ListboxOption<T> {
  /** Stable identity of the option while the list stays the same. */
  key: string;
  value: T;
}

/**
 * Keyboard navigation for a list driven from a text box: ↑/↓ move the active option and wrap around.
 * The active option is cleared whenever the list changes, so it never points at a different item.
 */
export function useListboxNavigation<T>(options: () => readonly ListboxOption<T>[]) {
  const activeKey = shallowRef<string | null>(null);
  const activeIndex = computed(() => options().findIndex((option) => option.key === activeKey.value));

  watch(
    () =>
      options()
        .map((option) => option.key)
        .join("\n"),
    () => {
      activeKey.value = null;
    }
  );

  function move(step: 1 | -1) {
    const list = options();
    if (!list.length) return;
    // With no active option, ↓ starts at the first option and ↑ at the last.
    const from = activeIndex.value < 0 && step < 0 ? 0 : activeIndex.value;
    activeKey.value = list[(from + step + list.length) % list.length]!.key;
  }

  return {
    activeKey: readonly(activeKey),
    active: computed(() => options()[activeIndex.value]?.value),
    move,
    setActive: (key: string) => {
      if (options().some((option) => option.key === key)) activeKey.value = key;
    },
    clear: () => {
      activeKey.value = null;
    }
  };
}
