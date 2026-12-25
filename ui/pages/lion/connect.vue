<script setup lang="ts">
import KokoSftpTransferCenter from "#koko/components/FileManagement/SftpTransferCenter.vue";
import ConnectView from "@/lion/views/ConnectView.vue";

definePageMeta({
  layout: "lion"
});

const attempt = ref(0);
const { statusBarVisible } = useSettingManager();
</script>

<template>
  <ConnectView :key="attempt" @reconnect="attempt++">
    <template #footer="{ session }">
      <KokoSftpTransferCenter />
      <WorkspaceStatusFooter v-if="statusBarVisible" standalone :session="session" />
    </template>
  </ConnectView>
</template>
