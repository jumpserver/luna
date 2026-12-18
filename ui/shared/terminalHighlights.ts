export interface TerminalHighlightRule {
  id: string;
  pattern: string;
  regex: boolean;
  caseSensitive: boolean;
  enabled: boolean;
  /** `#rrggbb`; null keeps the color the program printed. */
  foreground: string | null;
  background: string | null;
}

export interface CompiledTerminalHighlightRule {
  rule: TerminalHighlightRule;
  pattern: RegExp;
}

export interface TerminalHighlightSpan {
  start: number;
  end: number;
  rule: TerminalHighlightRule;
}

// xterm decorations only accept #RRGGBB.
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const normalizeColor = (value: unknown) =>
  typeof value === "string" && HEX_COLOR.test(value) ? value.toLowerCase() : null;

// getRandomValues also works on plain HTTP, where randomUUID is unavailable.
const createRuleId = () => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
};

export const createTerminalHighlightRule = (foreground = "#ef4444"): TerminalHighlightRule => ({
  id: createRuleId(),
  pattern: "",
  regex: false,
  caseSensitive: false,
  enabled: true,
  foreground,
  background: null
});

export function normalizeTerminalHighlightRules(value: unknown): TerminalHighlightRule[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const rule = item as Record<string, unknown>;
    if (typeof rule.id !== "string" || typeof rule.pattern !== "string") return [];
    return [
      {
        id: rule.id,
        pattern: rule.pattern,
        regex: rule.regex === true,
        caseSensitive: rule.caseSensitive === true,
        enabled: rule.enabled !== false,
        foreground: normalizeColor(rule.foreground),
        background: normalizeColor(rule.background)
      }
    ];
  });
}

/** Returns null for an empty pattern or an invalid regular expression. */
export function compileTerminalHighlightPattern(
  rule: Pick<TerminalHighlightRule, "pattern" | "regex" | "caseSensitive">
) {
  if (!rule.pattern) return null;
  const source = rule.regex ? rule.pattern : rule.pattern.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  try {
    return new RegExp(source, rule.caseSensitive ? "g" : "gi");
  } catch {
    return null;
  }
}

/** Enabled rules that change at least one color and compile. */
export function compileTerminalHighlightRules(
  rules: readonly TerminalHighlightRule[]
): CompiledTerminalHighlightRule[] {
  return rules.flatMap((rule) => {
    if (!rule.enabled || (!rule.foreground && !rule.background)) return [];
    const pattern = compileTerminalHighlightPattern(rule);
    return pattern ? [{ rule, pattern }] : [];
  });
}

/** Matches in text order. Where matches overlap, the rule listed first wins. */
export function findTerminalHighlightSpans(
  text: string,
  rules: readonly CompiledTerminalHighlightRule[]
): TerminalHighlightSpan[] {
  const taken = new Uint8Array(text.length);
  const spans: TerminalHighlightSpan[] = [];
  for (const { rule, pattern } of rules) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const start = match.index;
      const end = start + match[0].length;
      if (end === start) {
        pattern.lastIndex++;
        continue;
      }
      if (taken.subarray(start, end).includes(1)) continue;
      taken.fill(1, start, end);
      spans.push({ start, end, rule });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}
