<script setup lang="ts">
const props = defineProps<{
  placeholder: string;
  label?: string;
  clearLabel?: string;
  shortcut?: string;
  debounce?: number;
}>();
const emit = defineEmits<{ submit: [event: KeyboardEvent] }>();
const query = defineModel<string>({ required: true });
const draft = ref(query.value);
const focused = ref(false);
const input = useTemplateRef("input");
const { t } = useI18n();
let composing = false;

// Keep typing local so the sidebar and both result trees update only once.
let timer: ReturnType<typeof setTimeout> | undefined;

function cancel() {
  clearTimeout(timer);
  timer = undefined;
}

function flush() {
  if (timer === undefined) return;
  cancel();
  query.value = draft.value;
}

function sync(value: string) {
  cancel();
  draft.value = value;
}

watch(query, sync);
onBeforeUnmount(cancel);

function update(value: string) {
  draft.value = value;
  cancel();
  if (props.debounce && composing) return;
  if (props.debounce && value.trim()) timer = setTimeout(flush, props.debounce);
  else query.value = value;
}

function startComposition() {
  composing = true;
  cancel();
}

function endComposition(event: CompositionEvent) {
  composing = false;
  if (props.debounce) update((event.target as HTMLInputElement).value);
}

function submit(event: KeyboardEvent) {
  if (composing || event.isComposing || event.keyCode === 229) return;
  flush();
  emit("submit", event);
}

function focus() {
  input.value?.inputRef?.focus();
}
function clear() {
  update("");
  focus();
}
defineExpose({ focus, flush, sync, draft, focused });
</script>

<template>
  <UInput
    ref="input"
    :model-value="draft"
    size="sm"
    autocapitalize="none"
    autocorrect="off"
    type="search"
    name="sidebar-search"
    icon="i-lucide-search"
    variant="none"
    :placeholder="placeholder"
    :aria-label="label || placeholder"
    :aria-keyshortcuts="shortcut"
    class="search-input w-full rounded-xl [--spacing:calc(4*var(--app-ui-unit))]"
    :ui="{
      base: [
        'h-7 rounded-xl bg-[var(--app-surface-panel-strong)] text-xs/4 text-[var(--app-fg)] ring-1 ring-inset ring-[var(--app-border)]',
        shortcut
          ? 'placeholder:text-[var(--color-text-placeholder)]! focus-visible:ring-primary focus-visible:outline-0'
          : 'placeholder:text-[var(--app-muted)] focus-visible:ring-[var(--app-focus-ring)]',
        shortcut && !draft && 'pe-10 text-ellipsis'
      ],
      leadingIcon: 'sidebar-icon',
      trailingIcon: 'sidebar-icon'
    }"
    @update:model-value="update"
    @focus="focused = true"
    @blur="focused = false"
    @compositionstart="startComposition"
    @compositionend="endComposition"
    @keydown.enter="submit"
  >
    <template v-if="draft || shortcut" #trailing>
      <UKbd
        v-if="!draft"
        size="sm"
        aria-hidden="true"
        class="pointer-events-none"
        :class="focused && 'h-3.5 px-0.5 text-[9px]'"
      >
        {{ focused ? "Esc" : shortcut }}
      </UKbd>
      <UButton
        v-else
        color="neutral"
        variant="link"
        size="xs"
        icon="i-lucide-circle-x"
        :aria-label="clearLabel || t('Common.ClearInput')"
        :ui="{ leadingIcon: 'm-0 sidebar-icon' }"
        @mousedown.prevent
        @click="clear"
      />
    </template>
  </UInput>
</template>

<style scoped>
.search-input :deep(input::-webkit-search-cancel-button) {
  display: none;
}
</style>
