<template>
  <span class="loading-dots inline-flex size-[1em] shrink-0 items-center justify-between">
    <span v-for="dot in 3" :key="dot" />
  </span>
</template>

<style scoped>
.loading-dots > span {
  width: calc(100% * 3 / 14);
  aspect-ratio: 1;
  border-radius: 50%;
  background: currentColor;
}

@media (prefers-reduced-motion: no-preference) {
  .loading-dots > span {
    animation: dot-hop 1.2s ease-in-out infinite;
  }

  .loading-dots > span:nth-child(2) {
    animation-delay: 130ms;
  }

  .loading-dots > span:nth-child(3) {
    animation-delay: 260ms;
  }
}

@keyframes dot-hop {
  0%,
  44%,
  100% {
    transform: translateY(0);
  }

  9% {
    transform: translateY(35%);
  }

  25% {
    transform: translateY(-115%);
  }
}
</style>
