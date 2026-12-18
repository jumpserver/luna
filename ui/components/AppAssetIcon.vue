<script setup lang="ts">
const props = defineProps<{
  src: string;
  fallback?: string;
  originalColor?: boolean;
}>();

const imageFailed = ref(false);
const filename = computed(() =>
  props.src
    .split(/[?#]/)[0]
    ?.split("/")
    .pop()
    ?.replace(/\.[a-f\d]{12}(?=\.)/, "")
);
const iconName = computed(() => (props.src && !imageFailed.value ? "" : props.fallback || "i-lucide-terminal"));
watch(
  () => props.src,
  () => (imageFailed.value = false)
);
// Masks need CORS for remote images; only bundled icons use theme-colored silhouettes.
const maskColor = computed(() => {
  if (!props.src.startsWith("/") || !props.src.includes("/icons/")) return "";
  if (filename.value === "mysql.svg") return "text-info";
  if (filename.value === "mariadb.svg") return "text-warning";
  if (filename.value === "oracle.svg" || filename.value === "sqlserver.svg") return "text-error";
  if (filename.value === "macos.svg") return "text-(--sidebar-icon-color)";
  return "";
});
</script>

<template>
  <UIcon
    v-if="iconName"
    :name="iconName"
    class="app-tree-icon sidebar-icon-img"
    :class="iconName.startsWith('i-tabler-') ? 'text-info' : 'sidebar-icon'"
    aria-hidden="true"
  />
  <span
    v-else-if="!originalColor && maskColor"
    class="app-tree-icon sidebar-icon-img bg-current"
    :class="maskColor"
    :style="{
      maskImage: `url(${JSON.stringify(src)})`,
      maskSize: 'contain',
      maskRepeat: 'no-repeat',
      maskPosition: 'center'
    }"
    aria-hidden="true"
  >
    <img :src="src" alt="" class="block size-full opacity-0" @error="imageFailed = true" />
  </span>
  <img
    v-else
    :src="src"
    alt=""
    class="app-tree-icon sidebar-icon-img"
    :class="{ 'app-tree-icon--wide': filename === 'cisco.svg' || filename === 'h3c.png' }"
    @error="imageFailed = true"
  />
</template>
