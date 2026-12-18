import { jsonLanguage } from "@codemirror/lang-json";

export interface MongoPipelineRequest {
  pipeline: string;
  maxTimeMS: string;
  collation: string;
  allowDiskUse: boolean;
  preview: boolean;
  cursor?: string;
}

export interface MongoPipelinePage {
  documents: readonly unknown[];
  skippedOversize?: number;
  nextCursor?: string | null;
  hasMore?: boolean;
}

export interface MongoPipelineStage {
  text: string;
  enabled: boolean;
}

export type MongoPipelineExecute = (request: MongoPipelineRequest, signal: AbortSignal) => Promise<MongoPipelinePage>;
export type MongoPipelineExplain = (request: MongoPipelineRequest, signal: AbortSignal) => Promise<unknown>;

export function stageIsValid(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1;
  } catch {
    return false;
  }
}

// A disabled stage is an editable line comment in Text. The remaining array is the executable EJSON pipeline.
const disabledLine = /^([ \t]*)\/\/\s*@disabled[ \t]+(.+)$/gm;

export function pipelineText(stages: readonly MongoPipelineStage[], includeDisabled: boolean) {
  const lastEnabled = stages.findLastIndex((stage) => stage.enabled);
  const rows = stages.flatMap((stage, index) => {
    if (stage.enabled) return [`  ${stage.text.trim()}${index < lastEnabled ? "," : ""}`];
    if (!includeDisabled) return [];
    // Only delete whitespace outside JSON strings, preserving BSON numeric lexemes.
    const compact = stage.text.trim().replace(/"(?:\\.|[^"\\])*"|\s+/g, (token) => (token[0] === '"' ? token : " "));
    return [`  // @disabled ${stageIsValid(compact) ? compact : JSON.stringify(stage.text)}`];
  });
  return rows.length ? `[\n${rows.join("\n")}\n]` : "[]";
}

export function parsePipelineText(text: string): MongoPipelineStage[] | undefined {
  const disabled: { offset: number; text: string }[] = [];
  let invalidMarker = false;
  const active = text.replace(disabledLine, (line: string, _space: string, value: string, offset: number) => {
    let draft = value.trim();
    if (draft.startsWith('"')) {
      try {
        draft = JSON.parse(draft);
      } catch {
        invalidMarker = true;
      }
    } else if (!stageIsValid(draft)) invalidMarker = true;
    disabled.push({ offset, text: draft });
    return " ".repeat(line.length);
  });
  try {
    if (invalidMarker || !Array.isArray(JSON.parse(active))) return;
  } catch {
    return;
  }
  // Keep source slices. Re-serializing the parsed array can round 64-bit integer literals.
  const array = jsonLanguage.parser.parse(active).topNode.firstChild;
  if (!array || array.name !== "Array") return;
  const rows: { offset: number; end: number; text: string; enabled: boolean }[] = [];
  for (let value = array.firstChild; value; value = value.nextSibling) {
    if (["[", "]", ","].includes(value.name)) continue;
    const source = active.slice(value.from, value.to);
    if (!stageIsValid(source)) return;
    rows.push({ offset: value.from, end: value.to, text: source, enabled: true });
  }
  let position = 0;
  for (const marker of disabled) {
    while (position < rows.length && rows[position]!.end <= marker.offset) position++;
    if (
      marker.offset <= array.from ||
      marker.offset >= array.to ||
      (rows[position]?.offset ?? Infinity) < marker.offset
    )
      return;
  }
  return [...rows, ...disabled.map((marker) => ({ ...marker, enabled: false }))]
    .sort((a, b) => a.offset - b.offset)
    .map(({ text, enabled }) => ({ text, enabled }));
}
