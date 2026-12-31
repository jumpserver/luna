import ts from "typescript";
import { expect, it, vi } from "vitest";
import * as Vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as snippets from "~/utils/snippetVariables";
import source from "./terminalSnippetVariables.vue?raw";

const script = compileScript(parse(source).descriptor, { id: "terminal-snippet-variables" });
const { outputText } = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext }
});

function openModal(variables: Record<string, unknown>[], count = 1) {
  const props = {
    name: "demo",
    command: variables.map((_, i) => `{{ jms_v${i} }}`).join(" "),
    variables: snippets.normalizeSnippetVariableDefinitions(
      variables.map((v, i) => ({ var_name: `v${i}`, required: true, ...v }))
    ),
    count,
    run: false,
    riskyPaste: false
  };
  const component = new Function(
    "require",
    "computed",
    "reactive",
    "ref",
    "useI18n",
    `const exports = {};\n${outputText}\nreturn exports.default;`
  )(
    (name: string) => (name === "vue" ? Vue : snippets),
    Vue.computed,
    Vue.reactive,
    Vue.ref,
    () => ({ t: String })
  );
  const emit = vi.fn();
  return { emit, ...component.setup(props, { emit, expose: vi.fn() }) };
}

it("preserves zero, false, and multiple selections and warns about pasted newlines", () => {
  const modal = openModal([
    { type: "number", default_value: 0, rules: { min: 0, max: 1 } },
    { type: "bool", default_value: false },
    { type: "multi_select", default_value: ["one", "two"], extra_args: "One:one\nTwo:two" },
    { type: "textarea", default_value: "a\nb" }
  ]);
  expect(modal.warnPaste.value).toBe(true);
  modal.submit();
  expect(modal.emit).toHaveBeenCalledWith("close", "0 false one,two a\nb");
  modal.fields[0].value = 2;
  expect(modal.canSend.value).toBe(false);
  expect(modal.validation.value[0].error).toBe("Snippets.VariableValueInvalid");
});

it("shows a pattern message for invalid input without flagging an untouched required field", () => {
  const modal = openModal([{ type: "text", rules: { pattern: "[a-z]+", pattern_message: "Lowercase" } }]);
  expect(modal.validation.value[0]).toEqual({ valid: false, error: undefined });
  modal.fields[0].value = "BAD";
  expect(modal.validation.value[0]).toEqual({ valid: false, error: "Lowercase" });
  modal.fields[0].value = "valid";
  expect(modal.validation.value[0]).toEqual({ valid: true, error: undefined });
});

it("requires manual secret input and broadcast consent and keeps the preview masked", () => {
  const modal = openModal([{ type: "secret", has_secret_default: true }], 2);
  expect(modal.fields[0].value).toBe("");
  modal.fields[0].value = "dummy-$&";
  expect(modal.preview.value).toBe("••••••");
  modal.submit();
  expect(modal.emit).not.toHaveBeenCalled();
  modal.confirmBroadcast.value = true;
  modal.submit();
  expect(modal.emit).toHaveBeenCalledWith("close", "dummy-$&");
  expect(modal.fields[0].value).toBe("");
  expect(modal.canSend.value).toBe(false);
});

it("keeps single-terminal text and select validation and clears a cancelled secret", () => {
  const modal = openModal([
    { type: "text", default_value: " " },
    { type: "select", default_value: "a", extra_args: "A:a\nB:b" },
    { type: "secret" }
  ]);
  modal.fields[2].value = "local-test";
  expect(modal.canSend.value).toBe(false);
  modal.fields[0].value = "hello";
  expect(modal.canSend.value).toBe(true);
  expect(modal.preview.value).toBe("hello a ••••••");
  modal.close(null);
  expect(modal.emit).toHaveBeenCalledWith("close", null);
  expect(modal.fields[2].value).toBe("");
});
