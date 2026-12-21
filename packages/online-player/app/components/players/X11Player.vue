<script setup lang="ts">
import type { ReplayMarker, ReplayPlayerHandle } from "#online-player/types";
import type { X11Timeline, X11View } from "#online-player/utils/x11Timeline";
import { formatClock } from "#online-player/utils/time";
import AsciicastPlayer from "./AsciicastPlayer.vue";
import Mp4Player from "./Mp4Player.vue";

const props = defineProps<{
  src: string;
  castData?: string;
  videoSrc: string;
  timeline: X11Timeline;
  view: X11View;
  speed: number;
  startAtMs: number;
}>();
const emit = defineEmits<{
  playing: [boolean];
  position: [number];
  duration: [number];
  markers: [ReplayMarker[]];
  seeking: [boolean];
  seekWaiting: [boolean];
  error: [string];
}>();

const terminal = useTemplateRef("terminal");
const video = useTemplateRef("video");
const position = shallowRef(props.startAtMs);
const videoError = shallowRef("");
const { videoStartMs, videoEndMs, terminalEndMs, durationMs } = props.timeline;
const hasVideoAt = (ms: number) => ms >= videoStartMs && ms < videoEndMs;
const inVideo = computed(() => hasVideoAt(position.value));
let playing = true;
let syncing = false;
let generation = 0;

function setPlaying(value: boolean) {
  playing = value;
  emit("playing", value);
  if (value && inVideo.value && !videoError.value) video.value?.play();
  else video.value?.pause();
}

// The cast is the session clock. Freeze it during a video seek, including
// when the server has not yet made the requested MP4 range seekable.
async function align(ms: number, seekTerminal: boolean) {
  const request = ++generation;
  const target = Math.min(Math.max(0, ms), durationMs);
  if (syncing) video.value?.cancelSeek?.();
  syncing = true;
  terminal.value?.pause();
  video.value?.pause();
  try {
    // Leave the cast at its confirmed position until the MP4 can follow.
    if (hasVideoAt(target) && !videoError.value) {
      try {
        await video.value?.seek(target - videoStartMs);
      } catch (error) {
        if (request !== generation) return;
        if (error instanceof DOMException && error.name === "AbortError") {
          playing = false;
          emit("position", position.value);
          return;
        }
        // The video reports its own error. Keep the terminal usable.
      }
    }
    if (request !== generation) return;
    if (seekTerminal) await terminal.value?.seek(target);
    if (request !== generation) return;
    position.value = target;
    emit("position", target);
  } finally {
    if (request === generation) {
      syncing = false;
      setPlaying(playing && position.value < durationMs);
      if (playing) terminal.value?.play();
    }
  }
}

function onPosition(ms: number) {
  if (syncing) return;
  const wasActive = inVideo.value;
  position.value = ms;
  emit("position", ms);
  if (!inVideo.value || videoError.value) {
    if (wasActive) video.value?.pause();
    return;
  }

  const drift = ms - videoStartMs - (video.value?.positionMs() ?? 0);
  if (playing && Math.abs(drift) > 250) {
    void align(ms, false);
  } else if (!wasActive && playing) {
    video.value?.play();
  }
}

const handle: ReplayPlayerHandle = {
  play() {
    if (position.value >= durationMs) {
      playing = true;
      void align(0, true);
      return;
    }
    setPlaying(true);
    if (!syncing) terminal.value?.play();
  },
  pause() {
    setPlaying(false);
    terminal.value?.pause();
  },
  seek(ms) {
    return align(ms, true);
  },
  cancelSeek() {
    video.value?.cancelSeek?.();
  }
};
onMounted(() => emit("duration", durationMs));
onBeforeUnmount(() => generation++);
defineExpose(handle);
</script>

<template>
  <div class="flex h-full w-full flex-col gap-px bg-[var(--replay-border)] md:flex-row" :data-x11-view="view">
    <div v-show="view !== 'x11'" class="min-h-0 min-w-0 flex-1 overflow-hidden bg-black">
      <AsciicastPlayer
        ref="terminal"
        :src="src"
        :cast-data="castData"
        :speed="speed"
        :start-at-ms="startAtMs"
        :extend-to-ms="durationMs > terminalEndMs ? durationMs : undefined"
        @playing="!syncing && setPlaying($event)"
        @position="onPosition"
        @markers="emit('markers', $event)"
      />
    </div>
    <div v-show="view !== 'terminal'" class="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-black">
      <Mp4Player
        v-show="inVideo && !videoError"
        ref="video"
        controlled
        :src="videoSrc"
        :speed="speed"
        @seeking="emit('seeking', $event)"
        @seek-waiting="emit('seekWaiting', $event)"
        @ready="videoError = ''"
        @error="videoError = $event"
      />
      <div
        v-if="videoError || !inVideo"
        class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--replay-stage)] text-sm text-[var(--replay-muted)]"
      >
        <UIcon name="i-lucide-monitor" class="size-7" />
        <span>{{ $t("koko.terminal.X11Display") }}</span>
        <span v-if="videoError">{{ $t("Replay.PlayError") }}</span>
        <UButton
          v-else
          color="neutral"
          variant="subtle"
          size="xs"
          icon="i-lucide-play"
          :label="`${formatClock(videoStartMs)} – ${formatClock(videoEndMs)}`"
          @click="handle.seek(videoStartMs)"
        />
      </div>
    </div>
  </div>
</template>
