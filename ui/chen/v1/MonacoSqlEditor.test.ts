import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import { catalogNameInsertion } from "~/chen/utils/sqlDialect";
import * as analysisError from "./analysisError";
import { ChenGoError } from "./api";
import * as completion from "./completion";
import * as executionRange from "./executionRange";
import source from "./MonacoSqlEditor.client.vue?raw";

describe("catalog name insertion", () => {
  it.each([
    ["FROM", "WHERE", " `db`.`t` "],
    ["", "SELECT", "`db`.`t` "],
    ["SELECT ", ";", "`db`.`t`"],
    ["(", ")", "`db`.`t`"],
    ["schema.", ".id", "`db`.`t`"],
    ["=", ",", "`db`.`t`"],
    ["表", "列", " `db`.`t` "]
  ])("preserves token boundaries between '%s' and '%s'", (left, right, expected) => {
    expect(catalogNameInsertion("`db`.`t`", left.slice(-1), right.charAt(0))).toBe(expected);
  });
});

const translations: Record<string, string> = {
  "Chen.GoV1SelectExecutionRange": "Cannot determine the current statement. Select SQL explicitly or use Run all.",
  "Chen.GoV1SqlChanged": "SQL changed while preparing to run.",
  "Chen.GoV1NothingAtCursor": "Nothing at cursor.",
  "Chen.Errors.analysis_failed":
    "Could not determine SQL statement boundaries. Select the SQL explicitly or use Run all.",
  "Chen.Errors.console_busy": "This query connection is busy. Wait for the current operation to finish.",
  "Chen.Errors.sql_parse_error": "SQL parsing failed. Check the syntax and database dialect.",
  "Chen.Errors.original_detail": "Original diagnostic details",
  "Chen.Errors.unexpected_error": "The operation failed."
};

function createHarness(analyzeImpl: (...args: any[]) => Promise<any>) {
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: "monaco-sql-editor-test", inlineTemplate: false });
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  });

  let mountedHook: (() => void) | undefined;
  let beforeUnmountHook: (() => void) | undefined;
  let contentListener: (() => void) | undefined;
  let sql = "SELECT 1;\nSELECT 2;";
  let version = 1;
  let disposed = false;
  let offset = 3;
  let selectionEmpty = true;

  const model = {
    uri: { scheme: "inmemory", path: "/model/1" },
    getValue: () => sql,
    getValueLength: () => sql.length,
    getValueInRange: () => sql,
    getVersionId: () => version,
    isDisposed: () => disposed,
    getOffsetAt: (pos: { lineNumber: number; column: number }) => pos.column - 1,
    getPositionAt: (pos: number) => ({ lineNumber: 1, column: pos + 1 }),
    getEOL: () => "\n",
    getFullModelRange: () => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: sql.length + 1 }),
    validatePosition: (pos: { lineNumber: number; column: number }) => pos,
    setValue: (next: string) => {
      sql = next;
      version += 1;
    },
    dispose: () => {
      disposed = true;
    }
  };

  const editor = {
    getSelection: () => ({
      isEmpty: () => selectionEmpty,
      getStartPosition: () => ({ lineNumber: 1, column: 1 }),
      getEndPosition: () => ({ lineNumber: 1, column: selectionEmpty ? 1 : 5 })
    }),
    getPosition: () => ({ lineNumber: 1, column: offset + 1 }),
    getLayoutInfo: () => ({ height: 200, glyphMarginLeft: 0, contentLeft: 20 }),
    getOption: () => 20,
    getTopForLineNumber: () => 0,
    getBottomForLineNumber: () => 20,
    getScrollTop: () => 0,
    getScrollLeft: () => 0,
    getVisibleRanges: () => [],
    getOffsetForColumn: () => 0,
    getVisibleColumnFromPosition: () => 1,
    onDidScrollChange: () => ({ dispose: () => {} }),
    onDidLayoutChange: () => ({ dispose: () => {} }),
    onDidChangeHiddenAreas: () => ({ dispose: () => {} }),
    onDidChangeModelContent: (cb: () => void) => {
      contentListener = cb;
      return { dispose: () => {} };
    },
    onDidChangeCursorSelection: () => ({ dispose: () => {} }),
    addAction: () => ({ dispose: () => {} }),
    trigger: () => {},
    focus: () => {},
    layout: () => {},
    render: () => {},
    updateOptions: () => {},
    dispose: () => {}
  };

  class MockEmitter {
    event = () => ({ dispose: () => {} });
    fire() {}
    dispose() {}
  }

  const monacoMock = {
    Emitter: MockEmitter,
    KeyMod: { CtrlCmd: 1, Shift: 2, Alt: 4 },
    KeyCode: { Enter: 3, KeyF: 36, Slash: 85 },
    Range: class {},
    Selection: class {},
    editor: {
      EditorOption: { lineHeight: 1, fontInfo: 2 },
      ScrollType: { Immediate: 1 },
      createModel: () => model,
      create: () => editor
    },
    languages: {
      registerFoldingRangeProvider: () => ({ dispose: () => {} }),
      registerCompletionItemProvider: () => ({ dispose: () => {} }),
      CompletionItemKind: {}
    }
  };

  const hostEl = {
    clientWidth: 400,
    clientHeight: 200,
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const vueWrapper = {
    ...Vue,
    shallowRef: (init: unknown) => {
      const r = Vue.shallowRef(init);
      if (init === null) r.value = hostEl;
      return r;
    },
    onMounted: (fn: () => void) => {
      mountedHook = fn;
    },
    onBeforeUnmount: (fn: () => void) => {
      beforeUnmountHook = fn;
    }
  };

  const origGetComputedStyle = globalThis.getComputedStyle;
  const origMutationObserver = globalThis.MutationObserver;
  const origDocument = globalThis.document;
  const origRequestAnimationFrame = globalThis.requestAnimationFrame;
  const origCancelAnimationFrame = globalThis.cancelAnimationFrame;

  globalThis.getComputedStyle = (() => ({ getPropertyValue: () => "monospace" })) as any;
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  } as any;
  if (!globalThis.document) {
    (globalThis as any).document = { documentElement: {} };
  }
  globalThis.requestAnimationFrame = (() => 1) as any;
  globalThis.cancelAnimationFrame = (() => {}) as any;

  const analyze = vi.fn(analyzeImpl);
  const props = Vue.reactive({
    modelValue: sql,
    dialect: "mysql",
    consoleId: "c1",
    api: { analyze } as any,
    canCopy: true,
    canPaste: true,
    online: true,
    visible: true
  });

  const emitted: { event: string; args: unknown[] }[] = [];
  let exposed: { run: () => Promise<void> | undefined } | null = null;

  const component = new Function("require", `const exports = {};\n${outputText}\nreturn exports.default;`)(
    (name: string) => {
      if (name === "vue") return vueWrapper;
      if (name === "vue-i18n") return { useI18n: () => ({ t: (key: string) => translations[key] ?? key }) };
      if (name === "./analysisError") return analysisError;
      if (name === "./executionRange") return executionRange;
      if (name === "./completion") return completion;
      if (name === "./monaco") return { applyChenMonacoTheme: () => {}, monaco: monacoMock };
      if (name === "~/chen/utils/sqlDialect") return { chenSqlDialect: () => ({ monaco: "sql", quote: "`" }) };
      if (name === "~/chen/utils/sqlFormat") return { formatChenSql: (s: string) => s };
      if (name === "~/composables/useWorkspaceClipboardPaste")
        return { registerWorkspaceClipboardSurface: () => () => {} };
      return {};
    }
  );

  const scope = Vue.effectScope();
  scope.run(() => {
    component.setup(props, {
      expose: (api: any) => (exposed = api),
      emit: (event: string, ...args: unknown[]) => emitted.push({ event, args }),
      attrs: {},
      slots: {}
    });
  });
  mountedHook?.();

  const cleanup = () => {
    beforeUnmountHook?.();
    scope.stop();
    globalThis.getComputedStyle = origGetComputedStyle;
    globalThis.MutationObserver = origMutationObserver;
    if (!origDocument) delete (globalThis as any).document;
    globalThis.requestAnimationFrame = origRequestAnimationFrame;
    globalThis.cancelAnimationFrame = origCancelAnimationFrame;
  };

  return {
    props,
    analyze,
    emitted,
    run: () => exposed!.run(),
    editDocument: (next: string) => {
      sql = next;
      version += 1;
      contentListener?.();
    },
    setOffset: (next: number) => {
      offset = next;
    },
    setSelectionEmpty: (empty: boolean) => {
      selectionEmpty = empty;
    },
    unmount: () => beforeUnmountHook?.(),
    cleanup
  };
}

describe("currentStatement analysis retry in MonacoSqlEditor", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries once after 500ms on console_busy and runs when retry succeeds", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const h = createHarness(async (_cid, _doc, version) => {
      calls += 1;
      if (calls === 1)
        throw new ChenGoError("console_busy", "Metadata is unavailable while this console is executing", 409);
      return { document_version: version, statements: [{ from: 0, to: 9, kind: "select" }] };
    });
    try {
      const pending = h.run();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.analyze).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(500);
      await pending;
      expect(h.analyze).toHaveBeenCalledTimes(2);
      expect(h.emitted.filter((e) => e.event === "run")).toEqual([{ event: "run", args: ["SELECT 1;", 1] }]);
    } finally {
      h.cleanup();
    }
  });

  it("does not retry deterministic 4xx parse errors and formats multi-line diagnostics with newline", async () => {
    vi.useFakeTimers();
    const h = createHarness(async () => {
      throw new ChenGoError("sql_parse_error", "line 1: syntax error", 400);
    });
    try {
      await h.run();
      expect(h.analyze).toHaveBeenCalledTimes(1);
      expect(h.emitted.filter((e) => e.event === "editorError").at(-1)?.args[0]).toBe(
        `${translations["Chen.GoV1SelectExecutionRange"]}\n${translations["Chen.Errors.sql_parse_error"]}\nOriginal diagnostic details: line 1: syntax error`
      );
    } finally {
      h.cleanup();
    }
  });

  it("cancels the retry timer on document edit and does not issue a retry request", async () => {
    vi.useFakeTimers();
    const h = createHarness(async () => {
      throw new ChenGoError("console_busy", "busy", 409);
    });
    try {
      const pending = h.run();
      await vi.advanceTimersByTimeAsync(100);
      expect(h.analyze).toHaveBeenCalledTimes(1);
      h.editDocument("SELECT 99;");
      await pending;
      expect(h.emitted.filter((e) => e.event === "editorError").at(-1)?.args[0]).toBe(
        translations["Chen.GoV1SqlChanged"]
      );
      // Background debounce is 250ms, not the 500ms retry; verify right before 250ms no retry ran.
      await vi.advanceTimersByTimeAsync(100);
      expect(h.analyze).toHaveBeenCalledTimes(1);
    } finally {
      h.cleanup();
    }
  });

  it("cancels the retry timer on unmount without issuing another analyze call", async () => {
    vi.useFakeTimers();
    const h = createHarness(async () => {
      throw new ChenGoError("console_busy", "busy", 409);
    });
    try {
      const pending = h.run();
      await vi.advanceTimersByTimeAsync(100);
      expect(h.analyze).toHaveBeenCalledTimes(1);
      h.unmount();
      await pending;
      await vi.advanceTimersByTimeAsync(1000);
      expect(h.analyze).toHaveBeenCalledTimes(1);
      expect(h.emitted.filter((e) => e.event === "editorError")).toEqual([]);
    } finally {
      h.cleanup();
    }
  });

  it("re-verifies cursor offset before retrying and skips retry if cursor moved", async () => {
    vi.useFakeTimers();
    const h = createHarness(async () => {
      throw new ChenGoError("console_busy", "busy", 409);
    });
    try {
      const pending = h.run();
      await vi.advanceTimersByTimeAsync(100);
      h.setOffset(12);
      await vi.advanceTimersByTimeAsync(500);
      await pending;
      expect(h.analyze).toHaveBeenCalledTimes(1);
      expect(h.emitted.filter((e) => e.event === "editorError").at(-1)?.args[0]).toBe(
        translations["Chen.GoV1SqlChanged"]
      );
    } finally {
      h.cleanup();
    }
  });

  it("guards against concurrent Ctrl/Cmd+Enter re-entrancy so only the latest run emits", async () => {
    vi.useFakeTimers();
    let resolveFirst: ((v: any) => void) | undefined;
    const h = createHarness(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );
    try {
      const p1 = h.run();
      const p2 = h.run();
      resolveFirst?.({ document_version: 1, statements: [{ from: 0, to: 9, kind: "select" }] });
      await Promise.all([p1, p2]);
      expect(h.emitted.filter((e) => e.event === "run")).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });
});
