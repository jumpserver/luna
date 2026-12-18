import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import source from "./GoResultCellEditor.vue?raw";

interface Editor {
  isCancelBeforeStart: () => boolean;
  getValue: () => unknown;
}

function setupEditor(value: unknown, eventKey: string | null = null) {
  const { descriptor } = parse(source);
  const script = compileScript(descriptor, { id: "go-result-cell-editor-test", inlineTemplate: true });
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  });
  const component = new Function("require", `const exports = {};\n${outputText}\nreturn exports.default;`)(
    (name: string) => (name === "vue" ? Vue : {})
  );
  const openDialog = vi.fn();
  const params = {
    value,
    eventKey,
    data: { __row: 1 },
    column: { getColId: () => "column_0" },
    colDef: { headerName: "memFiltrosExp" },
    openDialog
  };
  // Run setup() directly: what is under test is the exposed editor API, not the DOM.
  let editor: Editor | null = null;
  component.setup({ params }, { expose: (api: Editor) => (editor = api), emit: () => {}, attrs: {}, slots: {} });
  return { editor: editor!, openDialog };
}

it("opens the cell dialog instead of flattening a multi-line value", () => {
  const { editor, openDialog } = setupEditor("NO IMPORTAR\nAure: exportado", "F2");
  expect(editor.isCancelBeforeStart()).toBe(true);
  expect(openDialog).toHaveBeenCalledWith({ __row: 1 }, "column_0");
});

it("edits single-line values in place", () => {
  const { editor, openDialog } = setupEditor("one line", "F2");
  expect(editor.isCancelBeforeStart()).toBe(false);
  expect(openDialog).not.toHaveBeenCalled();
});

it("lets a typed key replace a multi-line value in place", () => {
  const { editor, openDialog } = setupEditor("a\r\nb", "x");
  expect(editor.isCancelBeforeStart()).toBe(false);
  expect(editor.getValue()).toBe("x");
  expect(openDialog).not.toHaveBeenCalled();
});
