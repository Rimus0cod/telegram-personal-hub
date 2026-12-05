import {
  en,
  uk,
  validationEn,
  validationRu,
  validationUk,
  type TranslationTable,
} from './i18n-messages';

export type Language = 'uk' | 'ru' | 'en';

export const DEFAULT_LANGUAGE: Language = 'uk';
export const SUPPORTED_LANGUAGES: readonly Language[] = ['uk', 'ru', 'en'];
export const LANGUAGE_STORAGE_KEY = 'hub.language';

/** Native language names; they are intentionally not translated. */
export const LANGUAGE_LABELS: Record<Language, string> = {
  uk: 'Українська',
  ru: 'Русский',
  en: 'English',
};

const TABLES: Record<Language, TranslationTable | null> = { uk, ru: null, en };
const VALIDATION: Record<Language, TranslationTable> = {
  uk: validationUk,
  ru: validationRu,
  en: validationEn,
};

/**
 * Normalize a BCP-47-ish locale tag into a supported language.
 * Returns null for empty or unsupported values so callers can fall back.
 */
export function normalizeLanguage(value: unknown): Language | null {
  if (typeof value !== 'string') return null;
  const primary = value.trim().toLowerCase().replace(/_/g, '-').split('-')[0];
  return primary === 'uk' || primary === 'ru' || primary === 'en' ? primary : null;
}

/**
 * Precedence: an explicitly saved preference wins, then the Telegram user
 * locale, then Ukrainian. Unsupported values never win.
 */
export function resolveLanguage(saved?: unknown, telegram?: unknown): Language {
  return normalizeLanguage(saved) ?? normalizeLanguage(telegram) ?? DEFAULT_LANGUAGE;
}

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadSavedLanguage(storage: Storage | null = safeStorage()): Language | null {
  try {
    return normalizeLanguage(storage?.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveLanguage(language: Language, storage: Storage | null = safeStorage()): void {
  try {
    storage?.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Persistence is best-effort; a blocked storage must not break the UI.
  }
}

export function detectTelegramLanguage(): string | undefined {
  return (globalThis as any)?.Telegram?.WebApp?.initDataUnsafe?.user?.language_code;
}

export function initialLanguage(): Language {
  return resolveLanguage(loadSavedLanguage(), detectTelegramLanguage());
}

/** Translate a Russian source string, with optional `{name}` interpolation. */
export function translate(
  language: Language,
  source: string,
  vars?: Record<string, string | number>,
): string {
  const table = TABLES[language];
  const template =
    VALIDATION[language]?.[source] ??
    (language === 'ru' ? source : table?.[source] ?? source);
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
  );
}

/** Format numeric validation params with the active locale before interpolation. */
export function formatIssueParams(
  language: Language,
  params?: Record<string, string | number>,
): Record<string, string | number> | undefined {
  if (!params) return undefined;
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [
      key,
      typeof value === 'number' ? formatNumber(language, value) : value,
    ]),
  );
}

const LOCALES: Record<Language, string> = { uk: 'uk-UA', ru: 'ru-RU', en: 'en-US' };

export function localeFor(language: Language): string {
  return LOCALES[language];
}

export function formatDate(
  language: Language,
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(localeFor(language), options).format(date);
}

export function formatNumber(
  language: Language,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(localeFor(language), options).format(value);
}

/**
 * Map an API/network error to a short, localized, user-safe message. Raw backend
 * detail stays on the error object for developer diagnostics and is never shown.
 */
export function friendlyError(
  error: unknown,
  t: (source: string, vars?: Record<string, string | number>) => string,
): string {
  const status =
    typeof (error as { status?: unknown })?.status === 'number'
      ? (error as { status: number }).status
      : undefined;
  if (status === 401) return t('Сессия Telegram истекла. Откройте приложение заново через бота.');
  if (status === 403) return t('Нет доступа к этим данным.');
  if (status === 404) return t('Данные не найдены.');
  if (status === 409) return t('Конфликт данных. Обновите страницу и попробуйте снова.');
  if (status === 422) return t('Проверьте введённые данные.');
  if (status !== undefined && status >= 500) return t('Сервер временно недоступен. Попробуйте позже.');
  if (status === undefined) return t('Нет соединения. Проверьте интернет и попробуйте снова.');
  return t('Что-то пошло не так. Попробуйте ещё раз.');
}
