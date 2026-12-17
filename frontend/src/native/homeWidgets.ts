import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { request } from '../api/client';
import { getMobileUserId } from '../api/mobileAuth';
import { getSessionHistory } from '../workout/api';
import { workoutKeys } from '../workout/queryKeys';
import { formatCalendarDate, getTodayCalendarDate, type NextScheduledWorkout } from '../workout/schedule-utils';
import type { SessionDetail, SessionSummary } from '../workout/types';

type Meal = { calories: number; protein: number|null; fat: number|null; carbs: number|null };
type Goals = { id:number; calorie_target:number; protein_target:number; fat_target:number; carbs_target:number };
type Target = 'nutrition' | 'add' | 'workout' | 'history' | 'favorites' | 'progress';
type Navigation = { target:Target; serial:number };
const bridge = registerPlugin<{
  configure():Promise<void>;
  update(data:{owner:number; day:string; food?:object; gym?:object}):Promise<void>;
  addListener(event:'open', fn:(data:{target:Target})=>void):Promise<PluginListenerHandle>;
}>('HomeWidgets');

export const configureWidgets=()=>bridge.configure();

export const localDay = (date = new Date()) => formatCalendarDate(getTodayCalendarDate(date));

export function foodWidget(meals:Meal[], goals:Goals) {
  function total(key:'protein'|'fat'|'carbs', goal:number) {
    return {
      value: Math.round(meals.reduce((sum,m)=>sum+(m[key]??0),0)),
      partial: meals.some(m=>m[key] == null), goal,
    };
  }
  return {
    calories:meals.reduce((sum,m)=>sum+m.calories,0), goal:goals.calorie_target || 2000,
    protein:total('protein',goals.protein_target ?? 120), fat:total('fat',goals.fat_target ?? 70),
    carbs:total('carbs',goals.carbs_target ?? 250),
  };
}

export function activeWidget(session:SessionDetail, selected?:number) {
  const exercises = [...session.exercises].sort((a,b)=>a.sort_order-b.sort_order);
  const sets = exercises.flatMap(ex=>ex.sets);
  const current = exercises.find(ex=>ex.id===selected) ?? exercises.find(ex=>ex.sets.some(s=>!s.completed)) ?? exercises[0];
  return { state:'active', title:current?.exercise_name || session.name,
    done:sets.filter(s=>s.completed).length, total:sets.length };
}

export function scheduleWidget(day:string, recent:SessionSummary|undefined, next:NextScheduledWorkout|null) {
  if (recent?.status==='completed' && recent.finished_at && localDay(new Date(recent.finished_at))===day) {
    return {state:'done',title:recent.name, done:recent.completed_sets,
      volume:Math.round(recent.actual_volume), partial:recent.unknown_actual_sets>0,
      minutes:Math.round((recent.duration_seconds??0)/60)};
  }
  if (!next) return {state:'free',title:'Свободная тренировка'};
  return {state:next.isToday?'plan':'rest', title:next.entry.title||next.entry.template_name||next.programName,
    week:next.week.week_number, date:next.scheduledDate};
}

// The visible gym screen includes drafts that haven't reached the server yet.
let visible: {owner:number; id:number; gym:ReturnType<typeof activeWidget>}|null = null;
const observers = new Set<()=>void>();
function subscribe(fn:()=>void) { observers.add(fn); return ()=>{ observers.delete(fn); }; }
export function useVisibleWorkout(session:SessionDetail, selected?:number) {
  const owner=import.meta.env.MODE==='android'?getMobileUserId():null;
  const snapshot=owner?JSON.stringify(activeWidget(session,selected)):'';
  useEffect(()=>{
    if(!owner)return;
    const value = {owner,id:session.id,gym:JSON.parse(snapshot)};
    visible=value;
    observers.forEach(fn=>fn());
    return ()=>{ if(visible===value){visible=null; observers.forEach(fn=>fn());} };
  },[owner,session.id,snapshot]);
}

export function useHomeWidgets(owner:number|null, profile:Goals|undefined,
  active:SessionDetail|null|undefined, next:NextScheduledWorkout|null, scheduleReady:boolean,
  navigate:(target:Target)=>void) {
  const [day,setDay]=useState(()=>localDay());
  const [navigation,setNavigation]=useState<Navigation|null>(null);
  useEffect(()=>{
    if(navigation)setNavigation(null);
  },[navigation]);
  const qc=useQueryClient();
  const local=useSyncExternalStore(subscribe,()=>visible);
  const enabled=Boolean(owner && profile?.id===owner);
  useEffect(()=>{
    if (!owner) { setNavigation(null); return; }
    const refresh=()=>{
      setDay(localDay());
      if(document.visibilityState==='visible'){
        void qc.invalidateQueries({queryKey:['workouts','sessions','history']});
        void qc.invalidateQueries({queryKey:workoutKeys.programs.all()});
      }
    };
    refresh();
    const timer=setInterval(()=>setDay(localDay()),30000);
    document.addEventListener('visibilitychange',refresh);
    let disposed=false;
    const listener=bridge.addListener('open',({target})=>{
      if(disposed||owner!==getMobileUserId())return;
      setDay(localDay());
      setNavigation(old=>({target,serial:(old?.serial??0)+1}));
      navigate(target);
    });
    return ()=>{
      disposed=true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange',refresh);
      void listener.then(h=>h.remove()).catch(()=>undefined);
    };
  },[owner,qc,navigate]);
  const meals=useQuery({
    queryKey:['nutrition','widget',owner,day], enabled, retry:false,
    queryFn:({signal})=>request<Meal[]>('/nutrition?from='+day+'&to='+day,{signal}),
  });
  const filters={status:'completed' as const, limit:1};
  const history=useQuery({
    queryKey:[...workoutKeys.sessions.history(filters),'widget',owner,day],
    queryFn:({signal})=>getSessionHistory(filters,signal), enabled:enabled && active===null, retry:false,
  });
  const food=enabled&&profile&&meals.data?foodWidget(meals.data,profile):undefined;
  const gym=!enabled?undefined:active?(local?.id===active.id && local.owner===owner?local.gym:activeWidget(active))
    :active===null?(history.data&&scheduleReady?scheduleWidget(day,history.data.items[0],next):{state:'refresh'}):undefined;
  const payload=enabled&&owner&&(food||gym)?JSON.stringify({owner,day,food,gym}):'';
  useEffect(()=>{
    if(payload && owner===getMobileUserId())void bridge.update(JSON.parse(payload)).catch(()=>undefined);
  },[payload,owner]);
  return navigation;
}
