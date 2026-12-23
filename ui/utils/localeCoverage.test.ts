import { describe, expect, it } from "vitest";
import { createI18n } from "vue-i18n";

import en from "../../i18n/locales/en.json";
import es from "../../i18n/locales/es.json";
import fr from "../../i18n/locales/fr.json";
import ja from "../../i18n/locales/ja.json";
import ko from "../../i18n/locales/ko.json";
import ptBr from "../../i18n/locales/pt_br.json";
import ru from "../../i18n/locales/ru.json";
import tr from "../../i18n/locales/tr.json";
import vi from "../../i18n/locales/vi.json";
import zh from "../../i18n/locales/zh.json";
import zhHant from "../../i18n/locales/zh_hant.json";
import lionEn from "../lion/locales/modules/en.json";
import lionEs from "../lion/locales/modules/es.json";
import lionFr from "../lion/locales/modules/fr.json";
import lionJa from "../lion/locales/modules/ja.json";
import lionKo from "../lion/locales/modules/ko.json";
import lionPtBr from "../lion/locales/modules/pt_br.json";
import lionRu from "../lion/locales/modules/ru.json";
import lionTr from "../lion/locales/modules/tr.json";
import lionVi from "../lion/locales/modules/vi.json";
import lionZh from "../lion/locales/modules/zh.json";
import lionZhHant from "../lion/locales/modules/zh_Hant.json";
// Aliased like useGuacamoleClient: the name ends in "Error", but it returns an i18n key, not an Error.
import {
  APIErrorType,
  ConvertGuacamoleError as convertGuacamoleError,
  ErrorStatusCodes,
  GuacamoleErrMsg
} from "../lion/utils/status";

type Messages = Record<string, unknown>;

const translatedLocales = { fr, zh_hant: zhHant, ja, pt_br: ptBr, es, ru, ko, vi, tr };
const unsupportedExecutionClaims: Record<string, RegExp> = {
  en: /interact|without occupying/i,
  fr: /interaction|interagir|sans occuper/i,
  es: /interacci|interactuar|sin ocupar/i,
  pt_br: /intera[çc]|interagir|sem ocupar/i,
  ja: /操作|占有/,
  ko: /조작|상호|점유/,
  ru: /взаимодейств|не занимая/i,
  vi: /tương tác|chiếm dụng/i,
  tr: /etkileş|meşgul etmeden|işgal etmeden/i,
  zh: /交互|不占用/,
  zh_hant: /互動|不占用/
};
const translatedLionLocales = {
  fr: lionFr,
  zh_hant: lionZhHant,
  ja: lionJa,
  pt_br: lionPtBr,
  es: lionEs,
  ru: lionRu,
  ko: lionKo,
  vi: lionVi,
  tr: lionTr
};
const lionLocales = { zh: lionZh, en: lionEn, ...translatedLionLocales };

function flattenMessages(messages: Messages, prefix = "", result: Record<string, unknown> = {}) {
  for (const [key, value] of Object.entries(messages)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      flattenMessages(value as Messages, path, result);
    } else {
      result[path] = value;
    }
  }
  return result;
}

function placeholders(value: unknown) {
  return [...String(value).matchAll(/\{[^{}]+\}/g)].map(([match]) => match).sort();
}

function htmlTags(value: unknown) {
  return [...String(value).matchAll(/<\/?[a-z][^>]*>/gi)].map(([match]) => match.replace(/\s+/g, " ")).sort();
}

function expectLocaleCoverage(referenceMessages: Messages, messages: Messages) {
  const reference = flattenMessages(referenceMessages);
  const translated = flattenMessages(messages);

  expect(Object.keys(translated).sort()).toEqual(Object.keys(reference).sort());
  for (const key of Object.keys(reference)) {
    expect(placeholders(translated[key]), `${key} placeholders`).toEqual(placeholders(reference[key]));
    expect(htmlTags(translated[key]), `${key} HTML tags`).toEqual(htmlTags(reference[key]));
  }
}

describe("translated locale coverage", () => {
  it.each(Object.entries({ en, zh, ...translatedLocales }))(
    "keeps terminal mode labels consistent and execution hints neutral in %s",
    (locale, messages) => {
      const panel = messages.RightPanel;
      expect(panel.AIModePtyShort).toBe(panel.AICurrentPty);
      expect(panel.AIModeBackgroundShort).toBe(panel.AIBackgroundExecution);
      expect(panel.AIModePtyShort).not.toBe("PTY");
      for (const key of ["AIModePty", "AIModeBackground", "AIProgressExecutingPty"] as const) {
        expect(panel[key]).not.toMatch(unsupportedExecutionClaims[locale]!);
      }
    }
  );

  it.each(Object.entries(translatedLocales))(
    "keeps every English key, placeholder and HTML tag in %s",
    (_, messages) => {
      expectLocaleCoverage(en, messages);
    }
  );

  it.each(Object.entries(translatedLionLocales))("keeps every Lion key and placeholder in %s", (_, messages) => {
    expectLocaleCoverage(lionEn, messages);
  });

  it.each(Object.keys(lionLocales) as Array<keyof typeof lionLocales>)(
    "translates Lion connection errors in %s without remote messages",
    (locale) => {
      const { t, te } = createI18n({ legacy: false, locale, messages: lionLocales }).global;
      const unauthorizedKey = convertGuacamoleError("Aborted. See logs.", 769);
      const authenticationKey = convertGuacamoleError("Authentication failure (invalid credentials?)");

      const errorKeys = new Set<string>([
        ...Object.values<string>(ErrorStatusCodes),
        ...Object.values<string>(APIErrorType),
        ...Object.values<string>(GuacamoleErrMsg),
        convertGuacamoleError("Aborted. See logs."),
        "GuaErrorDetails",
        "GuaErrorCode",
        "GuaErrorMessage",
        "GuaErrorSessionId",
        "UnknownError",
        "WebSocketError"
      ]);
      for (const key of errorKeys) {
        expect(te(key)).toBe(true);
        expect(t(key, { PLACEHOLDER: "30" })).not.toBe(key);
      }
      for (const code of [1003, 1005, 1010, 1011]) {
        const translated = t(convertGuacamoleError("30", code), { PLACEHOLDER: "30" });
        expect(translated).toContain("30");
        expect(translated).not.toContain("{PLACEHOLDER}");
      }
      if (locale === "zh") {
        expect(t(unauthorizedKey)).toBe("账号认证失败，请检查用户名和密码是否正确。");
        expect(t(authenticationKey)).toBe(t(unauthorizedKey));
      }
    }
  );
});
