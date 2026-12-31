<script setup lang="ts">
import ClientLogin from "~/components/Settings/clientLogin.vue";
import { apiRequest } from "~/composables/useApiRequest";
const { t } = useI18n();
const { openLina, scope } = useWorkbench();
const { addErrorToast } = useErrorToast();
const { refresh } = useWebSessionLock();
const path = "/api/v1/users/profile/idle-lock/";
interface LockSettings {
  effective_web_idle_lock_time: number;
  web_idle_lock_limit: number;
}
const settings = shallowRef<LockSettings>();
const minutes = ref("");
const busy = ref(false);
const desktop = isDesktopRuntime();
async function update(save = false) {
  const key = scope.value;
  if (!key || busy.value) return;
  busy.value = true;
  try {
    const result = await apiRequest<LockSettings>({
      path,
      method: save ? "PATCH" : "GET",
      ...(save ? { body: { web_idle_lock_time: minutes.value === "" ? null : Number(minutes.value) } } : {})
    });
    if (scope.value !== key) return;
    settings.value = result;
    minutes.value = String(result.effective_web_idle_lock_time);
    if (save && !desktop) await refresh();
  } catch (error) {
    if (scope.value === key) addErrorToast({ title: t("Common.OperationFailed"), error });
  } finally {
    busy.value = false;
  }
}
onMounted(() => update());
</script>
<template>
  <section class="workbench-section space-y-3">
    <h2 class="font-semibold">{{ t("PersonalSecurity.Web") }} · {{ t("PersonalSecurity.ClientSettings") }}</h2>
    <form v-if="settings" class="space-y-2" @submit.prevent="update(true)">
      <p class="text-sm text-muted">{{ t("PersonalSecurity.WebIdleHelp") }}</p>
      <div class="flex flex-wrap items-end gap-3">
        <UFormField class="max-w-48" :label="t('PersonalSecurity.Idle')">
          <UInput
            v-model="minutes"
            type="number"
            :min="settings.web_idle_lock_limit ? 1 : 0"
            :max="settings.web_idle_lock_limit || 99999"
            :disabled="busy"
          />
        </UFormField>
        <UButton
          type="submit"
          :disabled="minutes === String(settings.effective_web_idle_lock_time)"
          :loading="busy"
          :label="t('Common.Save')"
        />
      </div>
      <p class="text-xs text-muted">
        {{ t(settings.web_idle_lock_limit ? "PersonalSecurity.LimitHelp" : "PersonalSecurity.UnlimitedHelp") }}
      </p>
    </form>
    <UButton v-else :loading="busy" variant="outline" :label="t('UserProfile.Retry')" @click="update()" />
  </section>
  <ClientLogin v-if="desktop" />
  <section class="workbench-section flex flex-wrap gap-2">
    <UButton
      v-for="section in ['LockPassword', 'FileEncryption']"
      :key="section"
      variant="outline"
      color="neutral"
      trailing-icon="i-lucide-arrow-up-right"
      :label="t(`PersonalSecurity.${section}`)"
      @click="openLina(`/profile/security?tab=${section}`)"
    />
    <UButton
      variant="outline"
      color="neutral"
      trailing-icon="i-lucide-arrow-up-right"
      :label="t('UserProfile.MFA')"
      @click="openLina('/profile/index')"
    />
  </section>
</template>
