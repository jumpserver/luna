import { useUserInfoStore } from "~/store/modules/userInfo";
import { isDesktopRuntime, withWebSitePrefix } from "~/utils/runtime";

export function useShareLink() {
  const userInfo = useUserInfoStore();
  const siteUrl = computed(() =>
    isDesktopRuntime() ? userInfo.currentSite : globalThis.window?.location.origin || ""
  );

  function siteLink(path: string) {
    if (!siteUrl.value || !path.startsWith("/") || path.startsWith("//")) return "";
    const base = new URL(siteUrl.value);
    const url = isDesktopRuntime()
      ? new URL(`${base.pathname.replace(/\/+$/, "")}${path}`, base.origin)
      : new URL(withWebSitePrefix(path), base.origin);
    return url.origin === base.origin ? url.toString() : "";
  }

  function shareURL(id: string, code: string, component: "koko" | "lion") {
    if (!id) return "";
    return siteLink(`/luna/share/${encodeURIComponent(id)}/?component=${component}&code=${encodeURIComponent(code)}`);
  }

  return { siteUrl, shareURL, siteLink };
}
