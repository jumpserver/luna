import type { AssetIconFields } from "~/utils/assetIcon";
import { useUserInfoStore } from "~/store/modules/userInfo";
import { resolveAssetIconFromFields } from "~/utils/assetIcon";
import { isDesktopRuntime, pageLocation } from "~/utils/runtime";

export function useAssetIcon() {
  const baseURL = useRuntimeConfig().app.baseURL;
  const userInfo = useUserInfoStore();
  return (asset: AssetIconFields, extraCandidates: (string | undefined)[] = []) =>
    resolveAssetIconFromFields(
      asset,
      baseURL,
      extraCandidates,
      isDesktopRuntime() ? userInfo.currentSite : import.meta.client ? pageLocation().href : ""
    );
}
