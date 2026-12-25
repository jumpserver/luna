<script setup lang="ts">
defineProps<{ name: string; busy: boolean; discardMessage: string; discardOpen: boolean }>();
defineEmits<{ publish: [changelog: string]; discard: [accepted: boolean] }>();
const publishOpen = defineModel<boolean>("publishOpen", { required: true });
const { t } = useI18n();
const changelog = ref("");
watch(publishOpen, (open) => {
  if (!open) changelog.value = "";
});
</script>
<template>
  <UModal
    v-model:open="publishOpen"
    :title="t('Jobs.PublishTitle')"
    :description="t('Jobs.PublishHelp')"
    :dismissible="!busy"
  >
    <template #body>
      <p class="mb-2 font-medium wrap-anywhere">{{ name }}</p>
      <UTextarea
        v-model="changelog"
        class="w-full"
        :maxlength="4096"
        :placeholder="t('Jobs.ChangelogPlaceholder')"
        :disabled="busy"
      />
    </template>
    <template #footer>
      <UButton
        color="neutral"
        variant="outline"
        :label="t('Common.Cancel')"
        :disabled="busy"
        @click="publishOpen = false"
      />
      <UButton :label="t('Jobs.Publish')" :loading="busy" @click="$emit('publish', changelog)" />
    </template>
  </UModal>
  <Modal
    :open="discardOpen"
    :title="t('Snippets.DiscardTitle')"
    :description="discardMessage"
    confirm-color="error"
    :confirm-label="t('Snippets.Discard')"
    @confirm="$emit('discard', true)"
    @update:open="$emit('discard', false)"
  />
</template>
