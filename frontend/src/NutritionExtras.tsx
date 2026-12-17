import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartColumn, Star } from 'lucide-react';
import { enrichFood, type CatalogFoodItem as Food } from './food-catalog';
import { useI18n } from './i18n-provider';
import { request } from './api/client';

type Favorite = Pick<Food,'name'|'type'|'kcal'|'p'|'c'|'f'> & {id:number;grams:number};
type Entry = { day:string; calories:number; protein:number|null; carbs:number|null; fat:number|null };
const round=(n:number)=>Math.round(n*10000)/10000;
const macro=(v:number|null)=>v===null?null:round(v);
function identity(food:Pick<Favorite,'name'|'kcal'|'p'|'c'|'f'>) {
  return JSON.stringify([food.name.trim().toLowerCase(),round(food.kcal),macro(food.p),macro(food.c),macro(food.f)]);
}

export function mealFood(meal:Entry&{id:number;name:string;serving_grams:number}) {
  const ratio=100/meal.serving_grams;
  const per100=(v:number|null)=>v===null?null:round(v*ratio);
  return enrichFood({id:'meal:'+meal.id, type:'prepared_meal',category:'Недавние',name:meal.name,
    kcal:round(meal.calories*ratio),p:per100(meal.protein),c:per100(meal.carbs),f:per100(meal.fat)});
}

export function useFavorites(enabled:boolean) {
  const {t}=useI18n();
  const qc=useQueryClient();
  const queryKey=['food-favorites'];
  const query=useQuery({queryKey, enabled,retry:false,queryFn:({signal})=>request<Favorite[]>('/nutrition/favorites',{signal})});
  const items=useMemo(()=>query.data?.map(row=>enrichFood({...row,id:'favorite:'+row.id,
    category:'Избранное',source:'favorite',servingSize:row.grams,servingUnit:'g'}))??[],[query.data]);
  const change=useMutation({
    mutationFn:({id,food,grams}:{id?:number;food:Food;grams:number})=>id
      ?request('/nutrition/favorites/'+id,{method:'DELETE'})
      :request('/nutrition/favorites',{method:'PUT',body:JSON.stringify({
        name:food.name.trim(),type:food.type,grams,kcal:round(food.kcal),p:macro(food.p),c:macro(food.c),f:macro(food.f),
      })}),
    onSuccess:()=>qc.invalidateQueries({queryKey}),
  });
  function star(food:Food,grams:number) {
    const id=query.data?.find(row=>identity(row)===identity(food))?.id;
    return <button type="button" className="food-star" aria-pressed={!!id}
      disabled={!query.isSuccess||change.isPending||(!id&&(!Number.isInteger(grams)||grams<1||grams>10000))}
      aria-label={(id?t('Убрать из избранного'):t('В избранное'))+' · '+food.name}
      onClick={()=>change.mutate({id,food,grams})}>
      <Star size={18} fill={id?'currentColor':'none'}/>
    </button>;
  }
  const error=query.isError||change.isError?<div role="alert" className="fav-warning">
    {t('Не удалось обновить избранное')}
    <button type="button" onClick={()=>{change.reset();void query.refetch()}}>{t('Обновить')}</button>
  </div>:null;
  return {items,star,error,loading:query.isLoading};
}

export function weekSummary(meals:Entry[]) {
  const days=new Set(meals.map(m=>m.day)).size;
  function mean(key:'protein'|'carbs'|'fat'|'calories'){
    const partial=meals.some(m=>m[key]===null);
    const value=meals.reduce((sum,m)=>sum+(m[key]??0),0);
    return {partial,value:days?Math.round(value/days):0};
  }
  return {days,calories:mean('calories'),protein:mean('protein'),fat:mean('fat'),carbs:mean('carbs')};
}

export function FoodWeek({meals,dates,selected,select,target}:{
  meals:Entry[];dates:{key:string;label:string}[];selected:string;select:(day:string)=>void;target:number;
}){
  const {t}=useI18n();
  const summary=weekSummary(meals);
  if(!summary.days)return null;
  const daily=dates.map(({key,label})=>{
    const rows=meals.filter(m=>m.day===key);
    return {key,label,kcal:rows.length?rows.reduce((n,m)=>n+m.calories,0):null};
  });
  const peak=Math.max(1,target,...daily.map(d=>d.kcal??0));
  return <details className="settings-panel food-week">
    <summary><ChartColumn size={16}/>{t('За неделю')}<span>{summary.days}/7 · {summary.calories.value} {t('ккал')}</span></summary>
    <div className="food-week-bars">
      {daily.map(d=><button key={d.key} aria-pressed={selected===d.key} onClick={()=>select(d.key)}>
        <b>{d.kcal??'–'}</b><i style={{height:Math.max(3,58*(d.kcal??0)/peak),opacity:d.kcal===null ? .22 : 1}}/>{d.label}
      </button>)}
    </div>
    <small>{t('В среднем за дни с записями')}</small>
    <div className="week-means">{([['Белки',summary.protein],['Жиры',summary.fat],['Углеводы',summary.carbs]] as const)
      .map(([label,m])=><span key={label}>{t(label)} <b>{m.partial?'≥':''}{m.value} {t('г')}</b></span>)}</div>
    {[summary.protein,summary.fat,summary.carbs].some(m=>m.partial)&&<small>{t('Часть данных о БЖУ неизвестна')}</small>}
  </details>;
}
