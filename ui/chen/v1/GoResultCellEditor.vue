<script setup lang="ts">
import type { ICellEditorParams } from "ag-grid-community";
import { onBeforeUnmount, ref } from "vue";

const props = defineProps<{
  params: ICellEditorParams & {
    openDialog?: (data: Record<string, unknown> | undefined, colId: string, pasted?: string) => void;
    prepare?: (data: Record<string, unknown> | undefined, colId: string) => boolean | Promise<boolean>;
    trackInput?: () => () => void;
    defer?: (data: Record<string, unknown> | undefined, colId: string, value: string, check: Promise<boolean>) => void;
  };
}>();
const input = ref<HTMLInputElement | null>(null);
const value = ref(props.params.value == null ? "" : String(props.params.value));
const ready = ref(!props.params.prepare);
let pending: Promise<boolean> | undefined;
let composing = false;
let finishWhenReady = false;
let changed = false;
let releaseInput: (() => void) | undefined;
onBeforeUnmount(() => releaseInput?.());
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
  pending = undefined;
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
  // AG Grid asks this on a normal stop, not on Escape or API cancellation.
  // Hand a changed value to its owner before the input is destroyed.
  isCancelAfterEnd: () => {
    if (pending && changed && !composing) {
      const { data, column, defer } = props.params;
      defer?.(data, column.getColId(), value.value, pending);
      pending = undefined;
    }
    return !ready.value;
  },
  // An untouched NULL stays NULL; deleting text deliberately produces an empty
  // string. Keep numbers as text so the grid never rounds precise values.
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
      else {
        pending = check;
        if (changed) releaseInput = props.params.trackInput?.();
        void check.then(prepared, () => prepared(false));
      }
    }
  }
});
function change(event: Event) {
  finishWhenReady = false;
  value.value = (event.target as HTMLInputElement).value;
  changed = true;
  if (pending) releaseInput ??= props.params.trackInput?.();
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
  pending = undefined;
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
    @compositionstart="composing = true"
    @compositionend="composing = false"
    @paste="paste"
    @keydown="keydown"
  />
</template>
