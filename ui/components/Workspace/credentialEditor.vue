<script setup lang="ts">
import type { PersonalAssetCredential } from "~/types";
import { refDebounced } from "@vueuse/core";
import {
  apiRequest,
  ApiRequestError,
  getAssetDetailRequest,
  getAuthorizedAssets,
  invalidatePersonalAssetCredentialCache
} from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import {
  credentialField,
  credentialPayload,
  encodeCredentialSecret,
  personalCredentialPath
} from "~/utils/personalCredential";
const props = defineProps<{ current?: PersonalAssetCredential }>();
const emit = defineEmits<{ close: []; saved: [] }>();
const { t } = useI18n();
const { scope } = useWorkbench();
const orgId = useUserInfoStore().orgId;
const key = scope.value;
let mounted = true;
const valid = () => mounted && key === scope.value;
const current = props.current;
const form = reactive({
  asset: current?.asset.id || "",
  protocol: current ? credentialField(current.protocol) : "",
  username: current?.username || "",
  secret_type: current ? credentialField(current.secret_type) : "password",
  comment: current?.comment || "",
  is_active: current?.is_active ?? true
});
const secret = ref("");
const error = ref("");
const busy = ref(false);
const loading = ref(false);
const query = ref("");
const assets = shallowRef<{ label: string; value: string }[]>([]);
const protocols = ref<string[]>([]);
const secretTypes = computed(() => [
  { label: t("Account.Password"), value: "password" },
  { label: t("Account.SshKey"), value: "ssh_key" },
  { label: t("Account.Token"), value: "token" }
]);
const needsSecret = computed(() => !current || credentialField(current.secret_type) !== form.secret_type);
onBeforeUnmount(() => {
  mounted = false;
  secret.value = "";
});
watch(
  refDebounced(query, 250),
  async (term, _, onCleanup) => {
    if (current) return;
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    loading.value = true;
    try {
      const result = await getAuthorizedAssets({ search: term, limit: 20, offset: 0 }, orgId);
      if (!stale)
        assets.value = result.results.map((asset) => ({
          label: `${asset.name} · ${asset.address}`,
          value: String(asset.id)
        }));
    } catch {
      if (!stale) error.value = t("Common.OperationFailed");
    } finally {
      if (!stale) loading.value = false;
    }
  },
  { immediate: true }
);
watch(
  () => form.asset,
  async (id) => {
    if (current) return;
    form.protocol = "";
    protocols.value = [];
    error.value = "";
    if (!id) return;
    try {
      const detail = await getAssetDetailRequest(id, orgId);
      if (!valid() || form.asset !== id) return;
      const names = (detail.permed_protocols || [])
        .filter((item) => item.public !== false && !["ldap", "chatgpt"].includes(item.name))
        .map((item) => item.name);
      protocols.value = names;
      form.protocol = names.includes("ssh") ? "ssh" : names[0] || "";
      if (!form.protocol) error.value = t("ConnectError.ProtocolUnavailable");
    } catch {
      if (form.asset === id) error.value = t("AssetCard.LoadDetailsFailed");
    }
  }
);
watch(
  () => form.secret_type,
  () => {
    secret.value = "";
  }
);
async function save() {
  if (
    !valid() ||
    busy.value ||
    !form.asset ||
    !form.protocol ||
    !form.username.trim() ||
    (needsSecret.value && !secret.value)
  )
    return;
  busy.value = true;
  error.value = "";
  try {
    const encoded = await encodeCredentialSecret(secret.value);
    if (!valid()) return;
    await apiRequest({
      path: current ? `${personalCredentialPath}${encodeURIComponent(current.id)}/` : personalCredentialPath,
      method: current ? "PATCH" : "POST",
      orgId,
      body: credentialPayload(current, form, encoded)
    });
    invalidatePersonalAssetCredentialCache({ assetId: form.asset, orgId });
    if (valid()) emit("saved");
  } catch (cause) {
    error.value = cause instanceof ApiRequestError && cause.status < 500 ? cause.message : t("Common.OperationFailed");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UModal
    open
    :dismissible="!busy"
    :close="!busy"
    :title="current ? t('Account.UpdatePersonalCredential') : t('Account.SaveAsPersonalCredential')"
    @update:open="!$event && emit('close')"
  >
    <template #body>
      <form autocomplete="off" @submit.prevent="save">
        <fieldset :disabled="busy" class="space-y-3">
          <UFormField :label="t('AssetCard.AssetName')" required>
            <UInput
              v-if="current"
              class="w-full"
              :model-value="`${current.asset.name} · ${current.asset.address}`"
              disabled
            />
            <USelectMenu
              v-else
              v-model="form.asset"
              v-model:search-term="query"
              class="w-full"
              value-key="value"
              :items="assets"
              :loading="loading"
              ignore-filter
              :placeholder="t('Sidebar.SearchAssets')"
            />
          </UFormField>
          <div class="grid grid-cols-2 gap-3">
            <UFormField :label="t('Account.Username')" required>
              <UInput v-model="form.username" class="w-full" required :disabled="!!current" />
            </UFormField>
            <UFormField :label="t('AssetCard.Protocol')" required>
              <USelect
                v-model="form.protocol"
                class="w-full"
                :items="current ? [form.protocol] : protocols"
                :disabled="!!current || !protocols.length"
              />
            </UFormField>
          </div>
          <UFormField :label="t('Account.CredentialType')">
            <USelect v-model="form.secret_type" class="w-full" :items="secretTypes" />
          </UFormField>
          <UFormField
            :label="secretTypes.find((item) => item.value === form.secret_type)?.label"
            :required="needsSecret"
            :help="!needsSecret ? t('Workbench.KeepSecret') : undefined"
          >
            <UTextarea
              v-if="form.secret_type === 'ssh_key'"
              v-model="secret"
              class="w-full font-ui-mono"
              :required="needsSecret"
              :placeholder="t('Account.PasteSshKey')"
              :spellcheck="false"
              autocomplete="off"
            />
            <UInput
              v-else
              v-model="secret"
              type="password"
              class="w-full"
              :required="needsSecret"
              autocomplete="new-password"
            />
          </UFormField>
          <UFormField :label="t('AssetCard.Comment')"><UInput v-model="form.comment" class="w-full" /></UFormField>
          <USwitch v-model="form.is_active" :label="t('Setting.Enable')" />
          <p v-if="error" role="alert" class="text-error">{{ error }}</p>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" :label="t('Common.Cancel')" @click="emit('close')" />
            <UButton
              type="submit"
              :label="t('Common.Save')"
              :loading="busy"
              :disabled="!form.asset || !form.protocol || !form.username.trim() || (needsSecret && !secret)"
            />
          </div>
        </fieldset>
      </form>
    </template>
  </UModal>
</template>
