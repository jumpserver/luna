import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, reactive } from "vue";
import { apiRequest, ApiRequestError } from "~/composables/useApiRequest";
import { useConnectionRequestState } from "~/composables/useConnectionRequestState";

const store = reactive({ currentAccountId: "alice", orgId: "org", loggedIn: true, canRequestConnection: true });
vi.mock("~/composables/useApiRequest", () => ({
  apiRequest: vi.fn(),
  ApiRequestError: class extends Error {
    constructor(public status: number) {
      super();
    }
  }
}));
vi.mock("~/store/modules/userInfo", () => ({ useUserInfoStore: () => store }));

const target = { assetId: "server", orgId: "org", protocol: "ssh" };
const asset = { id: target.assetId, name: "Production", address: "192.0.2.7" };
const options = {
  state: "ready",
  asset,
  accounts: ["ops", "audit"],
  protocols: ["rdp", "ssh"],
  workflows: [
    { id: "first", name: "First" },
    { id: "second", name: "Second" }
  ],
  duration: 7,
  unit: "day"
};
const pending = {
  state: "pending",
  asset,
  ticket: { id: "my-ticket", serial_num: "0001", protocol: "rdp", assignees: ["boss"] }
};
const request = vi.mocked(apiRequest);
const close = vi.fn();
let scope: ReturnType<typeof effectScope>;

async function open(response: unknown, protocol = target.protocol) {
  request.mockResolvedValueOnce(response);
  const dialog = scope.run(() => useConnectionRequestState({ ...target, protocol }, close))!;
  await vi.advanceTimersByTimeAsync(0);
  return dialog;
}

describe("luna connection requests", () => {
  beforeEach(() => {
    scope = effectScope();
    vi.useFakeTimers();
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    store.currentAccountId = "alice";
    store.canRequestConnection = true;
  });
  afterEach(() => {
    scope.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("requires account selection and submits one scoped request for a double click", async () => {
    const dialog = await open(options);
    expect(dialog.canSubmit.value).toBe(false);
    expect(dialog.form).toMatchObject({
      accounts: [],
      protocols: ["ssh"],
      duration: 7,
      unit: "day",
      workflow_id: "first"
    });
    Object.assign(dialog.form, {
      accounts: ["audit", "ops"],
      duration: 0,
      unit: "hour",
      comment: "  Maintenance  ",
      workflow_id: "second"
    });
    await dialog.refresh(true);
    expect(request).toHaveBeenCalledTimes(1);
    dialog.form.duration = 3;
    request.mockResolvedValueOnce(pending);
    await Promise.all([dialog.refresh(true), dialog.refresh(true)]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith({
      method: "POST",
      orgId: "org",
      query: { org_id: "org" },
      path: "/api/v1/tickets/connection-requests/server/",
      body: {
        accounts: ["audit", "ops"],
        protocol: "ssh",
        duration: 3,
        unit: "hour",
        comment: "Maintenance",
        workflow_id: "second"
      }
    });
    expect(dialog.waiting.value).toBe(true);
  });

  it.each(["ssh", "sftp"])(
    "preselects SFTP alongside %s and submits both protocols in one ticket",
    async (protocol) => {
      const dialog = await open({ ...options, protocols: ["sftp", "ssh"] }, protocol);
      expect(dialog.form.protocols).toEqual(protocol === "ssh" ? ["ssh", "sftp"] : ["sftp"]);
      dialog.form.accounts = ["ops"];
      dialog.form.protocols = [];
      expect(dialog.canSubmit.value).toBe(false);
      await dialog.refresh(true);
      expect(request).toHaveBeenCalledOnce();
      const other = protocol === "ssh" ? "sftp" : "ssh";
      dialog.form.protocols = [other, protocol];
      const protocols = [protocol, other];
      const ticket = { ...pending.ticket, protocol, protocols };
      request.mockResolvedValueOnce({ ...pending, ticket });
      await dialog.refresh(true);
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls[1]?.[0].body).toEqual({ ...dialog.form, protocols });
      expect(dialog.progress.value?.ticket.protocols).toEqual(protocols);
      request.mockResolvedValueOnce({
        state: "approved",
        asset,
        can_connect: true,
        ticket: { ...ticket, protocol: other, protocols: [other] }
      });
      await vi.advanceTimersByTimeAsync(5000);
      dialog.finish(true);
      expect(close).toHaveBeenCalledExactlyOnceWith(other);
    }
  );

  it("only offers supported protocols, even if the previous connection used SFTP", async () => {
    const dialog = await open({ ...options, protocols: ["ssh"] }, "sftp");
    expect(dialog.options.value?.protocols).toEqual(["ssh"]);
    expect(dialog.form.protocols).toEqual(["ssh"]);
  });

  it("omits SSH when the user explicitly selects only SFTP", async () => {
    const dialog = await open({ ...options, protocols: ["ssh", "sftp"] });
    dialog.form.accounts = ["ops"];
    dialog.form.protocols = ["sftp"];
    request.mockResolvedValueOnce(pending);
    await dialog.refresh(true);
    const body = request.mock.calls[1]?.[0].body;
    expect(body).toMatchObject({ protocol: "sftp" });
    expect(body).not.toHaveProperty("protocols");
  });

  it.each([
    { protocol: "", protocols: ["sftp", "ssh"], expected: ["ssh", "sftp"] },
    { protocol: "", protocols: ["rdp", "sftp"], expected: ["rdp"] },
    { protocol: "", protocols: ["rdp", "sftp", "ssh"], expected: ["rdp"] },
    { protocol: "RDP", protocols: ["rdp", "sftp", "ssh"], expected: ["rdp"] },
    { protocol: "telnet", protocols: ["sftp", "ssh", "telnet"], expected: ["telnet"] },
    { protocol: "vnc", protocols: ["sftp", "vnc"], expected: ["vnc"] }
  ])("defaults to $expected for $protocol with $protocols", async ({ protocol, protocols, expected }) => {
    const dialog = await open({ ...options, protocols }, protocol);
    expect(dialog.form.protocols).toEqual(expected);
    dialog.form.accounts = ["ops"];
    request.mockResolvedValueOnce(pending);
    await dialog.refresh(true);
    const body = request.mock.calls[1]?.[0].body;
    expect(body).toMatchObject(expected.length === 1 ? { protocol: expected[0] } : { protocols: expected });
    expect(body).not.toHaveProperty(expected.length === 1 ? "protocols" : "protocol");
  });

  it("respects an explicit SSH-only selection on submit and reapply", async () => {
    const available = { ...options, protocols: ["ssh", "sftp"] };
    const dialog = await open(available);
    dialog.form.accounts = ["ops"];
    dialog.form.protocols = ["ssh"];
    const reapply = { ...dialog.form, protocol: "ssh" };
    request.mockResolvedValueOnce({ ...pending, state: "rejected", ticket: { ...pending.ticket, reapply } });
    await dialog.refresh(true);
    const body = request.mock.calls[1]?.[0].body;
    expect(body).toMatchObject({ protocol: "ssh" });
    expect(body).not.toHaveProperty("protocols");
    request.mockResolvedValueOnce(available);
    await dialog.refresh();
    expect(dialog.form.protocols).toEqual(["ssh"]);
  });

  it("closes an open request and stops polling when the feature becomes unavailable", async () => {
    await open(pending);
    store.canRequestConnection = false;
    expect(close).toHaveBeenCalledExactlyOnceWith(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(request).toHaveBeenCalledOnce();
  });

  it("resumes pending requests and waits for both an active grant and a manual connect action", async () => {
    const dialog = await open(pending);
    const approved = { ...pending, state: "approved" };
    request
      .mockResolvedValueOnce({ ...approved, can_connect: false })
      .mockResolvedValueOnce({ ...approved, can_connect: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "GET", query: { org_id: "org", ticket_id: "my-ticket" } })
    );
    dialog.finish(true);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(dialog.canConnect.value).toBe(true);
    expect(close).not.toHaveBeenCalled();
    dialog.finish(true);
    expect(close).toHaveBeenCalledWith("rdp");
  });

  it("never reuses a saved protocol if the approved ticket has no effective protocol", async () => {
    const dialog = await open({
      ...pending,
      state: "approved",
      can_connect: true,
      ticket: { ...pending.ticket, protocol: "" }
    });
    expect(dialog.canConnect.value).toBe(false);
    dialog.finish(true);
    expect(close).not.toHaveBeenCalled();
    dialog.finish();
    expect(close).toHaveBeenCalledWith(false);
  });

  it("shows the rejection, stops polling and can start a fresh application", async () => {
    const dialog = await open(pending);
    request.mockResolvedValueOnce({
      ...pending,
      state: "rejected",
      ticket: { ...pending.ticket, reason: "Window closed" }
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(dialog.progress.value?.ticket.reason).toBe("Window closed");
    request.mockResolvedValueOnce(options);
    await dialog.refresh();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: "GET", query: { org_id: "org" } }));
    expect(dialog.options.value).toEqual(options);
  });

  it("restores the submitted form after reopening a pending request and receiving a rejection", async () => {
    const dialog = await open(pending);
    const reapply = {
      accounts: ["audit", "ops"],
      protocols: ["rdp", "ssh"],
      workflow_id: "second",
      duration: 1,
      unit: "hour",
      comment: "Check logs\nCheck alerts"
    };
    request.mockResolvedValueOnce({ ...pending, state: "rejected", ticket: { ...pending.ticket, reapply } });
    await vi.advanceTimersByTimeAsync(5000);
    request.mockResolvedValueOnce(options);
    await dialog.refresh();
    expect(dialog.form).toEqual(reapply);
    expect(dialog.error.value).toBe("");
    dialog.form.accounts = ["audit"];
    request.mockResolvedValueOnce(pending);
    await dialog.refresh(true);
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "POST",
        body: { ...reapply, accounts: ["audit"], protocols: ["ssh", "rdp"] }
      })
    );
  });

  it("drops unavailable options and flags replacements when reapplying", async () => {
    const reapply = {
      accounts: ["removed", "ops"],
      protocols: ["telnet", "rdp"],
      workflow_id: "deleted",
      duration: 24,
      unit: "hour",
      comment: "Review"
    };
    const dialog = await open({ ...pending, state: "rejected", ticket: { ...pending.ticket, reapply } });
    request.mockResolvedValueOnce(options);
    await dialog.refresh();
    expect(dialog.form).toEqual({ ...reapply, accounts: ["ops"], protocols: ["rdp"], workflow_id: "first" });
    expect(dialog.error.value).toBe("ConnectionRequest.OptionsChanged");
  });

  it("does not substitute SSH when the only requested protocol is no longer supported", async () => {
    const reapply = { accounts: ["ops"], protocol: "sftp", protocols: ["sftp"], workflow_id: "first" };
    const dialog = await open({ ...pending, state: "rejected", ticket: { ...pending.ticket, reapply } });
    request.mockResolvedValueOnce(options);
    await dialog.refresh();
    expect(dialog.form.protocols).toEqual([]);
    expect(dialog.canSubmit.value).toBe(false);
    expect(dialog.error.value).toBe("ConnectionRequest.OptionsChanged");
  });

  it("clears a previous submission error when switching workflows", async () => {
    const dialog = await open(options);
    dialog.form.accounts = ["ops"];
    request.mockRejectedValueOnce(new Error("No available approvers"));
    await dialog.refresh(true);
    expect(dialog.error.value).toBe("No available approvers");
    dialog.form.workflow_id = "second";
    expect(dialog.error.value).toBe("");
    expect(dialog.form.accounts).toEqual(["ops"]);
  });

  it("checks integer durations and the full reason without dropping pasted characters", async () => {
    const dialog = await open(options);
    dialog.form.accounts = ["ops"];
    for (const invalid of [0, -1, 1.5, 1000000, Number.NaN]) {
      dialog.form.duration = invalid;
      expect(dialog.validDuration.value).toBe(false);
      expect(dialog.canSubmit.value).toBe(false);
    }
    dialog.form.duration = 999999;
    dialog.form.comment = `${"巡".repeat(4094)}\n🔍`;
    expect(dialog.commentLength.value).toBe(4096);
    expect(dialog.canSubmit.value).toBe(true);
    dialog.form.comment += "a";
    expect(dialog.commentLength.value).toBe(4097);
    expect(dialog.canSubmit.value).toBe(false);
    await dialog.refresh(true);
    expect(request).toHaveBeenCalledOnce();
  });

  it("closing a pending request only stops polling", async () => {
    const dialog = await open(pending);
    dialog.finish();
    await vi.advanceTimersByTimeAsync(30000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(false);
  });

  it("withdraws only once, reads the original ticket and restores its form on reapply", async () => {
    const dialog = await open(pending);
    const reapply = {
      accounts: ["ops"],
      protocol: "rdp",
      workflow_id: "second",
      duration: 3,
      unit: "hour",
      comment: "Maintenance"
    };
    request.mockResolvedValueOnce("ok").mockResolvedValueOnce({
      ...pending,
      state: "closed",
      ticket: { ...pending.ticket, reapply }
    });
    await Promise.all([dialog.withdraw(), dialog.withdraw()]);
    expect(request).toHaveBeenNthCalledWith(2, {
      method: "PUT",
      orgId: "org",
      path: "/api/v1/tickets/tickets/my-ticket/close/"
    });
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "GET", query: { org_id: "org", ticket_id: "my-ticket" } })
    );
    expect(dialog.progress.value?.state).toBe("closed");
    expect(dialog.waiting.value).toBe(false);
    await dialog.withdraw();
    await vi.advanceTimersByTimeAsync(10000);
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce(options);
    await dialog.refresh();
    const { protocol, ...rest } = reapply;
    expect(dialog.form).toEqual({ ...rest, protocols: [protocol] });
    expect(close).not.toHaveBeenCalled();
  });

  it("respects a concurrent approval and never withdraws a grant awaiting activation", async () => {
    const dialog = await open(pending);
    const approved = { ...pending, state: "approved", can_connect: false };
    request.mockRejectedValueOnce(new ApiRequestError(409, "Conflict")).mockResolvedValueOnce(approved);
    await dialog.withdraw();
    expect(dialog.progress.value?.state).toBe("approved");
    expect(dialog.error.value).toBe("");
    await dialog.withdraw();
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce({ ...approved, can_connect: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(dialog.canConnect.value).toBe(true);
  });

  it("reports a failed withdrawal if still pending and resumes a single poll", async () => {
    const dialog = await open(pending);
    request.mockRejectedValueOnce(new Error("Withdrawal failed")).mockResolvedValueOnce(pending);
    await dialog.withdraw();
    expect(dialog.error.value).toBe("Withdrawal failed");
    expect(dialog.waiting.value).toBe(true);
    request.mockResolvedValueOnce(pending);
    await vi.advanceTimersByTimeAsync(5000);
    expect(request).toHaveBeenCalledTimes(4);
    expect(dialog.error.value).toBe("");
  });

  it("does not follow up a withdrawal after switching accounts", async () => {
    const dialog = await open(pending);
    request.mockResolvedValueOnce("ok");
    const withdrawal = dialog.withdraw();
    store.currentAccountId = "bob";
    await withdrawal;
    await dialog.withdraw();
    await vi.advanceTimersByTimeAsync(5000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("discards approval responses received after a login change", async () => {
    const dialog = await open(pending);
    request.mockResolvedValueOnce({ ...pending, state: "approved", can_connect: true });
    const poll = dialog.refresh();
    store.currentAccountId = "bob";
    await poll;
    expect(close).toHaveBeenCalledWith(false);
    expect(dialog.canConnect.value).toBe(false);
  });

  it.each([403, 404])("clears the target and stops polling when permission is lost (%s)", async (status) => {
    const dialog = await open(pending);
    request.mockRejectedValueOnce(new ApiRequestError(status, "sensitive details"));
    await vi.advanceTimersByTimeAsync(15000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(dialog.error.value).toBe("ConnectionRequest.Unavailable");
    expect(dialog.data.value).toBeUndefined();
  });
});
