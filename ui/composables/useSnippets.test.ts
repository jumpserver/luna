import { describe, expect, it } from "vitest";
import bottomPanels from "~/components/SideBar/bottomPanels.vue?raw";
import snippetComposable from "~/composables/useSnippets.ts?raw";
import {
  isTerminalSnippetModule,
  isSnippetValueValid,
  validSnippetDefinition,
  normalizeSnippetVariableDefinitions,
  normalizeSnippetVariableFields,
  renderSnippetCommand,
  secretDefaultsToClear,
  serializeSnippetVariableDefinitions
} from "~/utils/snippetVariables";

describe("snippet variables", () => {
  it.each(["shell", "raw", "win_shell", "python"])("allows terminal-compatible module: %s", (module) => {
    expect(isTerminalSnippetModule(module)).toBe(true);
  });

  it("keeps database scripts out of terminal batch commands", () => {
    expect(isTerminalSnippetModule("mysql")).toBe(false);
  });

  it("normalizes Luna-compatible form metadata", () => {
    expect(
      normalizeSnippetVariableFields({
        actions: {
          GET: {
            name: { type: "string", label: "Name", required: true, default: "root" },
            environment: {
              type: "labeled_choice",
              label: "Environment",
              required: false,
              choices: [{ value: "prod", label: "Production" }]
            }
          }
        }
      })
    ).toEqual([
      {
        key: "name",
        type: "string",
        label: "Name",
        helpText: "",
        required: true,
        defaultValue: "root",
        choices: []
      },
      {
        key: "environment",
        type: "labeled_choice",
        label: "Environment",
        helpText: "",
        required: false,
        defaultValue: "",
        choices: [{ value: "prod", label: "Production" }]
      }
    ]);
  });

  it("replaces only known jms variables without interpreting replacement characters", () => {
    expect(
      renderSnippetCommand("echo {{ jms_name }} {{jms_environment}} {{ untouched }}", {
        name: "$&",
        environment: "prod"
      })
    ).toBe("echo $& prod {{ untouched }}");
  });

  it("round-trips editable script variable definitions", () => {
    const definitions = normalizeSnippetVariableDefinitions([
      {
        id: "variable-1",
        name: "Environment",
        var_name: "environment",
        type: { value: "select", label: "Select" },
        required: true,
        select_default_value: "prod",
        tips: "Deployment environment",
        extra_args: "Production:prod\nStaging:staging"
      }
    ]);

    expect(definitions).toEqual([
      {
        id: "variable-1",
        name: "Environment",
        varName: "environment",
        type: "select",
        required: true,
        defaultValue: "prod",
        tips: "Deployment environment",
        options: "Production:prod\nStaging:staging"
      }
    ]);
    expect(serializeSnippetVariableDefinitions(definitions)).toEqual([
      {
        id: "variable-1",
        name: "Environment",
        var_name: "environment",
        type: "select",
        required: true,
        tips: "Deployment environment",
        extra_args: "Production:prod\nStaging:staging",
        group: "",
        rules: {},
        default_value: "prod"
      }
    ]);
  });

  it("round-trips typed script variables through the sidebar and editor without touching saved secrets", () => {
    const items = [
      { type: "text", default_value: "app", rules: { pattern: "[a-z]+" }, group: "Basic" },
      { type: "textarea", default_value: "first\nsecond" },
      { type: "number", default_value: 0, rules: { min: 0, max: 10, integer: true } },
      { type: "bool", default_value: false },
      { type: "select", default_value: "repo:tag", extra_args: "Image:repo:tag" },
      { type: "multi_select", default_value: ["a,b", "b"], extra_args: "One:a,b\nTwo:b" },
      { type: "secret", default_value: null, has_secret_default: true, rules: { min_length: 4 } }
    ].map((item, index) => ({ ...item, id: String(index), var_name: `field_${index}` }));
    const definitions = normalizeSnippetVariableDefinitions(normalizeSnippetVariableDefinitions(items));
    expect(definitions.every(validSnippetDefinition)).toBe(true);
    const body = serializeSnippetVariableDefinitions(definitions);
    for (const [index, { type, default_value, id }] of items.entries()) {
      expect(body[index]).toMatchObject({ type, default_value, id });
    }
    expect(body[0]).toMatchObject({ rules: { pattern: "[a-z]+" }, group: "Basic" });
    expect(body[2]?.rules).toEqual(items[2]?.rules);
    expect(body[6]).not.toHaveProperty("secret_default");
    expect(body[6]).not.toHaveProperty("clear_secret_default");
    expect(definitions[6]?.hasSecretDefault).toBe(true);
    expect(isSnippetValueValid(definitions[2]!, 11)).toBe(false);
    expect(isSnippetValueValid(definitions[2]!, 1.5)).toBe(false);
    expect(isSnippetValueValid(definitions[5]!, ["unknown"])).toBe(false);
  });

  it("only replaces or clears a secret on explicit input and never reads an echoed password", () => {
    const [field] = normalizeSnippetVariableDefinitions([
      {
        var_name: "token",
        type: "secret",
        default_value: "ignored",
        secret_default: "ignored",
        has_secret_default: true
      }
    ]);
    expect(JSON.stringify(field)).not.toContain("ignored");
    const write = (patch: Partial<typeof field>) => serializeSnippetVariableDefinitions([{ ...field!, ...patch }])[0];
    expect(write({ secretDefault: "" })).not.toHaveProperty("secret_default");
    expect(write({ secretDefault: " synthetic " })).toMatchObject({
      secret_default: " synthetic ",
      default_value: null
    });
    const clear = write({ secretDefault: "discard", clearSecretDefault: true });
    expect(clear).toMatchObject({ clear_secret_default: true });
    expect(clear).not.toHaveProperty("secret_default");
  });

  it("lists only stored secrets being cleared, deleted or converted, using their original names", () => {
    const saved = normalizeSnippetVariableDefinitions(
      ["clear", "delete", "convert", "keep", "replace", "empty"].map((id) => ({
        id,
        var_name: id,
        type: "secret",
        has_secret_default: id !== "empty"
      }))
    );
    expect(secretDefaultsToClear(saved, saved)).toEqual([]);
    const edited = [
      { ...saved[0]!, varName: "renamed", clearSecretDefault: true },
      { ...saved[2]!, type: "text" as const },
      saved[3]!,
      { ...saved[4]!, secretDefault: "new-value" }
    ];
    expect(secretDefaultsToClear(saved, edited).map((item) => item.varName)).toEqual(["clear", "delete", "convert"]);
  });

  it("checks rule bounds even when the default is empty", () => {
    const valid = (type: string, rules: Record<string, number>) =>
      validSnippetDefinition(normalizeSnippetVariableDefinitions([{ var_name: "test", type, rules }])[0]!);
    expect(valid("number", { min: 2, max: 1 })).toBe(false);
    expect(valid("number", { max: 1e16 })).toBe(false);
    expect(valid("text", { min_length: -1 })).toBe(false);
    expect(valid("textarea", { max_length: 1.5 })).toBe(false);
    expect(valid("secret", { max_length: 4097 })).toBe(false);
    expect(valid("secret", { min_length: 0, max_length: 4096 })).toBe(true);
  });

  it("rejects duplicate choices and prevents unknown types from being saved as text", () => {
    const unknown = normalizeSnippetVariableDefinitions([{ var_name: "k", type: "future" }]);
    expect(() => serializeSnippetVariableDefinitions(unknown)).toThrow();
    const [field] = normalizeSnippetVariableDefinitions([
      { var_name: "key", type: "multi_select", extra_args: "A:a\nB:a" }
    ]);
    expect(validSnippetDefinition(field!)).toBe(false);
  });
});

describe("snippet deletion", () => {
  it("confirms before deleting and removes the deleted script from local state", () => {
    expect(bottomPanels).toContain(':items="snippetActionItems(snippet)"');
    expect(bottomPanels).toContain('@click.stop="copySnippet(snippet)"');
    expect(bottomPanels).toContain("content: 'min-w-24'");
    expect(bottomPanels).toContain("opacity-40");
    expect(bottomPanels).toContain("onSelect: () => openDeleteSnippet(snippet)");
    expect(bottomPanels).toContain(":description=\"t('Snippets.DeleteConfirm'");
    expect(snippetComposable).toContain("await deleteCommandSnippet(id)");
    expect(snippetComposable).toContain("snippets.value = snippets.value.filter");
  });
});
