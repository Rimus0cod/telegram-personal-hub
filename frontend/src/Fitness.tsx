import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Droplets, Flame, Scale, Trophy, Plus, Pencil } from 'lucide-react';
import { useI18n } from './i18n-provider';
import { foodWidget, localDay } from './native/homeWidgets';
import { request } from './api/client';

type Weight = {day:string;grams:number};
type Water = {day:string;ml:number};
type NutritionDay = {day:string;calories:number;protein:number|null;carbs:number|null;fat:number|null;partial_macros:boolean};
type StreakData = {current_streak:number;best_streak:number;active_today:boolean};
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

function LoadingSkeleton({lines=2,tall=false}:{lines?:number;tall?:boolean}){
  const {t}=useI18n();
  return <div className={`skeleton-block ${tall?'is-tall':''}`} role="status" aria-busy="true" aria-label={t('Загрузка…')}>
    {Array.from({length:lines},(_,i)=><span key={i} className="skeleton-line"/>)}
  </div>;
}

function Retry({retry}:{retry:()=>void}){
  const {t}=useI18n();
  return <div className="hub-row" role="alert"><span>{t('Не удалось загрузить данные')}</span>
    <button type="button" className="secondary-button" onClick={retry}>{t('Повторить')}</button></div>;
}

export function TodayStreak({day}:{day:string}){
  const {t,formatNumber:num}=useI18n();
  const streak=useQuery({
    queryKey:['progress','streak',day],
    retry:false,
    queryFn:({signal})=>request<StreakData>('/progress/streak?day='+day,{signal}),
  });
  const data=streak.data;
  if(!data||data.current_streak<1)return null;
  return <div className={`streak-pill ${data.active_today?'active':''}`}>
    <Flame size={15} aria-hidden="true"/>
    <span>{t('Серия: {n} дн.',{n:num(data.current_streak)})}</span>
    {data.best_streak>data.current_streak&&<small>{t('Рекорд: {n}',{n:num(data.best_streak)})}</small>}
  </div>;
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
    <LoadingSkeleton lines={3} tall/>}</section>;
  const ratio=Math.min(1,data.calories/data.goal);
  const balance=Math.round(data.goal-data.calories);
  return <button type="button" className="hub-panel day-food" onClick={onOpen}>
    <div className="hub-row"><b><Flame size={18}/>{t('Питание')}</b><ChevronRight size={18}/></div>
    <div className="day-energy">
      <svg width="96" height="96" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="44" />
        <circle cx="50" cy="50" r="44" pathLength="1" strokeDasharray={ratio+' 1'} transform="rotate(-90 50 50)" opacity={ratio?1:0}/>
        <text x="50" y="51" dominantBaseline="middle" textAnchor="middle">{Math.round(ratio*100)}%</text>
      </svg>
      <div><strong>{num(Math.round(data.calories))}</strong>
        <span>{t('из {target} ккал',{target:num(data.goal)})}</span>
        <small>{balance===0?t('Цель достигнута'):balance>0
          ?t('Осталось {n} ккал',{n:num(balance)})
          :t('Сверх цели {n} ккал',{n:num(-balance)})}</small>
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
    onSuccess:async()=>{await client.invalidateQueries({queryKey:['progress','weight']});void client.invalidateQueries({queryKey:['progress','streak']});setDraft(null)},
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
      {draft===null&&weights.isSuccess&&<button type="button" className="secondary-button" onClick={()=>{save.reset();setDraft(current?String(last.grams/1000):'')}}>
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
  const [period,setPeriod]=useState<7|14|31>(31);
  const weights=useWeights();
  const water=useQuery({queryKey:['progress','water'],retry:false,queryFn:({signal})=>request<Water[]>('/progress/water',{signal})});
  const nutrition=useQuery({queryKey:['progress','nutrition'],retry:false,queryFn:({signal})=>request<NutritionDay[]>('/progress/nutrition',{signal})});
  const me=useQuery({queryKey:['me'],retry:false,queryFn:({signal})=>request<{water_target_ml?:number;calorie_target?:number}>('/auth/me',{signal})});
  const training=useQuery({queryKey:['workouts','sessions','history','progress',day],retry:false,
    queryFn:({signal})=>request<Training>('/progress/training',{signal})});
  const start=shift(day,-(period-1));
  const days=Array.from({length:period},(_,i)=>shift(start,i));
  const sessions=training.data?.sessions.filter(s=>days.includes(localDay(new Date(s.finished))))??[];
  const buckets=period===7
    ?days.map(d=>({key:d,count:sessions.filter(s=>localDay(new Date(s.finished))===d).length,label:formatDate(new Date(d+'T12:00:00'),{weekday:'short'})}))
    :period===14
      ?Array.from({length:7},(_,i)=>{const slice=days.slice(i*2,i*2+2);return {key:slice[0],count:sessions.filter(s=>slice.includes(localDay(new Date(s.finished)))).length,label:formatDate(new Date(slice[0]+'T12:00:00'),{day:'numeric',month:'short'})}})
      :Array.from({length:4},(_,i)=>{const slice=days.slice(i*7,Math.min(days.length,i*7+7+(i===3?3:0)));return {key:slice[0],count:sessions.filter(s=>slice.includes(localDay(new Date(s.finished)))).length,label:formatDate(new Date(slice[0]+'T12:00:00'),{day:'numeric',month:'short'})}});
  const waterTarget=me.data?.water_target_ml||2200;
  const waterMap=new Map((water.data??[]).map(item=>[item.day,item.ml]));
  const waterDays=days.map(d=>({day:d,ml:waterMap.get(d)??0}));
  const waterLogged=waterDays.filter(item=>item.ml>0);
  const waterAvg=waterLogged.length?waterLogged.reduce((s,item)=>s+item.ml,0)/waterLogged.length:0;
  const waterPeak=Math.max(1,waterTarget,...waterDays.map(item=>item.ml));
  const calorieTarget=me.data?.calorie_target||2000;
  const calMap=new Map((nutrition.data??[]).map(item=>[item.day,item]));
  const calDays=days.map(d=>{const row=calMap.get(d);return {day:d,calories:row?.calories??0,protein:row?.protein??null,carbs:row?.carbs??null,fat:row?.fat??null,partial_macros:row?.partial_macros??false}});
  const calLogged=calDays.filter(item=>item.calories>0);
  const kcalAvg=calLogged.length?calLogged.reduce((s,item)=>s+item.calories,0)/calLogged.length:0;
  const calPeak=Math.max(1,calorieTarget,...calDays.map(item=>item.calories));
  const avgMacro=(key:'protein'|'carbs'|'fat')=>{
    const vals=calLogged.map(item=>item[key]).filter((v):v is number=>v!==null);
    return vals.length?Math.round(vals.reduce((s,v)=>s+v,0)/vals.length):null;
  };
  const avgP=avgMacro('protein'),avgF=avgMacro('fat'),avgC=avgMacro('carbs');
  const hasPartialMacros=calLogged.some(item=>item.partial_macros);
  const macroPrefix=hasPartialMacros?'≥':'';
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
    <div className="segmented" role="group" aria-label={t('Период')}>
      {([7,14,31] as const).map(p=><button type="button" key={p} className={period===p?'active':''} aria-pressed={period===p} onClick={()=>setPeriod(p)}>{t('{n} дн.',{n:p})}</button>)}
    </div>
    <div className="hub-row period"><b>{t('Последние {n} дней',{n:period})}</b><small>{short(start)} – {short(day)}</small></div>
    <section className="hub-panel">
      <div className="hub-row"><b>{t('Тренировки')}</b>{training.data&&<span>{sessions.length} · {num(Math.round(sessions.reduce((sum,s)=>sum+(s.seconds??0),0)/60))} {t('мин')}</span>}</div>
      {training.isError?<Retry retry={()=>void training.refetch()}/>:training.isLoading?<LoadingSkeleton lines={2}/>:
        !sessions.length?<p>{t('Нет завершённых тренировок за этот период')}</p>:
        <div className="training-bars" style={{gridTemplateColumns:`repeat(${buckets.length},minmax(0,1fr))`}}>{buckets.map(b=><div key={b.key}>
          <b>{b.count}</b><i style={{height:Math.max(3,68*b.count/Math.max(1,...buckets.map(item=>item.count)))}}/><small>{b.label}</small>
        </div>)}</div>}
    </section>
    <section className="hub-panel">
      <div className="hub-row"><b><Droplets size={18}/>{t('Вода')}</b>{water.data&&<span>{waterLogged.length?`${(waterAvg/1000).toFixed(1)} ${t('л/день')}`:`${(waterTarget/1000).toFixed(1)} ${t('л')}`}</span>}</div>
      {water.isError?<Retry retry={()=>void water.refetch()}/>:water.isLoading?<LoadingSkeleton lines={2}/>:
        !waterLogged.length?<p>{t('Нет записей воды за этот период')}</p>:
        <>
          <div className="water-plot" style={{gridTemplateColumns:`repeat(${waterDays.length},minmax(0,1fr))`}} aria-label={t('График воды')}>
            {waterDays.map(item=><i key={item.day} title={`${short(item.day)}: ${(item.ml/1000).toFixed(1)} ${t('л')}`} style={{height:Math.max(2,64*item.ml/waterPeak),opacity:item.ml?1:0.2}}/>)}
          </div>
          <div className="hub-row"><small>{short(start)}</small><small>{t('Дней с водой: {done} из {total}',{done:waterLogged.length,total:period})}</small><small>{short(day)}</small></div>
        </>}
    </section>
    <section className="hub-panel">
      <div className="hub-row"><b><Flame size={18}/>{t('Питание')}</b>{nutrition.data&&<span>{calLogged.length?`${num(Math.round(kcalAvg))} ${t('ккал/день')}`:`${num(calorieTarget)} ${t('ккал')}`}</span>}</div>
      {nutrition.isError?<Retry retry={()=>void nutrition.refetch()}/>:nutrition.isLoading?<LoadingSkeleton lines={2}/>:
        !calLogged.length?<p>{t('Нет записей питания за этот период')}</p>:
        <>
          <div className="water-plot calorie-plot" style={{gridTemplateColumns:`repeat(${calDays.length},minmax(0,1fr))`}} aria-label={t('График калорий')}>
            <span className="calorie-target-line" aria-hidden="true" style={{bottom:`${Math.round(80*calorieTarget/calPeak)}px`}}/>
            {calDays.map(item=><i key={item.day} title={`${short(item.day)}: ${num(item.calories)} ${t('ккал')}`} style={{height:Math.max(2,80*item.calories/calPeak),opacity:item.calories?1:0.2}}/>)}
          </div>
          <div className="progress-macros-row">
            <span>{t('Б')} <b>{avgP===null?t('н/д'):`${macroPrefix}${num(avgP)} ${t('г')}`}</b></span>
            <span>{t('Ж')} <b>{avgF===null?t('н/д'):`${macroPrefix}${num(avgF)} ${t('г')}`}</b></span>
            <span>{t('У')} <b>{avgC===null?t('н/д'):`${macroPrefix}${num(avgC)} ${t('г')}`}</b></span>
          </div>
          {hasPartialMacros&&<small>{t('Часть данных о БЖУ неизвестна')}</small>}
          <div className="hub-row"><small>{short(start)}</small><small>{t('Дней с записями: {done} из {total}',{done:calLogged.length,total:period})}</small><small>{short(day)}</small></div>
        </>}
    </section>
    <section className="hub-panel">
      <div className="hub-row"><b>{t('Вес тела')}</b>{points.length>1&&<span>{delta>0?'+':''}{num(delta)} {t('кг')}</span>}</div>
      {weights.isError?<Retry retry={()=>void weights.refetch()}/>:weights.isLoading?<LoadingSkeleton lines={2}/>:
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
