import i18next from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import en from './en.json';
import simplified from './zh-Hans.json';
import traditional from './zh-Hant.json';
import japanese from './ja.json';

export type StringKey = keyof typeof en;
export const languages = {
  english: 'en', simplifiedChinese: 'zh-Hans', traditionalChinese: 'zh-Hant', japanese: 'ja',
} as const;
export type LanguageSetting = 'system' | keyof typeof languages;
type Locale = (typeof languages)[keyof typeof languages];

export function resolveLanguage(setting: LanguageSetting, navigatorLanguages: readonly string[]): Locale {
  if (setting !== 'system' && Object.hasOwn(languages, setting)) return languages[setting];
  for (const tag of navigatorLanguages) {
    try {
      const locale = new Intl.Locale(tag.replaceAll('_', '-'));
      if (locale.language === 'zh') return locale.maximize().script === 'Hant' ? 'zh-Hant' : 'zh-Hans';
      if (locale.language === 'en' || locale.language === 'ja') return locale.language;
    } catch { /* Skip invalid or unrecognized browser preferences. */ }
  }
  return 'en';
}

// The original desktop uses stable identifiers for its string table and English
// for inline text. Map both forms to the same translation in the new languages.
const inline: Record<'ja' | 'zh-Hant', Record<string, string>> = { ja: japanese, 'zh-Hant': traditional };
function keyed(messages: Record<string, string>) {
  return Object.fromEntries(Object.entries(en).map(([id, english]) => [id, messages[english] ?? english]));
}

void i18next.use(initReactI18next).init({
  resources: {
    en: { translation: en }, 'zh-Hans': { translation: simplified },
    'zh-Hant': { translation: keyed(traditional) }, ja: { translation: keyed(japanese) },
  },
  lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false },
  returnEmptyString: false, keySeparator: false, nsSeparator: false,
});

export function setLanguage(setting: LanguageSetting) {
  const lng = resolveLanguage(setting, typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : []);
  if (i18next.language !== lng) void i18next.changeLanguage(lng);
  document.documentElement.lang = lng;
}

export const t = (key: StringKey): string => i18next.t(key);
export function tz(english: string, chinese: string, values?: Record<string,string|number>): string {
  const language=i18next.language;
  const message=language==='zh-Hans' ? chinese : language==='ja' || language==='zh-Hant' ? inline[language][english] ?? english : english;
  return values ? message.replace(/\{(\w+)\}/g,(token,key)=>Object.hasOwn(values,key) ? String(values[key]) : token) : message;
}
export const isChinese = () => i18next.language.startsWith('zh');

export function useI18n() {
  const { i18n } = useTranslation();
  return { t, tz, lang: i18n.language };
}

export default i18next;
