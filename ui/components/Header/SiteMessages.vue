<script setup lang="ts">
import DOMPurify from "dompurify";
import { marked } from "marked";

import { useSiteMessages } from "~/composables/useSiteMessages";
import { parseSessionDate } from "~/utils/replayWallClock";
import { toIntlLocale } from "../../../i18n/language";

defineProps<{ buttonClass: string }>();

const { t, locale } = useI18n();
const { addErrorToast } = useErrorToast();
const { refresh } = useWebSessionLock();
const {
  open,
  count,
  page,
  pageSize,
  messages,
  loading,
  failed,
  reconnecting,
  saving,
  detail,
  load,
  showMessage,
  dismiss,
  markRead
} = useSiteMessages(refresh, (error) => addErrorToast({ title: t("Common.OperationFailed"), error }));

// Let incoming messages take precedence over the first-run workspace tour.
const siteMessagesVisible = useState("site-messages-visible", () => false);
watchEffect(() => {
  siteMessagesVisible.value = open.value || !!detail.value;
});
onScopeDispose(() => {
  siteMessagesVisible.value = false;
});

const route = useRoute();
watch(
  () => route.fullPath,
  () => {
    if (detail.value) dismiss();
  }
);

const confirmAll = ref(false);
const label = computed(() =>
  [t("SiteMessages.Label"), count.value, reconnecting.value && t("SiteMessages.Reconnect")].filter(Boolean).join(" · ")
);
const list = useTemplateRef("list");
watch(messages, () => list.value?.scrollTo({ top: 0 }), { flush: "post" });

const relative = computed(() => new Intl.RelativeTimeFormat(toIntlLocale(locale.value)));
const absolute = new Intl.DateTimeFormat(
  /^(?:America|US)\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone) ? "en-US" : "sv-SE",
  {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }
);

function timeLabel(time: number) {
  const elapsed = Date.now() - time;
  if (elapsed > 7 * 86400000) return absolute.format(time).replace(",", "");
  // Use the same rounded thresholds as Lina's fromNow().
  const seconds = Math.round(Math.abs(elapsed) / 1000);
  const minutes = Math.round(Math.abs(elapsed) / 60000);
  const hours = Math.round(Math.abs(elapsed) / 3600000);
  if (seconds < 45) return t("SiteMessages.SecondsAgo");
  const unit = minutes < 45 ? "minute" : hours < 22 ? "hour" : "day";
  const value = unit === "minute" ? minutes : unit === "hour" ? hours : Math.round(Math.abs(elapsed) / 86400000);
  if (value <= 1 && elapsed >= 0) {
    if (unit === "minute") return t("SiteMessages.MinuteAgo");
    if (unit === "hour") return t("SiteMessages.HourAgo");
    return t("SiteMessages.DayAgo");
  }
  const text = relative.value.format(elapsed < 0 ? value : -value, unit);
  if (locale.value === "zh") return text.replace(/^(\d+)(?=\D)/, "$1 ");
  if (locale.value === "ja") return text.replace(" ", "");
  return text;
}

function messageDate(value: string) {
  if (typeof value !== "string") return;
  // REST uses slash-separated dates, WebSocket frames use ISO timestamps.
  const date = parseSessionDate(value.replaceAll("/", "-"));
  if (date) return { iso: new Date(date.utcMs).toISOString(), label: timeLabel(date.utcMs) };
}

function renderMessage(source: string) {
  const html = marked.parse(source, { async: false });
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS:
      "a p br ul ol li strong b em i pre code blockquote hr div span h1 h2 h3 h4 h5 h6 table thead tbody tr td th s del".split(
        " "
      ),
    ALLOWED_ATTR: ["href", "title", "colspan", "rowspan", "target"],
    ALLOW_DATA_ATTR: false
  });
  return fragment ?? document.createDocumentFragment();
}

const rows = computed(() =>
  messages.value.map((msg) => ({
    msg,
    date: messageDate(msg.date_created),
    preview: renderMessage(msg.content.message.replace(/<\/(?:li|p|div|td|tr)>/gi, "$& "))
      .textContent?.replace(/\s+/g, " ")
      .trim()
  }))
);
const detailDate = computed(() => detail.value && messageDate(detail.value.date_created));
const body = computed(() => {
  if (!detail.value) return "";
  const fragment = renderMessage(detail.value.content.message);
  for (const link of fragment.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (!["http:", "https:"].includes(link.protocol)) link.removeAttribute("href");
    if (link.target === "_blank") link.rel = "noopener noreferrer";
    else link.removeAttribute("target");
  }
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML;
});

function followLink(event: MouseEvent) {
  if (!detail.value || !(event.target instanceof Element) || !event.target.closest("a[href]")) return;
  if (saving.value) {
    event.preventDefault();
    return;
  }
  // Native navigation preserves Ctrl/Cmd-click. Keep the PATCH alive across a page change.
  void markRead(detail.value, true);
  dismiss();
}

function readAll() {
  confirmAll.value = false;
  void markRead("all");
}

const lastPage = computed(() => Math.max(1, Math.ceil(count.value / pageSize)));
// First and last stay visible. The middle three numbers move with the current page.
const pages = computed(() => {
  const last = lastPage.value;
  if (last <= 5) return Array.from({ length: last }, (_, i) => i + 1);
  const start = Math.min(Math.max(2, page.value - 1), last - 3);
  return [
    1,
    ...(start > 2 ? ["prev" as const] : []),
    start,
    start + 1,
    start + 2,
    ...(start + 2 < last - 1 ? ["next" as const] : []),
    last
  ];
});

function focusPanel(event: Event) {
  if (event.target instanceof HTMLElement) {
    event.preventDefault();
    event.target.focus({ preventScroll: true });
  }
}

const panelStyle =
  "[font-family:'Open_Sans','Helvetica_Neue',Helvetica,Arial,sans-serif] subpixel-antialiased bg-(--app-bg) text-(--app-fg)";
const dialogOverlay = "bg-black/50 backdrop-blur-none";
const dialogButton = "h-[30px] px-[13px] text-[13px] font-normal leading-none rounded-[4px] justify-center";
const closeButton =
  "size-8 p-0 justify-center text-muted hover:bg-transparent hover:text-primary [&_svg]:size-4 [&_path]:stroke-[1.4] focus-visible:bg-transparent";
</script>

<template>
  <UTooltip arrow :text="label" :disabled="open" :delay-duration="400">
    <UButton
      :aria-label="label"
      :aria-expanded="open"
      aria-haspopup="dialog"
      icon="i-lucide-bell"
      size="sm"
      color="neutral"
      variant="ghost"
      class="relative"
      :class="buttonClass"
      :ui="{ leadingIcon: 'm-0 size-[15px]' }"
      @click="open = !open"
    >
      <template #trailing>
        <span
          v-if="count"
          aria-hidden="true"
          class="absolute -end-1.5 top-[calc(50%-13px)] grid h-3 min-w-3 -translate-y-1/2 place-items-center rounded-full bg-white px-[3px] text-[10px] leading-none font-normal text-(--theme-accent) ring-1 ring-(--app-header-bg)"
        >
          {{ count > 99 ? "99+" : count }}
        </span>
        <span
          v-if="reconnecting"
          aria-hidden="true"
          class="absolute bottom-0 -start-0.5 grid size-[11px] place-items-center rounded-full bg-warning text-[10px] leading-none font-bold text-inverted ring-1 ring-(--app-header-bg)"
        >
          !
        </span>
      </template>
    </UButton>
  </UTooltip>

  <USlideover
    v-model:open="open"
    :title="t('SiteMessages.Title')"
    :content="{ onOpenAutoFocus: focusPanel }"
    :ui="{
      overlay: 'bg-transparent',
      content: [
        panelStyle,
        'w-full max-w-full min-[993px]:max-w-[450px] rounded-s-[5px] overflow-hidden divide-y-0 shadow-2xl sm:ring-0 sm:shadow-2xl'
      ],
      header: 'border-b border-default min-h-14 gap-3 px-5 py-2.5 sm:px-5',
      wrapper: 'min-w-0 flex-1',
      title: 'text-[16px] leading-[1.428] font-normal',
      body: 'flex min-h-0 flex-col overflow-hidden p-0 sm:p-0 sm:px-0',
      footer: 'border-t border-default flex-wrap justify-center gap-x-6 gap-y-2 px-4 py-3 sm:px-4'
    }"
  >
    <template #close>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        :class="closeButton"
        class="shrink-0"
        :aria-label="t('SiteMessages.CloseDrawer')"
        :title="t('SiteMessages.CloseDrawer')"
      />
    </template>
    <template #actions>
      <UButton
        v-if="count"
        variant="link"
        color="neutral"
        class="shrink-0 p-0 text-xs leading-[1.4] font-normal text-(--app-text-secondary) hover:text-primary"
        :disabled="saving"
        :label="t('SiteMessages.ReadAll')"
        @click="confirmAll = true"
      />
    </template>
    <template #body>
      <div
        v-if="reconnecting"
        role="status"
        class="flex shrink-0 items-center justify-between gap-2 bg-warning/10 py-2 ps-5 pe-4 text-xs leading-[1.6] text-(--app-text-secondary)"
      >
        {{ t("SiteMessages.Reconnect") }}
        <UButton
          class="shrink-0"
          variant="link"
          size="xs"
          :loading="loading"
          :label="t('SiteMessages.Refresh')"
          @click="load(1)"
        />
      </div>
      <div class="relative min-h-0 flex-1" :aria-busy="loading">
        <div v-if="failed" role="alert" class="message-empty">
          <span>{{ t("SiteMessages.LoadFailed") }}</span>
          <UButton variant="outline" color="neutral" :label="t('SiteMessages.Retry')" @click="load()" />
        </div>
        <ul
          v-else-if="rows.length"
          ref="list"
          class="h-full divide-y divide-default overflow-y-auto overscroll-contain pt-1 pb-3"
        >
          <li
            v-for="{ msg, date, preview } in rows"
            :key="msg.id"
            class="group relative cursor-pointer px-6 py-3 transition-colors duration-200 focus-within:bg-(--app-hover-soft) hover:bg-(--app-hover-soft)"
          >
            <div class="flex min-h-5 items-center gap-2">
              <span aria-hidden="true" class="size-1.5 shrink-0 rounded-full bg-(--theme-accent)" />
              <button
                type="button"
                class="min-w-0 flex-1 cursor-pointer truncate text-start text-[13px] leading-[1.15] font-medium after:absolute after:inset-0"
                @click="showMessage(msg)"
              >
                {{ msg.content.subject }}
              </button>
              <div class="shrink-0 text-xs leading-[1.428] whitespace-nowrap text-muted">
                <button
                  type="button"
                  class="relative hidden cursor-pointer text-(--theme-accent) group-focus-within:inline-block group-hover:inline-block hover:underline"
                  :aria-description="msg.content.subject"
                  :disabled="saving"
                  @click="markRead(msg)"
                >
                  {{ t("SiteMessages.Read") }}
                </button>
                <time v-if="date" class="group-focus-within:hidden group-hover:hidden" :datetime="date.iso">
                  {{ date.label }}
                </time>
              </div>
            </div>
            <p class="mt-1 line-clamp-2 ps-3.5 text-xs leading-[18px] wrap-anywhere text-muted">{{ preview }}</p>
          </li>
        </ul>
        <div v-else-if="!loading" role="status" class="message-empty">
          <UIcon name="i-lucide-bell" class="size-10 opacity-30" />
          {{ t("SiteMessages.Empty") }}
        </div>
        <div v-if="loading" role="status" class="absolute inset-0 grid place-items-center bg-(--app-bg)/80">
          <UIcon name="i-lucide-loader-circle" class="size-8 animate-spin text-primary" />
        </div>
      </div>
    </template>
    <template v-if="count" #footer>
      <span class="text-xs leading-[1.428] text-(--app-text-secondary)">{{ t("SiteMessages.Total", { count }) }}</span>
      <nav class="message-pages flex items-center gap-2" :aria-label="t('SiteMessages.Title')">
        <UButton
          variant="link"
          color="neutral"
          icon="i-lucide-chevron-left"
          :aria-label="t('SiteMessages.Prev')"
          :disabled="loading || page <= 1"
          @click="load(page - 1)"
        />
        <div class="flex">
          <template v-for="item in pages" :key="item">
            <UButton
              v-if="typeof item === 'number'"
              variant="link"
              color="neutral"
              :aria-current="item === page ? 'page' : undefined"
              :label="String(item)"
              :disabled="loading"
              @click="item !== page && load(item)"
            />
            <UButton
              v-else
              variant="link"
              color="neutral"
              class="group"
              :aria-label="item === 'prev' ? t('SiteMessages.PrevPages') : t('SiteMessages.NextPages')"
              :disabled="loading"
              @click="load(page + (item === 'prev' ? -3 : 3))"
            >
              <UIcon name="i-lucide-ellipsis" class="group-hover:hidden" />
              <UIcon
                :name="item === 'prev' ? 'i-lucide-chevrons-left' : 'i-lucide-chevrons-right'"
                class="hidden group-hover:block"
              />
            </UButton>
          </template>
        </div>
        <UButton
          variant="link"
          color="neutral"
          icon="i-lucide-chevron-right"
          :aria-label="t('SiteMessages.Next')"
          :disabled="loading || page >= lastPage"
          @click="load(page + 1)"
        />
      </nav>
    </template>
  </USlideover>

  <UModal
    v-model:open="confirmAll"
    :title="t('SiteMessages.Info')"
    :content="{ onOpenAutoFocus: focusPanel }"
    :ui="{
      overlay: dialogOverlay,
      content: [panelStyle, 'max-w-[420px] divide-y-0 gap-3 p-3 shadow-xl ring-0'],
      header: 'min-h-6 bg-transparent p-0 pe-6 sm:p-0 sm:pe-6',
      title: 'text-[18px] leading-6 font-normal',
      body: 'flex items-center gap-3 bg-transparent p-0 sm:p-0 sm:px-0 text-[13px] text-(--app-text-secondary)',
      footer: 'justify-end gap-3 bg-transparent p-0 sm:p-0 sm:px-0'
    }"
  >
    <template #close>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        :class="closeButton"
        class="absolute top-1 end-1"
        :aria-label="t('SiteMessages.Close')"
      />
    </template>
    <template #body>
      <UIcon
        name="i-lucide-circle-alert"
        class="size-6 shrink-0 text-(--app-bg) [&_circle]:fill-warning [&_circle]:stroke-warning"
      />
      <p>{{ t("SiteMessages.ConfirmAll") }}</p>
    </template>
    <template #footer>
      <UButton
        :class="dialogButton"
        color="neutral"
        variant="outline"
        :label="t('Common.Cancel')"
        @click="confirmAll = false"
      />
      <UButton :class="dialogButton" color="error" :label="t('SiteMessages.Confirm')" @click="readAll" />
    </template>
  </UModal>

  <UModal
    :open="!!detail"
    :title="detail?.content.subject"
    :content="{ onOpenAutoFocus: focusPanel, onInteractOutside: (event) => event.preventDefault() }"
    :dismissible="!saving"
    :ui="{
      overlay: dialogOverlay,
      content: [panelStyle, 'max-w-[800px] ring-0'],
      header: 'relative shrink-0 min-h-0 px-[22px] py-[15px] pe-[54px] sm:px-[22px] sm:pe-[54px] bg-transparent',
      title: 'max-h-[min(6rem,20dvh)] overflow-y-auto wrap-anywhere text-[18px] leading-6 font-normal',
      body: 'flex min-h-0 flex-col overflow-hidden bg-transparent px-[30px] py-5 sm:px-[30px] sm:py-5',
      footer: 'justify-end gap-3 bg-transparent px-[25px] py-4 sm:px-[25px]'
    }"
    @update:open="(value) => !value && detail && markRead(detail)"
  >
    <template #close>
      <UButton
        icon="i-lucide-x"
        color="neutral"
        variant="ghost"
        :class="closeButton"
        class="absolute top-1/2 end-3.5 -translate-y-1/2"
        :aria-label="t('SiteMessages.Close')"
        :disabled="saving"
      />
    </template>
    <template #body>
      <article :key="detail?.id" class="site-message max-h-[70vh] overflow-auto" @click="followLink">
        <time v-if="detailDate" class="float-right mb-1 ms-3 text-xs leading-6 text-muted" :datetime="detailDate.iso">
          {{ detailDate.label }}
        </time>
        <div class="message-body" v-html="body" />
      </article>
    </template>
    <template #footer>
      <UButton
        :class="dialogButton"
        color="neutral"
        variant="outline"
        :label="t('SiteMessages.Cancel')"
        :disabled="saving"
        @click="dismiss"
      />
      <UButton
        :class="dialogButton"
        class="font-semibold"
        :label="t('SiteMessages.Read')"
        :loading="saving"
        @click="detail && markRead(detail)"
      />
    </template>
  </UModal>
</template>

<style scoped>
.message-pages :deep(button) {
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  justify-content: center;
  font-size: 12px;
  font-weight: 400;
  color: var(--app-fg);
}
.message-pages :deep(button[aria-current="page"]) {
  font-weight: 700;
  color: var(--theme-accent);
}
.message-pages :deep(button:enabled:hover) {
  color: var(--theme-accent);
}
.message-pages :deep(.iconify) {
  width: 12px;
  height: 12px;
}
.message-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 80px 20px;
  font-size: 13px;
  color: var(--app-muted);
}

.message-body {
  padding: 6px;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.message-body :deep(a[href]) {
  color: var(--ui-info);
  text-decoration: none;
  word-break: break-all;
}

.message-body :deep(a[href]:hover) {
  text-decoration: underline;
}

.message-body :deep(:is(p, ul, ol)) {
  margin: 6px 0;
}

.message-body :deep(:is(h1, h2, h3, h4, h5, h6)) {
  margin: 16px 0 4px;
  font-weight: 600;
  line-height: 1.4;
}

.message-body :deep(h1) {
  margin-top: 0;
  font-size: 15px;
}

.message-body :deep(h2) {
  font-size: 14px;
}

.message-body :deep(pre) {
  padding: 16px;
  overflow: auto;
  background: var(--app-hover-soft);
  border-radius: var(--app-radius);
}

.message-body :deep(blockquote) {
  padding-inline: 1em;
  color: var(--app-text-secondary);
  border-inline-start: 0.25em solid var(--app-border-strong);
}

.message-body :deep(hr) {
  margin: 24px 0;
  border-top: 4px solid var(--app-border);
}

.message-body :deep(:is(ul, ol)) {
  list-style: revert;
  padding-inline-start: 2em;
}

.message-body :deep(li + li) {
  margin-top: 0.25em;
}

/* Ticket fields have a bold label, while ordinary lists keep their bullets. */
.message-body :deep(ul:has(> li > strong:first-child)) {
  list-style: none;
  margin-bottom: 0;
  padding: 0;
}
.message-body :deep(ul:has(> li > strong:first-child) > li) {
  padding: 9px 2px 9px 90px;
  line-height: 20px;
}
.message-body :deep(ul:has(> li > strong:first-child) > li:not(:last-child)) {
  border-bottom: 1px solid var(--app-border);
}
.message-body :deep(ul > li > strong:first-child) {
  display: inline-block;
  min-width: 72px;
  margin: 0 16px 0 -88px;
  vertical-align: top;
  color: var(--app-muted);
  font-weight: 400;
}

.message-body :deep(:is(th, td)) {
  border: 1px solid var(--app-border);
  padding: 6px 13px;
}

.message-body :deep(> :first-child) {
  margin-top: 0;
}
.message-body :deep(> :last-child) {
  margin-bottom: 0;
}
</style>
