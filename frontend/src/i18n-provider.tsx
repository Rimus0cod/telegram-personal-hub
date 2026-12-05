import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  formatDate as formatDateFor,
  formatNumber as formatNumberFor,
  initialLanguage,
  saveLanguage,
  translate,
  type Language,
} from './i18n';

type Translate = (source: string, vars?: Record<string, string | number>) => string;

export interface I18nValue {
  language: Language;
  setLanguage: (language: Language) => void;
  t: Translate;
  formatDate: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children, initial }: { children: ReactNode; initial?: Language }) {
  const [language, setLanguageState] = useState<Language>(() => initial ?? initialLanguage());

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
    saveLanguage(next);
  }, []);

  useEffect(() => {
    try {
      document.documentElement.lang = language;
    } catch {
      // Non-browser environments (tests) may not have a document.
    }
  }, [language]);

  const value = useMemo<I18nValue>(
    () => ({
      language,
      setLanguage,
      t: (source, vars) => translate(language, source, vars),
      formatDate: (value, options) => formatDateFor(language, value, options),
      formatNumber: (value, options) => formatNumberFor(language, value, options),
    }),
    [language, setLanguage],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used within I18nProvider');
  return context;
}
