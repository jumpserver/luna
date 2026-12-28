import { apiRequest, ApiRequestError } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { sortProtocolNames } from "~/utils";

export interface ConnectionRequestTarget {
  assetId: string;
  orgId: string;
  protocol?: string;
}

interface RequestForm {
  accounts: string[];
  protocols: string[];
  workflow_id: string;
  duration: number;
  unit: "hour" | "day";
  comment: string;
}

interface RequestOptions extends Pick<RequestForm, "duration" | "unit"> {
  state: "ready";
  accounts: string[];
  protocols: string[];
  workflows: { id: string; name: string }[];
}

type ReapplyForm = Omit<RequestForm, "protocols"> & { protocol: string; protocols?: string[] };

interface RequestProgress {
  state: "pending" | "approved" | "rejected" | "closed" | "failed";
  ticket: {
    id: string;
    serial_num: string;
    protocol: string;
    protocols?: string[];
    accounts: string[];
    date_start: string;
    date_expired: string;
    assignees: string[];
    reason: string;
    url: string;
    reapply?: ReapplyForm;
  };
  can_connect?: boolean;
}

type RequestData = (RequestOptions | RequestProgress) & { asset: { id: string; name: string; address: string } };

export const MAX_REQUEST_DURATION = 999999;
export const MAX_REQUEST_COMMENT = 4096;

export function useConnectionRequestState(target: ConnectionRequestTarget, close: (protocol: string | false) => void) {
  const store = useUserInfoStore();
  const { t } = useI18n();
  const form = reactive<RequestForm>({
    accounts: [],
    protocols: [],
    workflow_id: "",
    duration: 1,
    unit: "day",
    comment: ""
  });
  const data = shallowRef<RequestData>();
  const busy = ref(false);
  const error = ref("");
  const options = computed(() => (data.value?.state === "ready" ? data.value : undefined));
  const progress = computed(() => (data.value?.state !== "ready" ? data.value : undefined));
  const approvedProtocol = computed(() =>
    progress.value?.state === "approved" && progress.value.can_connect === true
      ? progress.value.ticket.protocol
      : undefined
  );
  const canConnect = computed(() => !!approvedProtocol.value);
  const waiting = computed(
    () => progress.value?.state === "pending" || (progress.value?.state === "approved" && !canConnect.value)
  );
  const validDuration = computed(
    () => Number.isInteger(form.duration) && form.duration >= 1 && form.duration <= MAX_REQUEST_DURATION
  );
  const commentLength = computed(() => Array.from(form.comment).length);
  const canSubmit = computed(
    () =>
      !!options.value &&
      !busy.value &&
      form.accounts.length > 0 &&
      form.protocols.length > 0 &&
      !!form.workflow_id &&
      validDuration.value &&
      commentLength.value <= MAX_REQUEST_COMMENT
  );

  watch(
    form,
    () => {
      if (options.value) error.value = "";
    },
    { flush: "sync" }
  );

  function fillForm(available: RequestOptions, previous?: ReapplyForm) {
    const current = available.protocols.find((p) => p === target.protocol?.toLowerCase()) ?? available.protocols[0];
    const original = previous && (previous.protocols ?? [previous.protocol]);
    form.accounts = previous?.accounts.filter((account) => available.accounts.includes(account)) ?? [];
    form.protocols = original
      ? original.filter((protocol) => available.protocols.includes(protocol))
      : available.protocols.filter((protocol) => protocol === current || (current === "ssh" && protocol === "sftp"));
    form.workflow_id =
      available.workflows.find((flow) => flow.id === previous?.workflow_id)?.id ?? available.workflows[0]?.id ?? "";
    form.duration = previous?.duration ?? available.duration;
    form.unit = previous?.unit ?? available.unit;
    form.comment = previous?.comment ?? "";
    if (
      previous &&
      (form.accounts.length !== previous.accounts.length ||
        form.protocols.length !== original?.length ||
        form.workflow_id !== previous.workflow_id)
    ) {
      error.value = t("ConnectionRequest.OptionsChanged");
    }
  }

  function requestBody() {
    const { accounts, protocols, comment, ...rest } = form;
    const current = target.protocol?.toLowerCase();
    const ordered =
      current && protocols.includes(current)
        ? [current, ...protocols.filter((protocol) => protocol !== current)]
        : [...protocols];
    return {
      ...rest,
      accounts: [...accounts],
      // Core uses the first effective protocol for Connect now. Older servers only accept protocol.
      ...(ordered.length === 1 ? { protocol: ordered[0] } : { protocols: ordered }),
      comment: comment.trim()
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  function stop() {
    stopped = true;
    clearTimeout(timer);
  }
  function finish(connect = false) {
    if (stopped || (connect && !canConnect.value)) return;
    stop();
    close((connect && approvedProtocol.value) || false);
  }

  // A connection may target an organization other than the user's default.
  // Changing the active login or organization invalidates the entire dialog.
  watch(
    [
      () => store.currentSite,
      () => store.currentAccountId,
      () => store.currentUser?.userId,
      () => store.orgId,
      () => store.canRequestConnection,
      () => store.loggedIn
    ],
    () => finish(),
    { flush: "sync" }
  );
  onScopeDispose(stop);

  async function refresh(submit = false) {
    if (stopped || busy.value || (submit && !canSubmit.value)) return;
    clearTimeout(timer);
    busy.value = true;
    error.value = "";
    const ticketId = waiting.value ? progress.value?.ticket.id : undefined;
    try {
      const response = await apiRequest<RequestData>({
        path: `/api/v1/tickets/connection-requests/${encodeURIComponent(target.assetId)}/`,
        method: submit ? "POST" : "GET",
        orgId: target.orgId,
        query: { org_id: target.orgId, ...(ticketId && { ticket_id: ticketId }) },
        ...(submit && { body: requestBody() })
      });
      if (stopped) return;
      const previous = progress.value?.ticket.reapply;
      // Core lists SFTP before SSH alphabetically. Preserve other first-choice protocols such as RDP.
      data.value =
        response.state === "ready" && response.protocols[0] === "sftp"
          ? { ...response, protocols: sortProtocolNames(response.protocols) }
          : response;
      if (data.value.state === "ready") {
        fillForm(data.value, previous);
      } else if (waiting.value) {
        timer = setTimeout(() => void refresh(), 5000);
      }
    } catch (cause) {
      if (stopped) return;
      if (cause instanceof ApiRequestError && [403, 404].includes(cause.status)) {
        data.value = undefined;
        error.value = t("ConnectionRequest.Unavailable");
      } else {
        error.value = cause instanceof Error ? cause.message : t("Common.OperationFailed");
      }
    } finally {
      busy.value = false;
    }
  }

  async function withdraw() {
    if (stopped || busy.value || progress.value?.state !== "pending") return;
    const ticketId = progress.value.ticket.id;
    clearTimeout(timer);
    busy.value = true;
    let failure = "";
    try {
      await apiRequest({
        path: `/api/v1/tickets/tickets/${encodeURIComponent(ticketId)}/close/`,
        method: "PUT",
        orgId: target.orgId
      });
    } catch (cause) {
      failure = cause instanceof Error ? cause.message : t("Common.OperationFailed");
    } finally {
      busy.value = false;
    }
    // An approver may have acted first. Read the exact ticket even if the PUT failed.
    await refresh();
    if (!stopped && failure && !error.value && progress.value?.state === "pending") {
      error.value = failure;
    }
  }

  void refresh();
  return {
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
  };
}
