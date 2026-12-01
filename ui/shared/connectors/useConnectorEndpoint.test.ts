import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveEndpointUrl, resolveWsUrl } from "@jumpserver/connectors-core";

describe("connector endpoint resolution", () => {
  it.each(["koko", "lion"] as const)("routes %s shares through the Koko entry", (component) => {
    const url = resolveWsUrl(component, "share", {
      component,
      tokenId: "",
      endpointUrl: "https://jumpserver.example",
      wsQuery: { type: "share", target_id: "share", code: "1234" }
    });
    expect(url).toBe(
      `wss://jumpserver.example/koko/ws/share/?type=share&target_id=share&code=1234&component=${component}`
    );
  });

  it.each(["http://localhost:3000", "https://jumpserver.example:8443"])(
    "uses the site protocol and port for the default endpoint at %s",
    (site) => {
      expect(resolveEndpointUrl({ http_port: 0, https_port: 0 }, site)).toBe(site);
      expect(resolveEndpointUrl({ host: new URL(site).hostname, http_port: 0, https_port: 0 }, site)).toBe(site);
    }
  );

  it("selects the HTTP transport port instead of native protocol ports", () => {
    const endpoint = { host: "connector.example", http_port: 5050, https_port: 9443, port: 2222 };
    expect(resolveEndpointUrl(endpoint, "http://localhost:3000")).toBe("http://connector.example:5050");
    expect(resolveEndpointUrl(endpoint, "https://jumpserver.example")).toBe("https://connector.example:9443");
  });

  it("keeps explicit local, remote and IPv6 endpoint addresses", () => {
    expect(resolveEndpointUrl({ host: "localhost", http_port: 5050 }, "http://localhost:3000")).toBe(
      "http://localhost:5050"
    );
    expect(resolveEndpointUrl({ value: "https://remote.example:9443" }, "jms-app://app")).toBe(
      "https://remote.example:9443"
    );
    expect(resolveEndpointUrl({ host: "::1", http_port: 5050 }, "http://localhost:3000")).toBe("http://[::1]:5050");
  });

  it("uses the dedicated Web Proxy port independently of the page protocol", () => {
    expect(
      resolveEndpointUrl(
        { host: "koko.example", https_port: 443, web_proxy_port: 15001 },
        "https://site.example",
        "http",
        "web_proxy_port"
      )
    ).toBe("http://koko.example:15001");
  });

  it.each(["file:///tmp", "http://user:password@host", "jms-app://app"])(
    "rejects invalid endpoint URLs: %s",
    (value) => {
      expect(() => resolveEndpointUrl({ value }, "http://localhost:3000")).toThrow();
    }
  );

  it.each([-1, 65536, "abc", "80/path"])("rejects invalid endpoint ports: %s", (http_port) => {
    expect(() => resolveEndpointUrl({ host: "host", http_port }, "http://localhost:3000")).toThrow();
  });
});

describe("connectors behind a site prefix", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([
    ["https://jump.example", "/site/test"],
    ["https://jump.example/site/test", "/site/test"],
    ["https://connector.example:9443", ""]
  ])("builds the Lion, Koko share and monitor URLs for %s", async (endpoint, prefix) => {
    vi.stubGlobal("window", { location: new URL("https://jump.example/site/test/luna/lion/connect") });
    const { withLionWsUrl } = await import("~/lion/utils/base");
    const { getKokoMonitorComponent } = await import("~/koko/composables/useKokoMonitor");
    const fetch = vi.fn(async () => new Response('{"component":"lion"}'));
    vi.stubGlobal("fetch", fetch);
    expect(new URL(withLionWsUrl("/ws/connect/", endpoint)).pathname).toBe(`${prefix}/koko/lion/ws/connect/`);
    const share = resolveWsUrl("koko", "share", {
      component: "koko",
      tokenId: "",
      endpointUrl: endpoint,
      wsQuery: { type: "share", target_id: "share" }
    });
    expect(new URL(share).pathname).toBe(`${prefix}/koko/ws/share/`);
    await getKokoMonitorComponent("example", endpoint, "ticket");
    expect(fetch).toHaveBeenCalledWith(new URL(`${prefix}/koko/api/monitor/example/?ticket=ticket`, endpoint), {
      credentials: "include"
    });
  });
});
