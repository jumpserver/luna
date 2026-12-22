import type { Terminal } from "@xterm/xterm";
import type { Ref } from "vue";
import type { AiCommandSuggestion, CommandSuggestionTurn } from "#koko/host";

import { connectorSessionKey } from "@jumpserver/connectors-core";
import { isSafeTerminalCommandHistory, useKokoHostAdapter } from "#koko/host";
import { terminalCommandSpec } from "./terminalCommandSpecs";
import {
  getTerminalCommandSuggestions,
  nextTerminalSuggestionChunk,
  resolveTerminalCommandProfile,
  terminalCommandAssetHistoryScope,
  terminalCommandEchoContainsPrefix,
  TerminalCommandInputTracker,
  terminalCommandSuggestionKeyAction
} from "./terminalCommandSuggestions";

const HISTORY_LIMIT = 200;

/** Where the unaccepted rest of the selected suggestion is drawn, in container pixels and terminal cells. */
export interface TerminalSuggestionGhost {
  text: string;
  left: number;
  top: number;
  cellWidth: number;
  cellHeight: number;
  cols: number;
  rows: number;
  x: number;
  y: number;
  fontFamily: string;
  fontSize: number;
  color: string;
}

export function useKokoTerminalCommandSuggestions(options: {
  terminal: Ref<Terminal | null>;
  container: Ref<HTMLElement | undefined>;
  send: (data: string) => boolean;
  disabled: () => boolean;
  sessionId?: () => string;
  isMacOS?: () => boolean;
}) {
  const host = useKokoHostAdapter();
  const sessionContext = inject(connectorSessionKey, null);
  const tracker = new TerminalCommandInputTracker();
  const suggestions = ref<ReturnType<typeof getTerminalCommandSuggestions>>([]);
  const selectedIndex = ref(0);
  const globalHistory = ref<string[]>([]);
  const assetHistory = ref<string[]>([]);
  /** Commands run on this asset first, then the user's other history. */
  const history = computed(() => [...new Set([...assetHistory.value, ...globalHistory.value])]);
  const position = ref({ left: 8, top: 8, bottom: "auto", maxWidth: 320 });
  const ghostAnchor = shallowRef<Omit<TerminalSuggestionGhost, "text"> | null>(null);
  const profile = computed(() => resolveTerminalCommandProfile(unref(sessionContext)?.terminalProfile));
  const adapter = host.terminalCommandSuggestions;
  let controller: AbortController | undefined;
  let turns: CommandSuggestionTurn[] = [];
  let answers: AiCommandSuggestion[] = [];
  let explicitlySelected = false;
  const aiStatus = ref<"idle" | "loading" | "empty" | "failed">("idle");
  const aiEnabled = computed(() =>
    Boolean(adapter?.askAi && adapter.aiEnabled?.() && (!options.sessionId || options.sessionId()))
  );
  const disabledSessionId = ref<string | null>(null);
  const sessionId = computed(() => options.sessionId?.() ?? "");
  const enabled = computed(() => (adapter?.enabled() ?? true) && disabledSessionId.value !== sessionId.value);

  function disableForSession() {
    disabledSessionId.value = sessionId.value;
    close();
  }
  const snippets = computed(() => (enabled.value ? adapter?.snippets?.(profile.value) || [] : []));
  const historyScope = computed(() => unref(sessionContext)?.terminalCommandHistoryScope || "");
  const assetHistoryScope = computed(() =>
    terminalCommandAssetHistoryScope(historyScope.value, unref(sessionContext)?.terminalProfile?.assetId)
  );
  let suppressSuggestions = false;
  let manual = false;
  let pendingSubmission = "";
  let pendingSubmissionLine = -1;
  let activeBufferType: "normal" | "alternate" | undefined;
  let stopHistorySubscription = () => {};
  let loadSequence = 0;
  let refreshing = false;
  let refreshQueued = false;
  let stopWriteListener = () => {};

  const listMode = computed(() => adapter?.listMode?.() === true);
  const expanded = ref(false);
  let expandTimer: ReturnType<typeof setTimeout> | undefined;
  const listUpdatePending = ref(false);
  function cancelListUpdate() {
    clearTimeout(expandTimer);
    listUpdatePending.value = false;
  }
  function collapse() {
    cancelListUpdate();
    expanded.value = false;
  }
  watch(
    listMode,
    () => {
      collapse();
      refresh();
    },
    { flush: "sync" }
  );
  const hasCandidates = computed(() => enabled.value && suggestions.value.length > 0 && !options.disabled());
  const open = computed(() => expanded.value && hasCandidates.value);

  const ghost = computed<TerminalSuggestionGhost | null>(() => {
    if (listMode.value || open.value) return null;
    const anchor = ghostAnchor.value;
    const suggestion = hasCandidates.value ? suggestions.value[selectedIndex.value] : undefined;
    const text = suggestion ? tracker.suffix(suggestion.command) : "";
    return anchor && text ? { ...anchor, text } : null;
  });

  function sanitizedHistory(value: unknown) {
    return Array.isArray(value) ? value.filter(isSafeTerminalCommandHistory).slice(0, HISTORY_LIMIT) : [];
  }

  function setSuggestions(next: ReturnType<typeof getTerminalCommandSuggestions>) {
    const current = suggestions.value;
    if (
      current.length === next.length &&
      current.every(
        (item, index) =>
          item.command === next[index]?.command &&
          item.source === next[index]?.source &&
          item.label === next[index]?.label &&
          item.description === next[index]?.description &&
          item.risk === next[index]?.risk
      )
    ) {
      return;
    }
    suggestions.value = next;
  }

  function resetAi() {
    controller?.abort();
    controller = undefined;
    answers = [];
    explicitlySelected = false;
    aiStatus.value = "idle";
  }

  function invalidate() {
    collapse();
    resetAi();
    tracker.reset();
    pendingSubmission = "";
    pendingSubmissionLine = -1;
    setSuggestions([]);
    selectedIndex.value = 0;
    suppressSuggestions = false;
    manual = false;
  }

  function visibleEchoMatches() {
    const terminal = options.terminal.value;
    if (!terminal || terminal.buffer.active.type === "alternate" || !tracker.valid) return false;
    if (!tracker.line) return manual;
    const buffer = terminal.buffer.active;
    return terminalCommandEchoContainsPrefix(
      {
        baseY: buffer.baseY,
        cursorY: buffer.cursorY,
        cursorX: buffer.cursorX,
        cols: terminal.cols,
        getLine: (index) => buffer.getLine(index)
      },
      tracker.line
    );
  }

  function validatePendingSubmission() {
    if (!pendingSubmission) return;
    const terminal = options.terminal.value;
    if (!terminal || terminal.buffer.active.type === "alternate") {
      pendingSubmission = "";
      pendingSubmissionLine = -1;
      return;
    }

    const buffer = terminal.buffer.active;
    const cursorLine = buffer.baseY + buffer.cursorY;
    const candidateLines = new Set([pendingSubmissionLine, cursorLine, cursorLine - 1, cursorLine - 2]);
    for (const index of candidateLines) {
      if (index < 0) continue;
      const renderedLine = buffer.getLine(index)?.translateToString(true) || "";
      if (!renderedLine.endsWith(pendingSubmission)) continue;
      const command = pendingSubmission;
      pendingSubmission = "";
      pendingSubmissionLine = -1;
      if (enabled.value) void recordHistory(command);
      return;
    }
  }

  function updatePosition() {
    const terminal = options.terminal.value;
    const container = options.container.value;
    const screen = terminal?.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!terminal || !container || !screen || terminal.cols <= 0 || terminal.rows <= 0) return;
    const containerBounds = container.getBoundingClientRect();
    const screenBounds = screen.getBoundingClientRect();
    const cellWidth = screenBounds.width / terminal.cols;
    const cellHeight = screenBounds.height / terminal.rows;
    const left = Math.round(screenBounds.left - containerBounds.left + terminal.buffer.active.cursorX * cellWidth);
    const top = Math.round(screenBounds.top - containerBounds.top + terminal.buffer.active.cursorY * cellHeight);
    const anchor = {
      left: screenBounds.left - containerBounds.left,
      top: screenBounds.top - containerBounds.top,
      cellWidth,
      cellHeight,
      cols: terminal.cols,
      rows: terminal.rows,
      x: terminal.buffer.active.cursorX,
      y: terminal.buffer.active.cursorY,
      fontFamily: String(terminal.options?.fontFamily || "monospace"),
      fontSize: Number(terminal.options?.fontSize) || 14,
      color: String(terminal.options?.theme?.foreground || "")
    };
    const currentAnchor = ghostAnchor.value;
    if (
      !currentAnchor ||
      (Object.keys(anchor) as Array<keyof typeof anchor>).some((key) => anchor[key] !== currentAnchor[key])
    ) {
      ghostAnchor.value = anchor;
    }
    const maxWidth = Math.max(80, Math.min(360, containerBounds.width - 16));
    const clampedLeft = Math.round(Math.min(Math.max(8, left), Math.max(8, containerBounds.width - maxWidth - 8)));
    const next =
      top > containerBounds.height / 2
        ? {
            left: clampedLeft,
            top: 0,
            bottom: `${Math.max(8, containerBounds.height - top + 6)}px`,
            maxWidth
          }
        : { left: clampedLeft, top: top + cellHeight + 6, bottom: "auto" as const, maxWidth };
    const current = position.value;
    if (
      current.left === next.left &&
      current.top === next.top &&
      current.bottom === next.bottom &&
      current.maxWidth === next.maxWidth
    ) {
      return;
    }
    position.value = next;
  }

  function scheduleRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false;
      refresh();
    });
  }

  function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      refreshSuggestions();
    } finally {
      refreshing = false;
    }
  }

  function refreshSuggestions() {
    const bufferType = options.terminal.value?.buffer.active.type;
    if (bufferType !== activeBufferType) {
      if (activeBufferType || bufferType === "alternate") invalidate();
      activeBufferType = bufferType;
    }
    if (bufferType === "alternate") {
      invalidate();
      return;
    }
    if (options.disabled()) {
      setSuggestions([]);
      return;
    }

    validatePendingSubmission();
    if (listUpdatePending.value) return;
    if (!enabled.value || suppressSuggestions || (!tracker.prefix && !manual) || !visibleEchoMatches()) {
      setSuggestions([]);
      return;
    }
    const next = getTerminalCommandSuggestions(profile.value, tracker.prefix, history.value, {
      sources: adapter?.sources?.(),
      snippets: snippets.value,
      manual,
      spec: (name) => terminalCommandSpec(name, scheduleRefresh)
    });
    if (aiEnabled.value && isSafeTerminalCommandHistory(tracker.prefix)) {
      for (const answer of answers)
        next.push({ source: "ai", command: answer.command, label: answer.description, risk: answer.risk });
      if (manual || next.length > 0) next.push({ command: tracker.prefix, source: "ask" });
    }
    setSuggestions(next);
    selectedIndex.value = Math.min(selectedIndex.value, Math.max(0, suggestions.value.length - 1));
    if (!explicitlySelected && suggestions.value[selectedIndex.value]?.source === "ask") selectedIndex.value = -1;
    if (selectedIndex.value < 0 && next[0]?.source !== "ask") selectedIndex.value = 0;
    if (suggestions.value.length) updatePosition();
  }

  async function loadHistory() {
    const sequence = ++loadSequence;
    const scope = historyScope.value;
    const assetScope = assetHistoryScope.value;
    const loadedProfile = profile.value;
    const load = (target: string) =>
      adapter && target ? adapter.loadHistory(target, loadedProfile).catch(() => []) : Promise.resolve([]);
    const [loadedGlobal, loadedAsset] = await Promise.all([load(scope), load(assetScope)]);
    if (
      sequence !== loadSequence ||
      scope !== historyScope.value ||
      assetScope !== assetHistoryScope.value ||
      loadedProfile !== profile.value ||
      !enabled.value
    ) {
      return;
    }
    globalHistory.value = sanitizedHistory(loadedGlobal);
    assetHistory.value = sanitizedHistory(loadedAsset);
    refresh();
  }

  async function recordHistory(command: string) {
    const scope = historyScope.value;
    const assetScope = assetHistoryScope.value;
    const recordedProfile = profile.value;
    if (!adapter || !scope || !isSafeTerminalCommandHistory(command)) return;
    const prepend = (items: string[]) => [command, ...items.filter((item) => item !== command)].slice(0, HISTORY_LIMIT);
    globalHistory.value = prepend(globalHistory.value);
    if (assetScope) assetHistory.value = prepend(assetHistory.value);
    await Promise.all([
      adapter.recordHistory(scope, recordedProfile, command).catch(() => {}),
      assetScope ? adapter.recordHistory(assetScope, recordedProfile, command).catch(() => {}) : undefined
    ]);
  }

  async function askAi() {
    if (controller || !aiEnabled.value || !adapter?.askAi || !visibleEchoMatches()) return;
    const question = tracker.prefix;
    const active = new AbortController();
    controller = active;
    aiStatus.value = "loading";
    try {
      const result = await adapter.askAi(question, profile.value, turns, active.signal, options.sessionId?.());
      if (active.signal.aborted) return;
      answers = result.filter((row) => isSafeTerminalCommandHistory(row.command));
      aiStatus.value = answers.length ? "idle" : "empty";
      if (answers.length) {
        turns = [
          ...turns,
          { role: "user" as const, content: question },
          { role: "assistant" as const, content: answers.map((row) => row.command).join("\n") }
        ].slice(-6);
      }
    } catch {
      if (!active.signal.aborted) aiStatus.value = "failed";
    } finally {
      if (controller === active) {
        controller = undefined;
        refresh();
      }
    }
  }

  function handleData(data: string) {
    const wasOpen = open.value;
    resetAi();
    if (pendingSubmission && data !== "\r" && data !== "\n") {
      pendingSubmission = "";
      pendingSubmissionLine = -1;
    }
    const submissionLine =
      data === "\r" || data === "\n"
        ? (options.terminal.value?.buffer.active.baseY || 0) + (options.terminal.value?.buffer.active.cursorY || 0)
        : -1;
    const result = tracker.handleData(data);
    cancelListUpdate();
    const keepList = wasOpen && tracker.valid && Boolean(tracker.prefix);
    if (!keepList) {
      expanded.value = false;
      setSuggestions([]);
    }
    if (keepList || (listMode.value && enabled.value && tracker.valid && tracker.prefix.trim().length >= 2)) {
      listUpdatePending.value = keepList;
      expandTimer = setTimeout(() => {
        listUpdatePending.value = false;
        selectedIndex.value = 0;
        expanded.value = true;
        refresh();
      }, 500);
    }
    suppressSuggestions = false;
    manual = false;
    if (!keepList) selectedIndex.value = 0;
    if (result.submitted && isSafeTerminalCommandHistory(result.submitted)) {
      pendingSubmission = result.submitted;
      pendingSubmissionLine = submissionLine;
    }
    if (data === "\r" || data === "\n" || data === "\x03" || !tracker.prefix) {
      collapse();
      setSuggestions([]);
      if (pendingSubmission) refresh();
    }
  }

  function close() {
    collapse();
    resetAi();
    setSuggestions([]);
    suppressSuggestions = true;
    manual = false;
  }

  function sendAccepted(text: string) {
    if (text && !options.send(text)) invalidate();
    options.terminal.value?.focus();
  }

  function accept(index = selectedIndex.value) {
    if (listUpdatePending.value) return;
    const suggestion = suggestions.value[index];
    if (suggestion?.source === "ask") {
      select(index);
      return;
    }
    if (suggestion?.source === "ai") {
      if (visibleEchoMatches() && isSafeTerminalCommandHistory(suggestion.command)) {
        const erase = profile.value === "linux" ? "\x15" : "\x7F".repeat(Array.from(tracker.line).length);
        close();
        if (options.send(erase + suggestion.command)) tracker.line = suggestion.command;
        else invalidate();
        options.terminal.value?.focus();
      }
      return;
    }
    if (!suggestion || !isSafeTerminalCommandHistory(suggestion.command)) {
      invalidate();
      return;
    }
    const suffix = tracker.accept(suggestion.command);
    close();
    sendAccepted(suffix);
  }

  /** Accepts the next word of the selected suggestion and keeps suggesting. */
  function acceptWord() {
    if (listUpdatePending.value) return;
    const suggestion = suggestions.value[selectedIndex.value];
    if (!suggestion || !isSafeTerminalCommandHistory(suggestion.command)) {
      invalidate();
      return;
    }
    if (suggestion.source === "ask" || suggestion.source === "ai") return;
    const chunk = nextTerminalSuggestionChunk(tracker.suffix(suggestion.command));
    if (!chunk) return;
    resetAi();
    tracker.append(chunk);
    manual = false;
    selectedIndex.value = 0;
    sendAccepted(chunk);
  }

  /** Opens suggestions from the terminal menu; an empty line lists recent history. */
  function openManually() {
    if (!enabled.value || options.disabled() || !tracker.valid) return;
    suppressSuggestions = false;
    cancelListUpdate();
    manual = true;
    expanded.value = true;
    selectedIndex.value = 0;
    refresh();
  }

  /**
   * Puts `command` on the command line without running it: the typed rest when it continues the line, otherwise
   * the command replaces the line (Ctrl+U on Linux shells) or is typed at the cursor.
   */
  function insert(command: string) {
    if (!command) return false;
    const empty = tracker.valid && !tracker.line.trim();
    const suffix = empty ? "" : tracker.suffix(command);
    let data = command;
    if (suffix) data = suffix;
    else if (!empty && profile.value === "linux") data = `\x15${command}`;
    // ponytail: other shells have no portable kill-line, so an unknown line keeps its text before the command.
    const lineKnown = empty || Boolean(suffix) || data !== command;
    close();
    const sent = options.send(data);
    tracker.reset();
    if (!sent || !lineKnown) tracker.valid = false;
    else tracker.line = command;
    options.terminal.value?.focus();
    return sent;
  }

  function handleKeyEvent(event: KeyboardEvent) {
    const canHandle = open.value || (event.key === "ArrowRight" && Boolean(ghost.value) && visibleEchoMatches());
    if (!open.value && event.key === "Escape" && event.type === "keydown") {
      close();
      return undefined;
    }
    const action = terminalCommandSuggestionKeyAction(event, canHandle, options.isMacOS?.() ?? false);
    if (listUpdatePending.value && action !== "close") return undefined;
    if (!action || (action === "accept" && selectedIndex.value < 0)) return undefined;
    event.preventDefault();
    if (action === "next" || action === "previous") {
      explicitlySelected = true;
      const direction = action === "next" ? 1 : -1;
      selectedIndex.value =
        selectedIndex.value < 0 && direction < 0
          ? suggestions.value.length - 1
          : (selectedIndex.value + direction + suggestions.value.length) % suggestions.value.length;
    } else if (action === "accept") {
      if (suggestions.value[selectedIndex.value]?.source === "ask") {
        if (explicitlySelected && !event.isComposing && !event.repeat) void askAi();
      } else if (!event.repeat || suggestions.value[selectedIndex.value]?.source !== "ai") {
        accept();
      }
    } else if (action === "acceptWord") {
      acceptWord();
    } else {
      close();
    }
    return false;
  }

  function select(index: number) {
    if (listUpdatePending.value) return;
    explicitlySelected = true;
    selectedIndex.value = index;
  }

  watch(
    options.terminal,
    (terminal) => {
      invalidate();
      turns = [];
      stopWriteListener();
      stopWriteListener = () => {};
      activeBufferType = terminal?.buffer.active.type;
      if (!terminal) return;
      const disposable = terminal.onWriteParsed(() => {
        if (tracker.prefix || pendingSubmission) scheduleRefresh();
      });
      stopWriteListener = () => disposable.dispose();
    },
    { immediate: true }
  );

  function subscribeHistory() {
    stopHistorySubscription();
    const scope = historyScope.value;
    const assetScope = assetHistoryScope.value;
    const subscribedProfile = profile.value;
    const subscribe = (target: string, apply: (next: string[]) => void) =>
      (target &&
        adapter?.subscribeHistory?.(target, subscribedProfile, (nextHistory) => {
          if (
            scope !== historyScope.value ||
            assetScope !== assetHistoryScope.value ||
            subscribedProfile !== profile.value
          ) {
            return;
          }
          apply(sanitizedHistory(nextHistory));
          scheduleRefresh();
        })) ||
      (() => {});
    const stops = [
      subscribe(scope, (next) => (globalHistory.value = next)),
      subscribe(assetScope, (next) => (assetHistory.value = next))
    ];
    stopHistorySubscription = () => stops.forEach((stop) => stop());
  }

  watch(
    [profile, enabled, historyScope, assetHistoryScope, () => options.sessionId?.()],
    () => {
      invalidate();
      turns = [];
      loadSequence += 1;
      globalHistory.value = [];
      assetHistory.value = [];
      setSuggestions([]);
      subscribeHistory();
      if (enabled.value) void loadHistory();
    },
    { flush: "post" }
  );

  watch(
    aiEnabled,
    () => {
      cancelListUpdate();
      resetAi();
      turns = [];
      refresh();
    },
    { flush: "sync" }
  );

  watch(
    () => adapter?.sources?.(),
    () => {
      cancelListUpdate();
      explicitlySelected = false;
      selectedIndex.value = 0;
      refresh();
    }
  );

  watch(options.disabled, (disabled) => {
    if (disabled) invalidate();
  });

  onMounted(() => {
    subscribeHistory();
    if (enabled.value) void loadHistory();
  });
  onBeforeUnmount(() => {
    collapse();
    resetAi();
    loadSequence += 1;
    stopWriteListener();
    stopHistorySubscription();
  });

  return {
    listUpdatePending,
    aiStatus,
    enabled,
    disableForSession,
    close,
    accept,
    acceptWord,
    ghost,
    handleData,
    handleKeyEvent,
    history,
    insert,
    invalidate,
    open,
    openManually,
    position,
    profile,
    refresh,
    select,
    selectedIndex,
    snippets,
    suggestions
  };
}
