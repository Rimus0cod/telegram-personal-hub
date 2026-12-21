import { useEffect, useState } from 'react';
import { Droplet, SlidersHorizontal, Undo2 } from 'lucide-react';
import HealthSteps from './native/HealthSteps';
import { useI18n } from './i18n-provider';

type Goals = {water:number; steps:number};
type Activity = {goals:Goals; drinks:number[]};

function valid(n:number, max:number) {
  return Number.isSafeInteger(n) && n > 0 && n <= max;
}

function load(goalsKey:string, dayKey:string):Activity|null {
  try {
    const goals = JSON.parse(localStorage.getItem(goalsKey) ?? '{"water":2000,"steps":8000}');
    const drinks = JSON.parse(localStorage.getItem(dayKey) ?? '[]');
    if (!valid(goals.water, 20000) || !valid(goals.steps, 100000) ||
        !Array.isArray(drinks) || !drinks.every(n=>valid(n,5000))) return null;
    return {goals, drinks};
  } catch { return null; }
}

// App remounts this view when the authenticated account or local day changes.
export default function DailyActivity({owner,day,android}:{owner:number;day:string;android:boolean}) {
  const {t,formatNumber:num} = useI18n();
  const goalsKey = 'hub.daily.goals.'+owner;
  const dayKey = 'hub.water.'+owner+'.'+day;
  const [data,setData] = useState(()=>load(goalsKey,dayKey));
  const [panel,setPanel] = useState<'goals'|'amount'|null>(null);
  const [error,setError] = useState(false);
  useEffect(()=>{
    const refresh=()=>setData(load(goalsKey,dayKey));
    window.addEventListener('storage',refresh);
    return ()=>window.removeEventListener('storage',refresh);
  },[goalsKey,dayKey]);

  function save(change:Goals|number|'undo') {
    const current=load(goalsKey,dayKey);
    if (!current) { setData(null); return; }
    try {
      if (typeof change==='object') {
        if (!valid(change.water,20000)||!valid(change.steps,100000)) return;
        localStorage.setItem(goalsKey,JSON.stringify(change));
        current.goals=change;
      } else {
        if (change==='undo') current.drinks.pop();
        else if (valid(change,5000)) current.drinks.push(change);
        else return;
        localStorage.setItem(dayKey,JSON.stringify(current.drinks));
      }
      setData(current);
      setError(false);
      setPanel(null);
    } catch { setError(true); }
  }

  const total=data?.drinks.reduce((sum,n)=>sum+n,0)??0;
  const last=data?.drinks.at(-1);
  return <section className="hub-panel daily-activity">
    {data ? <>
      <div className="hub-row">
        <b><Droplet size={18}/>{t('Вода')}</b>
        <output aria-live="polite">{num(total)} <span className="daily-target">/ {num(data.goals.water)} {t('мл')}</span></output>
        <button type="button" className="icon" aria-label={t('Цели дня')} aria-expanded={panel==='goals'}
          onClick={()=>setPanel(panel==='goals'?null:'goals')}><SlidersHorizontal size={18}/></button>
      </div>
      <progress aria-label={t('Вода')} max={data.goals.water} value={Math.min(total,data.goals.water)}/>
      <div className="drink-actions">
        {[250,500].map(n=><button type="button" className="secondary-button" key={n} onClick={()=>save(n)}>+{n} {t('мл')}</button>)}
        <button type="button" className="secondary-button" aria-label={t('Другой объём')} aria-expanded={panel==='amount'}
          onClick={()=>setPanel(panel==='amount'?null:'amount')}>…</button>
        <button type="button" className="icon" disabled={!last} aria-label={t('Убрать последние {amount} мл',{amount:last??0})}
          onClick={()=>save('undo')}><Undo2 size={18}/></button>
      </div>
      {panel&&<form key={panel} onSubmit={event=>{
        event.preventDefault();
        const fields=new FormData(event.currentTarget);
        const water=Number(fields.get('water'));
        save(panel==='amount'?water:{water,steps:android?Number(fields.get('steps')):data.goals.steps});
      }}>
        <label>{panel==='amount'?t('Другой объём')+' ('+t('мл')+')':t('Вода, мл')}
          <input name="water" type="number" inputMode="numeric" required min={1} max={panel==='amount'?5000:20000}
            defaultValue={panel==='goals'?data.goals.water:undefined}/>
        </label>
        {panel==='goals'&&android&&<label>{t('Шаги')}
          <input name="steps" type="number" inputMode="numeric" required min={1} max={100000} defaultValue={data.goals.steps}/>
        </label>}
        <small>{t('Вода и цели сохраняются на этом устройстве.')}</small>
        <div className="hub-row">
          <button type="button" className="secondary-button" onClick={()=>setPanel(null)}>{t('Отмена')}</button>
          <button className="primary-button">{panel==='amount'?t('Добавить'):t('Сохранить')}</button>
        </div>
      </form>}
      {error&&<small role="alert">{t('Не удалось сохранить на устройстве')}</small>}
    </>:<small role="alert">{t('Не удалось прочитать записи на устройстве')}</small>}
    {android&&<HealthSteps owner={owner} day={day} goal={data?.goals.steps}/>}
  </section>;
}
