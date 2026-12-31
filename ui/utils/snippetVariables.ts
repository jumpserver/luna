export interface SnippetVariableField {
  key: string;
  type: "string" | "labeled_choice";
  label: string;
  helpText: string;
  required: boolean;
  defaultValue: string;
  choices: Array<{ value: string; label: string }>;
}

export const snippetVariableTypes = ["text", "textarea", "number", "bool", "select", "multi_select", "secret"] as const;
export type SnippetVariableType = (typeof snippetVariableTypes)[number];
export type SnippetValue = string | number | boolean | string[] | null;

export interface SnippetVariableDefinition {
  id?: string;
  name: string;
  varName: string;
  type: SnippetVariableType;
  required: boolean;
  defaultValue: SnippetValue;
  tips: string;
  options: string;
  group?: string;
  rules?: Record<string, unknown>;
  hasSecretDefault?: boolean;
  // Write-only. Keep these two fields local to the current editor.
  secretDefault?: string;
  clearSecretDefault?: boolean;
  unsupportedType?: string;
}

export const isTerminalSnippetModule = (module: string) => ["shell", "raw", "win_shell", "python"].includes(module);

const TERMINAL_PROFILE_SNIPPET_MODULES: Record<string, string[]> = {
  linux: ["shell", "raw"],
  windows: ["win_shell", "raw"],
  mysql: ["mysql", "mariadb"],
  postgresql: ["postgresql"],
  sqlserver: ["sqlserver"],
  oracle: ["oracle"],
  dameng: ["dameng"]
};

/** Whether a snippet of `module` can be typed into a terminal of the given command profile. */
export const snippetMatchesTerminalProfile = (module: string, profile: string) =>
  TERMINAL_PROFILE_SNIPPET_MODULES[profile]?.includes(module) ?? false;

export const snippetHasVariables = (command: string) => /\{\{\s*jms_\w+\s*\}\}/.test(command);

export const renderSnippetCommand = (command: string, values: Record<string, string>) =>
  command.replace(/\{\{\s*(\w+)\s*\}\}/g, (placeholder, variableName: string) => {
    if (!variableName.startsWith("jms_")) return placeholder;

    const fieldKey = variableName.slice(4);
    return Object.hasOwn(values, fieldKey) ? (values[fieldKey] ?? "") : placeholder;
  });

export const normalizeSnippetVariableFields = (data: unknown): SnippetVariableField[] => {
  const fields = (data as any)?.actions?.GET;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return [];

  return Object.entries(fields).map(([key, rawField]) => {
    const field = rawField as any;
    if (field?.type !== "string" && field?.type !== "labeled_choice") {
      throw new Error(`Unsupported snippet variable type: ${String(field?.type || "unknown")}`);
    }

    return {
      key,
      type: field.type,
      label: String(field.label || key),
      helpText: String(field.help_text || ""),
      required: field.required === true,
      defaultValue: String(field.default ?? ""),
      choices: Array.isArray(field.choices)
        ? field.choices.map((choice: any) => ({
            value: String(choice?.value ?? ""),
            label: String(choice?.label ?? choice?.value ?? "")
          }))
        : []
    };
  });
};

export function snippetOptions(options: string) {
  return options
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf(":");
      if (separator < 0) return { label: line, value: line };
      const value = line.slice(separator + 1).trim();
      return { label: line.slice(0, separator).trim() || value, value };
    });
}

function typedDefault(type: SnippetVariableType, value: unknown): SnippetValue {
  if (type === "secret" || value == null || value === "") return null;
  if (type === "bool") return value === true || value === "true" || value === 1;
  if (type === "number") return Number(value);
  if (type === "multi_select") return Array.isArray(value) ? value.map(String) : [];
  return String(value);
}

export const normalizeSnippetVariableDefinitions = (value: unknown): SnippetVariableDefinition[] => {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const varName = String(raw.varName ?? raw.var_name ?? "")
      .trim()
      .replace(/^jms_/, "");
    if (!varName) return [];
    const kind = typeof raw.type === "object" && raw.type && "value" in raw.type ? raw.type.value : raw.type;
    const type = snippetVariableTypes.find((candidate) => candidate === kind);
    const unsupportedType = raw.unsupportedType || (!type && kind);
    const extra = raw.extra_args ?? raw.options;
    const options = typeof extra === "object" && extra && "options" in extra ? extra.options : extra;
    const legacy = type === "select" ? raw.select_default_value : raw.text_default_value;

    return [
      {
        ...(raw.id ? { id: String(raw.id) } : {}),
        name: String(raw.name || varName),
        varName,
        type: type ?? "text",
        ...(unsupportedType ? { unsupportedType: String(unsupportedType) } : {}),
        required: raw.required === true,
        defaultValue: typedDefault(type ?? "text", raw.defaultValue ?? raw.default_value ?? legacy),
        tips: String(raw.tips || ""),
        options: String(options ?? ""),
        ...(typeof raw.group === "string" ? { group: raw.group } : {}),
        ...(raw.rules && typeof raw.rules === "object" ? { rules: { ...raw.rules } } : {}),
        ...(type === "secret" ? { hasSecretDefault: Boolean(raw.hasSecretDefault ?? raw.has_secret_default) } : {})
      }
    ];
  });
};

export function secretDefaultsToClear(saved: SnippetVariableDefinition[], edited: SnippetVariableDefinition[]) {
  return saved.filter((variable) => {
    if (!variable.hasSecretDefault) return false;
    const current = edited.find((item) => item.id === variable.id);
    return current?.type !== "secret" || current.clearSecretDefault;
  });
}

export const serializeSnippetVariableDefinitions = (variables: SnippetVariableDefinition[]) =>
  variables.map((variable) => {
    if (variable.unsupportedType) throw new Error("Unsupported script variable type");
    const secret = variable.type === "secret";
    return {
      ...(variable.id ? { id: variable.id } : {}),
      name: variable.name.trim() || variable.varName.trim(),
      var_name: variable.varName.trim().replace(/^jms_/, ""),
      type: variable.type,
      required: variable.required,
      tips: variable.tips,
      group: variable.group ?? "",
      rules: variable.rules ?? {},
      extra_args: ["select", "multi_select"].includes(variable.type) ? variable.options.trim() : "",
      default_value: secret ? null : variable.defaultValue,
      ...(secret && variable.clearSecretDefault
        ? { clear_secret_default: true }
        : secret && variable.secretDefault
          ? { secret_default: variable.secretDefault }
          : {})
    };
  });

const textLimits = { text: 1024, textarea: 65536, secret: 4096 };

export function isSnippetValueValid(field: SnippetVariableDefinition, value: SnippetValue): boolean {
  if (field.unsupportedType) return false;
  if (value == null || value === "" || (Array.isArray(value) && !value.length)) return !field.required;
  const rules = field.rules ?? {};
  switch (field.type) {
    case "bool":
      return typeof value === "boolean";
    case "number":
      return (
        typeof value === "number" &&
        Math.abs(value) <= 1e15 &&
        (rules.integer === false || Number.isInteger(value)) &&
        (rules.min == null || value >= Number(rules.min)) &&
        (rules.max == null || value <= Number(rules.max))
      );
    case "select":
    case "multi_select": {
      const allowed = new Set(snippetOptions(field.options).map((item) => item.value));
      return field.type === "select"
        ? typeof value === "string" && allowed.has(value)
        : Array.isArray(value) && value.every((item) => allowed.has(item));
    }
    default: {
      if (typeof value !== "string") return false;
      const max = textLimits[field.type];
      const length = Array.from(value).length;
      if (length < Number(rules.min_length ?? 0) || length > Math.min(max, Number(rules.max_length ?? max)))
        return false;
      if (!rules.pattern) return true;
      if (length > 4096) return false;
      try {
        return new RegExp(`^(?:${rules.pattern})$`, "u").test(value);
      } catch {
        return false;
      }
    }
  }
}

export function validSnippetDefinition(field: SnippetVariableDefinition): boolean {
  const rules = field.rules ?? {};
  if (field.type === "number") {
    const min = Number(rules.min ?? -1e15);
    const max = Number(rules.max ?? 1e15);
    if (!(min >= -1e15 && min <= max && max <= 1e15)) return false;
  }
  if (field.type === "text" || field.type === "textarea" || field.type === "secret") {
    const limit = textLimits[field.type];
    const min = Number(rules.min_length ?? 0);
    const max = Number(rules.max_length ?? limit);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1 || min > max || max > limit)
      return false;
  }
  if (field.type === "select" || field.type === "multi_select") {
    const options = snippetOptions(field.options).map((item) => item.value);
    if (!options.length || options.length > 200 || options.includes("") || new Set(options).size !== options.length)
      return false;
  }
  const value = field.type === "secret" ? (field.secretDefault ?? null) : field.defaultValue;
  return isSnippetValueValid({ ...field, required: false }, value);
}
