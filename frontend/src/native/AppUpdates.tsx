import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';
import { Download, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../api/client';
import { useI18n } from '../i18n-provider';

type Release = {code:number; version:string; size:number; sha256:string};
type Phase = 'checking'|'current'|'downloading'|'available'|'ready'|'installing'|'permission'|'error';
const updates = registerPlugin<{
  prepare(data:Release & {automatic:boolean}):Promise<{ready:boolean}>;
  install(data:Release):Promise<{settings:boolean}>;
  clear():Promise<void>;
}>('AppUpdates');
const HOUR = 3600000;

export default function AppUpdates({screen, blocked}:{screen:string; blocked:boolean}) {
  const {t,formatNumber} = useI18n();
  const [version,setVersion] = useState('');
  const [release,setRelease] = useState<Release>();
  const [phase,setPhase] = useState<Phase>('checking');
  const [dismissed,setDismissed] = useState<number>();
  const nextCheck = useRef(0);
  const busy = useRef(false);
  const active = useRef(false);

  const check = useCallback(async (automatic:boolean, force=false) => {
    if (!active.current || busy.current || (!force && automatic && Date.now() < nextCheck.current)) return;
    busy.current = true;
    setPhase('checking');
    try {
      const info = await App.getInfo();
      setVersion(info.version);
      const latest = await request<Release>('/android/latest',{cache:'no-store'});
      if (!active.current) return;
      if (!Number.isSafeInteger(latest.code) || !Number.isSafeInteger(Number(info.build))) throw Error();
      if (latest.code <= Number(info.build)) {
        setRelease(undefined);
        setPhase('current');
        await updates.clear();
        nextCheck.current = Date.now() + 6*HOUR;
        return;
      }
      setRelease(latest);
      setPhase('downloading');
      const {ready} = await updates.prepare({...latest,automatic});
      setPhase(ready?'ready':'available');
      nextCheck.current = Date.now() + (ready ? 6*HOUR : 0);
    } catch {
      setPhase('error');
      nextCheck.current = Date.now() + 60000;
    } finally {
      busy.current = false;
    }
  },[]);

  useEffect(()=>{
    if (blocked) return;
    active.current = true;
    const resume = () => {
      if (document.visibilityState === 'visible') void check(true);
    };
    resume();
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    const timer = window.setInterval(resume,6*HOUR);
    return ()=>{
      active.current = false;
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('online',resume);
      window.clearInterval(timer);
    };
  },[blocked,check]);

  async function install() {
    if (!active.current || !release || busy.current) return;
    busy.current = true;
    setPhase('installing');
    try {
      const {settings} = await updates.install(release);
      setPhase(settings?'permission':'ready');
    } catch {
      setPhase('error');
      nextCheck.current = 0;
    } finally {
      busy.current = false;
    }
  }

  const profile = screen === 'profile';
  const ready = phase === 'ready' || phase === 'permission';
  if (!profile && (screen !== 'home' || blocked || !release || dismissed === release.code)) return null;

  const status = blocked ? t('Проверим обновления после тренировки')
    : phase === 'checking' ? t('Проверяем версию…')
    : phase === 'current' ? t('Установлена последняя версия')
    : phase === 'downloading' ? t('Скачиваем и проверяем файл…')
    : phase === 'available' ? t('Автозагрузка по Wi-Fi. Можно скачать сейчас.')
    : phase === 'permission' ? t('Разреши установку из Personal Hub в Android и снова нажми «Установить».')
    : phase === 'error' ? t('Не удалось проверить обновление. Попробуй ещё раз.')
    : t('Обновление готово к установке');

  return <section className="hub-panel app-update">
    <div className="hub-row">
      <b><Download size={18}/>{t('Обновления')}{version && ' · '+version}</b>
      {!profile && <button type="button" className="icon" aria-label={t('Позже')}
        onClick={()=>setDismissed(release?.code)}><X size={17}/></button>}
    </div>
    {!blocked && release && <small>{t('Версия {version} · {size} МБ',{
      version:release.version,size:formatNumber(release.size/1048576,{maximumFractionDigits:1})})}</small>}
    <small role="status">{status}</small>
    {!blocked && <div className="hub-row">
      {(profile || phase==='error') && <button className="secondary-button" type="button"
        disabled={['checking','installing','downloading'].includes(phase)} onClick={()=>void check(true, true)}>
        <RefreshCw size={15} className={phase==='checking'?'spin':''}/>{t('Проверить')}
      </button>}
      {ready && <button type="button" className="primary-button" onClick={()=>void install()}>{t('Установить')}</button>}
      {phase==='available' && <button type="button" className="primary-button" onClick={()=>void check(false)}>{t('Скачать')}</button>}
    </div>}
  </section>;
}
