import en from "./locales/en.json";
import fr from "./locales/fr.json";
import zh from "./locales/zh.json";

export const webProxyMessages = { en, fr, zh };
type Translate = (key: string, params?: Record<string, string | number>) => string;

const messageCode =
  /^(?:Error: )?(?:Error invoking remote method '[^']+': Error: )?WebProxy\.([A-Za-z]+)(?:: ([\s\S]*))?$/;

// An IPC rejection may contain a URL or a native exception. Retain only an
// exact application message code when displaying it in the toolbar.
export function webProxyIpcErrorCode(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : error;
  const match = typeof message === "string" && messageCode.exec(message);
  return match && match[2] === undefined && Object.hasOwn(en.WebProxy, match[1]!) ? `WebProxy.${match[1]}` : fallback;
}

// Session and progress messages carry public details selected by the main process.
export function formatWebProxyMessage(message: string, t: Translate): string {
  const match = messageCode.exec(message);
  if (!match || !Object.hasOwn(en.WebProxy, match[1]!)) return message;
  const translated = t(`WebProxy.${match[1]}`);
  return match[2]
    ? t("WebProxy.ErrorWithDetail", { message: translated, detail: formatWebProxyMessage(match[2], t) })
    : translated;
}

export function autofillAlertMessage(language: string, kind: "preview" | "error") {
  const locale = language.trim().toLowerCase().split(/[-_]/)[0];
  const messages = webProxyMessages[locale === "zh" || locale === "fr" ? locale : "en"].WebProxy;
  const t = (key: `WebProxy.${keyof typeof messages}`) =>
    messages[key.slice("WebProxy.".length) as keyof typeof messages];
  if (kind === "preview") return t("WebProxy.AutofillPreviewFailure");
  return t("WebProxy.AutofillNativeFailure");
}
