<script setup lang="ts">
import ChenWorkspaceModal from "~/chen/components/WorkspaceModal.vue";

const props = defineProps<{
  open: boolean;
  saving: boolean;
  hint?: string;
  error?: string;
  // Name of an existing snippet of this user that the current name collides with.
  conflict?: string;
}>();

const emit = defineEmits<{
  "update:open": [open: boolean];
  confirm: [name: string, shared: boolean, replace: boolean];
}>();

const { t } = useI18n();

const name = ref("");
const shared = ref(false);
const visible = computed({
  get: () => props.open,
  set: (open: boolean) => emit("update:open", open)
});

// Only replace the snippet the user was warned about, not one under a name typed afterwards.
const replacing = computed(() => Boolean(props.conflict) && !props.error && props.conflict === name.value.trim());

function submit() {
  if (!props.saving) emit("confirm", name.value, shared.value, replacing.value);
}

function close() {
  visible.value = false;
}
</script>

<template>
  <ChenWorkspaceModal v-model:open="visible" :title="t('Chen.SaveSql')" :dismissible="false">
    <template #body>
      <p v-if="hint" class="mb-3 text-sm text-muted">{{ hint }}</p>
      <p v-if="error" role="alert" class="mb-3 text-sm text-error">{{ error }}</p>
      <p v-if="replacing" role="alert" class="mb-3 text-sm text-warning">
        {{ t("Chen.ReplaceSqlConfirm", { name: conflict }) }}
      </p>
      <UFormField :label="t('Chen.Name')">
        <UInput
          v-model="name"
          :disabled="saving"
          :maxlength="128"
          autofocus
          class="w-full"
          @keydown.enter.prevent="submit"
        />
      </UFormField>
      <UCheckbox v-model="shared" :disabled="saving" :label="t('Chen.ShareSqlWithEveryone')" class="mt-3" />
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="soft" :disabled="saving" @click="close">{{ t("Common.Cancel") }}</UButton>
        <UButton :color="replacing ? 'warning' : 'primary'" :loading="saving" :disabled="saving" @click="submit">
          {{ replacing ? t("Chen.ReplaceSql") : t("Common.Confirm") }}
        </UButton>
      </div>
    </template>
  </ChenWorkspaceModal>
</template>
