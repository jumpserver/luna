import type { TerminalHighlightRule } from "./terminalHighlights";
import { describe, expect, it } from "vitest";
import {
  compileTerminalHighlightPattern,
  compileTerminalHighlightRules,
  createTerminalHighlightRule,
  findTerminalHighlightSpans,
  normalizeTerminalHighlightRules
} from "./terminalHighlights";

const rule = (patch: Partial<TerminalHighlightRule>): TerminalHighlightRule => ({
  id: patch.pattern || "rule",
  pattern: "",
  caseSensitive: false,
  enabled: true,
  foreground: "#ef4444",
  background: null,
  ...patch
});

describe("terminal highlight rules", () => {
  it("drops malformed rules and colors xterm cannot draw", () => {
    expect(
      normalizeTerminalHighlightRules([
        { id: "a", pattern: "ERROR", foreground: "#EF4444", background: "red", regex: true },
        { id: "b", pattern: "WARN", enabled: false, caseSensitive: true, background: "#112233" },
        { id: 1, pattern: "x" },
        null,
        "WARN"
      ])
    ).toEqual([
      rule({ id: "a", pattern: "ERROR" }),
      rule({ id: "b", pattern: "WARN", enabled: false, caseSensitive: true, foreground: null, background: "#112233" })
    ]);
    expect(normalizeTerminalHighlightRules({ id: "a" })).toEqual([]);
  });

  it("creates enabled rules with distinct ids", () => {
    const [first, second] = [createTerminalHighlightRule(), createTerminalHighlightRule("#22c55e")];
    expect(first.id).toMatch(/^[0-9a-f]{16}$/);
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ pattern: "", enabled: true, foreground: "#22c55e", background: null });
  });

  it("matches patterns as plain text", () => {
    const match = (pattern: string, text: string, caseSensitive = false) =>
      compileTerminalHighlightPattern(rule({ pattern, caseSensitive }))?.test(text);
    expect(match("a.b", "axb")).toBe(false);
    expect(match("a.b", "a.b")).toBe(true);
    expect(match("(a+)+$", "(a+)+$ at the end")).toBe(true);
    expect(match("error", "ERROR")).toBe(true);
    expect(match("error", "ERROR", true)).toBe(false);
    expect(compileTerminalHighlightPattern(rule({ pattern: "" }))).toBeNull();
  });

  it("skips disabled, colorless and empty rules", () => {
    const compiled = compileTerminalHighlightRules([
      rule({ pattern: "ERROR" }),
      rule({ pattern: "WARN", enabled: false }),
      rule({ pattern: "INFO", foreground: null }),
      rule({ pattern: "" })
    ]);
    expect(compiled.map(({ rule }) => rule.pattern)).toEqual(["ERROR"]);
  });

  it("returns spans in text order and lets the first rule win overlaps", () => {
    const spans = findTerminalHighlightSpans(
      "ERROR in VECTOR: refused",
      compileTerminalHighlightRules([
        rule({ pattern: "ERROR" }),
        rule({ pattern: "OR in" }),
        rule({ pattern: "refused" })
      ])
    );
    expect(spans.map(({ start, end, rule }) => [start, end, rule.pattern])).toEqual([
      [0, 5, "ERROR"],
      [17, 24, "refused"]
    ]);
  });
});
