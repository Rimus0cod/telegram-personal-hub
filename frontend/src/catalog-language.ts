export type CatalogLanguage = 'ru' | 'uk';

// The interface itself only ships Russian and Ukrainian copy, so an English
// device or Telegram locale must not switch the catalog to English names.
const SUPPORTED_LANGUAGES = new Set<CatalogLanguage>(['ru', 'uk']);

export function resolveCatalogLanguage(
  telegramLanguage?: unknown,
  browserLanguage?: unknown,
): CatalogLanguage {
  for (const value of [telegramLanguage, browserLanguage]) {
    const language = String(value ?? '')
      .trim()
      .replaceAll('_', '-')
      .split('-')[0]
      .toLowerCase();
    if (SUPPORTED_LANGUAGES.has(language as CatalogLanguage)) {
      return language as CatalogLanguage;
    }
  }
  return 'ru';
}

export function getCatalogLanguage(): CatalogLanguage {
  const telegramLanguage = (window as any).Telegram?.WebApp?.initDataUnsafe?.user?.language_code;
  return resolveCatalogLanguage(telegramLanguage, navigator.language);
}
