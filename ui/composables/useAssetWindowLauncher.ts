import type { SessionWindowConnectionInfo } from "~/composables/useSessionWindowConnect";
import type { AssetItem } from "~/types";
import { buildSessionPath } from "~/composables/useSessionWindowConnect";
import { desktopWindow } from "~/shared/desktop/bridge";
import { getRendererAppBasePath } from "~/utils/runtime";

export type WindowConnectionInfo = SessionWindowConnectionInfo;

export const useAssetWindowLauncher = () => {
  const buildWindowUrl = (asset: AssetItem, connectionInfo?: WindowConnectionInfo) => {
    return buildSessionPath(asset, connectionInfo);
  };

  const openAssetInWindow = async (asset: AssetItem, connectionInfo?: WindowConnectionInfo) => {
    const route = buildWindowUrl(asset, connectionInfo);
    const base = getRendererAppBasePath(window.location);
    const target = new URL(base + route.slice(1), window.location.href);
    if (target.origin !== window.location.origin || !target.pathname.startsWith(`${base}session/`)) {
      throw new Error("Invalid session window URL");
    }

    if (!isDesktopRuntime()) {
      globalThis.open(target, "_blank", "noopener,noreferrer");
      return;
    }

    const label = `asset-${asset.id}-${Date.now()}`;
    const win = await desktopWindow.open(label, {
      url: target.pathname + target.search,
      title: asset.name || "JumpServer",
      width: 1440,
      height: 920,
      minWidth: 1080,
      minHeight: 720,
      center: true,
      titleBarStyle: "overlay",
      hiddenTitle: true
    });

    return win;
  };

  const dispatchAssetWindow = (
    externalClient: boolean,
    asset: AssetItem,
    connectionInfo: WindowConnectionInfo | undefined,
    launchExternal: () => Promise<unknown>
  ) => (externalClient ? launchExternal() : openAssetInWindow(asset, connectionInfo));

  return {
    openAssetInWindow,
    buildWindowUrl,
    dispatchAssetWindow
  };
};
