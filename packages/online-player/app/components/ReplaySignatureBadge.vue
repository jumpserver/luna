<script setup lang="ts">
import type { ReplaySignature } from "#online-player/types";
import ReplayCertificateDetails from "./ReplayCertificateDetails.vue";

const props = defineProps<{ signature?: ReplaySignature }>();
const { t } = useI18n();

const warning = (label: string) => ({ label, color: "warning", icon: "i-lucide-triangle-alert" }) as const;
const partError = (label: string) => ({ label, color: "error", icon: "i-lucide-file-warning" }) as const;

const status = computed(() => {
  const sig = props.signature;
  if (!sig) return "error";
  if ((sig.status === "verified" || sig.status === "matched") && !sig.certificate) return "certificate_missing";
  return sig.status;
});

const badge = computed(() => {
  switch (props.signature?.parts_issue) {
    case "checking":
      return { label: t("Replay.VerifyingParts"), color: "neutral", loading: true } as const;
    case "incomplete":
      return partError(t("Replay.PartsIncomplete"));
    case "size_mismatch":
      return partError(t("Replay.PartSizeMismatch"));
    case "hash_mismatch":
      return partError(t("Replay.PartHashMismatch"));
    case "hash_unavailable":
      return warning(t("Replay.PartHashUnavailable"));
  }
  switch (status.value) {
    case "certificate_missing":
      return warning(t("Replay.SignatureWithoutCertificate"));
    case "verified":
    case "matched":
      if (status.value === "matched" && !props.signature?.issuer) return warning(t("Replay.SignerUnverified"));
      return { label: t("Replay.RecordingIntact"), color: "success", icon: "i-lucide-lock" } as const;
    case "unsigned":
      return warning(t("Replay.Unsigned"));
    case "missing":
      return { label: t("Replay.SignatureMissing"), color: "error", icon: "i-lucide-shield-alert" } as const;
    case "modified":
      return { label: t("Replay.MetadataChanged"), color: "error", icon: "i-lucide-shield-alert" } as const;
    case "invalid":
      return { label: t("Replay.SignatureInvalid"), color: "error", icon: "i-lucide-shield-x" } as const;
    case "untrusted":
      return warning(t("Replay.KeyUntrusted"));
    default:
      return warning(t("Replay.VerificationUnavailable"));
  }
});
</script>

<template>
  <UBadge
    v-if="!signature?.certificate"
    v-bind="badge"
    variant="soft"
    class="shrink-0 whitespace-nowrap"
    :data-replay-signature="status"
    :data-replay-parts-issue="signature?.parts_issue"
  />
  <UPopover v-else :content="{ align: 'end' }">
    <UButton
      v-bind="badge"
      size="xs"
      variant="soft"
      class="shrink-0 whitespace-nowrap"
      :data-replay-signature="status"
      :data-replay-parts-issue="signature?.parts_issue"
    />
    <template #content>
      <ReplayCertificateDetails :signature="signature" :certificate="signature.certificate" :badge="badge" />
    </template>
  </UPopover>
</template>
