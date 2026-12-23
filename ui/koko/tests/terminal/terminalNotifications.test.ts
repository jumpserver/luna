import { Terminal } from "@xterm/xterm";
import { expect, it, vi } from "vitest";
import {
  createTerminalNotificationReader,
  sanitizeNotificationText,
  watchTerminalNotifications
} from "#koko/utils/terminalNotifications";

it.skipIf(typeof document === "undefined")("reports notifications split across xterm writes", async () => {
  const terminal = new Terminal();
  const report = vi.fn();
  const stop = watchTerminalNotifications(terminal, report);
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  try {
    await write("before\x1B]777;notify;CI;");
    await write("passed\x1B\\after\x1B]9;4;1;20\x07\x1B]9;done\x07");
    expect(report.mock.calls).toEqual([[{ title: "CI", body: "passed" }], [{ title: "", body: "done" }]]);
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("beforeafter");
  } finally {
    stop();
    terminal.dispose();
  }
});

it("reads OSC 9, 777 and 99 notifications", () => {
  const read = createTerminalNotificationReader(() => 0);
  expect(read(9, "build done")).toEqual({ title: "", body: "build done" });
  expect(read(777, "notify;Deploy;finished; 3 hosts")).toEqual({ title: "Deploy", body: "finished; 3 hosts" });
  expect(read(777, "notify;only body")).toEqual({ title: "", body: "only body" });
  expect(read(99, "i=1:d=0;Tests")).toBeNull();
  expect(read(99, `i=1:p=body:e=1;${btoa(String.fromCharCode(...new TextEncoder().encode("全部通过")))}`)).toEqual({
    title: "Tests",
    body: "全部通过"
  });
});

it("joins kitty chunks until the final part", () => {
  const read = createTerminalNotificationReader(() => 0);
  expect(read(99, "i=7:d=0;Build")).toBeNull();
  expect(read(99, "i=7:d=0:p=body;all ")).toBeNull();
  expect(read(99, "i=7:p=body;green")).toEqual({ title: "Build", body: "all green" });
  expect(read(99, "i=8:d=0;Gone")).toBeNull();
  expect(read(99, "i=8:p=close;")).toBeNull();
  expect(read(99, "i=8:p=body;late")).toEqual({ title: "", body: "late" });
});

it("ignores ConEmu progress, other 777 commands and empty payloads", () => {
  const read = createTerminalNotificationReader(() => 0);
  expect(read(9, "4;1;50")).toBeNull();
  expect(read(9, "9;C:\\")).toBeNull();
  expect(read(9, "  ")).toBeNull();
  expect(read(777, "preexec")).toBeNull();
  expect(read(99, "i=1:p=icon;abc")).toBeNull();
});

it("strips control characters and caps the length", () => {
  expect(sanitizeNotificationText("a\x1B[31mb\x07\u202Ec\n\td", 100)).toBe("a [31mb c d");
  expect(sanitizeNotificationText("😀".repeat(10), 5)).toBe(`${"😀".repeat(4)}…`);
  const read = createTerminalNotificationReader(() => 0);
  expect(read(777, `notify;${"t".repeat(500)};${"b".repeat(900)}`)).toEqual({
    title: `${"t".repeat(119)}…`,
    body: `${"b".repeat(499)}…`
  });
});

it("allows four notifications per ten seconds", () => {
  let now = 0;
  const read = createTerminalNotificationReader(() => now);
  for (let index = 0; index < 4; index++) expect(read(9, `n${index}`)).not.toBeNull();
  expect(read(9, "dropped")).toBeNull();
  now = 9_999;
  expect(read(9, "still dropped")).toBeNull();
  now = 10_000;
  expect(read(9, "allowed")).toEqual({ title: "", body: "allowed" });
});
