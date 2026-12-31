<script setup lang="ts">
import type { ReplaySignature } from "#online-player/types";
import { useReplaySigner } from "~/composables/useReplaySigner";

const props = defineProps<{ signature: ReplaySignature }>();
const { t } = useI18n();
const { hasRoot, setRootTrust, site, rootSaveFailed, retryRootSave } = useReplaySigner();
const root = computed(() => props.signature.certificate?.root_fingerprint);
const trusted = computed(() => Boolean(root.value && hasRoot(root.value)));
const title = computed(() => (trusted.value || rootSaveFailed.value ? t("Replay.RemoveRoot") : t("Replay.ImportRoot")));
const open = ref(false);
const imported = ref("");
const mismatch = ref(false);
const importFailed = ref(false);
const saving = ref(false);
let selection = 0;

watch([site, root], () => {
  open.value = false;
});
watch(trusted, () => {
  if (!rootSaveFailed.value) open.value = false;
});
watch(open, () => {
  selection++;
  importFailed.value = false;
  imported.value = "";
  mismatch.value = false;
});

async function readRoot(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  const current = ++selection;
  importFailed.value = false;
  imported.value = "";
  mismatch.value = false;
  if (!file) return;
  try {
    const { rootFingerprint } = await import("~/utils/replayCertificate");
    const fingerprint = await rootFingerprint(file);
    if (current !== selection) return;
    if (fingerprint === root.value) imported.value = fingerprint;
    else mismatch.value = true;
  } catch {
    if (current === selection) mismatch.value = true;
  }
}

async function confirm() {
  if (saving.value) return;
  const current = selection;
  const importing = !rootSaveFailed.value && !trusted.value;
  const fingerprint = root.value ?? "";
  if (!rootSaveFailed.value && (!fingerprint || (importing && imported.value !== fingerprint))) return;
  saving.value = true;
  try {
    const ok = rootSaveFailed.value ? await retryRootSave() : await setRootTrust(fingerprint, importing);
    if (current !== selection) return;
    if (ok) open.value = false;
    else importFailed.value = importing;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <template
    v-if="
      rootSaveFailed ||
      (signature.status === 'matched' && root && (trusted || (!signature.issuer && !signature.parts_issue)))
    "
  >
    <UAlert
      v-if="rootSaveFailed && !open"
      role="alert"
      color="warning"
      variant="subtle"
      :title="t('Replay.TrustNotSaved')"
    >
      <template #actions>
        <UButton color="neutral" variant="outline" :loading="saving" :label="t('ScreenLock.Retry')" @click="confirm" />
      </template>
    </UAlert>
    <UButton
      v-else-if="!rootSaveFailed"
      color="neutral"
      variant="link"
      size="xs"
      class="p-0"
      :icon="trusted ? 'i-lucide-shield-minus' : 'i-lucide-file-key'"
      :label="title"
      @click="open = true"
    />
    <UModal
      v-model:open="open"
      :dismissible="!saving"
      :close="!saving"
      :title="title"
      :ui="{ content: 'max-w-md', footer: 'justify-end gap-2' }"
    >
      <template #body>
        <UAlert
          v-if="rootSaveFailed || importFailed"
          role="alert"
          color="warning"
          variant="subtle"
          :title="t('Replay.TrustNotSaved')"
        />
        <div v-if="!rootSaveFailed" class="space-y-3 text-sm">
          <p>{{ trusted ? t("Replay.RemoveRootHint") : t("Replay.ImportRootHint") }}</p>
          <UFormField
            v-if="!trusted"
            :label="t('Replay.RootCertificate')"
            :error="mismatch ? t('Replay.RootMismatch') : undefined"
          >
            <UInput type="file" accept=".pem,.crt,.cer" class="w-full" :disabled="saving" @change="readRoot" />
          </UFormField>
          <div>
            <p class="text-muted text-xs">{{ t("Replay.RootFingerprint") }}</p>
            <p class="mt-1 font-mono text-xs break-all select-all">{{ root }}</p>
          </div>
        </div>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" :disabled="saving" :label="t('Common.Cancel')" @click="open = false" />
        <UButton
          v-if="rootSaveFailed || importFailed"
          color="warning"
          :loading="saving"
          :label="t('ScreenLock.Retry')"
          @click="confirm"
        />
        <UButton
          v-else
          :color="trusted ? 'warning' : 'primary'"
          :loading="saving"
          :disabled="!trusted && imported !== root"
          :label="trusted ? t('Replay.RemoveRoot') : t('Replay.TrustRoot')"
          @click="confirm"
        />
      </template>
    </UModal>
  </template>
</template>
