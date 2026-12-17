import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Flame, Scale, Trophy, Plus, Pencil } from 'lucide-react';
import { useI18n } from './i18n-provider';
import { foodWidget, localDay } from './native/homeWidgets';
import { request } from './api/client';

type Weight = {day:string;grams:number};
type Training = {sessions:{finished:string;seconds:number|null}[];records:{name:string;kg:number}[]};

export function useLocalDay(){
  const [day,setDay]=useState(()=>localDay());
  useEffect(()=>{
    const update=()=>setDay(localDay());
    const timer=setInterval(update,30000);
    document.addEventListener('visibilitychange',update);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update)};
  },[]);
  return day;
}

function Retry({retry}:{retry:()=>void}){
  const {t}=useI18n();
  return <div className="hub-row" role="alert"><span>{t('Не удалось загрузить данные')}</span>
    <button className="secondary-button" onClick={retry}>{t('Повторить')}</button></div>;
}

export function TodayFood({day,profile,profileError,onOpen}:{
  day:string;profile?:Parameters<typeof foodWidget>[1];profileError:boolean;onOpen:()=>void;
}){
  const {t,formatNumber:num}=useI18n();
  const client=useQueryClient();
  const food=useQuery({
    queryKey:['nutrition','widget',profile?.id,day], enabled:!!profile?.id, retry:false,
    queryFn:({signal})=>request<Parameters<typeof foodWidget>[0]>('/nutrition?from='+day+'&to='+day,{signal}),
  });
  const data=food.data&&profile?foodWidget(food.data,profile):null;
  if(!data)return <section className="hub-panel">{food.isError||profileError?
    <Retry retry={()=>{void client.invalidateQueries({queryKey:['me']});void client.invalidateQueries({queryKey:['nutrition']})}}/>:
    <small>{t('Загрузка…')}</small>}</section>;
  const ratio=Math.min(1,data.calories/data.goal);
  return <button className="hub-panel day-food" onClick={onOpen}>
    <div className="hub-row"><b><Flame size={18}/>{t('Питание')}</b><ChevronRight size={18}/></div>
    <div className="day-energy">
      <svg width="96" height="96" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="44" />
        <circle cx="50" cy="50" r="44" pathLength="1" strokeDasharray={ratio+' 1'} transform="rotate(-90 50 50)" opacity={ratio?1:0}/>
        <text x="50" y="51" dominantBaseline="middle" textAnchor="middle">{Math.round(ratio*100)}%</text>
      </svg>
      <div><strong>{num(Math.round(data.calories))}</strong>
        <span>{t('из {target} ккал',{target:num(data.goal)})}</span>
      </div>
    </div>
    <div className="day-macros">
      {([['Белки',data.protein],['Жиры',data.fat],['Углеводы',data.carbs]] as const).map(([label,m])=>
        <div key={label}><span>{t(label)}</span><b>{m.partial?'≥':''}{m.value} <small>/ {m.goal} {t('г')}</small></b>
          <i><i style={{width:Math.min(100,m.value/(m.goal||1)*100)+'%'}}/></i></div>)}
    </div>
    {[data.protein,data.fat,data.carbs].some(m=>m.partial)&&<small>{t('Часть данных о БЖУ неизвестна')}</small>}
  </button>;
}

function useWeights(){
  return useQuery({queryKey:['progress','weight'],retry:false,queryFn:({signal})=>request<Weight[]>('/progress/weight',{signal})});
}

export function Body({day,profile=false}:{day:string;profile?:boolean}){
  const {t,formatDate,formatNumber:num}=useI18n();
  const client=useQueryClient();
  const weights=useWeights();
  const last=weights.data?.[0];
  const [draft,setDraft]=useState<string|null>(null);
  const save=useMutation({
    mutationFn:({date,grams}:{date:string;grams:number})=>request<Weight>('/progress/weight/'+date,{method:'PUT',body:JSON.stringify({grams})}),
    onSuccess:async()=>{await client.invalidateQueries({queryKey:['progress','weight']});setDraft(null)},
  });
  const kg=Number(draft?.replace(',','.'));
  const valid=kg>=1&&kg<=1000&&/^\d{1,4}([.,]\d{1,3})?$/.test(draft??'');
  const current=last?.day===day;
  const value=last?num(last.grams/1000)+' '+t('кг'):'';
  return <section className="hub-panel body-panel">
    <div className="hub-row">
      <div><b><Scale size={18}/>{t('Вес тела')}</b>
        <small>{weights.isLoading?t('Загрузка…'):last?(current?t('Сегодня'):formatDate(new Date(last.day+'T12:00:00'),{day:'numeric',month:'long'})):weights.isSuccess?t('Нет замеров'):''}</small>
      </div>
      {draft===null&&weights.isSuccess&&<button className="secondary-button" onClick={()=>{save.reset();setDraft(current?String(last.grams/1000):'')}}>
        {value||t('Записать')}{current?<Pencil size={15}/>:<Plus size={18}/>}</button>}
    </div>
    {weights.isError&&<Retry retry={()=>void weights.refetch()}/>}
    {draft!==null&&<form onSubmit={e=>{e.preventDefault();if(valid&&!save.isPending)save.mutate({date:day,grams:Math.round(kg*1000)})}}>
      <label>{t('Сегодня')} · {t('кг')}<input autoFocus inputMode="decimal" value={draft} placeholder="72,5" maxLength={8}
        disabled={save.isPending} onChange={e=>setDraft(e.target.value)}/></label>
      {save.isError&&<small role="alert">{t('Не удалось сохранить вес')}</small>}
      <div className="hub-row"><button className="secondary-button" type="button" disabled={save.isPending} onClick={()=>setDraft(null)}>{t('Отмена')}</button>
        <button className="primary-button" disabled={!valid||save.isPending}>{t('Сохранить')}</button></div>
    </form>}
    {profile&&weights.data&&weights.data.length>1&&<details>
      <summary>{t('История замеров')}</summary>
      {weights.data.map(item=><div className="hub-row" key={item.day}><span>{formatDate(new Date(item.day+'T12:00:00'),{day:'numeric',month:'long',year:'numeric'})}</span><b>{num(item.grams/1000)} {t('кг')}</b></div>)}
    </details>}
  </section>;
}

function shift(key:string,days:number){
  const date=new Date(key+'T12:00:00');
  date.setDate(date.getDate()+days);
  return localDay(date);
}

export function Progress({day}:{day:string}){
  const {t,formatDate,formatNumber:num}=useI18n();
  const weights=useWeights();
  const training=useQuery({queryKey:['workouts','sessions','history','progress',day],retry:false,
    queryFn:({signal})=>request<Training>('/progress/training',{signal})});
  const start=shift(day,-27);
  const days=Array.from({length:28},(_,i)=>shift(start,i));
  const sessions=training.data?.sessions.filter(s=>days.includes(localDay(new Date(s.finished))))??[];
  const weeks=Array.from({length:4},(_,i)=>{
    const dates=days.slice(i*7,i*7+7);
    return sessions.filter(s=>dates.includes(localDay(new Date(s.finished)))).length;
  });
  const points=weights.data?.filter(w=>days.includes(w.day)).reverse()??[];
  const values=points.map(w=>w.grams);
  const first=days.indexOf(points[0]?.day);
  const span=Math.max(1,days.indexOf(points.at(-1)?.day??'')-first);
  const x=(point:Weight)=>6+288*(days.indexOf(point.day)-first)/span;
  const min=Math.min(...values);
  const range=Math.max(100,Math.max(...values)-min);
  const short=(day:string)=>formatDate(new Date(day+'T12:00:00'),{day:'numeric',month:'short'});
  const delta=(values[values.length-1]-values[0])/1000;
  return <>
    <div className="hub-row period"><b>{t('Последние 28 дней')}</b><small>{short(start)} – {short(day)}</small></div>
    <section className="hub-panel">
      <div className="hub-row"><b>{t('Тренировки')}</b>{training.data&&<span>{sessions.length} · {num(Math.round(sessions.reduce((sum,s)=>sum+(s.seconds??0),0)/60))} {t('мин')}</span>}</div>
      {training.isError?<Retry retry={()=>void training.refetch()}/>:training.isLoading?<p>{t('Загрузка…')}</p>:
        !sessions.length?<p>{t('Нет завершённых тренировок за этот период')}</p>:
        <div className="training-bars">{weeks.map((n,i)=><div key={i}>
          <b>{n}</b><i style={{height:Math.max(3,68*n/Math.max(...weeks))}}/><small>{short(days[i*7])}</small>
        </div>)}</div>}
    </section>
    <section className="hub-panel">
      <div className="hub-row"><b>{t('Вес тела')}</b>{points.length>1&&<span>{delta>0?'+':''}{num(delta)} {t('кг')}</span>}</div>
      {weights.isError?<Retry retry={()=>void weights.refetch()}/>:weights.isLoading?<p>{t('Загрузка…')}</p>:
        points.length<2?<p>{points.length?num(values[0]/1000)+' '+t('кг')+' · ':''}{t('Для графика нужны два замера за период')}</p>:
        <>
          <svg className="weight-plot" viewBox="0 0 300 84" role="img" aria-label={points.map(w=>short(w.day)+' '+num(w.grams/1000)).join(', ')}>
            <polyline fill="none" stroke="currentColor" strokeWidth="2.5"
              points={points.map(w=>x(w)+','+(74-64*(w.grams-min)/range)).join(' ')}/>
            {points.map(w=><circle key={w.day} cx={x(w)} cy={74-64*(w.grams-min)/range} r={3.5} fill="currentColor"/>)}
          </svg>
          <div className="hub-row">{[points[0],points[points.length-1]].map(w=><small key={w.day}>{short(w.day)} · {num(w.grams/1000)} {t('кг')}</small>)}</div>
        </>}
    </section>
    <section className="hub-panel">
      <b><Trophy size={18}/>{t('Рекорды за всё время')}</b>
      <small>{t('Максимальный вес в рабочем подходе')}</small>
      {training.data?.records.map(r=><div className="hub-row record" key={r.name}><span>{r.name}</span><b>{num(r.kg)} {t('кг')}</b></div>)}
      {training.data&&!training.data.records.length&&<p>{t('Пока нет рекордов')}</p>}
      {training.isError&&<Retry retry={()=>void training.refetch()}/>}
    </section>
  </>;
}
