<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { applyChenMonacoTheme, monaco } from "../monaco";
import { hasMongoSyntaxError } from "../mongo/mongoQuery";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    fields: string[];
    canCopy: boolean;
    canPaste: boolean;
    disabled: boolean;
    active?: boolean;
    serverInvalid?: boolean;
  }>(),
  { active: true }
);
const emit = defineEmits<{ "update:modelValue": [value: string]; run: [] }>();
const { t } = useI18n();
const host = ref<HTMLElement>();
const diagnostic = computed(() => (hasMongoSyntaxError(props.modelValue) ? t("Chen.MongoDetails.FilterSyntax") : ""));
const height = ref(28);
const language = "chen-mongo-filter";
const operatorNames = ["$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in"];
const typeNames = ["$oid", "$date", "$numberInt", "$numberLong", "$numberDouble", "$numberDecimal"];
let model: monaco.editor.ITextModel | undefined;
let editor: monaco.editor.IStandaloneCodeEditor | undefined;
let provider: monaco.IDisposable | undefined;
let observer: MutationObserver | undefined;
let mounted = false;

function registerLanguage() {
  if (monaco.languages.getLanguages().some((entry) => entry.id === language)) return;
  monaco.languages.register({ id: language });
  monaco.languages.setLanguageConfiguration(language, {
    brackets: [
      ["{", "}"],
      ["[", "]"]
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: '"', close: '"', notIn: ["string"] }
    ],
    wordPattern: /[\w.$\-\u0080-\uFFFF]+/
  });
  monaco.languages.setMonarchTokensProvider(language, {
    tokenizer: {
      root: [
        [/"\$(?:\\.|[^"\\])*"(?=\s*:)/, "keyword"],
        [/"(?:\\.|[^"\\])*"(?=\s*:)/, "property"],
        [/"(?:\\.|[^"\\])*"?/, "string"],
        [/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?/i, "number"],
        [/'(?:\\.|[^'\\])*'?/, "string"],
        [/[$\w.]+(?=\s*:)/, "property"],
        [/\b(?:true|false|null)\b/, "constant"],
        [/[{}[\],:]/, "delimiter"],
        [/\s+/, "white"]
      ]
    }
  });
}

// Track only the syntactic position that owns the key being completed. A quoted
// string value and a key can have the same prefix but need different suggestions.
interface Scope {
  role: "query" | "comparison" | "logical-array" | "array" | "literal";
  key: string;
}
function complete(candidate: monaco.editor.ITextModel, position: monaco.Position): monaco.languages.CompletionList {
  const none = { suggestions: [] };
  if (candidate !== model || !props.active || props.disabled || candidate.getValueLength() > 8192) return none;
  const text = candidate.getValue();
  const offset = candidate.getOffsetAt(position);
  const stack: Scope[] = [];
  let previous = "";
  let start = offset;
  let end = offset;
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*(?:"|$)|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    const token = match[0];
    const i = match.index!;
    if (i >= offset) break;
    const owner = stack.at(-1);
    if (offset <= i + token.length && !/^[{}[\],:]$/.test(token)) {
      start = i;
      end = i + token.length;
      if (token.startsWith('"') && !token.endsWith('"') && /^[}\],:]/.test(text.slice(offset))) end = offset;
      break;
    }
    if (token === "{")
      stack.push({
        role: !owner || owner.role === "logical-array" ? "query" : owner.role === "query" ? "comparison" : "literal",
        key: ""
      });
    else if (token === "[")
      stack.push({
        role: owner?.role === "query" && ["$and", "$or"].includes(owner.key) ? "logical-array" : "array",
        key: ""
      });
    else if (token === "}" || token === "]") stack.pop();
    else if (owner && (previous === "{" || previous === ",") && token.startsWith('"')) {
      try {
        owner.key = String(JSON.parse(token));
      } catch {
        owner.key = "";
      }
    }
    previous = token;
  }
  const role = stack.at(-1)?.role;
  const isRoot = !role && !previous && !text.slice(0, start).trim() && !text.slice(end).trim();
  if (!isRoot && (!["{", ","].includes(previous) || role === "logical-array" || role === "array" || !role)) return none;
  const from = candidate.getPositionAt(start);
  const to = candidate.getPositionAt(end);
  if (from.lineNumber !== to.lineNumber) return none;
  const range = new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
  const keys =
    role === "literal"
      ? typeNames
      : role === "comparison"
        ? [...operatorNames, ...typeNames]
        : [...props.fields, "$and", "$or"];
  const colon = /^\s*:/.test(text.slice(end));
  const before = text.slice(start, offset).replace(/^"/, "").replace(/"$/, "");
  const snippetEscape = (value: string) => value.replace(/[\\$}]/g, "\\$&");
  return {
    suggestions: [...new Set(keys)]
      .filter((key) => key.toLowerCase().includes(before.toLowerCase()))
      .map((key) => {
        const operator = key.startsWith("$");
        const kind = operator
          ? monaco.languages.CompletionItemKind.Operator
          : monaco.languages.CompletionItemKind.Field;
        const example =
          key === "$and" || key === "$or"
            ? "[{$0}]"
            : key === "$in"
              ? "[$0]"
              : typeNames.includes(key)
                ? '"$0"'
                : operator
                  ? `\${1:0}`
                  : `\${1:null}`;
        const replacement = snippetEscape(JSON.stringify(key)) + (colon ? "" : ": " + example);
        return {
          label: key,
          kind,
          range,
          detail: typeNames.includes(key)
            ? "Extended JSON"
            : operator
              ? t("Chen.MongoDetails.QueryOperator")
              : t("Chen.MongoDetails.CollectionField"),
          filterText: (text[start] === '"' ? '"' : "") + key,
          sortText: (operator ? "1" : "0") + key,
          insertText: isRoot ? `{ ${replacement} }` : replacement,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
        };
      })
  };
}

function block(event: Event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}
function clipboard(event: Event) {
  const type = event.type;
  if (
    (["copy", "cut", "dragstart"].includes(type) && !props.canCopy) ||
    (["cut", "paste", "drop"].includes(type) && (!props.canPaste || props.disabled))
  )
    block(event);
}
function beforeInput(event: InputEvent) {
  if ((!props.canPaste || props.disabled) && /^(?:insertFromPaste|insertFromDrop|deleteByCut)/.test(event.inputType))
    block(event);
}
function keydown(event: KeyboardEvent) {
  const key = event.key.toLowerCase();
  const mod = event.ctrlKey || event.metaKey;
  if (mod && key === "enter") {
    block(event);
    if (props.active && !props.disabled && !event.isComposing) emit("run");
    return;
  }
  if (
    (!props.canCopy && ((mod && ["c", "x", "insert"].includes(key)) || (event.shiftKey && key === "delete"))) ||
    ((!props.canPaste || props.disabled) &&
      ((mod && ["v", "x"].includes(key)) || (event.shiftKey && ["insert", "delete"].includes(key))))
  )
    block(event);
}
function start() {
  if (!mounted || !host.value || !props.active || editor) return;
  registerLanguage();
  applyChenMonacoTheme();
  model = monaco.editor.createModel(props.modelValue, language);
  provider = monaco.languages.registerCompletionItemProvider(
    { language, scheme: model.uri.scheme, pattern: model.uri.path },
    {
      triggerCharacters: ['"', "$", "{", ",", "."],
      provideCompletionItems: complete
    }
  );
  editor = monaco.editor.create(host.value, {
    model,
    theme: "chen-app",
    ariaLabel: t("Chen.Filter"),
    automaticLayout: true,
    editContext: false,
    fontFamily: getComputedStyle(host.value).getPropertyValue("--font-mono"),
    fontSize: 13,
    lineHeight: 20,
    padding: { top: 4, bottom: 4 },
    lineNumbers: "off",
    lineDecorationsWidth: 7,
    glyphMargin: false,
    folding: false,
    minimap: { enabled: false },
    guides: { indentation: false, bracketPairs: false },
    wordWrap: "on",
    scrollBeyondLastLine: false,
    renderLineHighlight: "none",
    scrollbar: { horizontal: "hidden", verticalScrollbarSize: 5, useShadows: false, alwaysConsumeMouseWheel: false },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    renderValidationDecorations: "on",
    autoSurround: "never",
    readOnly: props.disabled,
    domReadOnly: props.disabled,
    contextmenu: false,
    selectionClipboard: false,
    copyWithSyntaxHighlighting: false,
    dropIntoEditor: { enabled: false },
    pasteAs: { enabled: false },
    links: false,
    tabFocusMode: true,
    stickyScroll: { enabled: false },
    fixedOverflowWidgets: true,
    quickSuggestions: { other: true, strings: true, comments: false },
    wordBasedSuggestions: "off",
    suggest: { showWords: false, shareSuggestSelections: false, showInlineDetails: true },
    suggestLineHeight: 22,
    tabCompletion: "off"
  });
  updateAria();
  editor.onDidContentSizeChange(({ contentHeight }) => {
    height.value = Math.max(28, Math.min(108, contentHeight));
  });
  editor.onDidChangeModelContent(() => {
    if (!model) return;
    const text = model.getValue();
    emit("update:modelValue", text);
  });
  observer = new MutationObserver(applyChenMonacoTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme-preset"]
  });
}
function updateAria() {
  const input = host.value?.querySelector("textarea");
  input?.setAttribute("aria-invalid", String(!!diagnostic.value || !!props.serverInvalid));
}
watch([diagnostic, () => props.serverInvalid], updateAria);
watch(
  () => t("Chen.Filter"),
  (ariaLabel) => editor?.updateOptions({ ariaLabel })
);
function stop() {
  observer?.disconnect();
  provider?.dispose();
  editor?.dispose();
  model?.dispose();
  editor = undefined;
  model = undefined;
  height.value = 28;
}
watch(
  () => props.modelValue,
  (value) => {
    if (model && value !== model.getValue()) model.setValue(value);
  }
);
watch(
  () => props.disabled,
  (disabled) => {
    editor?.updateOptions({ readOnly: disabled, domReadOnly: disabled });
    if (disabled) editor?.trigger("mongo-filter", "hideSuggestWidget", null);
  }
);
watch(
  () => props.fields,
  () => editor?.trigger("mongo-filter", "hideSuggestWidget", null)
);
watch(
  () => props.active,
  (active) => (active ? start() : stop()),
  { flush: "post" }
);
onMounted(() => {
  mounted = true;
  start();
});
onBeforeUnmount(stop);
</script>

<template>
  <div class="relative min-w-0 flex-1" data-mongo-filter>
    <div
      ref="host"
      class="mongo-editor relative min-w-0 rounded border border-transparent hover:border-default focus-within:border-primary"
      :class="{ 'mongo-invalid': diagnostic || serverInvalid, 'opacity-60': disabled }"
      :style="{ height: `${height + 2}px` }"
      @keydown.capture="keydown"
      @beforeinput.capture="beforeInput"
      @copy.capture="clipboard"
      @cut.capture="clipboard"
      @paste.capture="clipboard"
      @drop.capture="clipboard"
      @dragstart.capture="clipboard"
    />
    <span v-if="!modelValue" aria-hidden="true" class="mongo-filter-placeholder font-ui-mono text-muted">{}</span>
    <p v-if="diagnostic" data-mongo-filter-diagnostic aria-live="polite" class="mt-1 text-xs text-error">
      {{ diagnostic }}
    </p>
  </div>
</template>

<style scoped>
.mongo-filter-placeholder {
  position: absolute;
  inset: 5px auto auto 8px;
  font-size: 13px;
  line-height: 20px;
  pointer-events: none;
}

.mongo-editor.mongo-invalid {
  border-color: var(--ui-error);
}

.mongo-editor :deep(.monaco-editor),
.mongo-editor :deep(.overflow-guard) {
  border-radius: inherit;
}
</style>
