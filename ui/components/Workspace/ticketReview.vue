<script setup lang="ts">
import { apiRequest } from "~/composables/useApiRequest";
import { ticketPath } from "~/utils/workbenchRoutes";
interface Ticket {
  id: string;
  title: string;
  org_id: string;
  org_name: string;
  type: { value: string; label: string };
  workflow_instance: string;
  my_tasks: string[];
  applicant?: { name?: string };
  request_items: { name: string; label: string; value: unknown }[];
  attachments?: unknown[];
  login_asset_connections?: unknown[];
}
const props = defineProps<{ id: string; orgId?: string }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const { openTask, scope } = useWorkbench();
const ticket = shallowRef<Ticket>();
const comment = ref("");
const busy = ref(false);
const ready = ref(false);
const { addErrorToast } = useErrorToast();
const toast = useToast();
const key = scope.value;
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});
const valid = () => !disposed && key === scope.value;
const revision = ref<number>();
onMounted(async () => {
  try {
    const current = await apiRequest<Ticket>({
      method: "GET",
      path: `/api/v1/tickets/tickets/${encodeURIComponent(props.id)}/`,
      orgId: props.orgId
    });
    if (!valid()) return;
    ticket.value = current;
    if (
      !current.workflow_instance ||
      current.my_tasks?.length !== 1 ||
      current.attachments?.length ||
      current.login_asset_connections?.length ||
      !current.request_items?.length
    )
      return;
    const workflow = await apiRequest<{ resource_adjustment?: { pending: boolean; revision: number } }>({
      method: "GET",
      path: `/api/v1/tickets/workflow-instances/${current.workflow_instance}/`,
      orgId: current.org_id
    });
    revision.value = workflow.resource_adjustment?.revision;
    ready.value = !workflow.resource_adjustment?.pending;
  } catch (error) {
    if (!valid()) return;
    addErrorToast({ title: t("Common.OperationFailed"), error });
    if (!ticket.value) emit("close");
  }
});
function details() {
  if (!ticket.value) return;
  void openTask(ticketPath(ticket.value, ticket.value.org_id));
  emit("close");
}
async function decide(operation: "approve" | "reject") {
  const task = ticket.value?.my_tasks?.[0];
  if (!valid() || !task || !ready.value || busy.value) return;
  busy.value = true;
  try {
    await apiRequest({
      method: "POST",
      path: `/api/v1/tickets/approval-tasks/${task}/${operation}/`,
      orgId: ticket.value?.org_id,
      body: {
        comment: comment.value,
        ...(operation === "approve" && revision.value !== undefined ? { expected_revision: revision.value } : {})
      }
    });
    if (valid()) toast.add({ title: t("Workbench.Succeeded"), color: "success" });
  } catch (error) {
    if (valid()) addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    if (valid()) emit("close");
  }
}
</script>
<template>
  <UModal
    open
    :title="ticket?.title || t('TicketCenter.Approval')"
    :description="ticket?.org_name"
    :dismissible="!busy"
    @update:open="!$event && !busy && emit('close')"
  >
    <template #body>
      <div v-if="ticket" class="space-y-3">
        <p class="text-sm text-muted">
          {{ ticket.type.label }} · {{ t("TicketCenter.Applicant") }} · {{ ticket.applicant?.name }}
        </p>
        <dl v-for="field in ticket.request_items" :key="field.name">
          <dt class="text-xs text-muted">{{ field.label }}</dt>
          <dd class="whitespace-pre-wrap break-words">{{ field.value }}</dd>
        </dl>
        <UTextarea
          v-if="ready"
          v-model="comment"
          :maxlength="4096"
          :placeholder="t('TicketCenter.Comment')"
          :aria-label="t('TicketCenter.Comment')"
          class="w-full"
        />
      </div>
      <AppLoadingDots v-else />
    </template>
    <template #footer>
      <UButton
        v-if="ticket"
        :label="t('TicketCenter.TicketDetail')"
        variant="ghost"
        color="neutral"
        class="mr-auto"
        :disabled="busy"
        @click="details"
      />
      <template v-if="ready">
        <UButton
          :label="t('TicketCenter.Reject')"
          color="error"
          variant="outline"
          :disabled="busy"
          @click="decide('reject')"
        />
        <UButton :label="t('TicketCenter.Approve')" :disabled="busy" @click="decide('approve')" />
      </template>
    </template>
  </UModal>
</template>
