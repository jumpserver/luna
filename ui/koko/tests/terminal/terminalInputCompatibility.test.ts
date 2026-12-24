import { expect, it } from "vitest";
import { splitCompatibleInput } from "#koko/utils/terminalUtils";

it("splits short text and IME commits into code points in order", () => {
  expect(splitCompatibleInput("中文输入")).toEqual(["中", "文", "输", "入"]);
  expect(splitCompatibleInput("a\u{1F469}\u{1F3FD}\u200D\u{1F4BB}e\u0301\r")).toEqual([
    "a",
    "\u{1F469}",
    "\u{1F3FD}",
    "\u200D",
    "\u{1F4BB}",
    "e",
    "\u0301",
    "\r"
  ]);
  expect(splitCompatibleInput("x".repeat(32))).toHaveLength(32);
  expect(splitCompatibleInput("中".repeat(40), true)).toHaveLength(40);
  expect(splitCompatibleInput("a\u{1F469}\u{1F3FD}\u200D\u{1F4BB}e\u0301\r").join("")).toBe(
    "a\u{1F469}\u{1F3FD}\u200D\u{1F4BB}e\u0301\r"
  );
});

it("keeps single keys, escape sequences, bracketed and long pastes in one write", () => {
  expect(splitCompatibleInput("a")).toEqual(["a"]);
  expect(splitCompatibleInput("\x1B[A")).toEqual(["\x1B[A"]);
  expect(splitCompatibleInput("\x1Bb", true)).toEqual(["\x1Bb"]);
  expect(splitCompatibleInput("\x1B[200~中文\x1B[201~")).toEqual(["\x1B[200~中文\x1B[201~"]);
  expect(splitCompatibleInput("x".repeat(33))).toEqual(["x".repeat(33)]);
});
