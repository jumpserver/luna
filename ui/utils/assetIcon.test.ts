import { describe, expect, it } from "vitest";
import {
  resolveAssetIconFromCandidates,
  resolveAssetIconFromFields,
  resolveAssetIconSrc,
  resolveDatabaseIconSrc,
  resolveSiteAssetIconSrc
} from "./assetIcon";
import { transformAssetData, transformAssetDetail } from "./index";

describe("asset icon URLs", () => {
  it("uses the server icon ahead of local name and type mappings", () => {
    expect(
      resolveAssetIconFromFields(
        {
          icon_url: "/jms/static/img/platforms/ubuntu.123456abcdef.svg",
          type: "linux",
          platform: "Windows",
          category: "host"
        },
        "/jms/luna/",
        [],
        "https://example.org/jms/"
      )
    ).toEqual({
      src: "https://example.org/jms/static/img/platforms/ubuntu.123456abcdef.svg",
      fallback: "i-lucide-terminal"
    });
  });

  it.each(["website.98c13c2599cd.png", "gateway.dd3fb0c64fc8.png"])(
    "keeps the server URL for %s even when a local fallback exists",
    (filename) => {
      const icon_url = `/jms/static/img/platforms/${filename}?v=1`;
      const platform = filename.split(".")[0];
      const icon = resolveAssetIconFromFields({ icon_url, platform }, "/jms/luna/", [], "https://example.org");
      expect(icon.src).toBe(`https://example.org${icon_url}`);
    }
  );

  it("resolves the same server path against each desktop site without an API request", () => {
    const path = "/static/img/platforms/ruijie.123456abcdef.svg";
    expect(resolveSiteAssetIconSrc(path, "https://one.example")).toBe(`https://one.example${path}`);
    expect(resolveSiteAssetIconSrc(path, "https://two.example")).toBe(`https://two.example${path}`);
    expect(resolveSiteAssetIconSrc(path, "http://localhost:8080/prefix/")).toBe(`http://localhost:8080${path}`);
    expect(resolveSiteAssetIconSrc(path)).toBe(path);
  });

  it.each([
    "javascript:alert(1)",
    "data:image/svg+xml,test",
    "file:///tmp/icon.svg",
    "//other.example/icon.svg",
    "https://other.example/icon.svg"
  ])("rejects unsafe or foreign server icon URLs: %s", (icon_url) => {
    expect(resolveSiteAssetIconSrc(icon_url, "https://example.org")).toBe("");
    expect(resolveAssetIconFromFields({ icon_url, type: "linux" }, "/luna/", [], "https://example.org").src).toBe(
      "/luna/icons/linux.svg"
    );
  });

  it("preserves the icon in list and detail asset conversions", () => {
    const icon_url = "/static/img/platforms/ubuntu.123456abcdef.svg";
    expect(transformAssetData({ id: "server", icon_url }).icon_url).toBe(icon_url);
    expect(transformAssetDetail("server", { icon_url }).icon_url).toBe(icon_url);
  });

  it("uses the Nuxt app base URL for public icons", () => {
    expect(resolveAssetIconSrc("linux", "/luna/")).toBe("/luna/icons/linux.svg");
    expect(resolveAssetIconFromFields({ platform: "PostgreSQL" }, "/luna/").src).toBe("/luna/icons/postgre.svg");
  });

  it("keeps root-hosted icon URLs unchanged", () => {
    expect(resolveAssetIconSrc("windows")).toBe("/icons/windows.svg");
  });

  it.each([
    ["MySQL", "mysql.svg"],
    ["MariaDB", "mariadb.svg"],
    ["Oracle", "oracle.svg"],
    ["SQLServer", "sqlserver.svg"],
    ["PostgreSQL", "postgre.svg"],
    ["Redis", "redis.svg"],
    ["MongoDB", "mongodb.svg"],
    ["ClickHouse", "clickhouse.svg"],
    ["Dameng", "dameng.png"],
    ["DB2", "db2.png"],
    ["IBM DB2", "db2.png"],
    ["Linux", "linux.svg"],
    ["macOS", "macos.svg"],
    ["Windows", "windows.svg"],
    ["Windows_AD", "windows.svg"],
    ["Website", "website.svg"],
    ["Web", "website.svg"],
    ["Gateway", "gateway.svg"],
    ["Kubernetes", "kubernetes.svg"],
    ["K8s", "kubernetes.svg"]
  ])("uses the same icon for %s in asset and favorite trees", (platform, filename) => {
    const icon = resolveAssetIconFromFields({ platform }, "/luna/");
    expect(icon.src).toBe(`/luna/icons/${filename}`);
    expect(resolveAssetIconFromCandidates([undefined, platform, "asset"], "/luna/")).toEqual(icon);
    expect(resolveAssetIconSrc(platform, "/luna/")).toBe(icon.src);
  });

  it("keeps unix platforms on the linux icon", () => {
    expect(resolveAssetIconFromFields({ platform: "Unix", type: "unix" }).src).toBe("/icons/linux.svg");
    expect(resolveAssetIconFromCandidates(["BSD", "unix", "host"]).src).toBe("/icons/linux.svg");
  });

  it("keeps a known database vendor ahead of the generic database category", () => {
    expect(resolveAssetIconFromFields({ platform: "MySQL", category: "database" }).src).toBe("/icons/mysql.svg");
    expect(resolveAssetIconFromFields({ platform: "IBM DB2", category: "database" }).src).toBe("/icons/db2.png");
  });

  it("keeps database vendors ahead of web hints in tree labels", () => {
    expect(resolveAssetIconFromCandidates(["PostgreSQL", "database", "web-db"]).src).toBe("/icons/postgre.svg");
  });

  it("uses a generic database icon when no vendor is known", () => {
    expect(resolveAssetIconFromFields({ category: "database" })).toEqual({
      src: "",
      fallback: "i-tabler-database-filled"
    });
    expect(resolveAssetIconSrc("database")).toBe("");
  });

  it.each([
    ["H3C", "h3c", "h3c.png"],
    ["Cisco", "cisco", "cisco.svg"],
    ["Huawei", "huawei", "huawei.png"]
  ])("uses the %s brand icon only for the matching platform type", (platform, type, filename) => {
    const icon = { src: `/luna/icons/${filename}`, fallback: "i-lucide-router" };
    expect(resolveAssetIconFromFields({ platform: "Renamed device", type, category: "device" }, "/luna/")).toEqual(
      icon
    );
    expect(resolveAssetIconFromFields({ platform, type: "general", category: "device" }, "/luna/").src).toBe("");
    expect(resolveAssetIconFromFields({ type: "general" }, "/luna/", [platform, "switch"]).src).toBe("");
    expect(resolveAssetIconSrc(type, "/luna/")).toBe(icon.src);
  });

  it("requires the complete device platform type", () => {
    expect(resolveAssetIconFromFields({ type: "cisco-test", category: "device" }).src).toBe("");
  });

  it("keeps the generic network icon for general devices with a custom name", () => {
    expect(resolveAssetIconFromFields({ type: "general", category: "device" }, "/", ["Windows gateway"])).toEqual({
      src: "",
      fallback: "i-lucide-router"
    });
  });
});

it("uses exact database brands for the catalog under the app base URL", () => {
  expect(resolveDatabaseIconSrc("mysql", "/jms/luna/")).toBe("/jms/luna/icons/mysql.svg");
  expect(resolveDatabaseIconSrc("postgresql")).toBe("/icons/postgre.svg");
  expect(resolveDatabaseIconSrc("oceanbase-mysql")).toBe("/icons/oceanbase.svg");
  expect(resolveDatabaseIconSrc("oceanbase-oracle")).toBe("/icons/oceanbase.svg");
  expect(resolveDatabaseIconSrc("not-a-mysql-dialect")).toBe("");
  expect(resolveDatabaseIconSrc()).toBe("");
});
