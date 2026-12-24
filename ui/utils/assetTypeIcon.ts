import type { AssetTreeNode } from "~/types";

// Keep the icon names and SVGs in sync with Lina's AssetTypeIcon and assetCategoryIcons.
const categoryIcons: Record<string, string> = {
  all: "nav-grid",
  host: "nav-server",
  device: "tree-network",
  database: "nav-database",
  cloud: "tree-cloud",
  web: "language-globe",
  ds: "tree-directory",
  gpt: "nav-agent",
  custom: "nav-box"
};

const typeIcons: Record<string, Record<string, string>> = {
  host: {
    linux: "nav-terminal",
    windows: "tree-window",
    macos: "tree-apple",
    unix: "nav-monitor-terminal",
    default: "nav-monitors"
  },
  device: {
    cisco: "tree-cisco",
    huawei: "tree-huawei",
    h3c: "tree-h3c",
    switch: "nav-switch",
    router: "nav-network",
    firewall: "nav-shield",
    default: "tree-ports"
  },
  database: {
    mysql: "tree-mysql",
    mariadb: "tree-mariadb",
    postgresql: "tree-postgresql",
    oracle: "tree-oracle",
    sqlserver: "tree-sqlserver",
    db2: "tree-db2",
    dameng: "tree-dameng",
    oceanbase: "tree-oceanbase",
    clickhouse: "tree-clickhouse",
    mongodb: "tree-mongodb",
    redis: "tree-redis",
    default: "tree-table"
  },
  cloud: {
    public: "language-globe",
    private: "nav-lock",
    k8s: "tree-kubernetes",
    default: "tree-layers"
  },
  web: { default: "nav-template" },
  ds: { default: "nav-network" }
};

export function assetTypeTreeIcon(node: AssetTreeNode): string {
  if (node.id === "ROOT") return `assettype:${categoryIcons.all}`;
  const category = node.meta?.category || node.category || "";
  if (node.meta?.type === "category") return `assettype:${categoryIcons[category] || categoryIcons.custom}`;
  if (node.meta?.type !== "type") return "";
  const type = node.meta?._type || node.type || "";
  const icons = typeIcons[category];
  return `assettype:${icons?.[type] || icons?.default || "nav-tag"}`;
}
