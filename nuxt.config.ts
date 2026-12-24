import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const i18nRequire = createRequire(createRequire(import.meta.url).resolve("vue-i18n/package.json"));
const i18nCoreRequire = createRequire(i18nRequire.resolve("@intlify/core-base/package.json"));
const jumpServerTarget = process.env.JMS_CORE_DEV_URL || "http://localhost:8080";
const kokoTarget = process.env.JMS_KOKO_DEV_URL || "http://localhost:5050";
// JMS_LION_DEV_URL remains a compatibility override; Lion is served by Koko by default.
const lionTarget = process.env.JMS_LION_DEV_URL || kokoTarget;
const kaelTarget = process.env.JMS_KAEL_DEV_URL || "http://localhost:8083";
const necTarget = process.env.JMS_NEC_DEV_URL || "http://localhost:8085";
const uiTarget = process.env.JMS_UI_DEV_URL || "http://localhost:9528";
const appBaseURL = process.env.NUXT_APP_BASE_URL || "/luna/";
const lightDev = process.env.JMS_DEV_LIGHT === "1";
const kokoRoot = fileURLToPath(new URL("./ui/koko", import.meta.url));
const buildTime = new Date().toLocaleString("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour12: false
});

const getProxyOrigin = (target: string) => {
  try {
    return new URL(target).origin;
  } catch {
    return target;
  }
};
const rewriteProxyOrigin = (target: string) => (proxy: any) => {
  const origin = getProxyOrigin(target);
  proxy.on("proxyReq", (proxyReq: any) => {
    proxyReq.setHeader("Origin", origin);
  });
};
const bindProxyErrorHandler = (name: string) => (proxy: any) => {
  proxy.on("error", (error: Error) => {
    // ponytail: keep dev server alive on transient ws resets; escalate to backend health checks if resets persist.
    console.warn(`[proxy:${name}]`, error?.message || error);
  });
};
const configureHttpProxy = (name: string, target: string) => (proxy: any) => {
  rewriteProxyOrigin(target)(proxy);
  bindProxyErrorHandler(name)(proxy);
};

const configureCoreProxy = (proxy: any) => {
  rewriteProxyOrigin(jumpServerTarget)(proxy);
  proxy.on("proxyReq", (proxyReq: any, req: any) => {
    // Core derives the default endpoint host from this request. Keep the
    // public dev gateway host so HTTP and WebSocket connections use its routes.
    if (req.url?.split("?")[0] === "/api/v1/terminal/endpoints/smart/" && req.headers.host) {
      proxyReq.setHeader("Host", req.headers.host);
    }
  });
};

export default defineNuxtConfig({
  extends: ["@jumpserver/online-player/nuxt"],
  runtimeConfig: {
    public: {
      buildTime,
      faceLiveSocketBaseUrl: process.env.NUXT_PUBLIC_FACE_LIVE_SOCKET_BASE_URL || ""
    }
  },
  typescript: {
    tsConfig: {
      include: ["../packages/online-player/app/**/*"],
      exclude: ["../electron/**/*"]
    }
  },
  srcDir: "ui/",
  alias: {
    "#koko": kokoRoot
  },
  imports: {
    dirs: [`${kokoRoot}/composables`, `${kokoRoot}/context`]
  },
  modules: [
    "@nuxt/ui",
    "@pinia/nuxt",
    "@nuxt/icon",
    "@nuxt/eslint",
    "@vueuse/nuxt",
    "@nuxtjs/i18n",
    "reka-ui/nuxt",
    "pinia-plugin-persistedstate/nuxt"
  ],
  ui: {
    fonts: false
  },
  colorMode: {
    preference: "dark",
    fallback: "dark",
    classSuffix: "",
    disableTransition: false
  },
  i18n: {
    locales: [
      { code: "en", name: "English", language: "en", file: "en.json" },
      { code: "zh", name: "简体中文", language: "zh-CN", file: "zh.json" },
      { code: "zh_hant", name: "繁體中文", language: "zh-TW", file: "zh_hant.json" },
      { code: "fr", name: "Français", language: "fr", file: "fr.json" },
      { code: "ja", name: "日本語", language: "ja", file: "ja.json" },
      { code: "pt_br", name: "Português (Brasil)", language: "pt-BR", file: "pt_br.json" },
      { code: "es", name: "Español", language: "es", file: "es.json" },
      { code: "ru", name: "Русский", language: "ru", file: "ru.json" },
      { code: "ko", name: "한국어", language: "ko", file: "ko.json" },
      { code: "vi", name: "Tiếng Việt", language: "vi", file: "vi.json" },
      { code: "tr", name: "Türkçe", language: "tr", file: "tr.json" }
    ],
    defaultLocale: "zh",
    strategy: "no_prefix"
  },
  app: {
    baseURL: appBaseURL,
    head: {
      title: "JumpServer",
      charset: "utf-8",
      viewport: "width=device-width, initial-scale=1",
      meta: [{ name: "format-detection", content: "no" }]
    },
    pageTransition: {
      name: "page",
      mode: "out-in"
    },
    layoutTransition: {
      name: "layout",
      mode: "out-in"
    }
  },
  css: [
    "driver.js/dist/driver.css",
    "@/koko/assets/css/sftp-file-management.scss",
    "@/koko/assets/css/sftp-transfer-center.scss",
    "@/assets/css/main.css",
    "@/assets/css/workspace-tour.css"
  ],
  icon: {
    provider: "none",
    fallbackToApi: false,
    mode: "svg",
    collections: ["mingcute", "lucide", "line-md", "proicons", "fluent", "solar", "tabler", "si"],
    customCollections: [{ prefix: "assettype", dir: "./ui/icons/asset-type" }],
    clientBundle: {
      scan: {
        globInclude: ["ui/**/*.{vue,ts,js}", "packages/online-player/**/*.{vue,ts,js}"]
      }
    }
  },
  ssr: false,
  dir: {
    modules: "ui/modules"
  },
  vite: {
    clearScreen: false,
    envPrefix: ["VITE_"],
    // Pre-bundle shared editors and grids so lazy workspaces cannot trigger a
    // reload or split CodeMirror across incompatible module instances.
    optimizeDeps: {
      include: [
        "@ai-sdk/vue",
        "@codemirror/autocomplete",
        "@codemirror/lang-sql",
        "@codemirror/language",
        "@codemirror/state",
        "@codemirror/view",
        "@lezer/highlight",
        "ag-grid-community",
        "ag-grid-vue3",
        "clipboard-polyfill",
        "codemirror",
        "sql-formatter"
      ]
    },
    server: {
      strictPort: true,
      ws: {
        protocol: "ws",
        host: "0.0.0.0",
        port: Number(process.env.JMS_HMR_PORT || 3001)
      },
      proxy: {
        "/nec/": {
          target: necTarget,
          secure: false,
          ws: true,
          changeOrigin: true,
          configure: configureHttpProxy("nec", necTarget)
        },
        "/kael/": {
          target: kaelTarget,
          secure: false,
          changeOrigin: true,
          configure: configureHttpProxy("kael", kaelTarget)
        },
        "/luna/koko/ws/": {
          target: kokoTarget.replace(/^http/i, "ws"),
          secure: false,
          ws: true,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/luna/, ""),
          configure: bindProxyErrorHandler("luna-koko-ws")
        },
        "/koko/lion/": {
          target: lionTarget,
          secure: false,
          ws: true,
          changeOrigin: true,
          configure: configureHttpProxy("lion", lionTarget)
        },
        "/koko/ws/": {
          target: kokoTarget,
          secure: false,
          ws: true,
          changeOrigin: true,
          configure: configureHttpProxy("koko", kokoTarget)
        },
        "/koko/": {
          target: kokoTarget,
          secure: false,
          changeOrigin: true,
          configure: configureHttpProxy("koko", kokoTarget)
        },
        "/media/": {
          target: jumpServerTarget,
          secure: false,
          changeOrigin: true,
          configure: rewriteProxyOrigin(jumpServerTarget)
        },
        "/api/": {
          target: jumpServerTarget,
          secure: false,
          changeOrigin: true,
          configure: configureCoreProxy
        },
        "/ws/": {
          target: jumpServerTarget.replace(/^http/, "ws"),
          secure: false,
          ws: true,
          changeOrigin: true
        },
        "/core": {
          target: jumpServerTarget,
          secure: false,
          changeOrigin: true,
          configure: rewriteProxyOrigin(jumpServerTarget)
        },
        "/static": {
          target: jumpServerTarget,
          secure: false,
          changeOrigin: true,
          configure: rewriteProxyOrigin(jumpServerTarget)
        },
        "/kael": {
          target: kaelTarget,
          secure: false,
          ws: true,
          changeOrigin: true
        },
        "/ui/": {
          target: uiTarget,
          secure: false,
          changeOrigin: true
        }
      }
    },
    build: {
      sourcemap: false,
      modulePreload: false
    }
  },
  devServer: {
    host: "localhost"
  },
  router: {
    options: {
      scrollBehaviorType: "smooth"
    }
  },
  eslint: {
    config: {
      standalone: false
    }
  },
  devtools: {
    enabled: !lightDev
  },
  experimental: {
    typedPages: true,
    defaults: {
      nuxtLink: {
        prefetch: false,
        prefetchOn: {
          visibility: false
        }
      }
    }
  },
  hooks: {
    "vite:extendConfig": function (config, { isClient }) {
      if (!isClient || !config.resolve) return;
      // Keep browser translations on vue-i18n's dependency tree without replacing Nuxt's aliases.
      const existing = config.resolve.alias;
      config.resolve.alias = [
        { find: "@intlify/core-base", replacement: i18nRequire.resolve("@intlify/core-base/dist/core-base.mjs") },
        { find: "@intlify/shared", replacement: i18nRequire.resolve("@intlify/shared/dist/shared.mjs") },
        {
          find: "@intlify/message-compiler",
          replacement: i18nCoreRequire.resolve("@intlify/message-compiler/dist/message-compiler.mjs")
        },
        ...(Array.isArray(existing)
          ? existing
          : Object.entries(existing || {}).map(([find, replacement]) => ({ find, replacement })))
      ];
    },
    ready() {
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL("./packages/guacamole/scripts/build.mjs", import.meta.url))],
        {
          stdio: "inherit"
        }
      );
    },
    "build:manifest": function (manifest) {
      for (const item of Object.values(manifest)) {
        if (!item || typeof item !== "object") continue;
        item.dynamicImports = [];
      }
    }
  },
  compatibilityDate: "2025-07-01"
});
