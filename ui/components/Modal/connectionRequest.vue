<script setup lang="ts">
import type { ConnectionRequestTarget } from "~/composables/useConnectionRequestState";
import { formatLocalDateTime } from "#online-player/utils/time";
import {
  MAX_REQUEST_COMMENT,
  MAX_REQUEST_DURATION,
  useConnectionRequestState
} from "~/composables/useConnectionRequestState";
import { desktopOpener } from "~/shared/desktop/bridge";
import { isDesktopRuntime } from "~/utils/runtime";

const props = defineProps<{ target: ConnectionRequestTarget }>();
const emit = defineEmits<{ close: [protocol: string | false] }>();
const { t } = useI18n();
const { siteLink } = useShareLink();
const { addErrorToast } = useErrorToast();
const {
  data,
  form,
  options,
  progress,
  busy,
  waiting,
  validDuration,
  commentLength,
  canSubmit,
  canConnect,
  error,
  refresh,
  withdraw,
  finish
} = useConnectionRequestState(props.target, (protocol) => emit("close", protocol));
const withdrawOpen = ref(false);
const pendingTicket = computed(() => (progress.value?.state === "pending" ? progress.value.ticket : undefined));
watch(
  () => pendingTicket.value?.id,
  () => {
    withdrawOpen.value = false;
  }
);
const blocked = computed(() => {
  if (!options.value) return "";
  if (!options.value.workflows.length) return t("ConnectionRequest.NoWorkflow");
  if (!options.value.accounts.length || !options.value.protocols.length) return t("ConnectionRequest.NoResources");
  return "";
});
const units = computed(() => [
  { value: "hour", label: t("ConnectionRequest.Hours") },
  { value: "day", label: t("ConnectionRequest.Days") }
]);
const ticketUrl = computed(() => {
  const path = progress.value?.ticket.url;
  return path?.startsWith("/ui/") ? siteLink(path) : "";
});
const validUntil = computed(() => formatLocalDateTime(progress.value?.ticket.date_expired));
const validityRange = computed(() => {
  const start = formatLocalDateTime(progress.value?.ticket.date_start);
  return start && validUntil.value ? `${start} – ${validUntil.value}` : "";
});

async function viewTicket() {
  if (!ticketUrl.value) return;
  try {
    if (isDesktopRuntime()) await desktopOpener.openUrl(ticketUrl.value);
    else window.open(ticketUrl.value, "_blank", "noopener,noreferrer");
  } catch (cause) {
    addErrorToast({ title: t("Common.OperationFailed"), error: cause });
  }
}

async function confirmWithdraw() {
  await withdraw();
  withdrawOpen.value = false;
}
</script>

<template>
  <UModal
    :title="t('ConnectionRequest.Title')"
    :dismissible="false"
    :ui="{
      content: 'w-[calc(100vw-2rem)] max-w-[480px]',
      header: 'min-h-12 px-5 py-3 pe-12 sm:px-5 sm:pe-12',
      close: 'top-2.5 end-4 size-7 p-1',
      body: 'space-y-4 px-5 py-4 sm:px-5 sm:py-4',
      footer: 'flex-wrap justify-end gap-2 px-5 py-3 sm:px-5 sm:py-3'
    }"
    @update:open="(value) => !value && finish()"
  >
    <template #body>
      <div v-if="data" class="flex min-w-0 items-center gap-3">
        <UIcon name="i-lucide-server" class="size-5 shrink-0 text-(--app-muted)" />
        <div class="min-w-0">
          <p :title="data.asset.name" class="truncate text-sm font-medium">{{ data.asset.name }}</p>
          <p v-if="data.asset.address" :title="data.asset.address" class="truncate text-xs text-(--app-muted)">
            {{ data.asset.address }}
          </p>
        </div>
      </div>
      <div v-else-if="busy" role="status" class="flex items-center gap-2 text-sm text-(--app-muted)">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
        {{ t("Loading.Loading") }}
      </div>

      <template v-if="options && !blocked">
        <p class="text-sm text-(--app-text-secondary)">{{ t("ConnectionRequest.ApprovalNotice") }}</p>
        <UFormField :label="t('EditModal.OptionalAccount')" required>
          <USelectMenu
            v-model="form.accounts"
            :items="options.accounts"
            :placeholder="t('ConnectionRequest.SelectAccounts')"
            :disabled="busy"
            :title="form.accounts.join(', ')"
            multiple
            class="w-full"
          />
        </UFormField>
        <div class="grid grid-cols-1 gap-4 min-[400px]:grid-cols-2">
          <UFormField :label="t('EditModal.OptionalProtocol')" required class="min-w-0">
            <UCheckboxGroup
              v-model="form.protocols"
              :items="options.protocols.map((p) => ({ label: p.toUpperCase(), value: p }))"
              :disabled="busy"
              :aria-label="t('EditModal.OptionalProtocol')"
              orientation="horizontal"
              :ui="{ fieldset: 'min-h-8 flex-wrap items-center gap-x-4 gap-y-2' }"
            />
          </UFormField>
          <UFormField
            :label="t('ConnectionRequest.Duration')"
            :error="!validDuration && t('ConnectionRequest.InvalidDuration', { max: MAX_REQUEST_DURATION })"
            class="min-w-0"
          >
            <UFieldGroup class="w-full">
              <UInput
                v-model.number="form.duration"
                type="number"
                min="1"
                :max="MAX_REQUEST_DURATION"
                step="1"
                :disabled="busy"
                class="min-w-0 flex-1"
              />
              <USelect
                v-model="form.unit"
                :items="units"
                :disabled="busy"
                :aria-label="t('ConnectionRequest.Duration')"
                class="max-w-1/2"
              />
            </UFieldGroup>
          </UFormField>
        </div>
        <UFormField v-if="options.workflows.length > 1" :label="t('ConnectionRequest.Workflow')">
          <USelect
            v-model="form.workflow_id"
            :items="options.workflows"
            value-key="id"
            label-key="name"
            :disabled="busy"
            class="w-full"
          />
        </UFormField>
        <UFormField
          :label="t('ConnectionRequest.Reason')"
          :hint="t('AclDialog.ReasonLength', { count: commentLength, max: MAX_REQUEST_COMMENT })"
          :error="
            commentLength > MAX_REQUEST_COMMENT && t('ConnectionRequest.ReasonTooLong', { max: MAX_REQUEST_COMMENT })
          "
        >
          <UTextarea v-model="form.comment" :disabled="busy" :rows="2" class="w-full" />
        </UFormField>
      </template>

      <section v-if="progress" aria-live="polite" class="space-y-3 border-t border-(--app-border) pt-4 text-sm">
        <div class="flex flex-wrap items-center gap-2">
          <UBadge :color="waiting ? 'warning' : canConnect ? 'success' : 'error'" variant="subtle">
            {{
              progress.state === "approved" && !canConnect
                ? t("ConnectionRequest.Activating")
                : t(`AclDialog.Status.${progress.state}`)
            }}
          </UBadge>
          <span class="break-all">{{ t("AclDialog.TicketNumber", { number: progress.ticket.serial_num }) }}</span>
        </div>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
          <template v-if="progress.ticket.accounts?.length">
            <dt class="text-(--app-muted)">{{ t("EditModal.OptionalAccount") }}</dt>
            <dd class="break-words">{{ progress.ticket.accounts.join(", ") }}</dd>
          </template>
          <dt class="text-(--app-muted)">{{ t("EditModal.OptionalProtocol") }}</dt>
          <dd class="break-words">
            {{ (progress.ticket.protocols ?? [progress.ticket.protocol]).join(", ").toUpperCase() }}
          </dd>
          <template v-if="validUntil">
            <dt class="text-(--app-muted)">{{ t("ConnectionRequest.ValidUntil") }}</dt>
            <dd class="flex items-center gap-1.5 tabular-nums">
              <time :datetime="progress.ticket.date_expired">{{ validUntil.slice(0, 16) }}</time>
              <UTooltip v-if="validityRange" :text="validityRange" :content="{ side: 'right' }">
                <UButton
                  icon="i-lucide-info"
                  color="neutral"
                  variant="link"
                  size="xs"
                  :aria-label="t('ConnectionRequest.Duration')"
                  class="cursor-help p-0 text-(--app-muted)"
                />
              </UTooltip>
            </dd>
          </template>
          <template v-if="progress.ticket.assignees.length">
            <dt class="text-(--app-muted)">{{ t("ConnectionRequest.Reviewer") }}</dt>
            <dd class="break-words">{{ progress.ticket.assignees.join(", ") }}</dd>
          </template>
        </dl>
        <p v-if="progress.ticket.reason" class="whitespace-pre-wrap break-words">{{ progress.ticket.reason }}</p>
      </section>

      <p v-if="error || blocked" role="alert" class="break-words text-sm text-error">{{ error || blocked }}</p>
      <ModalMessageDialog
        v-if="pendingTicket"
        v-model:open="withdrawOpen"
        :title="t('ConnectionRequest.Withdraw')"
        :description="t('ConnectionRequest.ConfirmWithdraw', { number: pendingTicket.serial_num })"
        :busy="busy"
      >
        <template #footer>
          <UButton color="neutral" variant="outline" :disabled="busy" @click="withdrawOpen = false">
            {{ t("Common.Cancel") }}
          </UButton>
          <UButton color="warning" variant="soft" :loading="busy" @click="confirmWithdraw">
            {{ t("Common.Confirm") }}
          </UButton>
        </template>
      </ModalMessageDialog>
    </template>

    <template #footer>
      <UButton
        v-if="ticketUrl"
        variant="link"
        trailing-icon="i-lucide-external-link"
        class="me-auto px-0"
        @click="viewTicket"
      >
        {{ t("AclDialog.ViewTicket") }}
      </UButton>
      <UButton v-if="pendingTicket && !error" color="error" variant="outline" @click="withdrawOpen = true">
        {{ t("ConnectionRequest.Withdraw") }}
      </UButton>
      <UButton color="neutral" variant="outline" @click="finish()">
        {{ options && !blocked ? t("Common.Cancel") : t("Common.Close") }}
      </UButton>
      <UButton v-if="options && !blocked" :loading="busy" :disabled="!canSubmit" @click="refresh(true)">
        {{ t("ConnectionRequest.Submit") }}
      </UButton>
      <UButton v-else-if="canConnect" @click="finish(true)">{{ t("ConnectionRequest.ConnectNow") }}</UButton>
      <UButton v-else-if="error || blocked || (progress && !waiting)" :loading="busy" @click="refresh()">
        {{ progress && !waiting ? t("ConnectionRequest.Reapply") : t("UserProfile.Retry") }}
      </UButton>
    </template>
  </UModal>
</template>
