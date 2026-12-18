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
  regex: false,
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
        { id: "a", pattern: "ERROR", foreground: "#EF4444", background: "red", regex: "yes" },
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

  it("escapes plain text and reports invalid regular expressions", () => {
    expect(compileTerminalHighlightPattern(rule({ pattern: "a.b" }))?.test("axb")).toBe(false);
    expect(compileTerminalHighlightPattern(rule({ pattern: "a.b", regex: true }))?.test("axb")).toBe(true);
    expect(compileTerminalHighlightPattern(rule({ pattern: "error" }))?.flags).toBe("gi");
    expect(compileTerminalHighlightPattern(rule({ pattern: "error", caseSensitive: true }))?.flags).toBe("g");
    expect(compileTerminalHighlightPattern(rule({ pattern: "(", regex: true }))).toBeNull();
    expect(compileTerminalHighlightPattern(rule({ pattern: "" }))).toBeNull();
  });

  it("skips disabled, colorless and invalid rules", () => {
    const compiled = compileTerminalHighlightRules([
      rule({ pattern: "ERROR" }),
      rule({ pattern: "WARN", enabled: false }),
      rule({ pattern: "INFO", foreground: null }),
      rule({ pattern: "[", regex: true })
    ]);
    expect(compiled.map(({ rule }) => rule.pattern)).toEqual(["ERROR"]);
  });

  it("returns spans in text order and lets the first rule win overlaps", () => {
    const error = rule({ pattern: "ERROR" });
    const word = rule({ pattern: "\\w+OR", regex: true });
    const empty = rule({ pattern: "x*", regex: true });
    const spans = findTerminalHighlightSpans("ERROR in VECTOR", compileTerminalHighlightRules([error, word, empty]));
    expect(spans.map(({ start, end, rule }) => [start, end, rule.pattern])).toEqual([
      [0, 5, "ERROR"],
      [9, 15, "\\w+OR"]
    ]);
  });
});
