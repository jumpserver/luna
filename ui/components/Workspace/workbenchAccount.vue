<script setup lang="ts">
import { useAsyncState, useEventListener } from "@vueuse/core";
import { apiRequest, ApiRequestError, getUserProfile } from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { formatClientLoginTimestamp } from "~/utils/clientLoginPolicy";
import { getOrganizationType } from "~/utils/organization";

interface Count {
  count: number;
}
interface SecurityOverview {
  generated_at: string;
  login_sessions: Count & { current: number; other: number };
  asset_sessions: Count;
  access_keys: Count & { unused_count: number; unused_days: number };
  temp_tokens: Count & { enabled: boolean; next_expiry?: string };
  connection_tokens: Count;
  ssh_keys: Count;
  passkeys: Count & { enabled: boolean };
  access_tokens: Count;
  mfa: { enabled: boolean; configured: boolean };
}

const { t, locale } = useI18n();
const { showOverview, permissions, settings, orgId, select, openLina, openMfa } = useWorkbench();
const user = useUserInfoStore();
const { openSettings } = useSettingsWindow();
const { siteLink } = useShareLink();
const {
  state: profile,
  error: profileError,
  execute: reloadProfile
} = useAsyncState(getUserProfile, null, {
  // The profile card renders the failure inline, independently of the security summary.
  onError: () => {
    profile.value = null;
  }
});
const {
  state: overview,
  isLoading,
  error,
  execute
} = useAsyncState(
  () =>
    apiRequest<SecurityOverview>({
      method: "GET",
      path: "/api/v1/authentication/security-overview/",
      orgId: orgId.value
    }),
  null,
  {
    resetOnExecute: false,
    onError: () => {
      overview.value = null;
    }
  }
);
const refresh = () => {
  if (showOverview.value && !isLoading.value) void execute();
};
useEventListener("focus", refresh);
watch(showOverview, (visible) => {
  if (!visible) return;
  refresh();
  void reloadProfile();
});
watch(overview, (value, _, onCleanup) => {
  if (!value) return;
  const tokens = value.temp_tokens;
  if (!tokens?.enabled || !tokens.next_expiry) return;
  const delay = Date.parse(tokens.next_expiry) - Date.parse(value.generated_at);
  if (!(delay > 0)) return;
  const timer = window.setTimeout(refresh, Math.min(delay + 1000, 2147483647));
  onCleanup(() => window.clearTimeout(timer));
});
const denied = computed(() => error.value instanceof ApiRequestError && error.value.status === 403);
const mfa = computed(() => {
  const state = overview.value?.mfa;
  if (typeof state?.enabled !== "boolean" || typeof state.configured !== "boolean") return "";
  if (state.configured) return t("UserProfile.Enabled");
  return state.enabled ? t("AccountOverview.MFASetup") : t("UserProfile.Disabled");
});
const orgScope = computed(() =>
  user.currentUser?.org && getOrganizationType(user.currentUser.org) === "global"
    ? t("AccountOverview.AccessibleOrgs")
    : t("UserProfile.CurrentOrganization")
);
const login = computed(() => overview.value?.login_sessions);
const risk = computed(() => {
  const data = overview.value?.access_keys;
  return data && data.unused_count > 0 && data.unused_days > 0
    ? t("AccountOverview.UnusedKeyWarning", { count: data.unused_count, days: data.unused_days })
    : "";
});
const credentials = computed(() => {
  const data = overview.value;
  const expiry = formatClientLoginTimestamp(data?.temp_tokens?.next_expiry, locale.value);
  const rows = [
    {
      label: t("AccountOverview.AccessKey"),
      hint: t("AccountOverview.ActiveAccessKeys"),
      item: data?.access_keys,
      permission: "authentication.view_accesskey",
      path: "access-keys",
      icon: "i-lucide-key-round"
    },
    {
      label: t("AccountOverview.TemporaryPassword"),
      hint: t("AccountOverview.ValidTempPasswords"),
      item: data?.temp_tokens,
      enabled: data?.temp_tokens?.enabled,
      detail: expiry && t("AccountOverview.NextExpiry", { time: expiry }),
      permission: "authentication.view_temptoken",
      path: "temp-token",
      icon: "i-lucide-timer"
    },
    {
      label: t("AccountOverview.ReusableConnectionToken"),
      hint: t("AccountOverview.ConnectionTokenRule"),
      item: data?.connection_tokens,
      detail: settings.value?.CONNECTION_TOKEN_REUSABLE === false ? t("AccountOverview.ReuseDisabled") : orgScope.value,
      permission: "authentication.view_connectiontoken",
      path: "connection-token",
      icon: "i-lucide-link"
    },
    {
      label: t("AccountOverview.SSHKey"),
      hint: t("AccountOverview.ActiveSSHKeys"),
      item: data?.ssh_keys,
      permission: "authentication.view_sshkey",
      path: "password-and-ssh-key?tab=SSHKeyList",
      icon: "i-lucide-terminal"
    },
    {
      label: t("AccountOverview.Passkey"),
      hint: t("AccountOverview.ActivePasskeys"),
      item: data?.passkeys,
      enabled: data?.passkeys?.enabled,
      permission: "authentication.view_passkey",
      path: "passkeys",
      icon: "i-lucide-fingerprint"
    },
    {
      label: t("AccountOverview.OAuth2Token"),
      hint: t("AccountOverview.ValidAccessTokens"),
      item: data?.access_tokens,
      permission: "oauth2_provider.view_accesstoken",
      path: "access-token",
      icon: "i-lucide-shield-check"
    }
  ];
  return rows.map((row) => {
    const missing = !Number.isInteger(row.item?.count) || ("enabled" in row && typeof row.enabled !== "boolean");
    const canManage = permissions.value.has(row.permission);
    const status = missing
      ? t("AccountOverview.DataUnavailable")
      : row.enabled === false
        ? t("UserProfile.Disabled")
        : !canManage
          ? t("AccountOverview.NoPermission")
          : "";
    return { ...row, status, count: row.item?.count ?? "—" };
  });
});
</script>

<template>
  <section class="workbench-section">
    <div class="workbench-heading">
      <UAvatar
        size="2xs"
        :src="profile?.avatar_url ? siteLink(profile.avatar_url) || undefined : undefined"
        :alt="profile?.name || user.currentUser?.name"
        icon="i-lucide-circle-user-round"
      />
      <h2>{{ t("AccountOverview.YourProfile") }}</h2>
      <UButton
        class="ml-auto"
        variant="ghost"
        color="neutral"
        size="xs"
        :label="t('Common.More')"
        trailing-icon="i-lucide-chevron-right"
        @click="openSettings('/setting/user')"
      />
    </div>
    <div v-if="profileError" class="flex items-center gap-2 text-xs text-muted">
      {{ t("UserProfile.LoadFailed") }}
      <UButton variant="link" :label="t('UserProfile.Retry')" @click="reloadProfile()" />
    </div>
    <dl class="grid grid-cols-[fit-content(42%)_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
      <dt class="text-muted">{{ t("UserProfile.Username") }}</dt>
      <dd class="break-all">{{ profile?.username || user.currentUser?.username || user.currentUser?.name }}</dd>
      <dt class="text-muted">{{ t("UserProfile.Email") }}</dt>
      <dd class="break-all">{{ profile?.email || "—" }}</dd>
      <dt class="text-muted">{{ t("UserProfile.LastLogin") }}</dt>
      <dd>{{ formatClientLoginTimestamp(profile?.last_login, locale) || "—" }}</dd>
      <dt class="text-muted">{{ t("UserProfile.MFA") }}</dt>
      <dd>
        <UButton
          v-if="mfa"
          class="p-0"
          variant="link"
          :label="mfa"
          trailing-icon="i-lucide-arrow-up-right"
          @click="openMfa"
        />
        <span v-else>{{ denied ? t("AccountOverview.NoPermission") : "—" }}</span>
      </dd>
    </dl>
  </section>
  <section class="workbench-section" :aria-busy="isLoading">
    <div class="workbench-heading">
      <UIcon name="i-lucide-shield-check" class="size-4 text-muted" />
      <h2>{{ t("AccountOverview.AccountSecurity") }}</h2>
      <UButton
        class="ml-auto"
        color="neutral"
        size="xs"
        variant="ghost"
        icon="i-lucide-refresh-cw"
        :aria-label="t('Common.Refresh')"
        :loading="isLoading"
        @click="refresh"
      />
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        :label="t('PersonalSecurity.Title')"
        @click="select('security')"
      />
    </div>
    <div v-if="error" class="workbench-empty">
      {{ denied ? t("AccountOverview.NoPermission") : t("AccountOverview.LoadFailed") }}
      <UButton variant="link" :label="t('UserProfile.Retry')" @click="refresh" />
    </div>
    <div v-else-if="!overview && isLoading" class="workbench-empty"><AppLoadingDots /></div>
    <p v-else-if="!login && !overview?.asset_sessions" class="workbench-empty">
      {{ t("AccountOverview.DataUnavailable") }}
    </p>
    <template v-else>
      <p
        v-if="risk"
        class="mb-2 flex items-center gap-1.5 rounded-md bg-warning/10 p-2 text-xs text-warning"
        role="status"
      >
        <UIcon name="i-lucide-triangle-alert" class="size-4 shrink-0" />
        {{ risk }}
      </p>
      <dl class="grid grid-cols-2 gap-2 border-b border-default pb-2">
        <div>
          <dt class="text-xs text-muted">{{ t("AccountOverview.AccountSessions") }}</dt>
          <dd class="font-semibold tabular-nums">{{ login?.count ?? "—" }}</dd>
          <dd class="text-xs text-muted">
            {{ t("AccountOverview.LoginBreakdown", { current: login?.current ?? "—", other: login?.other ?? "—" }) }}
          </dd>
        </div>
        <div>
          <dt class="text-xs text-muted">{{ t("AccountOverview.OnlineAssetSessions") }}</dt>
          <dd class="font-semibold tabular-nums">{{ overview?.asset_sessions?.count ?? "—" }}</dd>
          <dd class="text-xs text-muted">{{ orgScope }}</dd>
        </div>
      </dl>
      <h3 class="my-2 text-xs font-medium text-muted">{{ t("AccountOverview.PlatformCredentials") }}</h3>
      <UTooltip v-for="row in credentials" :key="row.path" :text="row.hint">
        <button
          type="button"
          class="workbench-row"
          :aria-disabled="!!row.status"
          @click="!row.status && openLina(`/profile/${row.path}`)"
        >
          <UIcon :name="row.icon" class="size-3.5 shrink-0 text-muted" />
          <span class="min-w-0 flex-1">{{ row.label }}</span>
          <span v-if="row.status || row.detail" class="max-w-1/2 text-end text-xs text-muted">
            {{ row.status || row.detail }}
          </span>
          <span class="tabular-nums">{{ row.count }}</span>
          <UIcon
            name="i-lucide-chevron-right"
            class="size-3.5 shrink-0 text-muted"
            :class="{ invisible: row.status }"
          />
        </button>
      </UTooltip>
    </template>
  </section>
</template>
