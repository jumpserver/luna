<script setup lang="ts">
import { useElementHover, useResizeObserver } from "@vueuse/core";

const props = defineProps<{
  placeholder: string;
  label?: string;
  clearLabel?: string;
  shortcut?: string;
  debounce?: number;
}>();
const query = defineModel<string>({ required: true });
const draft = ref(query.value);
const focused = ref(false);
const input = useTemplateRef("input");
const hovered = useElementHover(() => input.value?.inputRef, { delayEnter: 1000 });
const showInlineHint = computed(() => props.shortcut && focused.value && !draft.value);
const hintViewport = useTemplateRef("hintViewport");
const hintText = useTemplateRef("hintText");
const hintOverflow = ref(0);
useResizeObserver([hintViewport, hintText], () => {
  if (!hintViewport.value || !hintText.value) return;
  hintOverflow.value = Math.max(0, hintText.value.offsetWidth - hintViewport.value.clientWidth);
});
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
}

function focus() {
  input.value?.inputRef?.focus();
}
function clear() {
  update("");
  focus();
}
defineExpose({ focus, flush, sync });
</script>

<template>
  <UInput
    ref="input"
    :model-value="draft"
    size="sm"
    autocapitalize="none"
    autocorrect="off"
    icon="i-lucide-search"
    variant="none"
    :placeholder="showInlineHint ? undefined : placeholder"
    :aria-label="label || placeholder"
    :aria-keyshortcuts="shortcut"
    class="search-input w-full rounded-xl [--spacing:calc(4*var(--app-ui-unit))]"
    :ui="{
      base: [
        'h-7 rounded-xl bg-[var(--app-surface-panel-strong)] text-(length:--app-ui-font-sm)/4 text-[var(--app-fg)] ring-1 ring-inset ring-[var(--app-border)] focus-visible:ring-[var(--app-focus-ring)] placeholder:text-[var(--app-muted)]',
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
    <span
      v-if="showInlineHint"
      ref="hintViewport"
      aria-hidden="true"
      class="pointer-events-none absolute inset-y-0 start-8 end-10 flex items-center overflow-hidden text-(length:--app-ui-font-sm)/4 text-[var(--app-muted)]"
      :class="{ 'scrolling-hint': hintOverflow }"
      :style="{ '--hint-offset': `-${hintOverflow}px` }"
    >
      <span ref="hintText" class="search-placeholder shrink-0 whitespace-nowrap">{{ placeholder }}</span>
    </span>
    <template v-if="draft || shortcut" #trailing>
      <UTooltip
        v-if="!draft"
        :reference="input?.inputRef ?? undefined"
        :open="hovered"
        disable-hoverable-content
        :content="{ side: 'bottom', align: 'start', sideOffset: 6 }"
        :ui="{ content: 'h-auto max-w-sm items-start' }"
      >
        <UKbd size="sm" aria-hidden="true" class="pointer-events-none" :class="focused && 'h-3.5 px-0.5 text-[9px]'">
          {{ focused ? "Esc" : shortcut }}
        </UKbd>
        <template #content>
          <UIcon name="i-lucide-info" class="mt-[0.2em] size-[1em] shrink-0" aria-hidden="true" />
          <span class="whitespace-normal">{{ placeholder }}</span>
        </template>
      </UTooltip>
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
@media (prefers-reduced-motion: no-preference) {
  .scrolling-hint {
    animation: fade-hint-edges 8s linear 1s;
  }
  .scrolling-hint .search-placeholder {
    animation: reveal-placeholder 8s linear 1s forwards;
  }
}

@keyframes fade-hint-edges {
  from,
  to {
    mask-image: linear-gradient(to right, transparent, black 10px, black calc(100% - 10px), transparent);
  }
}

@keyframes reveal-placeholder {
  to {
    transform: translateX(var(--hint-offset));
  }
}
</style>
