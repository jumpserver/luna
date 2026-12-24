/**
 * Enter in a search box opens the first result for the text that was typed.
 * Results on screen can still belong to earlier text while a debounced search runs, so Enter waits until
 * `completedQuery` matches the typed text. Editing the text drops a pending Enter.
 */
export function useSearchEnter<T>(options: {
  query: () => string;
  completedQuery: () => string;
  results: () => readonly T[];
  open: (result: T) => void;
}) {
  const pendingQuery = shallowRef("");

  function openWhenReady() {
    const query = pendingQuery.value;
    if (!query || options.completedQuery() !== query) return;
    pendingQuery.value = "";
    const [first] = options.results();
    if (first !== undefined) options.open(first);
  }

  watch(
    () => options.query().trim(),
    (query) => {
      if (query !== pendingQuery.value) pendingQuery.value = "";
    }
  );
  watch(options.completedQuery, openWhenReady);

  function onEnter(event: KeyboardEvent) {
    if (event.isComposing || event.repeat) return;
    const query = options.query().trim();
    if (!query) return;
    event.preventDefault();
    pendingQuery.value = query;
    openWhenReady();
  }

  return { onEnter, pendingQuery: readonly(pendingQuery) };
}
