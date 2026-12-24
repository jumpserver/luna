import { describe, expect, it } from "vitest";

import { normalizeLanguageCode, toDjangoLanguageCode, toIntlLocale } from "./index";

describe("language normalization", () => {
  it.each([
    ["zh-CN", "zh"],
    ["zh-Hans-CN", "zh"],
    ["zh-TW", "zh_hant"],
    ["zh-Hant-HK", "zh_hant"],
    ["pt-PT", "pt_br"],
    ["pt_BR", "pt_br"],
    ["es-MX", "es"],
    ["fr", "fr"],
    ["fr-FR", "fr"],
    ["fr_CA", "fr"],
    ["fr-BE", "fr"],
    ["fr-CH", "fr"],
    ["ru-RU", "ru"],
    ["ko-KR", "ko"],
    ["vi-VN", "vi"],
    ["tr-TR", "tr"],
    ["tr", "tr"],
    ["de-DE", "en"]
  ])("maps %s to %s", (input, expected) => {
    expect(normalizeLanguageCode(input)).toBe(expected);
  });

  it("returns valid BCP 47 locale tags for underscored app language codes", () => {
    expect(toIntlLocale("zh_hant")).toBe("zh-TW");
    expect(toIntlLocale("pt_br")).toBe("pt-BR");
    expect(toIntlLocale("fr-CA")).toBe("fr");
    expect(toIntlLocale("tr-TR")).toBe("tr");
    expect(() => new Intl.DateTimeFormat(toIntlLocale("pt_br"))).not.toThrow();
  });

  it("maps app language codes to Django i18n codes", () => {
    expect(toDjangoLanguageCode("zh")).toBe("zh-hans");
    expect(toDjangoLanguageCode("zh_hant")).toBe("zh-hant");
    expect(toDjangoLanguageCode("pt_br")).toBe("pt-br");
    expect(toDjangoLanguageCode("en")).toBe("en");
    expect(toDjangoLanguageCode("fr")).toBe("fr");
    expect(toDjangoLanguageCode("tr")).toBe("tr");
  });
});
