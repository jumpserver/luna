import { defineConfig } from "@x18n/core";

// Detected presets: nuxt-i18n, vue-i18n. They apply automatically.
export default defineConfig({
  sourceLocale: "en",
  ignoreLocales: ["zh_Hant"],
  projects: [".", "packages/web-proxy"],
  usage: {
    // ui/lion/utils/keyboard.ts labels, looked up by key in pages/setting/session.vue.
    keysInUse: [
      // Localized native menu and dialogs in electron/src/desktop/main.ts.
      "PrivateAccess.Name",
      "PrivateAccess.SystemRoute",
      "PrivateAccess.Connected",
      "PrivateAccess.Offline",
      "PrivateAccess.OpenChrome",
      "PrivateAccess.Disconnect",
      "PrivateAccess.DisconnectNote",
      "PrivateAccess.SignOut",
      "PrivateAccess.Remove",
      "PrivateAccess.RemoveNote",
      "PrivateAccess.Removed",
      "PrivateAccess.Reinstall",
      "PrivateAccess.Cancelled",
      "PrivateAccess.Failure",
      "KeyboardGermanQwertz",
      "KeyboardUsEnglishQwerty",
      "KeyboardSpanishQwerty",
      "KeyboardFrenchAzerty",
      "KeyboardBelgianFrenchAzerty",
      "KeyboardItalianQwerty"
    ],
    exclude: [
      "packages/web-proxy/**",
      "ui/components/Settings/localCodex/**",
      "ui/components/Settings/localCodex.vue",
      "ui/composables/useLocalCodex.ts",
      "ui/utils/frenchComponents.test.ts"
    ]
  },
  resources: [
    {
      pattern: "i18n/locales/{locale}.{ext}"
    },
    {
      pattern: "ui/lion/locales/modules/zh_Hant.json",
      locale: "zh_hant"
    },
    {
      pattern: "ui/lion/locales/modules/{locale}.json"
    }
  ]
});
