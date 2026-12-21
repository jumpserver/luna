<script setup lang="ts">
import type { ReplayMarker } from "#online-player/types";
import type { X11Timeline, X11View } from "#online-player/utils/x11Timeline";
import ReplayControls from "../ReplayControls.vue";
import X11Player from "./X11Player.vue";

defineProps<{ src: string; castData?: string; videoSrc: string; timeline: X11Timeline }>();
const player = useTemplateRef("player");
const view = shallowRef<X11View>("split");
const playing = shallowRef(false);
const seeking = shallowRef(false);
const position = shallowRef(0);
const speed = shallowRef(1);
const markers = shallowRef<ReplayMarker[]>([]);

async function restart() {
  await player.value?.seek(0);
  player.value?.play();
}
</script>

<template>
  <div class="replay-shell flex flex-col">
    <X11Player
      ref="player"
      class="min-h-0 flex-1"
      :src="src"
      :cast-data="castData"
      :video-src="videoSrc"
      :timeline="timeline"
      :view="view"
      :speed="speed"
      :start-at-ms="0"
      @playing="playing = $event"
      @position="position = $event"
      @seeking="seeking = $event"
      @markers="markers = $event"
    />
    <ReplayControls
      v-model:view="view"
      v-model:speed="speed"
      :timeline="timeline"
      :position-ms="position"
      :duration-ms="timeline.durationMs"
      duration-ready
      :playing="playing"
      :seeking="seeking"
      :parts="[]"
      :markers="markers"
      :commands="[]"
      @toggle="playing ? player?.pause() : player?.play()"
      @restart="restart"
      @seek="player?.seek($event)"
      @select-marker="player?.seek($event.offsetMs)"
    />
  </div>
</template>
