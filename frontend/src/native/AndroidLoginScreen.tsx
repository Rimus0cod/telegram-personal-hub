import { useCallback, useEffect, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { ExternalLink, Globe, LogIn, RefreshCw, ShieldCheck, X } from 'lucide-react';
import {
  exchangeMobileAuth,
  generatePkcePair,
  pollMobileAuthStatus,
  startMobileAuth,
} from '../api/mobileAuth';
import { LANGUAGE_LABELS, SUPPORTED_LANGUAGES } from '../i18n';
import { useI18n } from '../i18n-provider';

type LoginPhase = 'idle' | 'starting' | 'waiting' | 'exchanging' | 'error';

export default function AndroidLoginScreen() {
  const { t, language, setLanguage } = useI18n();
  const [phase, setPhase] = useState<LoginPhase>('idle');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [botUrl, setBotUrl] = useState<string>('');
  const challengeRef = useRef<{ challengeId: string; verifier: string } | null>(null);
  const pollingRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollingRef.current !== null) {
      window.clearInterval(pollingRef.current);
      pollingRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const checkStatusOnce = useCallback(async () => {
    const active = challengeRef.current;
    if (!active) return;
    try {
      const status = await pollMobileAuthStatus(active.challengeId);
      if (status === 'approved') {
        stopPolling();
        setPhase('exchanging');
        await exchangeMobileAuth(active.challengeId, active.verifier);
        challengeRef.current = null;
      } else if (status === 'denied') {
        stopPolling();
        challengeRef.current = null;
        setPhase('error');
        setErrorMsg(t('Вход отменён в Telegram.'));
      } else if (status === 'expired' || status === 'consumed') {
        stopPolling();
        challengeRef.current = null;
        setPhase('error');
        setErrorMsg(t('Срок действия запроса истёк. Попробуйте снова.'));
      }
    } catch {
      // Transient network error while polling; keep waiting.
    }
  }, [stopPolling, t]);

  useEffect(() => {
    if (phase !== 'waiting') return;
    let disposed = false;
    let handle: { remove: () => Promise<void> } | null = null;

    void CapacitorApp.addListener('appStateChange', (state) => {
      if (!disposed && state.isActive) {
        void checkStatusOnce();
      }
    })
      .then((h) => {
        if (disposed) void h.remove().catch(() => undefined);
        else handle = h;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      if (handle) void handle.remove().catch(() => undefined);
    };
  }, [checkStatusOnce, phase]);

  async function beginLogin() {
    stopPolling();
    setErrorMsg('');
    setPhase('starting');
    try {
      const { verifier, challenge } = await generatePkcePair();
      const started = await startMobileAuth(challenge, 'Android');
      challengeRef.current = { challengeId: started.challengeId, verifier };
      setBotUrl(started.botUrl);
      setPhase('waiting');

      window.open(started.botUrl, '_blank', 'noopener,noreferrer');

      pollingRef.current = window.setInterval(() => {
        void checkStatusOnce();
      }, 2000);
    } catch (err) {
      setPhase('error');
      setErrorMsg(err instanceof Error ? err.message : t('Не удалось начать вход.'));
    }
  }

  function cancelLogin() {
    stopPolling();
    challengeRef.current = null;
    setBotUrl('');
    setPhase('idle');
    setErrorMsg('');
  }

  function cycleLanguage() {
    const idx = SUPPORTED_LANGUAGES.indexOf(language);
    setLanguage(SUPPORTED_LANGUAGES[(idx + 1) % SUPPORTED_LANGUAGES.length]);
  }

  return (
    <main>
      <header>
        <h1>Personal Hub</h1>
        <div className="header-actions">
          <button
            type="button"
            className="lang-toggle"
            onClick={cycleLanguage}
            aria-label={t('Язык: {lang}', { lang: LANGUAGE_LABELS[language] })}
          >
            <Globe size={15} />
            <span>{language.toUpperCase()}</span>
          </button>
        </div>
      </header>

      <section className="login-panel" style={{ marginBottom: 12 }}>
        <ShieldCheck size={34} />
        <div>
          <b>{t('Вход в Personal Hub')}</b>
          <small>
            {t(
              'Войдите через Telegram-бота, чтобы синхронизировать тренировки, заметки, план и питание.',
            )}
          </small>
        </div>
      </section>

      {errorMsg && (
        <section className="error" role="alert" style={{ marginBottom: 12 }}>
          {errorMsg}
        </section>
      )}

      {phase === 'waiting' ? (
        <section className="home-workout-card active" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <div className="home-workout-info">
            <span className="home-workout-badge">
              <RefreshCw size={14} className="spin" />
              {t('Ожидаем подтверждения')}
            </span>
            <b>{t('Подтвердите вход в Telegram-боте')}</b>
            <small>{t('Нажмите «Confirm» в чате с ботом и вернитесь в приложение.')}</small>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            {botUrl && (
              <button
                type="button"
                className="primary-button compact"
                onClick={() => window.open(botUrl, '_blank', 'noopener,noreferrer')}
              >
                <ExternalLink size={14} />
                <span>{t('Открыть Telegram')}</span>
              </button>
            )}
            <button type="button" className="secondary-button compact" onClick={cancelLogin}>
              <X size={14} />
              <span>{t('Отмена')}</span>
            </button>
          </div>
        </section>
      ) : (
        <button
          type="button"
          className="primary-button"
          style={{ width: '100%' }}
          disabled={phase === 'starting' || phase === 'exchanging'}
          onClick={() => void beginLogin()}
        >
          {phase === 'starting' || phase === 'exchanging' ? (
            <RefreshCw size={16} className="spin" />
          ) : (
            <LogIn size={16} />
          )}
          <span>
            {phase === 'exchanging'
              ? t('Завершаем вход…')
              : phase === 'starting'
                ? t('Подключение…')
                : t('Войти через Telegram')}
          </span>
        </button>
      )}
    </main>
  );
}
