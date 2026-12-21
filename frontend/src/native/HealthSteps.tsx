import { registerPlugin } from '@capacitor/core';
import { useEffect, useRef, useState } from 'react';
import { Footprints, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n-provider';

type Status={state:'on'|'off'|'unavailable'|'denied'|'error';count?:number};
type Operation='today'|'connect'|'disconnect';
const bridge=registerPlugin<Record<Operation,(request:{owner:number})=>Promise<Status>>&{
  settings():Promise<void>;
}>('HealthSteps');

// Keep step totals out of local storage, query persistence, widget data and network requests.
export default function HealthSteps({owner,profile=false,day,goal}:{owner:number;profile?:boolean;day:string;goal?:number}) {
  const {t,formatNumber}=useI18n();
  const [status,setStatus]=useState<Status>();
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  const version=useRef(0);
  async function read(operation:Operation) {
    if(pending.current)return;
    pending.current=true;
    const token=++version.current;
    setBusy(true);
    try {
      const response=await bridge[operation]({owner});
      if(token===version.current)setStatus(response);
    } catch {
      if(token===version.current)setStatus({state:'error'});
    } finally {
      if(token===version.current){pending.current=false;setBusy(false)}
    }
  }
  useEffect(()=>{
    const refresh=()=>{
      if(document.visibilityState==='visible')void read('today');
      else setStatus(undefined);
    };
    refresh();
    document.addEventListener('visibilitychange',refresh);
    return ()=>{
      version.current++;pending.current=false;
      document.removeEventListener('visibilitychange',refresh);
    };
  },[owner,day]);
  if(!profile){
    if(status?.state!=='on')return null;
    return <section className={goal?'daily-steps':'hub-panel steps-today'}>
      <div className="hub-row">
      <b><Footprints size={18}/>{t('Шаги')}</b>
      <button type="button" disabled={busy} className="secondary-button" aria-label={t('Обновить шаги')}
        onClick={()=>void read('today')}>
        {status.count===undefined?t('Нет данных'):<span>{formatNumber(status.count)}</span>}
        {goal&&status.count!==undefined&&<span className="daily-target">/ {formatNumber(goal)}</span>}
        <RefreshCw size={15} className={busy?'spin':''}/>
      </button>
      </div>
      {goal&&status.count!==undefined&&<progress aria-label={t('Шаги')} max={goal} value={Math.min(goal,status.count)}/>}
    </section>;
  }
  const on=status?.state==='on'||status?.state==='error';
  return <section className="hub-panel health-settings">
    <b><Footprints size={18}/>Health Connect</b>
    {status?.state==='unavailable'?<small>{t('Нужен Health Connect на Android 14 или новее')}</small>:<>
      <small>{t('Только шаги за сегодня. Данные остаются на телефоне.')}</small>
      {status?.state==='denied'&&<small role="status">{t('Нет разрешения на чтение шагов')}</small>}
      {status?.state==='error'&&<small role="alert">{t('Не удалось прочитать шаги')}</small>}
      <div className="hub-row">
        <button type="button" className="secondary-button" disabled={busy} onClick={()=>void read(on?'disconnect':'connect')}>
          {on?t('Отключить'):t('Подключить')}
        </button>
        <button type="button" className="secondary-button" disabled={busy}
          onClick={()=>void bridge.settings().catch(()=>setStatus({state:'error'}))}>{t('Разрешения')}</button>
      </div>
    </>}
  </section>;
}
