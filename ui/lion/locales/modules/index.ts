import en from "./en.json";
import fr from "./fr.json";
import es from "./es.json";
import ja from "./ja.json";
import ko from "./ko.json";
import pt_br from "./pt_br.json";
import ru from "./ru.json";
import tr from "./tr.json";
import vi from "./vi.json";
import zh from "./zh.json";
import zh_Hant from "./zh_Hant.json";

export const message = {
  fr: { ...fr },
  zh: {
    ...zh
  },
  zh_hant: {
    ...zh_Hant
  },
  en: {
    ...en
  },
  ja: {
    ...ja
  },
  pt_br: {
    ...pt_br
  },
  es: {
    ...es
  },
  ru: {
    ...ru
  },
  ko: {
    ...ko
  },
  vi: {
    ...vi
  },
  tr: {
    ...tr
  }
};
