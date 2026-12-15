<script setup lang="ts">
import type { Component } from "vue";
import type { ReplayMarker, ReplayPlayerHandle } from "#online-player/types";
import type { X11Timeline, X11View } from "#online-player/utils/x11Timeline";
import AsciicastPlayer from "#online-player/components/players/AsciicastPlayer.vue";
import GuacamolePlayer from "#online-player/components/players/GuacamolePlayer.vue";
import Mp4Player from "#online-player/components/players/Mp4Player.vue";
import X11Player from "#online-player/components/players/X11Player.vue";

const props = defineProps<{
  type: string;
  x11?: { timeline: X11Timeline; videoSrc: string };
  view?: X11View;
  src: string;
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

const innerRef = useTemplateRef("inner");

const playerComponent = computed<Component | null>(() => {
  if (props.x11) return X11Player;
  if (props.type === "asciicast") return AsciicastPlayer;
  if (props.type === "guacamole") return GuacamolePlayer;
  if (props.type === "mp4") return Mp4Player;
  return null;
});

const innerPlayer = (): ReplayPlayerHandle | null => {
  const instance = innerRef.value as ReplayPlayerHandle | null;
  if (!instance || typeof instance.play !== "function") return null;
  return instance;
};

const handle: ReplayPlayerHandle = {
  play() {
    innerPlayer()?.play();
  },
  pause() {
    innerPlayer()?.pause();
  },
  async seek(ms: number) {
    await innerPlayer()?.seek(ms);
  },
  cancelSeek() {
    innerPlayer()?.cancelSeek?.();
  }
};

defineExpose(handle);
</script>

<template>
  <component
    :is="playerComponent"
    v-if="playerComponent"
    :key="props.src"
    ref="inner"
    class="h-full w-full"
    v-bind="x11 ? { ...x11, view } : {}"
    :src="props.src"
    :speed="props.speed"
    :start-at-ms="props.startAtMs"
    @playing="emit('playing', $event)"
    @position="emit('position', $event)"
    @markers="emit('markers', $event)"
    @duration="emit('duration', $event)"
    @seeking="emit('seeking', $event)"
    @seek-waiting="emit('seekWaiting', $event)"
    @error="emit('error', $event)"
  />
</template>
