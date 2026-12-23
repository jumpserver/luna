import type { ConnectMethod } from "~/composables/useConnectMethods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import {
  canDownloadRdpFile,
  isExternalClientConnectMethod,
  normalizeWebConnectMethods,
  pickConnectMethod,
  useConnectMethods,
  WEB_CLI_NATIVE_VALUE,
  WEB_DB_NATIVE_VALUE,
  WEB_PROXY_NATIVE_VALUE,
  withKokoWebFallback
} from "~/composables/useConnectMethods";

vi.mock("~/store/modules/userInfo", () => ({
  useUserInfoStore: vi.fn()
}));

const appletMethod = (value: string, label: string): ConnectMethod => ({
  value,
  label,
  type: "applet",
  icon: "",
  disabled: false,
  listen: "",
  component: "tinker"
});

describe("connection method request reuse", () => {
  const scope = { currentSite: ref("https://site-a.example"), currentAccountId: ref("user-a"), orgId: ref("org-a") };
  const request = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    scope.currentSite.value = "https://site-a.example";
    scope.currentAccountId.value = "user-a";
    scope.orgId.value = "org-a";
    vi.stubGlobal("storeToRefs", () => scope);
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("isDesktopRuntime", () => false);
    vi.stubGlobal("getConnectMethods", request);
    request.mockReset().mockResolvedValue({ ssh: [], originals: [] });
    useConnectMethods().clearCache();
  });

  afterEach(() => {
    useConnectMethods().clearCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([false, true])("shares form and connection reads across instances (desktop=%s)", async (desktop) => {
    vi.stubGlobal("isDesktopRuntime", () => desktop);
    const form = useConnectMethods();
    const connection = useConnectMethods();
    await Promise.all([form.getMethodsForProtocol("ssh"), connection.getMethodsForProtocol("ssh")]);
    await form.getMethodDisplayName("ssh", "web_cli");
    await connection.getMethodsForProtocol("ssh");
    await connection.fetchConnectMethods();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("refreshes expired results and retries failed requests", async () => {
    const methods = useConnectMethods();
    await methods.fetchConnectMethods();
    vi.advanceTimersByTime(30_001);
    request.mockRejectedValueOnce(new Error("offline"));
    await expect(methods.fetchConnectMethods()).rejects.toThrow("offline");
    await methods.fetchConnectMethods();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("isolates sites, accounts, organizations and runtimes", async () => {
    const methods = useConnectMethods();
    await methods.fetchConnectMethods();
    scope.currentSite.value = "https://site-b.example";
    await methods.fetchConnectMethods();
    scope.currentAccountId.value = "user-b";
    await methods.fetchConnectMethods();
    scope.orgId.value = "org-b";
    await methods.fetchConnectMethods();
    vi.stubGlobal("isDesktopRuntime", () => true);
    await methods.fetchConnectMethods();
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("does not let an old failure evict a request started after clearing", async () => {
    const methods = useConnectMethods();
    let rejectOld!: (error: Error) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectOld = reject;
        })
    );
    const oldRequest = methods.fetchConnectMethods();
    methods.clearCache();
    await methods.fetchConnectMethods();
    const rejected = expect(oldRequest).rejects.toThrow("old request");
    rejectOld(new Error("old request"));
    await rejected;
    await methods.fetchConnectMethods();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5, false, true],
    ["Android", "Mozilla/5.0 (Linux; Android 15; Pixel 9)", 5, false, true],
    ["iPad", "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)", 5, false, true],
    ["iPad desktop mode", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", 5, false, true],
    ["Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", 0, false, false],
    ["Windows touch laptop", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10, false, false],
    ["Electron", "Mozilla/5.0 (Linux; Android 15)", 5, true, false]
  ])(
    "filters local applications for %s without removing browser connection modes",
    async (_name, userAgent, maxTouchPoints, desktop, mobile) => {
      vi.stubGlobal("navigator", { userAgent, maxTouchPoints });
      vi.stubGlobal("isDesktopRuntime", () => desktop);
      const nativeMethods = ["native", "client", "local", "desktop", "NATIVE"].map((type) => ({
        ...appletMethod(`${type}_client`, type),
        type
      }));
      const web = { ...appletMethod("web_cli", "Web terminal"), type: "web", component: "koko" };
      const remote = appletMethod("remote", "Remote application");
      const virtual = { ...remote, value: "virtual", type: "virtual_app" };
      request.mockResolvedValue({
        ssh: [...nativeMethods, { ...remote, value: "native_app:ssh_client:putty" }, web, remote, virtual],
        originals: []
      });
      const methods = await useConnectMethods().getMethodsForProtocol("ssh");
      const values = methods.map((method) => method.value);
      expect(values).toEqual(expect.arrayContaining([WEB_CLI_NATIVE_VALUE, "remote", "virtual"]));
      for (const method of nativeMethods) expect(values.includes(method.value)).toBe(!mobile);
      expect(values.includes("native_app:ssh_client:putty")).toBe(!mobile);
      if (mobile) {
        for (const remembered of ["native_client", "native_app:ssh_client:putty"]) {
          expect(pickConnectMethod("ssh", methods, remembered, remembered)).toBe(WEB_CLI_NATIVE_VALUE);
        }
      }
    }
  );

  it("returns no connection method when a mobile device only has local applications", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone", maxTouchPoints: 5 });
    request.mockResolvedValue({
      ssh: [{ ...appletMethod("ssh_client", "Application"), type: "native" }],
      originals: []
    });
    const methods = await useConnectMethods().getMethodsForProtocol("ssh");
    expect(methods).toEqual([]);
    expect(pickConnectMethod("ssh", methods, "ssh_client", "ssh_client")).toBe("");
  });

  it("can read methods outside a browser without navigator", async () => {
    vi.stubGlobal("navigator", undefined);
    request.mockResolvedValue({
      ssh: [{ ...appletMethod("ssh_client", "Application"), type: "native" }],
      originals: []
    });
    expect(await useConnectMethods().getDefaultMethodForProtocol("ssh")).toBe("ssh_client");
  });
});

describe("remoteApp connection modes", () => {
  const applet = appletMethod("weblite", "WebLite");

  it.each([undefined, "web", "client"])("only downloads and launches a client in client mode (%s)", (mode) => {
    const options = { appletConnectMethod: mode };
    expect(canDownloadRdpFile(applet, options)).toBe(mode === "client");
    expect(isExternalClientConnectMethod(applet.value, [applet], options)).toBe(mode === "client");
  });

  it("launches virtual applications through the client only in client mode", () => {
    const virtualApp = { ...applet, type: "virtual_app", component: "panda" };
    expect(isExternalClientConnectMethod(virtualApp.value, [virtualApp], { virtualappConnectMethod: "web" })).toBe(
      false
    );
    expect(isExternalClientConnectMethod(virtualApp.value, [virtualApp], { virtualappConnectMethod: "client" })).toBe(
      true
    );
  });

  it("excludes disabled applets, built-in web and virtual applications from RDP downloads", () => {
    for (const method of [
      { ...applet, disabled: true },
      { ...applet, type: "web", component: "lion" },
      { ...applet, type: "virtual_app", component: "panda" }
    ])
      expect(canDownloadRdpFile(method, { appletConnectMethod: "client" })).toBe(false);
  });
});

describe("database connect methods", () => {
  const cli = { ...appletMethod("web_cli", "Terminal"), type: "web", component: "koko" };
  const db = { ...appletMethod("web_db", "Database"), type: "web", component: "chen" };

  it.each([true, false])("prefers Chen when offered and respects terminal choices (desktop=%s)", (desktop) => {
    for (const options of [[cli, db], [db, cli], [cli, { ...db, disabled: true }], [cli]]) {
      const methods = normalizeWebConnectMethods({ mysql: options, originals: [] }, desktop).mysql!.filter(
        (method) => !method.disabled
      );
      const expected = options.includes(db) ? WEB_DB_NATIVE_VALUE : WEB_CLI_NATIVE_VALUE;
      expect(methods[0]?.value).toBe(expected);
      expect(pickConnectMethod("mysql", methods, "", "", undefined, desktop)).toBe(expected);
      expect(pickConnectMethod("mysql", methods, "", WEB_CLI_NATIVE_VALUE, undefined, desktop)).toBe(
        WEB_CLI_NATIVE_VALUE
      );
      expect(pickConnectMethod("mysql", methods, WEB_CLI_NATIVE_VALUE, WEB_DB_NATIVE_VALUE, undefined, desktop)).toBe(
        WEB_CLI_NATIVE_VALUE
      );
    }
  });
});

describe("desktop website connect methods", () => {
  beforeEach(() => vi.stubGlobal("isDesktopRuntime", () => true));
  afterEach(() => vi.unstubAllGlobals());
  const webProxyMethod: ConnectMethod = {
    value: "web_proxy",
    label: "Built-in Browser",
    type: "web",
    icon: "",
    disabled: false,
    listen: "",
    component: "koko",
    endpoint_protocol: "http"
  };
  const weblite = appletMethod("weblite", "JumpServer WebLite");

  it("maps the Core web proxy method and keeps remote applications in the desktop client", () => {
    const methods = normalizeWebConnectMethods({ http: [webProxyMethod, weblite], originals: [] }, true).http!;

    expect(methods.map((item) => item.value)).toEqual([WEB_PROXY_NATIVE_VALUE, "weblite"]);
    expect(methods[0]).toMatchObject({
      label: "ConnectMethod.BuiltinWebProxy",
      type: "web",
      component: "koko",
      origin_value: "web_proxy"
    });
  });

  it("keeps the Core web proxy as a client after remote applications in the web build", () => {
    const methods = normalizeWebConnectMethods({ http: [webProxyMethod, weblite], originals: [] }, false).http!;

    expect(methods.map((item) => item.value)).toEqual(["weblite", "web_proxy"]);
    expect(methods[1]).toMatchObject({
      label: "ConnectMethod.ClientProxy",
      type: "native",
      component: "koko"
    });
    expect(isExternalClientConnectMethod("web_proxy", methods)).toBe(true);
    expect(pickConnectMethod("http", methods, "", "", undefined, false)).toBe("weblite");
  });

  it.each([true, false])("does not borrow an applet method when Core omits the web proxy (desktop=%s)", (desktop) => {
    const methods = normalizeWebConnectMethods({ http: [weblite], originals: [] }, desktop).http!;
    expect(methods).toEqual([weblite]);
    expect(withKokoWebFallback("http", methods)).toEqual([weblite]);
  });

  it("does not expose a disabled Core web proxy in the web build", () => {
    const methods = normalizeWebConnectMethods(
      { http: [{ ...webProxyMethod, disabled: true }, weblite], originals: [] },
      false
    ).http!;
    expect(methods).toEqual([weblite]);
  });

  it("keeps koko web cli for clickhouse after stripping iframe methods", () => {
    const webCli: ConnectMethod = {
      value: "web_cli",
      label: "Web CLI",
      type: "web",
      icon: "",
      disabled: false,
      listen: "",
      component: "koko",
      endpoint_protocol: "http"
    };
    const methods = normalizeWebConnectMethods({ clickhouse: [webCli], originals: [] }, true).clickhouse!;

    expect(methods.map((item) => item.value)).toEqual([WEB_CLI_NATIVE_VALUE]);
    expect(withKokoWebFallback("clickhouse", []).map((item) => item.value)).toEqual([]);
    expect(withKokoWebFallback("clickhouse", methods).map((item) => item.value)).toEqual([WEB_CLI_NATIVE_VALUE]);
  });

  it("does not invent koko web cli when Core omits it", () => {
    expect(withKokoWebFallback("ssh", []).map((item) => item.value)).toEqual([]);
    expect(withKokoWebFallback("ssh", [weblite]).map((item) => item.value)).toEqual(["weblite"]);
  });

  it("does not resurrect a disabled web cli", () => {
    const webCli: ConnectMethod = {
      value: "web_cli",
      label: "Web CLI",
      type: "web",
      icon: "",
      disabled: true,
      listen: "",
      component: "koko",
      endpoint_protocol: "http"
    };
    const methods = normalizeWebConnectMethods({ ssh: [webCli], originals: [] }, true).ssh!;

    expect(methods[0]).toMatchObject({
      value: WEB_CLI_NATIVE_VALUE,
      disabled: true,
      origin_value: "web_cli"
    });
    expect(withKokoWebFallback("ssh", methods).filter((item) => !item.disabled)).toEqual([]);
  });

  it("opens the built-in proxy inside the workspace instead of an external window", () => {
    const methods = normalizeWebConnectMethods({ http: [webProxyMethod], originals: [] }, true).http!;
    expect(isExternalClientConnectMethod(WEB_PROXY_NATIVE_VALUE, methods)).toBe(false);
  });

  it("prefers the configured match-first local application over the first method", () => {
    const nativeMethod = { ...appletMethod("ssh_client", "SSH client"), type: "native" };
    const appConfig = {
      terminal: [
        {
          name: "putty",
          display_name: "PuTTY",
          protocol: ["ssh"],
          comment: { zh: "", en: "" },
          download_url: "",
          type: "",
          path: "",
          arg_format: "",
          match_first: ["ssh"],
          is_internal: false,
          is_default: false,
          is_set: true
        }
      ],
      remotedesktop: [],
      filetransfer: [],
      databases: []
    };

    expect(pickConnectMethod("ssh", [appletMethod("koko", "Built-in"), nativeMethod], "", "", appConfig, true)).toBe(
      "native_app:ssh_client:putty"
    );
  });

  it("hides builtin from the enabled list when Core omits or disables web_cli", () => {
    const nativeMethod = { ...appletMethod("ssh_client", "SSH client"), type: "native" };
    const disabledWebCli: ConnectMethod = {
      value: "web_cli",
      label: "Web CLI",
      type: "web",
      icon: "",
      disabled: true,
      listen: "",
      component: "koko",
      endpoint_protocol: "http"
    };
    const enabledValues = (raw: ConnectMethod[]) =>
      withKokoWebFallback("ssh", normalizeWebConnectMethods({ ssh: raw, originals: [] }, true).ssh!)
        .filter((method) => !method.disabled)
        .map((method) => method.value);

    expect(enabledValues([disabledWebCli, nativeMethod])).toContain("ssh_client");
    expect(enabledValues([disabledWebCli, nativeMethod])).not.toContain(WEB_CLI_NATIVE_VALUE);
    expect(enabledValues([nativeMethod])).toContain("ssh_client");
    expect(enabledValues([nativeMethod])).not.toContain(WEB_CLI_NATIVE_VALUE);
  });

  it("prefers the workspace terminal over a saved local application", () => {
    const nativeMethod = { ...appletMethod("ssh_client", "SSH client"), type: "native" };
    const builtin: ConnectMethod = {
      value: WEB_CLI_NATIVE_VALUE,
      label: "Built-in",
      type: "web",
      icon: "",
      disabled: false,
      listen: "",
      component: "koko"
    };

    expect(pickConnectMethod("ssh", [builtin, nativeMethod], "", "native_app:ssh_client:putty", undefined, true)).toBe(
      WEB_CLI_NATIVE_VALUE
    );
  });

  it.each([
    ["ssh", WEB_CLI_NATIVE_VALUE, "ssh_client", "terminal"],
    ["rdp", "web_rdp_native", "mstsc", "mstsc"]
  ])(
    "preserves an explicit %s application choice alongside a built-in option",
    (protocol, builtinValue, nativeValue, client) => {
      const builtin = { ...appletMethod(builtinValue, "Built-in"), type: "web" };
      const native = { ...appletMethod(nativeValue, "Application"), type: "native" };
      const selected = `native_app:${nativeValue}:${client}`;
      const appConfig = {
        terminal: [
          {
            name: client,
            display_name: client,
            protocol: [protocol],
            comment: { zh: "", en: "" },
            download_url: "",
            type: "",
            path: "",
            arg_format: "",
            match_first: [protocol],
            is_internal: false,
            is_default: true,
            is_set: true,
            path_exists: true
          }
        ],
        remotedesktop: [],
        filetransfer: [],
        databases: []
      };
      expect(pickConnectMethod(protocol, [builtin, native], selected, "", appConfig, true)).toBe(selected);
      expect(pickConnectMethod(protocol, [builtin, native], "", selected, appConfig, true)).toBe(builtinValue);
      appConfig.terminal[0]!.path_exists = false;
      expect(pickConnectMethod(protocol, [builtin, native], selected, "", appConfig, true)).toBe(builtinValue);
    }
  );
});

it.each(["oceanbase", "oceanbase-mysql", "oceanbase-oracle"])("keeps an authorized %s workbench entry", (protocol) => {
  const origin = {
    value: "web_db",
    label: "Database",
    type: "web",
    component: "chen",
    icon: "",
    listen: "",
    disabled: false
  };
  const methods = normalizeWebConnectMethods({ [protocol]: [origin], originals: [] }, false)[protocol];
  expect(methods).toEqual([
    expect.objectContaining({ value: "web_db_native", origin_value: "web_db", component: "chen" })
  ]);
  expect(normalizeWebConnectMethods({ [protocol]: [], originals: [] }, false)[protocol]).toEqual([]);
});

it("offers the SVNC desktop only for an authorized Lion web method", () => {
  const desktop = { ...appletMethod("web_gui", "Web GUI"), type: "web", component: "lion" };
  const methods = normalizeWebConnectMethods({ svnc: [desktop], originals: [] }, false);
  expect(methods.svnc).toEqual([
    expect.objectContaining({ value: "web_rdp_native", origin_value: "web_gui", component: "lion" })
  ]);
  expect(normalizeWebConnectMethods({ svnc: [], originals: [] }, false).svnc).toEqual([]);
});
