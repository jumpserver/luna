<script setup lang="ts">
import type { Replay, ReplaySignature } from "#online-player/types";
import ReplaySignatureBadge from "#online-player/components/ReplaySignatureBadge.vue";
import { formatLocalDateTime } from "#online-player/utils/time";

const props = defineProps<{
  replay: Replay;
  signature?: ReplaySignature;
}>();

const { t } = useI18n();

const chips = computed(() => {
  const items: { key: string; label: string; value: string; mono?: boolean }[] = [];
  if (props.replay.user) items.push({ key: "user", label: t("Replay.User"), value: props.replay.user });
  if (props.replay.asset) items.push({ key: "asset", label: t("Replay.Asset"), value: props.replay.asset });
  if (props.replay.account) items.push({ key: "account", label: t("Replay.Account"), value: props.replay.account });
  if (props.replay.date_start) {
    items.push({
      key: "start",
      label: t("Replay.StartTime"),
      value: formatLocalDateTime(props.replay.date_start),
      mono: true
    });
  }
  return items;
});
</script>

<template>
  <div class="replay-infobar">
    <div v-for="chip in chips" :key="chip.key" class="replay-info-section">
      <span class="replay-info-label">{{ chip.label }}</span>
      <span class="replay-info-value" :class="chip.mono ? 'font-mono tabular' : ''">{{ chip.value }}</span>
    </div>
    <div class="sticky right-0 ml-auto flex shrink-0 items-center gap-2 bg-[var(--replay-chrome)] pl-4">
      <ReplaySignatureBadge :signature="signature" />
    </div>
  </div>
</template>
