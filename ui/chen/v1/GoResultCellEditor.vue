<script setup lang="ts">
import type { ICellEditorParams } from "ag-grid-community";
import { ref } from "vue";

const props = defineProps<{
  params: ICellEditorParams & {
    openDialog?: (data: Record<string, unknown> | undefined, colId: string, pasted?: string) => void;
    prepare?: (data: Record<string, unknown> | undefined, colId: string) => boolean | Promise<boolean>;
  };
}>();
const input = ref<HTMLInputElement | null>(null);
const value = ref(props.params.value == null ? "" : String(props.params.value));
const ready = ref(!props.params.prepare);
let finishWhenReady = false;
let changed = false;
const key = props.params.eventKey;
if (key === "Backspace" || key === "Delete") {
  value.value = "";
  changed = true;
} else if (key?.length === 1) {
  value.value = key;
  changed = true;
}

// A text input silently drops line breaks, so editing a multi-line value in
// place would flatten it. Open the full cell dialog instead, unless a typed key
// is replacing the whole value anyway.
const multiline = key !== "Process" && /[\r\n]/.test(value.value);

function prepared(allowed: boolean) {
  if (!input.value?.isConnected) return;
  ready.value = allowed;
  if (!allowed || (finishWhenReady && document.activeElement === input.value)) props.params.stopEditing(true);
}

defineExpose({
  isCancelBeforeStart: () => {
    if (multiline) {
      const { openDialog, data, column } = props.params;
      openDialog?.(data, column.getColId());
    }
    return multiline;
  },
  // An untouched NULL stays NULL; deleting text deliberately produces an empty
  // string. Keep numbers as text so the grid never rounds precise values.
  isCancelAfterEnd: () => !ready.value,
  getValue: () => (ready.value && changed ? value.value : props.params.value),
  afterGuiAttached: () => {
    input.value?.focus({ preventScroll: true });
    if (key === "F2" || changed) {
      input.value?.setSelectionRange(value.value.length, value.value.length);
    } else {
      input.value?.select();
    }
    const { prepare, data, column } = props.params;
    if (prepare) {
      const check = prepare(data, column.getColId());
      if (typeof check === "boolean") prepared(check);
      else void check.then(prepared, () => prepared(false));
    }
  }
});
function change(event: Event) {
  finishWhenReady = false;
  value.value = (event.target as HTMLInputElement).value;
  changed = true;
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    event.stopPropagation();
  } else if (!ready.value && event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    finishWhenReady = true;
  }
}
function paste(event: ClipboardEvent) {
  if (event.defaultPrevented) return;
  const text = event.clipboardData?.getData("text/plain");
  const field = input.value;
  if (!text || !field || !/[\r\n]/.test(text)) return;
  event.preventDefault();
  const replacement =
    field.value.slice(0, field.selectionStart ?? 0) + text + field.value.slice(field.selectionEnd ?? 0);
  const { openDialog, data, column } = props.params;
  ready.value = false;
  props.params.stopEditing(true);
  openDialog?.(data, column.getColId(), replacement);
}
</script>

<template>
  <input
    ref="input"
    class="ag-input-field-input ag-text-field-input h-full w-full"
    type="text"
    :value="value"
    :aria-label="params.colDef.headerName"
    :aria-busy="!ready"
    :spellcheck="false"
    @input="change"
    @paste="paste"
    @keydown="keydown"
  />
</template>
