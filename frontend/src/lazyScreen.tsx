import { lazy, Suspense, type ComponentType } from 'react';
import { useI18n } from './i18n-provider';

// A tab may be opened after a deploy has replaced the old hashed assets.
// Keep navigation available and leave reloading to the user.
function LoadError() {
  const { t } = useI18n();
  return (
    <div role="alert">
      <p>{t('Не удалось загрузить данные')}</p>
      <button onClick={() => window.location.reload()}>{t('Обновить страницу')}</button>
    </div>
  );
}

export function lazyScreen<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() => load().catch(() => ({ default: LoadError })));
}

export function Deferred({children}: {children: React.ReactNode}) {
  const { t } = useI18n();
  return <Suspense fallback={<span role="status">{t('Загрузка…')}</span>}>{children}</Suspense>;
}
