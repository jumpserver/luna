<script setup lang="ts">
import type { NavigationMenuItem } from "@nuxt/ui";
import type { PluginListItem } from "~/types";
import AppConfigManager from "~/components/SettingItems/appConfigManager.vue";
import { settingsTabsUi } from "~/components/Settings/tabs";
import { getConfiguredAppName, isDefaultAppName } from "~/composables/useAppName";
import { desktopConvertFileSrc, desktopDialog } from "~/shared/desktop/bridge";

const props = defineProps<{
  embedded?: boolean;
}>();

const { t } = useI18n();
const localePath = useLocalePath();
const { activeApplicationProtocol, activeApplicationView } = useSettingsWindow();
const { pluginList, installPlugin, uninstallPlugin } = useApplicationConfig({ refreshOnMount: true });
const { language } = useSettingManager();
const HIDDEN_DATABASE_PROTOCOLS = new Set(["mongodb", "oracle", "dameng", "db2", "clickhouse"]);
const appName = getConfiguredAppName();
const pluginModalOpen = ref(false);
const installingPlugin = ref(false);
const uninstallingPluginId = ref("");
const applicationViews = computed(() => [
  { label: t("Setting.ProtocolAssociations"), value: "protocols", icon: "i-lucide-waypoints" },
  { label: t("Setting.ApplicationManager"), value: "applications", icon: "i-lucide-app-window" }
]);

const protocolComponents = {
  terminal: defineAsyncComponent(() => import("~/pages/setting/application/terminal.vue")),
  ssh: defineAsyncComponent(() => import("~/pages/setting/application/ssh.vue")),
  telnet: defineAsyncComponent(() => import("~/pages/setting/application/telnet.vue")),
  sftp: defineAsyncComponent(() => import("~/pages/setting/application/sftp.vue")),
  rdp: defineAsyncComponent(() => import("~/pages/setting/application/rdp.vue")),
  vnc: defineAsyncComponent(() => import("~/pages/setting/application/vnc.vue")),
  mysql: defineAsyncComponent(() => import("~/pages/setting/application/mysql.vue")),
  mariadb: defineAsyncComponent(() => import("~/pages/setting/application/mariadb.vue")),
  mongodb: defineAsyncComponent(() => import("~/pages/setting/application/mongodb.vue")),
  redis: defineAsyncComponent(() => import("~/pages/setting/application/redis.vue")),
  pg: defineAsyncComponent(() => import("~/pages/setting/application/pg.vue")),
  oracle: defineAsyncComponent(() => import("~/pages/setting/application/oracle.vue")),
  dameng: defineAsyncComponent(() => import("~/pages/setting/application/dameng.vue")),
  db2: defineAsyncComponent(() => import("~/pages/setting/application/db2.vue")),
  clickhouse: defineAsyncComponent(() => import("~/pages/setting/application/clickhouse.vue")),
  sqlserver: defineAsyncComponent(() => import("~/pages/setting/application/sqlserver.vue"))
} as const;

type ApplicationProtocol = keyof typeof protocolComponents;

const protocolItem = (label: string, protocol: ApplicationProtocol, routeName: string): NavigationMenuItem => {
  if (!props.embedded) {
    return {
      label,
      to: localePath({ name: routeName })
    };
  }

  return {
    label,
    active: activeApplicationProtocol.value === protocol,
    onSelect: () => {
      activeApplicationProtocol.value = protocol;
    }
  };
};

const appMenu = computed<NavigationMenuItem[]>(() => {
  const databaseChildren = [
    { label: "MySQL", protocol: "mysql" as const, routeName: "setting-application-mysql" },
    { label: "MariaDB", protocol: "mariadb" as const, routeName: "setting-application-mariadb" },
    { label: "MongoDB", protocol: "mongodb" as const, routeName: "setting-application-mongodb" },
    { label: "Redis", protocol: "redis" as const, routeName: "setting-application-redis" },
    { label: "PostgreSQL", protocol: "pg" as const, routeName: "setting-application-pg" },
    { label: "Oracle", protocol: "oracle" as const, routeName: "setting-application-oracle" },
    { label: "Dameng", protocol: "dameng" as const, routeName: "setting-application-dameng" },
    { label: "DB2", protocol: "db2" as const, routeName: "setting-application-db2" },
    { label: "ClickHouse", protocol: "clickhouse" as const, routeName: "setting-application-clickhouse" },
    { label: "SQL Server", protocol: "sqlserver" as const, routeName: "setting-application-sqlserver" }
  ]
    .filter((item) => isDefaultAppName(appName) || !HIDDEN_DATABASE_PROTOCOLS.has(item.protocol))
    .map((item) => protocolItem(item.label, item.protocol, item.routeName));

  return [
    {
      label: t("Setting.TerminalSettings"),
      defaultOpen: true,
      icon: "proicons:terminal",
      children: [protocolItem(t("Setting.TerminalSettings"), "terminal", "setting-application-terminal")]
    },
    {
      label: t("Setting.CharacterProtocols"),
      defaultOpen: true,
      icon: "i-lucide-waypoints",
      children: [
        protocolItem("SSH", "ssh", "setting-application-ssh"),
        protocolItem("Telnet", "telnet", "setting-application-telnet")
      ]
    },
    {
      label: t("Setting.FileTransfer"),
      defaultOpen: true,
      icon: "proicons:document",
      children: [protocolItem("SFTP", "sftp", "setting-application-sftp")]
    },
    {
      label: t("Setting.RemoteDesktop"),
      defaultOpen: true,
      icon: "proicons:laptop",
      children: [
        protocolItem("RDP", "rdp", "setting-application-rdp"),
        protocolItem("VNC", "vnc", "setting-application-vnc")
      ]
    },
    {
      label: t("Setting.Database"),
      defaultOpen: true,
      icon: "proicons:database",
      children: databaseChildren
    }
  ];
});

const activeProtocolComponent = computed(() => {
  const protocol = activeApplicationProtocol.value as ApplicationProtocol;
  return protocolComponents[protocol] || protocolComponents.ssh;
});

const pluginSummary = computed(() => {
  const total = pluginList.value.length;
  const installed = pluginList.value.filter((item) => !item.builtin).length;
  return { total, installed };
});

const pluginComment = (plugin: PluginListItem) => {
  const lang = (language.value || "en") as "zh" | "en";
  return plugin.comment?.[lang] || plugin.comment?.en || "";
};

const pluginIconSrc = (plugin: PluginListItem) => {
  if (!plugin.icon_path || !isDesktopRuntime()) return "";
  return desktopConvertFileSrc(plugin.icon_path);
};

const handlePluginUpload = async () => {
  const selected = (await desktopDialog.open({
    multiple: false,
    filters: [
      { name: t("Setting.JumpServerPluginFile"), extensions: ["jscplugin"] },
      { name: t("Setting.ZipArchiveFile"), extensions: ["zip"] }
    ]
  })) as string | null;

  if (!selected) return;

  installingPlugin.value = true;
  try {
    await installPlugin(selected);
    pluginModalOpen.value = true;
  } finally {
    installingPlugin.value = false;
  }
};

const route = useRoute();
watch(
  () => route.path,
  (path) => {
    if (!props.embedded && /^\/setting\/application\/[^/]+/.test(path)) {
      activeApplicationView.value = "protocols";
    }
  },
  { immediate: true }
);

const isProtocolActive = (child: NavigationMenuItem) => {
  if (child.active) return true;
  return typeof child.to === "string" && (route.path === child.to || route.path.startsWith(`${child.to}/`));
};

const onProtocolSelect = (child: NavigationMenuItem) => {
  if (typeof child.onSelect === "function") {
    child.onSelect({} as never);
  }
};

const handlePluginUninstall = async (pluginId: string) => {
  uninstallingPluginId.value = pluginId;
  try {
    await uninstallPlugin(pluginId);
  } finally {
    uninstallingPluginId.value = "";
  }
};
</script>

<template>
  <div>
    <UTabs
      v-model="activeApplicationView"
      :items="applicationViews"
      :content="false"
      color="neutral"
      size="sm"
      class="mb-4 w-fit"
      :ui="settingsTabsUi"
    />
    <SettingsGroup
      v-if="activeApplicationView === 'applications' && isDesktopRuntime()"
      class="mb-4"
      :divided="false"
      padded
      body-class="flex flex-wrap items-center justify-between gap-3"
    >
      <div class="min-w-0">
        <p class="text-sm font-medium text-highlighted">{{ t("Setting.PluginManager") }}</p>
        <p class="mt-1 text-xs text-muted">
          {{ t("Setting.PluginSummary", pluginSummary) }}
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-upload"
          :loading="installingPlugin"
          :label="t('Setting.UploadPlugin')"
          @click="handlePluginUpload"
        />
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-package"
          :label="t('Setting.ManagePlugins')"
          @click="pluginModalOpen = true"
        />
      </div>
    </SettingsGroup>

    <AppConfigManager v-if="activeApplicationView === 'applications'" />

    <SettingsGroup v-else :divided="false" body-class="flex min-h-[480px]">
      <nav
        class="flex w-45 shrink-0 flex-col divide-y divide-(--app-border) overflow-y-auto py-2.5"
        :aria-label="t('Setting.ApplicationDescription')"
      >
        <div v-for="group in appMenu" :key="group.label" class="px-2.5 py-1.5 first:pt-0 last:pb-0">
          <div class="mb-1 flex items-center gap-1.5 px-2 py-1 text-[11px] font-semibold tracking-[0.06em] text-muted">
            <UIcon v-if="group.icon" :name="group.icon" class="size-3.5" />
            <span>{{ group.label }}</span>
          </div>
          <UButton
            v-for="child in group.children || []"
            :key="String(child.label)"
            :to="typeof child.to === 'string' ? child.to : undefined"
            :label="String(child.label || '')"
            color="neutral"
            variant="ghost"
            size="xs"
            class="h-7 w-full justify-start"
            :class="isProtocolActive(child) ? 'bg-(--app-state-hover-strong) text-highlighted' : 'text-muted'"
            :aria-current="isProtocolActive(child) ? 'page' : undefined"
            :ui="{ base: 'rounded-[length:var(--app-radius)]' }"
            @click="onProtocolSelect(child)"
          />
        </div>
      </nav>

      <div class="min-w-0 flex-1 border-l border-(--app-border) p-4">
        <p class="mb-4 text-xs text-muted">{{ t("Setting.ProtocolAssociationsDescription") }}</p>
        <KeepAlive v-if="embedded">
          <component :is="activeProtocolComponent" />
        </KeepAlive>
        <NuxtPage v-else />
      </div>
    </SettingsGroup>

    <UModal v-model:open="pluginModalOpen" :title="t('Setting.PluginManager')" :ui="{ content: 'max-w-3xl' }">
      <template #body>
        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-3">
            <p class="text-sm text-muted">
              {{ t("Setting.PluginUploadHint") }}
            </p>
            <UButton
              color="primary"
              variant="soft"
              icon="i-lucide-upload"
              :loading="installingPlugin"
              :label="t('Setting.UploadPlugin')"
              @click="handlePluginUpload"
            />
          </div>

          <div v-if="pluginList.length" class="grid gap-3 md:grid-cols-2">
            <UCard
              v-for="plugin in pluginList"
              :key="plugin.id"
              variant="outline"
              :ui="{ root: 'rounded-[length:var(--app-radius)] bg-[var(--app-surface-card)] ring-[var(--app-border)]' }"
            >
              <div class="flex items-start gap-3">
                <div
                  class="flex size-10 items-center justify-center overflow-hidden rounded-[length:var(--app-radius)] border border-(--app-border) bg-(--app-surface-panel) p-1"
                >
                  <img
                    v-if="pluginIconSrc(plugin)"
                    :src="pluginIconSrc(plugin)"
                    :alt="plugin.display_name"
                    class="size-full object-contain"
                  />
                  <UIcon v-else name="i-lucide-package" class="text-lg text-muted" />
                </div>

                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <p class="truncate text-sm font-medium text-highlighted">{{ plugin.display_name }}</p>
                    <UBadge size="xs" color="neutral" variant="soft">
                      {{ plugin.builtin ? t("ConnectMethodType.BuiltIn") : t("Setting.UserPlugin") }}
                    </UBadge>
                  </div>
                  <p class="mt-1 text-xs text-muted">{{ plugin.id }}</p>
                  <p v-if="plugin.version" class="text-xs text-muted">
                    {{ t("Setting.PluginVersion", { version: plugin.version }) }}
                  </p>
                  <p v-if="pluginComment(plugin)" class="mt-2 text-pretty text-xs text-muted">
                    {{ pluginComment(plugin) }}
                  </p>
                  <div class="mt-2 flex flex-wrap gap-1">
                    <UBadge v-for="protocol in plugin.protocols" :key="protocol" size="xs" color="info" variant="soft">
                      {{ protocol.toUpperCase() }}
                    </UBadge>
                  </div>
                </div>
              </div>

              <template #footer>
                <div class="flex items-center justify-between gap-3">
                  <span class="truncate text-xs text-muted">{{ plugin.path || plugin.plugin_dir || "-" }}</span>
                  <UButton
                    v-if="!plugin.builtin"
                    color="error"
                    variant="ghost"
                    icon="i-lucide-trash-2"
                    :loading="uninstallingPluginId === plugin.id"
                    :label="t('Setting.UninstallPlugin')"
                    @click="handlePluginUninstall(plugin.id)"
                  />
                </div>
              </template>
            </UCard>
          </div>

          <UEmpty v-else icon="i-lucide-package" size="sm" variant="naked" :title="t('Common.NoData')" />
        </div>
      </template>
    </UModal>
  </div>
</template>
