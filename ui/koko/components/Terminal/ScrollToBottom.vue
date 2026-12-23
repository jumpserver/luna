<script setup lang="ts">
import type { Terminal } from "@xterm/xterm";

import { watchTerminalScrolledUp } from "#koko/utils/terminalScroll";

const props = defineProps<{ terminal: Terminal | null | undefined }>();
const { t } = useI18n();
const scrolledUp = shallowRef(false);

watchEffect((onCleanup) => {
  const terminal = props.terminal;
  scrolledUp.value = false;
  if (!terminal) return;
  onCleanup(watchTerminalScrolledUp(terminal, (value) => (scrolledUp.value = value)));
});

function scrollToBottom() {
  props.terminal?.scrollToBottom();
  props.terminal?.focus();
}
</script>

<template>
  <!-- Above xterm's decoration layers (z-index 6 and 7), below the command suggestions and the X11 display. -->
  <UButton
    v-if="scrolledUp"
    class="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full shadow-sm"
    color="neutral"
    variant="outline"
    size="xs"
    icon="i-lucide-arrow-down"
    :label="t('koko.terminal.scrollToBottom')"
    @click="scrollToBottom"
  />
</template>
