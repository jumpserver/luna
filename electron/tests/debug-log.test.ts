import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  activateDebugLogService,
  DebugLogService,
  electronLog,
  formatDebugLogArg,
  parsePersistedDebugLogEnabled
} from "../src/shared/debug-log.ts";

async function withLogsDir(context: { after: (fn: () => Promise<void>) => void }) {
  const logsDir = await mkdtemp(path.join(os.tmpdir(), "jms-debug-log-"));
  context.after(() => rm(logsDir, { recursive: true, force: true }));
  return logsDir;
}

function fakeConsole() {
  const messages: Array<[string, ...unknown[]]> = [];
  return {
    messages,
    console: {
      log: (...args: unknown[]) => messages.push(["log", ...args]),
      info: (...args: unknown[]) => messages.push(["info", ...args]),
      warn: (...args: unknown[]) => messages.push(["warn", ...args]),
      error: (...args: unknown[]) => messages.push(["error", ...args]),
      debug: (...args: unknown[]) => messages.push(["debug", ...args])
    }
  };
}

test("parses the persisted debugLog setting", () => {
  assert.equal(parsePersistedDebugLogEnabled(`{ "state": { "debugLog": true } }`), true);
  assert.equal(parsePersistedDebugLogEnabled(`{ "state": { "debugLog": false } }`), false);
  assert.equal(parsePersistedDebugLogEnabled("not-json"), false);
});

test("formats errors with their stack instead of empty objects", () => {
  const error = new Error("boom");
  assert.match(formatDebugLogArg(error), /boom/);
  assert.equal(formatDebugLogArg("plain"), "plain");
  assert.equal(formatDebugLogArg({ a: 1 }), '{"a":1}');
});

test("records console output to memory and file only when enabled", async (context) => {
  const logsDir = await withLogsDir(context);
  const { console: host, messages } = fakeConsole();
  const service = new DebugLogService({ logsDir, console: host, maxLines: 5 });
  await service.initialize();

  host.info("ignored before enable");
  service.setEnabled(true);
  host.info("hello", { a: 1 });
  host.warn(new Error("failed"));
  await service.flush();

  const text = service.read();
  assert.match(text, /\[electron\] \[info\] hello \{"a":1\}/);
  assert.match(text, /\[electron\] \[warn\].*failed/);
  assert.equal(await readFile(service.filePath, "utf8"), `${text}\n`);
  assert.equal(
    messages.some((entry) => entry[0] === "info" && entry[1] === "hello"),
    true
  );

  service.setEnabled(false);
  host.info("ignored after disable");
  await service.flush();
  assert.equal(service.read(), text);
});

test("drops Chromium navigation warnings and their history without filtering other warnings", async (context) => {
  const host = fakeConsole();
  const service = new DebugLogService({ logsDir: await withLogsDir(context), console: host.console });
  const header = "2026-01-01T00:00:00.000Z [electron] [error] ";
  const secret = "private-ticket";
  const warning = `electron: Failed to load URL: https://asset.test/?${secret} with error: ERR_FAILED`;
  await writeFile(service.filePath, `${header}(node:1234) ${warning}\n${secret}\n${header}keep older warning\n`);
  await service.initialize();
  assert.match(service.read(), /keep older warning/);
  assert.doesNotMatch(service.read(), /private-ticket/);

  service.setEnabled(true);
  for (const prefix of ["(node:1234) ", "(electron:4321) [CODE] ", ""]) {
    host.console.error(`${prefix}${warning}\n    at ${secret}`);
  }
  host.console.error("(node:1234) electron: another warning");
  await service.flush();
  assert.match(service.read(), /another warning/);
  assert.doesNotMatch(service.read(), /private-ticket/);
  const disk = await readFile(service.filePath, "utf8");
  assert.equal(disk.split("Failed to load URL").length - 1, 1, "new navigation warnings are never appended");
  service.setEnabled(false);
});

test("trims to max lines and can clear the log file", async (context) => {
  const logsDir = await withLogsDir(context);
  const { console: host } = fakeConsole();
  const service = new DebugLogService({ logsDir, console: host, maxLines: 3 });
  await service.initialize();
  service.setEnabled(true);
  host.info("one");
  host.info("two");
  host.info("three");
  host.info("four");
  await service.flush();

  const text = service.read();
  assert.equal(text.includes("one"), false);
  assert.match(text, /two/);
  assert.match(text, /four/);
  assert.equal((await readFile(service.filePath, "utf8")).trim().split("\n").length, 3);

  await service.clear();
  assert.equal(service.read(), "");
  assert.equal(await readFile(service.filePath, "utf8"), "");
});

test("reloads previous log lines from disk", async (context) => {
  const logsDir = await withLogsDir(context);
  await writeFile(path.join(logsDir, "jumpserver-debug.log"), "old line\n");
  const service = new DebugLogService({ logsDir, console: fakeConsole().console });
  await service.initialize();
  assert.equal(service.read(), "old line");
});

test("info logs stay silent until the active debug log service is enabled", async (context) => {
  const logsDir = await withLogsDir(context);
  const { console: host } = fakeConsole();
  const service = new DebugLogService({ logsDir, console: host });
  await service.initialize();
  activateDebugLogService(service);

  const originalInfo = console.info;
  const originalWarn = console.warn;
  const captured: unknown[][] = [];
  console.info = (...args: unknown[]) => captured.push(["info", ...args]);
  console.warn = (...args: unknown[]) => captured.push(["warn", ...args]);
  context.after(() => {
    console.info = originalInfo;
    console.warn = originalWarn;
    service.setEnabled(false);
  });

  electronLog.info("hidden");
  electronLog.warn("always");
  assert.equal(
    captured.some((entry) => String(entry[1]).includes("hidden")),
    false
  );
  assert.equal(
    captured.some((entry) => String(entry[1]).includes("always")),
    true
  );

  service.setEnabled(true);
  electronLog.info("visible");
  assert.equal(
    captured.some((entry) => String(entry[1]).includes("visible")),
    true
  );
});

test("native checkpoints survive a lost log queue and are neither duplicated nor restored after clear", async (context) => {
  const logsDir = await withLogsDir(context);
  const open = async () => {
    const service = new DebugLogService({ logsDir, console: fakeConsole().console });
    await service.initialize();
    activateDebugLogService(service);
    return service;
  };
  const service = await open();
  electronLog.checkpoint("disabled");
  assert.equal(service.read(), "");
  service.setEnabled(true);
  electronLog.checkpoint("capturePage");
  const marker = readFileSync(`${service.filePath}.checkpoint`, "utf8");
  assert.match(marker, /capturePage/);
  await service.flush();
  // Simulate termination before the async append reached the main log.
  await writeFile(service.filePath, "");
  const restarted = await open();
  assert.equal(restarted.read(), marker);
  restarted.setEnabled(true);
  electronLog.checkpoint("resize");
  await restarted.flush();
  const next = await open();
  assert.equal(next.read(), restarted.read());
  next.setEnabled(true);
  electronLog.checkpoint("close shield");
  await next.clear();
  assert.equal((await open()).read(), "");
});
