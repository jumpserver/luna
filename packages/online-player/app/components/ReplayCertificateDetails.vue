<script setup lang="ts">
import type { ReplayCertificate, ReplaySignature } from "#online-player/types";
import { formatLocalDateTime } from "#online-player/utils/time";

const props = defineProps<{
  signature: ReplaySignature;
  certificate: ReplayCertificate;
  badge: { color: "success" | "error" | "warning" | "neutral"; label: string };
}>();
const { t } = useI18n();
const tabs = computed(() => [
  { value: "overview", label: t("Replay.CertificateOverview") },
  { value: "path", label: t("Replay.CertificatePath") },
  { value: "details", label: t("SiteCertificate.DetailedInfo") }
]);
const details = computed(() => [
  [t("SiteCertificate.SerialNumber"), props.certificate.serial],
  [t("Replay.SignedSession"), props.signature.session_id],
  [t("Replay.CertificateFingerprint"), props.certificate.fingerprint],
  [t("Replay.KeyFingerprint"), props.signature.key_id],
  [t("Replay.SignedDigest"), props.signature.meta_sha256]
]);
const validity = computed(() =>
  [props.certificate.not_before, props.certificate.not_after]
    .map((date) => formatLocalDateTime(date).slice(0, 10))
    .join(" – ")
);
</script>

<template>
  <section
    class="max-h-[min(80vh,var(--reka-popover-content-available-height))] w-[min(404px,calc(100vw-24px))] overflow-auto text-xs"
  >
    <header class="flex items-center justify-between gap-3 px-4 pt-4 pb-3">
      <div class="min-w-0">
        <div class="text-muted flex items-center gap-2">
          <UIcon name="i-lucide-file-badge" class="size-4 shrink-0" />
          {{ t("Replay.RecordingCertificate") }}
          <UBadge color="neutral" size="xs" variant="subtle">X.509</UBadge>
        </div>
        <h3 class="mt-2 text-base font-semibold wrap-anywhere">
          <bdi v-if="signature.issuer">{{ signature.issuer }}</bdi>
          <span v-else class="text-warning">{{ t("Replay.SignerUnverified") }}</span>
        </h3>
        <p v-if="signature.issuer" class="text-muted mt-0.5 wrap-anywhere">
          <bdi>{{ certificate.subject }}</bdi>
        </p>
      </div>
      <span
        class="grid size-13 shrink-0 place-items-center rounded-full ring-1 ring-inset"
        :class="{
          'text-success bg-success/10 ring-success/20': badge.color === 'success',
          'text-warning bg-warning/10 ring-warning/20': badge.color === 'warning',
          'text-error bg-error/10 ring-error/20': badge.color === 'error',
          'text-muted bg-muted ring-default': badge.color === 'neutral'
        }"
      >
        <UIcon
          :name="
            badge.color === 'success'
              ? 'i-lucide-shield-check'
              : badge.color === 'neutral'
                ? 'i-lucide-shield'
                : 'i-lucide-shield-alert'
          "
          class="size-7"
        />
      </span>
    </header>
    <UTabs
      :items="tabs"
      variant="link"
      size="xs"
      :ui="{ list: 'px-3', trigger: 'min-w-0 whitespace-normal px-1', content: 'px-4 pt-2 pb-4' }"
    >
      <template #content="{ item }">
        <dl v-if="item.value === 'overview'" class="grid grid-cols-[fit-content(40%)_minmax(0,1fr)] gap-x-4 gap-y-2.5">
          <dt class="text-muted">{{ t("Replay.CertificationAuthority") }}</dt>
          <dd class="wrap-anywhere">
            <bdi v-if="signature.issuer">{{ certificate.issuer }}</bdi>
            <span v-else class="text-warning">{{ t("Replay.SignerUnverified") }}</span>
          </dd>
          <dt class="text-muted">{{ t("Replay.SignedAt") }}</dt>
          <dd class="tabular-nums">{{ formatLocalDateTime(signature.signed_at) }}</dd>
          <dt class="text-muted">{{ t("Replay.SignatureAlgorithm") }}</dt>
          <dd>{{ signature.algorithm }}</dd>
          <dt class="text-muted">{{ t("Replay.CertificateValidity") }}</dt>
          <dd class="tabular-nums">{{ validity }}</dd>
          <template v-if="signature.status === 'verified' || signature.status === 'matched'">
            <dt class="text-muted">{{ t("Replay.PartVerification") }}</dt>
            <dd class="flex items-center gap-1">
              <span v-if="signature.parts_issue">{{ badge.label }}</span>
              <template v-else>
                SHA-256
                <UIcon name="i-lucide-check" class="text-success size-4" />
              </template>
            </dd>
          </template>
        </dl>
        <div v-else-if="item.value === 'path'">
          <ol class="space-y-3">
            <li v-for="(name, index) in certificate.path" :key="index" class="flex items-start gap-2">
              <UIcon
                :name="index === 0 ? 'i-lucide-shield' : 'i-lucide-file-badge'"
                class="text-muted mt-0.5 size-4 shrink-0"
              />
              <div class="min-w-0 wrap-anywhere">
                <p class="text-muted">
                  {{
                    index === 0
                      ? t("Replay.RootCertificate")
                      : index === certificate.path.length - 1
                        ? t("Replay.RecordingCertificate")
                        : t("Replay.IntermediateCertificate")
                  }}
                </p>
                <bdi v-if="signature.issuer" class="font-medium">{{ name }}</bdi>
                <span v-else class="text-warning">{{ t("Replay.SignerUnverified") }}</span>
              </div>
            </li>
          </ol>
          <p class="text-muted border-default mt-3 border-t pt-2">{{ t("Replay.RootFingerprint") }}</p>
          <p class="mt-1 font-mono break-all select-all">{{ certificate.root_fingerprint }}</p>
        </div>
        <dl v-else class="space-y-2.5">
          <div v-for="[label, value] in details" :key="label">
            <dt class="text-muted">{{ label }}</dt>
            <dd class="mt-0.5 font-mono break-all select-all">{{ value }}</dd>
          </div>
        </dl>
      </template>
    </UTabs>
  </section>
</template>
