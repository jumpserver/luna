<script setup lang="ts">
import type { GoExecution } from "./api";
import type { QueryWorkspaceTab } from "./workspace";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { runTime } from "./resultPresentation";
defineProps<{ query: QueryWorkspaceTab; policy?: GoExecution }>();
defineEmits<{ verify: []; reconnect: []; decide: [policy: GoExecution, accepted: boolean] }>();
const { t } = useI18n();
// <details> keeps closed content in the DOM; render snapshot tables only while it is open.
const historyOpen = ref(false);
</script>

<template>
  <div v-if="query.closeReceipt?.outcome === 'unknown'" role="alert" class="shrink-0 border-b border-warning/40 px-3 py-2 text-xs">
    <p>{{ t("Chen.CloseLifecycle.PendingVerification", { connection: query.closeReceipt.consoleId }) }} · ROLLBACK</p>
    <div v-if="policy && query.console?.state === 'ready'" :key="policy.confirmation?.id || policy.id" class="my-2 space-y-2">
      <template v-if="policy.confirmation">
        <p>{{ t(policy.confirmation.kind === 'warning' ? 'Chen.GoV1WarningDescription' : 'Chen.GoV1ReviewImmutable') }}</p>
        <code class="block">ROLLBACK</code>
        <UButton
          size="xs"
          color="warning"
          :disabled="query.busy || !!query.closeActivity"
          :label="t(policy.confirmation.kind === 'warning' ? 'Chen.GoV1WarningConfirm' : 'Chen.GoV1SubmitReview')"
          @click="$emit('decide', policy, true)"
        />
      </template>
      <p v-else>{{ t("Chen.GoV1Review_pending") }}</p>
      <UButton
        size="xs"
        color="neutral"
        variant="soft"
        :disabled="query.busy || !!query.closeActivity"
        :label="t('Common.Cancel')"
        @click="$emit('decide', policy, false)"
      />
    </div>
    <p v-if="query.closeReceipt.notReceived">{{ t("Chen.CloseLifecycle.RollbackNotReceived") }}</p>
    <UButton size="xs" variant="ghost" :disabled="query.busy" :label="t('Chen.CloseLifecycle.VerifyReceipt')" @click="$emit('verify')" />
    <UButton size="xs" variant="ghost" :disabled="query.busy" :label="t('Chen.GoV1NewConnection')" @click="$emit('reconnect')" />
  </div>
  <div
    v-if="query.closeReceipt?.outcome === 'rolled_back' && query.closeReceipt.auditStatus && query.closeReceipt.auditStatus !== 'recorded'"
    role="alert"
    class="shrink-0 border-b border-default px-3 py-2 text-xs"
    :class="query.closeReceipt.auditStatus === 'failed' ? 'text-error' : 'text-warning'"
  >
    {{ t("Chen.Transaction.RolledBack") }} · {{ t("Chen.GoV1Audit") }} · {{ t(`Chen.GoV1Audit_${query.closeReceipt.auditStatus}`) }}
    <UButton
      v-if="query.closeReceipt.auditStatus === 'pending' && query.console?.state === 'ready'"
      size="xs"
      variant="ghost"
      :disabled="query.busy || !!query.closeActivity"
      :label="t('Chen.CloseLifecycle.VerifyReceipt')"
      @click="$emit('verify')"
    />
  </div>
  <details
    v-if="query.history?.length"
    class="max-h-44 shrink-0 overflow-auto border-b border-default px-3 py-1 text-xs"
    @toggle="historyOpen = ($event.target as HTMLDetailsElement).open"
  >
    <summary class="cursor-pointer">{{ t("Chen.CloseLifecycle.Snapshot") }} ({{ query.history.length }})</summary>
    <article v-for="(item, i) in historyOpen ? query.history : []" :key="i" class="my-2 space-y-1 border-l border-default pl-2">
      <strong>{{ t("Chen.CloseLifecycle.HistoricalResult", { connection: item.consoleId, time: runTime(item.time) }) }}</strong>
      <p v-if="item.uncertain" class="text-warning">{{ t("Chen.CloseLifecycle.PendingVerification", { connection: item.consoleId }) }}</p>
      <code v-if="item.uncertain && item.rollback" class="block">ROLLBACK · {{ item.rollback.executionId || item.rollback.requestId }}</code>
      <p
        v-if="item.rollback?.outcome === 'rolled_back' && item.rollback.auditStatus"
        :class="{ 'text-error': item.rollback.auditStatus === 'failed', 'text-warning': item.rollback.auditStatus === 'pending' }"
      >
        {{ t("Chen.Transaction.RolledBack") }} · {{ t("Chen.GoV1Audit") }} · {{ t(`Chen.GoV1Audit_${item.rollback.auditStatus}`) }}
        · {{ item.rollback.executionId }}
      </p>
      <code v-if="item.resultSql || item.sql" class="block whitespace-pre-wrap">{{ item.resultSql || item.sql }}</code>
      <table v-if="item.columns.length" class="text-start">
        <thead><tr><th v-for="(col, j) in item.columns" :key="j" class="pr-3 text-start">{{ col }}</th></tr></thead>
        <tbody><tr v-for="(row, j) in item.rows" :key="j"><td v-for="(cell, k) in row" :key="k" class="pr-3">{{ cell === null ? "NULL" : cell }}</td></tr></tbody>
      </table>
      <p v-if="item.truncated" class="text-muted">{{ t("Chen.GoBrowseMore") }}</p>
    </article>
  </details>
</template>
