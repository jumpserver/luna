<script setup lang="ts">
import KokoSftpTransferCenter from "#koko/components/FileManagement/SftpTransferCenter.vue";
import ConnectView from "@/lion/views/ConnectView.vue";

definePageMeta({
  layout: "lion"
});

const { statusBarVisible } = useSettingManager();
</script>

<template>
  <ConnectView>
    <template #footer="{ session }">
      <KokoSftpTransferCenter />
      <WorkspaceStatusFooter v-if="statusBarVisible" standalone :session="session" />
    </template>
  </ConnectView>
</template>
