import { getWebSitePrefix } from "@jumpserver/connectors-core/useConnectorEndpoint";

export { getWebSitePrefix };
export type DesktopRuntime = "electron" | "web";

const DESKTOP_APP_SCHEME = "jms-app:";

export const getDesktopRuntime = (): DesktopRuntime => {
  if (!import.meta.client) return "web";
  const runtime = globalThis as any;

  if (runtime.__JMS_DESKTOP__?.runtime === "electron") return "electron";
  return "web";
};

export const isDesktopRuntime = () => getDesktopRuntime() !== "web";
export const isElectronRuntime = () => getDesktopRuntime() === "electron";
export const isDesktopClient = () => {
  if (!import.meta.client) return false;
  if (isDesktopRuntime() || globalThis.location?.protocol === DESKTOP_APP_SCHEME) return true;
  // The HTTP development renderer only injects preload into the main frame.
  if (!import.meta.dev || window.parent === window) return false;
  try {
    const parent = window.parent as Window & { __JMS_DESKTOP__?: { runtime?: string } };
    return parent.location.origin === window.location.origin && parent.__JMS_DESKTOP__?.runtime === "electron";
  } catch {
    return false;
  }
};
export const isMobileDevice = () => {
  const nav = globalThis.navigator;
  return (
    !!nav &&
    (/Android|iPhone|iPad|iPod/i.test(nav.userAgent) || (/Macintosh/i.test(nav.userAgent) && nav.maxTouchPoints > 1))
  );
};
export const pageLocation = () => window.location;

export const getCookieValue = (name: string) => {
  if (!import.meta.client) return "";

  return (
    document.cookie
      .split(";")
      .map((item) => item.trim())
      .find((item) => item.startsWith(`${name}=`))
      ?.slice(name.length + 1) || ""
  );
};

export const getWebOrgId = () => {
  return decodeURIComponent(getCookieValue("X-JMS-LUNA-ORG") || getCookieValue("X-JMS-ORG") || "");
};

export const setWebOrgId = (orgId: string) => {
  if (!import.meta.client || isDesktopRuntime()) return;

  document.cookie = `X-JMS-LUNA-ORG=${encodeURIComponent(orgId)}; Path=/; SameSite=Lax`;
};

export const getWebApiHeaders = (orgIdOverride?: string) => {
  const orgId = orgIdOverride || getWebOrgId();
  const headers: HeadersInit = {};

  if (orgId) {
    headers["X-JMS-ORG"] = orgId;
  }

  return headers;
};

export const getWebApiMutationHeaders = (orgIdOverride?: string) => {
  const headers = getWebApiHeaders(orgIdOverride);
  const rawPrefix = decodeURIComponent(getCookieValue("SESSION_COOKIE_NAME_PREFIX") || "")
    .replace(/^['"]|['"]$/g, "")
    .trim();
  const prefixCandidates = Array.from(new Set([rawPrefix, "jms_", ""]));
  const csrfCookieNames = prefixCandidates.flatMap((prefix) => [`${prefix}csrftoken`, `${prefix}csrf_token`]);
  const csrfToken =
    csrfCookieNames
      .map((name) =>
        decodeURIComponent(getCookieValue(name) || "")
          .replace(/^['"]|['"]$/g, "")
          .trim()
      )
      .find((value) => value.length > 0) || "";

  if (csrfToken) {
    headers["X-CSRFToken"] = csrfToken;
  }

  return headers;
};

const isAbsoluteUrl = (url: string) => /^[a-z][a-z\d+\-.]*:\/\//i.test(url) || url.startsWith("//");

const normalizeBasePath = (path = "/") => {
  let normalizedPath = path || "/";

  if (isAbsoluteUrl(normalizedPath)) {
    try {
      normalizedPath = new URL(normalizedPath).pathname;
    } catch {
      /* keep path */
    }
  }

  if (!normalizedPath.startsWith("/")) {
    normalizedPath = `/${normalizedPath}`;
  }

  normalizedPath = normalizedPath.replace(/\/{2,}/g, "/");

  if (!normalizedPath.endsWith("/")) {
    normalizedPath = `${normalizedPath}/`;
  }

  return normalizedPath;
};

const joinPrefixedPath = (basePath: string, targetPath: string) => {
  if (!targetPath) return normalizeBasePath(basePath);
  if (isAbsoluteUrl(targetPath)) return targetPath;

  const suffixStart = targetPath.search(/[?#]/);
  const pathname = suffixStart === -1 ? targetPath : targetPath.slice(0, suffixStart);
  const suffix = suffixStart === -1 ? "" : targetPath.slice(suffixStart);
  const normalizedBasePath = normalizeBasePath(basePath);
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const normalizedBaseWithoutSlash = normalizedBasePath.replace(/\/$/, "");

  if (
    normalizedBasePath !== "/" &&
    (normalizedPath === normalizedBaseWithoutSlash || normalizedPath.startsWith(`${normalizedBaseWithoutSlash}/`))
  ) {
    return `${normalizedPath}${suffix}`;
  }

  const joinedPath = normalizedBasePath === "/" ? normalizedPath : `${normalizedBaseWithoutSlash}${normalizedPath}`;

  return `${joinedPath.replace(/\/{2,}/g, "/")}${suffix}`;
};

export const withWebSitePrefix = (path: string, pathname = window.location.pathname) => {
  return joinPrefixedPath(getWebSitePrefix(pathname) || "/", path);
};

export const getWebAppBasePath = (pathname = window.location.pathname, appBase = "/luna/") => {
  const globalLunaBase = (globalThis.window as (Window & { __LUNA_BASE__?: string }) | undefined)?.__LUNA_BASE__;
  if (typeof globalLunaBase === "string") return normalizeBasePath(globalLunaBase);

  return joinPrefixedPath(getWebSitePrefix(pathname) || "/", normalizeBasePath(appBase));
};

export function getRendererAppBasePath(location: Pick<Location, "protocol" | "pathname">) {
  if (location.protocol === DESKTOP_APP_SCHEME) return "/";
  const base = location.pathname.split("/").includes("luna")
    ? "/luna/"
    : globalThis.window?.__NUXT__?.config?.app?.baseURL || "/";
  return getWebAppBasePath(location.pathname, base);
}

export const isWebAuthPath = (pathname = window.location.pathname) => {
  const normalizedPath = pathname.replace(/\/{2,}/g, "/");
  const sitePrefix = getWebSitePrefix(pathname);
  const authBase = sitePrefix ? `${sitePrefix}/core/auth/` : "/core/auth/";

  return (
    /(?:^|\/)core\/auth(?:\/|$)/.test(normalizedPath) ||
    normalizedPath === authBase.replace(/\/$/, "") ||
    normalizedPath.startsWith(authBase) ||
    normalizedPath === withWebSitePrefix("/login/", pathname).replace(/\/$/, "") ||
    normalizedPath.startsWith(withWebSitePrefix("/login/", pathname))
  );
};

export const redirectToWebLogin = (authPath?: unknown) => {
  if (!import.meta.client) return;
  if (isWebAuthPath()) return;

  const location = pageLocation();
  let loginUrl = new URL(withWebSitePrefix("/core/auth/login/"), location.origin);
  if (typeof authPath === "string") {
    const target = new URL(authPath, location.origin);
    if (target.origin === location.origin && target.pathname.startsWith(loginUrl.pathname)) loginUrl = target;
  }
  if (loginUrl.origin !== location.origin) return;
  loginUrl.searchParams.set("next", `${location.pathname}${location.search}${location.hash || ""}`);
  location.assign(`${loginUrl.pathname}${loginUrl.search}`);
};

export const redirectToWebLogout = () => {
  if (!import.meta.client) return;
  const location = pageLocation();
  const logoutUrl = new URL(withWebSitePrefix("/core/auth/logout/"), location.origin);
  if (logoutUrl.origin !== location.origin) return;
  window.dispatchEvent(new Event("jms:web-session-logout"));
  location.assign(logoutUrl.pathname);
};
