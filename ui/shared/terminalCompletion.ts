export const completionSourceOptions = [
  { value: "catalog", label: "koko.terminal.commandSuggestionCatalog" },
  { value: "history", label: "koko.terminal.commandSuggestionHistory" },
  { value: "snippet", label: "koko.terminal.commandSuggestionSnippet" },
  { value: "spec", label: "koko.terminal.commandSuggestionSpec" }
] as const;

export type CompletionSource = (typeof completionSourceOptions)[number]["value"];
export type CompletionSources = Partial<Record<CompletionSource, boolean>>;
