<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { ReplayCommand, ReplayIndexEvent, ReplayMarker, ReplayPartItem } from "#online-player/types";
import type { X11Timeline, X11View } from "#online-player/utils/x11Timeline";
import { REPLAY_SPEEDS } from "#online-player/types";
import {
  eventExcerpt,
  eventPositionMs,
  sampleTimelineMarkers,
  visibleCommandTicks,
  visibleIndexMarkers
} from "#online-player/utils/replayIndex";
import { formatClock } from "#online-player/utils/time";

const props = defineProps<{
  timeline?: X11Timeline;
  playing: boolean;
  seeking: boolean;
  positionMs: number;
  durationMs: number;
  durationReady?: boolean;
  speed: number;
  commands: ReplayCommand[];
  commandDateStart?: string;
  databaseWorkbench?: boolean;
  markers: ReplayMarker[];
  activeMarkerOffset?: number;
  indexEvents?: ReplayIndexEvent[];
  isParts?: boolean;
  activePartIndex?: number;
  activeIndexOrdinal?: number;
  parts: ReplayPartItem[];
  showParts?: boolean;
  activePartSrc?: string;
  activeCommandOffset?: number;
  showCommandRail?: boolean;
  commandRailOpen?: boolean;
  speedDisabled?: boolean;
  downloadUrl?: string;
}>();

const emit = defineEmits<{
  toggle: [];
  restart: [];
  seek: [number];
  selectCommand: [ReplayCommand];
  selectMarker: [ReplayMarker];
  selectIndexEvent: [ReplayIndexEvent];
  selectPart: [ReplayPartItem];
  toggleCommandRail: [];
  "update:speed": [number];
}>();

const { t } = useI18n();
const partsOpen = ref(false);
const view = defineModel<X11View>("view");
const views = computed(
  () =>
    [
      { id: "terminal", label: t("koko.terminal.title"), icon: "i-lucide-terminal" },
      { id: "x11", label: t("Replay.X11"), icon: "i-lucide-monitor" },
      { id: "split", label: t("Replay.SplitView"), icon: "i-lucide-columns-2" }
    ] as const
);

const activePartIndex = computed(() => {
  const index = props.parts.findIndex((item) => item.src === props.activePartSrc);
  return index >= 0 ? index : 0;
});

function onSelectPart(item: ReplayPartItem) {
  emit("selectPart", item);
  partsOpen.value = false;
}

// Dragging across the X11 boundary must not start an asynchronous video
// seek (and disable the slider) before the pointer reaches its destination.
const previewMs = shallowRef<number>();
function onSlide(value: number | number[] | undefined) {
  const next = Array.isArray(value) ? value[0] : value;
  if (typeof next !== "number") return;
  if (props.timeline) previewMs.value = next;
  else emit("seek", next);
}

async function commitSlide() {
  if (!props.timeline) return;
  // Keyboard interaction commits just before its model update.
  await nextTick();
  if (previewMs.value !== undefined) emit("seek", previewMs.value);
  previewMs.value = undefined;
}

const recordingTicks = computed(() =>
  sampleTimelineMarkers(props.markers.filter((marker) => props.durationMs > 0 && marker.offsetMs <= props.durationMs))
);

const ticks = computed(() =>
  visibleCommandTicks(props.commands, recordingTicks.value, props.commandDateStart, props.databaseWorkbench)
    .filter((item) => props.durationMs > 0 && item.offsetMs <= props.durationMs)
    .map((item, index) => ({
      id: item.id || `command-${index}`,
      left: `${(item.offsetMs / props.durationMs) * 100}%`,
      danger: (item.risk_level || 0) >= 4,
      active: item.offsetMs === props.activeCommandOffset,
      command: item
    }))
);

const indexTicks = computed(() =>
  visibleIndexMarkers(
    (props.indexEvents || []).filter(
      (event) => eventPositionMs(event, Boolean(props.isParts), props.activePartIndex) !== null
    )
  )
    .map((event) => ({ event, offsetMs: eventPositionMs(event, Boolean(props.isParts), props.activePartIndex) }))
    .filter((item) => item.offsetMs !== null && props.durationMs > 0 && item.offsetMs <= props.durationMs)
    .map((item) => ({
      event: item.event,
      left: `${(item.offsetMs! / props.durationMs) * 100}%`,
      active: item.event.ordinal === props.activeIndexOrdinal
    }))
);

const speedItems = computed<DropdownMenuItem[][]>(() => [
  REPLAY_SPEEDS.map((item) => ({
    label: `${item.toFixed(1)}×`,
    icon: item === props.speed ? "i-lucide-check" : undefined,
    onSelect() {
      emit("update:speed", item);
    }
  }))
]);

const sliderReady = computed(() => Boolean(props.durationReady) && props.durationMs > 0 && !props.seeking);
</script>

<template>
  <div class="replay-controls relative z-20 flex shrink-0 flex-col" data-replay-controls>
    <div class="replay-progress-bar relative" data-replay-progress>
      <USlider
        :model-value="previewMs ?? positionMs"
        :thumb-alignment="timeline ? 'overflow' : 'contain'"
        :min="0"
        :max="Math.max(durationMs, 1)"
        :step="1"
        :disabled="!sliderReady"
        size="xs"
        :ui="{
          root: 'replay-progress-slider h-1.5 items-stretch',
          track: 'h-1.5 rounded-none bg-[var(--replay-border-strong)]',
          range: 'inset-y-0 h-full rounded-none bg-primary',
          thumb: sliderReady
            ? 'replay-progress-thumb z-10 size-3 border-0 bg-[var(--replay-fg)] opacity-0 shadow-[0_1px_4px_rgb(0_0_0_/_30%)] transition-opacity duration-150'
            : 'hidden'
        }"
        @update:model-value="onSlide"
        @change="commitSlide"
        @pointercancel="previewMs = undefined"
      />
      <button
        v-if="timeline"
        type="button"
        data-x11-interval
        :disabled="seeking"
        class="absolute bottom-full h-1 cursor-pointer bg-[var(--ui-color-info-500)] hover:h-2"
        :style="{
          left: `${(timeline.videoStartMs / timeline.durationMs) * 100}%`,
          width: `${((timeline.videoEndMs - timeline.videoStartMs) / timeline.durationMs) * 100}%`
        }"
        :title="`${t('Replay.X11')} · ${formatClock(timeline.videoStartMs)} – ${formatClock(timeline.videoEndMs)}`"
        @click="emit('seek', timeline.videoStartMs)"
      />
      <button
        v-for="tick in ticks"
        :key="tick.id"
        type="button"
        class="replay-command-marker"
        :class="{ 'is-danger': tick.danger, 'is-active': tick.active }"
        :style="{ left: tick.left }"
        :aria-label="`${tick.command.atime} ${tick.command.input}`"
        @click.stop="emit('selectCommand', tick.command)"
      >
        <span class="replay-command-marker-tick" />
        <span class="replay-command-marker-label">{{ tick.command.input }}</span>
      </button>
      <button
        v-for="(marker, index) in recordingTicks"
        :key="`marker-${index}`"
        type="button"
        class="replay-command-marker"
        :style="{ left: `${(marker.offsetMs / props.durationMs) * 100}%` }"
        :aria-label="`${formatClock(marker.offsetMs)} ${marker.label}`"
        :class="{ 'is-active': marker.offsetMs === activeMarkerOffset }"
        @click.stop="emit('selectMarker', marker)"
      >
        <span class="replay-command-marker-tick" />
        <span class="replay-command-marker-label">{{ marker.label || formatClock(marker.offsetMs) }}</span>
      </button>
      <button
        v-for="tick in indexTicks"
        :key="`index-${tick.event.ordinal}`"
        type="button"
        class="replay-command-marker replay-index-marker"
        :class="{ 'is-active': tick.active }"
        :style="{ left: tick.left }"
        :aria-label="`${formatClock(tick.event.replay_ms)} ${t('Replay.OCRTextEvidence')}: ${eventExcerpt(tick.event)}`"
        @click.stop="emit('selectIndexEvent', tick.event)"
      >
        <span class="replay-command-marker-tick" />
        <span class="replay-command-marker-label">{{ eventExcerpt(tick.event) }}</span>
      </button>
    </div>

    <div class="replay-controls-row flex min-h-16 flex-wrap items-center gap-x-2 px-2 md:gap-x-4 md:px-5">
      <div class="flex items-center gap-1.5">
        <UButton
          color="neutral"
          variant="ghost"
          size="md"
          square
          class="replay-play-button replay-control-icon-button size-10 rounded-md p-0 text-[var(--replay-fg)]"
          :icon="playing ? 'i-lucide-pause' : 'i-lucide-play'"
          :ui="{ leadingIcon: 'm-0 size-5' }"
          :disabled="seeking"
          :aria-label="playing ? t('Replay.Pause') : t('Replay.Play')"
          @click="emit('toggle')"
        />
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          square
          class="replay-restart-button replay-control-icon-button size-[34px] rounded-[5px] p-0 text-[var(--replay-muted)]"
          icon="i-lucide-rotate-cw"
          :ui="{ leadingIcon: 'm-0 size-4' }"
          :disabled="seeking"
          :aria-label="t('Replay.Restart')"
          @click="emit('restart')"
        />
      </div>
      <span class="ml-1 flex items-center gap-2 font-mono text-xs tabular text-[var(--replay-muted)]">
        {{ formatClock(previewMs ?? positionMs) }}
        <span class="opacity-45">/</span>
        {{ formatClock(durationMs) }}
      </span>

      <div class="flex-1" />

      <div class="replay-controls-actions flex h-8 shrink-0 items-center gap-1">
        <UFieldGroup v-if="timeline">
          <UButton
            v-for="mode in views"
            :key="mode.id"
            :data-x11-mode="mode.id"
            :icon="mode.icon"
            :variant="view === mode.id ? 'soft' : 'ghost'"
            :color="view === mode.id ? 'primary' : 'neutral'"
            :aria-label="mode.label"
            :aria-pressed="view === mode.id"
            :title="mode.label"
            size="sm"
            @click="view = mode.id"
          >
            <span class="hidden lg:inline">{{ mode.label }}</span>
          </UButton>
        </UFieldGroup>
        <UPopover
          v-if="showParts && parts.length > 0"
          v-model:open="partsOpen"
          :content="{ align: 'end', side: 'top', sideOffset: 12 }"
          :ui="{ content: 'p-0' }"
        >
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-layout-grid"
            trailing-icon="i-lucide-chevron-down"
            class="replay-parts-button h-full max-w-48 font-mono text-[11.5px] font-normal text-[var(--replay-muted)]"
            :label="`${t('Replay.Playlist')} ${activePartIndex + 1}/${parts.length}`"
            data-replay-parts
          />

          <template #content>
            <div class="replay-parts-popover w-[min(360px,calc(100vw-24px))] overflow-hidden rounded-lg">
              <div class="flex items-center justify-between border-b border-[var(--replay-border)] px-3.5 py-3">
                <span class="text-[11.5px] font-semibold tracking-[0.05em] text-[var(--replay-fg)] uppercase">
                  {{ t("Replay.Playlist") }}
                </span>
                <span
                  class="rounded-sm bg-[var(--replay-chip)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--replay-muted)]"
                >
                  {{ parts.length }}
                </span>
              </div>
              <div class="max-h-72 overflow-y-auto p-1.5">
                <button
                  v-for="(item, index) in parts"
                  :key="item.src || item.name"
                  type="button"
                  class="flex w-full items-center gap-2.5 rounded-md border px-3 py-2.5 text-left transition-colors"
                  :class="
                    item.src === activePartSrc
                      ? 'border-[color-mix(in_srgb,var(--ui-color-primary-500)_35%,transparent)] bg-[color-mix(in_srgb,var(--ui-color-primary-500)_10%,transparent)]'
                      : 'border-transparent hover:border-[var(--replay-border)] hover:bg-[var(--replay-hover)]'
                  "
                  data-replay-part
                  @click="onSelectPart(item)"
                >
                  <span
                    class="grid size-8 shrink-0 place-items-center rounded-md font-mono text-sm font-semibold"
                    :class="
                      item.src === activePartSrc
                        ? 'bg-primary text-[var(--app-accent-foreground)]'
                        : 'bg-[var(--replay-chip)] text-[var(--replay-muted)]'
                    "
                  >
                    {{ index + 1 }}
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-xs font-medium text-[var(--replay-fg)]">{{ item.name }}</span>
                    <span class="mt-0.5 block font-mono text-[10.5px] text-[var(--replay-muted)]">
                      {{ item.durationLabel }} · {{ item.sizeLabel }}
                    </span>
                  </span>
                </button>
              </div>
            </div>
          </template>
        </UPopover>

        <UDropdownMenu :items="speedItems" :content="{ align: 'end' }">
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            class="replay-speed-button h-full min-w-[46px] justify-center font-mono text-[11.5px] font-normal tabular text-[var(--replay-muted)]"
            :disabled="speedDisabled || seeking"
            :label="`${speed.toFixed(1)}×`"
            data-replay-speed
          />
        </UDropdownMenu>
        <UButton
          v-if="downloadUrl"
          :href="downloadUrl"
          external
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="replay-control-icon-button replay-download-button size-8 shrink-0 p-0 text-[var(--replay-muted)]"
          icon="i-lucide-download"
          :ui="{ leadingIcon: 'm-0 size-4' }"
          :aria-label="t('Replay.Download')"
          data-replay-download
        />
        <UButton
          v-if="showCommandRail"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="replay-control-icon-button replay-command-rail-button size-8 shrink-0 p-0 text-[var(--replay-muted)]"
          icon="i-solar-full-screen-square-broken"
          :ui="{ leadingIcon: 'm-0 size-4' }"
          :aria-label="commandRailOpen ? t('Replay.HideRail') : t('Replay.ShowRail')"
          data-replay-command-rail
          @click="emit('toggleCommandRail')"
        />
      </div>
    </div>
  </div>
</template>
