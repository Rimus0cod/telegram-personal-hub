import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, Search, Trash2, Utensils, X, ChefHat, Flame, Bookmark, Camera, Barcode, LoaderCircle, Download, Copy, Settings2, Clock3, Droplets, Minus, Mic, Square, ArrowLeftRight } from 'lucide-react';
import {
  allFoods,
  enrichFood,
  uniqueFoods,
  type CatalogFoodItem,
} from './food-catalog';
import { FoodWeek, mealFood, useFavorites } from './NutritionExtras';
import { combineSearchResults, foodSearchMatches } from './food-search';
import { useI18n } from './i18n-provider';
import { formatIssueParams, friendlyError } from './i18n';
import { localizeCategory } from './category-i18n';
import { localizeIngredientUnits } from './diary-units';
import { parseNutrient } from './nutrient-parse';
import { scaleFoodNutrition } from './nutrition-serving';
import PromptDialog from './PromptDialog';
import CustomSelect from './CustomSelect';
import AutoGoalsForm from './AutoGoalsForm';
import { buildCsv } from './csv';
import { upsertWaterCache, type WaterRow } from './api/waterCache';
import { useVoiceAiPreference } from './voiceAiPreference';
import {
  cancelAudioRecordNative,
  canUseNativeAudioRecord,
  shareFileNative,
  startAudioRecordNative,
  stopAudioRecordNative,
} from './native/nativeUtils';
import {
  DEFAULT_MACRO_PERCENTAGES,
  calculateAutoNutritionTargets,
  calculateMacroGrams,
  macroCalories,
  validateMacroPercentages,
  validateNutritionTargets,
  type ActivityLevel,
  type BiologicalSex,
  type MacroPercentages,
  type NutritionGoal,
} from './nutrition-macros';
import type { RequestOptions } from './api/client';
import './nutrition.css';

type Food=CatalogFoodItem;
type Ingredient=Food&{grams:number};
type Meal={id:number,day:string,meal_type:string,name:string,calories:number,protein:number|null,carbs:number|null,fat:number|null,ingredients:string,serving_grams:number};
type SavedRecipe={id:number,name:string,meal_type:string,ingredients:Ingredient[]};
type ParsedItem={query:string;matched:boolean;name:string;meal_type:string;grams:number;calories:number;protein:number|null;carbs:number|null;fat:number|null;kcal_per_100g:number;protein_per_100g:number|null;carbs_per_100g:number|null;fat_per_100g:number|null;source:string;checked:boolean};
type ParsedResult={transcript:string;meal_type:string|null;water_ml:number;items:ParsedItem[]};

const mealTypes=[['breakfast','Завтрак'],['lunch','Обед'],['dinner','Ужин'],['snack','Перекус']];
const monday=(d:Date)=>{const x=new Date(d);x.setHours(0,0,0,0);x.setDate(x.getDate()-((x.getDay()+6)%7));return x};
const iso=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
// Dates are formatted with the active UI language inside the component.
function extractProductCode(raw:string){
 const text=raw.trim();
 const gs1=text.match(/(?:\(\s*01\s*\)|01)(\d{14})/);if(gs1?.[1])return gs1[1];
 try{const url=new URL(text);const match=url.pathname.match(/(?:product|item|gtin|ean)[/=: -]*(\d{8,14})/i)||url.search.match(/(?:gtin|ean|barcode|code)=(\d{8,14})/i);if(match?.[1])return match[1]}catch{}
 const labelled=text.match(/(?:gtin|ean|barcode|product)[^\d]{0,12}(\d{8,14})/i);if(labelled?.[1])return labelled[1];
 if(/^\d{8,14}$/.test(text))return text;
 const candidates=text.match(/\d{8,14}/g)||[];
 return candidates.sort((a,b)=>Math.abs(a.length-13)-Math.abs(b.length-13))[0]||'';
}
function macroProduct(product:any,source='каталоге'):Food|null{
 const n=product?.nutriments||{},kcal=Number(n['energy-kcal_100g']??(Number(n.energy_100g||0)/4.184));
 if(!product||!Number.isFinite(kcal)||kcal<0)return null;
 const name=[product.product_name_ru||product.product_name||product.name,product.brands].filter(Boolean).join(' · ');
 return enrichFood({name:name||product.code||'Продукт по штрихкоду',category:source,kcal:Math.round(kcal),p:Number(n.proteins_100g??product.protein??0),c:Number(n.carbohydrates_100g??product.carbs??0),f:Number(n.fat_100g??product.fat??0),type:'ingredient',source:source==='Каталог пользователей'||source==='Общий каталог'?'community':source==='Каталог'?'catalog':'openfoodfacts',fromCatalog:source==='Каталог',sourceId:product.code?String(product.code):undefined,barcode:product.code?String(product.code):undefined,brand:product.brands||undefined})
}
function mapCatalogItem(item:any):Food|null{
 if(!item)return null;
 const translationStatus=item.translations?.[item.display_language]?.translation_status;
 return enrichFood({id:item.id,name:item.name||item.name_ru||item.name_uk||item.name_original,category:item.category||'Каталог',type:item.type==='prepared_meal'?'prepared_meal':'ingredient',kcal:Number(item.kcal)||0,p:item.protein==null?null:Number(item.protein),c:item.carbs==null?null:Number(item.carbs),f:item.fat==null?null:Number(item.fat),servingSize:Number(item.serving_size)||100,servingUnit:item.serving_unit==='ml'?'ml':item.serving_unit==='piece'?'piece':'g',preparationState:item.preparation_state||undefined,approximate:Boolean(item.approximate),source:item.source||'catalog',sourceId:item.source_id||undefined,barcode:item.barcode||undefined,brand:item.brand||undefined,aliases:item.aliases||[],searchTerms:item.search_terms||[],servings:item.servings||[],fromCatalog:true,translationStatus});
}
async function recognizeNutritionLabel(file:File){ const w=window as any;
 if(!w.Tesseract){await new Promise<void>((resolve,reject)=>{const script=document.createElement('script');script.src='https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';script.onload=()=>resolve();script.onerror=()=>reject(new Error('Не удалось загрузить OCR. Проверьте интернет и введите цифры вручную.'));document.head.appendChild(script)})}
 const result=await w.Tesseract.recognize(file,'ukr+eng');return String(result.data.text||'');
}
function parseNutritionText(text:string){
 const lines=text.toLowerCase().replace(/,/g,'.').split(/\n+/);
 const find=(patterns:RegExp[])=>{for(const line of lines){if(patterns.some(p=>p.test(line))){const match=line.match(/(\d{1,4}(?:\.\d{1,2})?)/);if(match)return Number(match[1])}}return null};
 return {kcal:find([/ккал|kcal|калор|energy|енерг/]),protein:find([/белк|білк|protein|proteins/]),carbs:find([/углев|вуглев|carbohyd|carb/]),fat:find([/жир|fat|lipid/])};
}
export default function Nutrition({request,initData,setNotice,widgetLink,openGoals}:{openGoals?:boolean;request:(path:string,options?:RequestOptions)=>Promise<any>,initData:string,setNotice:(v:string)=>void,widgetLink?:{target:string}|null}){
 const qc=useQueryClient(),today=new Date(),[weekOffset,setWeekOffset]=useState(0),[selected,setSelected]=useState(iso(today)),[target,setTarget]=useState(2000),[proteinTarget,setProteinTarget]=useState(120),[carbsTarget,setCarbsTarget]=useState(250),[fatTarget,setFatTarget]=useState(70),[search,setSearch]=useState(''),[remoteSearch,setRemoteSearch]=useState(''),[foodCategory,setFoodCategory]=useState('Все'),[mealType,setMealType]=useState('lunch'),[ingredients,setIngredients]=useState<Ingredient[]>([]),[grams,setGrams]=useState(100),[composer,setComposer]=useState(false),[mealName,setMealName]=useState(''),[customName,setCustomName]=useState(''),[customKcal,setCustomKcal]=useState(''),[portionDraft,setPortionDraft]=useState<Record<number,string>>({}),[recipePortions,setRecipePortions]=useState<Record<number,string>>({}),[copyDayOpen,setCopyDayOpen]=useState(false),[copyMealType,setCopyMealType]=useState<string|null>(null),[copyDayError,setCopyDayError]=useState('');
 const [macroPercents,setMacroPercents]=useState<MacroPercentages>(DEFAULT_MACRO_PERCENTAGES);
 const [autoMacros,setAutoMacros]=useState(true);
 const [goalMode,setGoalMode]=useState<'manual'|'auto'>('manual');
 const [waterTarget,setWaterTarget]=useState(2200);
 const [bodySex,setBodySex]=useState<BiologicalSex>('male');
 const [bodyAge,setBodyAge]=useState('25');
 const [bodyHeight,setBodyHeight]=useState('175');
 const [bodyWeight,setBodyWeight]=useState('72');
 const [bodyActivity,setBodyActivity]=useState<ActivityLevel>('moderate');
 const [bodyGoal,setBodyGoal]=useState<NutritionGoal>('maintain');
  const favorites=useFavorites(!!initData);
  const [addOpen,setAddOpen]=useState(false);
  const [scannerSheetOpen,setScannerSheetOpen]=useState(false);
  const [voiceSheetOpen,setVoiceSheetOpen]=useState(false);
  const [voiceRecording,setVoiceRecording]=useState(false);
  const [voiceSeconds,setVoiceSeconds]=useState(0);
  const [voiceBusy,setVoiceBusy]=useState(false);
  const [voiceError,setVoiceError]=useState('');
  const [voiceTextInput,setVoiceTextInput]=useState('');
  const { enabled: voiceAiEnabled } = useVoiceAiPreference();
  const [voiceProvider,setVoiceProvider]=useState<'gemini'|'fallback'|'local'>('local');
  const voiceRequest=useRef<AbortController|null>(null);
  const voiceOptions=useQuery({
   queryKey:['nutrition-voice-options'], enabled:voiceSheetOpen&&!!initData, retry:false, staleTime:5*60_000,
   queryFn:()=>request('/nutrition/voice-options') as Promise<{gemini:boolean}>,
  });
  const useCloud=voiceOptions.data?.gemini===true&&voiceAiEnabled;
  const useCloudRef=useRef(useCloud);
  useCloudRef.current=useCloud;
  const [parsedResult,setParsedResult]=useState<ParsedResult|null>(null);
  const [parsedMealType,setParsedMealType]=useState('lunch');
  const [parsedWaterChecked,setParsedWaterChecked]=useState(true);
  const mediaRecorderRef=useRef<MediaRecorder|null>(null);
  const mediaStreamRef=useRef<MediaStream|null>(null);
  const nativeRecordingRef=useRef(false);
  const voiceTimerRef=useRef<number|null>(null);
  const [foodSource,setFoodSource]=useState<'catalog'|'recent'|'favorites'>('catalog');
  const [recentFilter,setRecentFilter]=useState<'frequent'|'recent'|'favorites'|'breakfast'|'lunch'|'dinner'|'snack'>('frequent');
 const [foodTypeFilter,setFoodTypeFilter]=useState<'all'|'prepared_meal'|'ingredient'>('all');
 const [quickFood,setQuickFood]=useState<Food|null>(null);
 useEffect(()=>{localStorage.removeItem('calorie-target')},[]);
 const barcodeField=useRef<HTMLInputElement>(null);
 const barcodeTools=useRef<HTMLDetailsElement>(null);
 const showBarcodeOnOpen=useRef(false);
 const [recipeNotice,setRecipeNotice]=useState('');
 useEffect(()=>{
  if(!composer||!showBarcodeOnOpen.current||!barcodeTools.current)return;
  showBarcodeOnOpen.current=false;
  barcodeTools.current.open=true;
  barcodeField.current?.scrollIntoView({block:'center'});
 },[composer]);
 useEffect(()=>{if(!composer&&!scannerSheetOpen){setScannerOpen(false)}if(!composer){setRecipeNotice('')}},[composer,scannerSheetOpen]);
 const videoRef=useRef<HTMLVideoElement>(null),[scannerOpen,setScannerOpen]=useState(false),[barcode,setBarcode]=useState(''),[barcodeBusy,setBarcodeBusy]=useState(false),[barcodeMessage,setBarcodeMessage]=useState(''),[extraFoods,setExtraFoods]=useState<Food[]>([]),[quickGrams,setQuickGrams]=useState(100);
 const [addProductOpen,setAddProductOpen]=useState(false),[productName,setProductName]=useState(''),[productBrand,setProductBrand]=useState(''),[productMacros,setProductMacros]=useState({kcal:'',protein:'',carbs:'',fat:''}),[nutritionPhoto,setNutritionPhoto]=useState<File|null>(null),[frontPhoto,setFrontPhoto]=useState<File|null>(null),[ocrText,setOcrText]=useState(''),[ocrBusy,setOcrBusy]=useState(false),[personalFormOpen,setPersonalFormOpen]=useState(false),[pfError,setPfError]=useState('');
 const start=monday(today);start.setDate(start.getDate()+weekOffset*7);const fetchStart=new Date(start);fetchStart.setDate(fetchStart.getDate()-1);const end=new Date(start);end.setDate(end.getDate()+6);const days=Array.from({length:7},(_,i)=>{const d=new Date(start);d.setDate(d.getDate()+i);return d});
 const prevDay=iso(new Date(new Date(`${selected}T12:00:00`).getTime()-86400000));
 const data=useQuery({queryKey:['nutrition',iso(start)],queryFn:()=>request(`/nutrition?from=${iso(fetchStart)}&to=${iso(end)}`) as Promise<Meal[]>,enabled:!!initData});
 const profile=useQuery({queryKey:['me'],queryFn:()=>request('/auth/me'),enabled:!!initData});
 const waterQuery=useQuery({queryKey:['progress','water'],queryFn:()=>request('/progress/water') as Promise<WaterRow[]>,enabled:!!initData,retry:false});
 const weightsQuery=useQuery({queryKey:['progress','weight'],queryFn:()=>request('/progress/weight') as Promise<{day:string;grams:number}[]>,enabled:!!initData&&goalMode==='auto',retry:false});
 useEffect(()=>{if(profile.data){setTarget(profile.data.calorie_target||2000);setProteinTarget(profile.data.protein_target||120);setCarbsTarget(profile.data.carbs_target||250);setFatTarget(profile.data.fat_target||70);setWaterTarget(profile.data.water_target_ml||2200)}},[profile.data]);
 useEffect(()=>{const latest=weightsQuery.data?.[0];if(latest)setBodyWeight(String(Math.round(latest.grams/100)/10))},[weightsQuery.data]);
 const invalidateNutritionProgress=()=>{void qc.invalidateQueries({queryKey:['nutrition']});void qc.invalidateQueries({queryKey:['progress','nutrition']});void qc.invalidateQueries({queryKey:['progress','streak']})};
 const addWater=useMutation({mutationFn:(delta_ml:number)=>request(`/progress/water/${selected}/add`,{method:'POST',body:JSON.stringify({delta_ml})}) as Promise<WaterRow>,onSuccess:(res,delta_ml)=>{upsertWaterCache(qc,res);void qc.invalidateQueries({queryKey:['progress','streak']});setNotice(delta_ml>0?t('+{ml} мл воды',{ml:delta_ml}):t('Вода обновлена'))},onError:()=>setNotice(t('Не удалось сохранить воду'))});
 const saveTarget=useMutation({mutationFn:(payload:any)=>request('/auth/preferences',{method:'PATCH',body:JSON.stringify(payload)}),onSuccess:()=>{qc.invalidateQueries({queryKey:['me']});setNotice(t('Цели сохранены'))},onError:(e:any)=>setNotice(t('Не удалось сохранить цели: {error}',{error:friendlyError(e,t)}))});
 const saved=useQuery({queryKey:['nutrition-recipes'],queryFn:()=>request('/nutrition/recipes') as Promise<SavedRecipe[]>,enabled:!!initData});
 useEffect(()=>{const timer=setTimeout(()=>setRemoteSearch(search.trim()),450);return()=>clearTimeout(timer)},[search]);
 const { t, language: uiLanguage, formatDate } = useI18n();
 const fmt=(d:Date,options:Intl.DateTimeFormatOptions)=>formatDate(d,options);
 const machineTranslationLabel=t('Автоперевод');
  const catalogSearch=useQuery({queryKey:['food-catalog-search',remoteSearch,uiLanguage],queryFn:()=>request(`/nutrition/catalog-search?q=${encodeURIComponent(remoteSearch)}&lang=${encodeURIComponent(uiLanguage)}`) as Promise<any[]>,enabled:!!initData&&foodSource==='catalog'&&remoteSearch.length>=2,staleTime:60000,retry:false});
 const catalogItems=useQuery({queryKey:['catalog-items',uiLanguage],queryFn:()=>request(`/nutrition/catalog-items?lang=${encodeURIComponent(uiLanguage)}`) as Promise<{items:any[]}>,enabled:!!initData,staleTime:60000,retry:false});
  const serverSearch=useQuery({queryKey:['catalog-search-db',remoteSearch,uiLanguage],queryFn:()=>request(`/nutrition/catalog/search?q=${encodeURIComponent(remoteSearch)}&lang=${encodeURIComponent(uiLanguage)}&limit=50`) as Promise<{items:any[]}>,enabled:!!initData&&foodSource==='catalog'&&remoteSearch.length>=2,staleTime:30000,retry:false});
 const personalFoodsQuery=useQuery({queryKey:['personal-foods'],queryFn:()=>request('/nutrition/personal-foods') as Promise<any[]>,enabled:!!initData,staleTime:30000,retry:false});
 const serverFoods=useMemo(()=>((serverSearch.data?.items||[]).map(mapCatalogItem).filter(Boolean) as Food[]),[serverSearch.data]);
 const personalFoods=useMemo(()=>((personalFoodsQuery.data||[]).map(mapCatalogItem).filter(Boolean) as Food[]),[personalFoodsQuery.data]);
 const savePersonalFood=useMutation({mutationFn:(payload:any)=>request('/nutrition/personal-foods',{method:'POST',body:JSON.stringify(payload)}),onSuccess:(saved:any)=>{qc.invalidateQueries({queryKey:['personal-foods']});const food=mapCatalogItem(saved);if(food){setExtraFoods(x=>[food,...x.filter(item=>item.name!==food.name)]);setQuickFood(food);setAddOpen(true);setComposer(false);setPersonalFormOpen(false);setScannerOpen(false)}setProductName('');setProductBrand('');setProductMacros({kcal:'',protein:'',carbs:'',fat:''});setNotice(t('Продукт сохранён в «Мои продукты»'))},onError:(e:any)=>setPfError(friendlyError(e,t))});
 const add=useMutation({mutationFn:(meal:any)=>request('/nutrition',{method:'POST',body:JSON.stringify(meal)}),onSuccess:()=>{invalidateNutritionProgress();setComposer(false);setAddOpen(false);setQuickFood(null);setIngredients([]);setMealName('');setSearch('');setNotice(t('Добавлено в дневник'))},onError:(e:any)=>(composer?setRecipeNotice:setNotice)(t('Не удалось сохранить блюдо: {error}',{error:friendlyError(e,t)}))});
 const remove=useMutation({mutationFn:(id:number)=>request(`/nutrition/${id}`,{method:'DELETE'}),onSuccess:()=>invalidateNutritionProgress()});
 const saveSavedRecipe=useMutation({mutationFn:(payload:any)=>request('/nutrition/recipes',{method:'POST',body:JSON.stringify(payload)}),onSuccess:()=>{qc.invalidateQueries({queryKey:['nutrition-recipes']});setRecipeNotice(t('Рецепт сохранён — он появится в «Мои блюда»'))},onError:(e:any)=>setRecipeNotice(t('Не удалось сохранить рецепт: {error}',{error:friendlyError(e,t)}))});
 const deleteSavedRecipe=useMutation({mutationFn:(id:number)=>request(`/nutrition/recipes/${id}`,{method:'DELETE'}),onSuccess:()=>qc.invalidateQueries({queryKey:['nutrition-recipes']})});
 const updatePortion=useMutation({mutationFn:({id,serving_grams}:any)=>request(`/nutrition/${id}`,{method:'PATCH',body:JSON.stringify({serving_grams})}),onSuccess:()=>invalidateNutritionProgress(),onError:()=>setNotice(t('Не удалось сохранить порцию')),onSettled:(_result,_error,{id,serving_grams})=>setPortionDraft(v=>{if(Number(v[id])!==serving_grams)return v;const next={...v};delete next[id];return next})});
 const copyDay=useMutation({mutationFn:({source_day,target_day,meal_type}:{source_day?:string;target_day:string;meal_type?:string|null})=>request('/nutrition/copy-day',{method:'POST',body:JSON.stringify({source_day:source_day||selected,target_day,...(meal_type?{meal_type}:{})})}),onSuccess:(result:any)=>{invalidateNutritionProgress();setNotice(t('Скопировано блюд: {count}',{count:result.copied}));setCopyDayOpen(false);setCopyMealType(null);setCopyDayError('')},onError:(e:any)=>{setCopyDayError(friendlyError(e,t));setNotice(t('Не удалось скопировать день: {error}',{error:friendlyError(e,t)}))}});
 const dayMeals=(data.data||[]).filter(m=>m.day===selected),savedRecipes=saved.data||[];
 const yesterdayRepeatable=mealTypes.filter(([type])=>!dayMeals.some(m=>m.meal_type===type)&&(data.data||[]).some(m=>m.day===prevDay&&m.meal_type===type));
  const dayWaterMl=waterQuery.data?.find(w=>w.day===selected)?.ml??0;
  const recentFoods=useMemo(()=>{
   const counts=new Map<string,number>();
   const mealSets=new Map<string,Set<string>>();
   for(const meal of data.data||[]){
    const key=meal.name.trim().toLocaleLowerCase();
    if(!key)continue;
    counts.set(key,(counts.get(key)||0)+1);
    const set=mealSets.get(key)||new Set<string>();
    set.add(meal.meal_type);
    mealSets.set(key,set);
   }
   const seen=new Set<string>();
   const list=[...(data.data||[])].sort((a,b)=>b.id-a.id).flatMap(meal=>{
    const key=meal.name.trim().toLocaleLowerCase();
    if(!key||seen.has(key))return [];
    seen.add(key);
    const grams=Math.max(1,meal.serving_grams||100),per100=(value:number|null)=>value==null?null:Math.round(value*100/grams*10)/10;
    const food=enrichFood({id:`recent:${meal.id}`,name:meal.name,category:'Недавние',type:'ingredient',kcal:Math.round(meal.calories*100/grams),p:per100(meal.protein),c:per100(meal.carbs),f:per100(meal.fat),source:'recent'});
    return [{food,count:counts.get(key)||1,lastId:meal.id,mealTypes:[...(mealSets.get(key)||[])]}];
   });
   return list;
  },[data.data]);
  const hasSheet=addOpen||composer||personalFormOpen||copyDayOpen||scannerSheetOpen||voiceSheetOpen;
  useEffect(()=>{
   if(!widgetLink || hasSheet || !['nutrition','add','favorites'].includes(widgetLink.target))return;
   setWeekOffset(0);
   setSelected(iso(new Date()));
   if(widgetLink.target!=='nutrition'){setFoodSource(widgetLink.target==='favorites'?'favorites':'catalog');setFoodTypeFilter('all');setFoodCategory('Все');setQuickFood(null);setSearch('');setAddOpen(true)}
  },[widgetLink]);
  useEffect(()=>{if(!hasSheet)return;const previous=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=previous}},[hasSheet]);
 const macroTotal=(values:(number|null)[])=>{let sum=0,incomplete=false;for(const value of values){if(value==null)incomplete=true;else sum+=value}return {value:sum,incomplete}};
 const totals={calories:dayMeals.reduce((s,m)=>s+m.calories,0),protein:macroTotal(dayMeals.map(m=>m.protein)),carbs:macroTotal(dayMeals.map(m=>m.carbs)),fat:macroTotal(dayMeals.map(m=>m.fat))};
 const remoteFoods=useMemo(()=>((catalogSearch.data||[]).map(p=>macroProduct(p,'Open Food Facts')).filter(Boolean) as Food[]),[catalogSearch.data]);
 const dbFoods=useMemo(()=>((catalogItems.data?.items||[]).map(mapCatalogItem).filter(Boolean) as Food[]),[catalogItems.data]);
 const catalogFoods=useMemo(()=>uniqueFoods([...personalFoods,...dbFoods,...extraFoods,...allFoods]),[personalFoods,dbFoods,extraFoods]);
 const foodCategories=useMemo(()=>['Все',...new Set([...remoteFoods,...catalogFoods].filter(f=>foodTypeFilter==='all'||f.type===foodTypeFilter).map(f=>f.category))],[remoteFoods,catalogFoods,foodTypeFilter]);
 const serverSearchActive=remoteSearch.length>=2&&!!serverSearch.data&&!serverSearch.isError&&serverSearch.data.items.length>0;
  const filtered=useMemo(()=>{
   if(foodSource==='favorites')return favorites.items.filter(f=>(foodTypeFilter==='all'||f.type===foodTypeFilter)&&foodSearchMatches(f.name,'',search));
   if(foodSource==='recent'){
    if(recentFilter==='favorites')return favorites.items.filter(f=>(foodTypeFilter==='all'||f.type===foodTypeFilter)&&foodSearchMatches(f.name,'',search));
    let entries=[...recentFoods];
    if(recentFilter==='breakfast'||recentFilter==='lunch'||recentFilter==='dinner'||recentFilter==='snack'){
     entries=entries.filter(item=>item.mealTypes.includes(recentFilter));
    }
    if(recentFilter==='frequent')entries.sort((a,b)=>b.count-a.count||b.lastId-a.lastId);
    else entries.sort((a,b)=>b.lastId-a.lastId);
    return combineSearchResults(false,[],[],entries.map(item=>item.food),[],search).filter(f=>foodTypeFilter==='all'||f.type===foodTypeFilter);
   }
   const sourceFoods=combineSearchResults(serverSearchActive,serverFoods,remoteFoods,catalogFoods,personalFoods,search);
   return sourceFoods.filter(f=>(foodTypeFilter==='all'||f.type===foodTypeFilter)&&(foodCategory==='Все'||f.category===foodCategory));
  },[foodSource,recentFilter,favorites.items,recentFoods,search,serverSearchActive,serverFoods,remoteFoods,catalogFoods,personalFoods,foodCategory,foodTypeFilter]);
  const macroLabel=(value:number|null)=>value==null?t('н/д'):String(value);
 const sumKnown=(values:(number|null)[])=>values.some(v=>v==null)?null:values.reduce<number>((s,v)=>s+(v as number),0);
 const recipe={calories:ingredients.reduce((s,f)=>s+f.kcal*f.grams/100,0),protein:sumKnown(ingredients.map(f=>f.p==null?null:f.p*f.grams/100)),carbs:sumKnown(ingredients.map(f=>f.c==null?null:f.c*f.grams/100)),fat:sumKnown(ingredients.map(f=>f.f==null?null:f.f*f.grams/100))};
 function chooseFood(food:Food){setIngredients(x=>[...x,{...food,grams:Math.max(1,grams)}]);setSearch('')}
 async function lookupBarcode(code=barcode){const normalized=extractProductCode(code);if(!normalized){setBarcodeMessage(t('Не удалось извлечь код товара из QR. Введите цифры со штрихкода вручную.'));return}setBarcode(normalized);setBarcodeBusy(true);setBarcodeMessage(t('Код {code}: ищем в общем каталоге и Open Food Facts…',{code:normalized}));try{const result=await request(`/nutrition/catalog/${encodeURIComponent(normalized)}`);if(!result.found){setBarcodeMessage(result.weighted?t('Весовой код {code}: товар не найден. Артикул весового товара — {prefix}. Добавьте его по фото упаковки.',{code:normalized,prefix:result.barcode_prefix}):t('Код {code} не найден. Укажите название и КБЖУ — сохранится в «Мои продукты».',{code:normalized}));setProductName('');setProductBrand('');setProductMacros({kcal:'',protein:'',carbs:'',fat:''});setComposer(false);setScannerSheetOpen(false);setScannerOpen(false);setPfError('');setPersonalFormOpen(true);return}const food=macroProduct(result.product,result.source==='community'?'Каталог пользователей':result.source==='catalog'?'Каталог':'Open Food Facts');if(!food){setBarcodeMessage(t('Товар найден, но в карточке нет КБЖУ. Укажите их — сохранится в «Мои продукты».'));setProductName(result.product?.product_name||'');setProductBrand('');setProductMacros({kcal:'',protein:'',carbs:'',fat:''});setComposer(false);setScannerSheetOpen(false);setScannerOpen(false);setPfError('');setPersonalFormOpen(true);return}setExtraFoods(x=>[food,...x.filter(item=>item.name!==food.name)]);setQuickFood(food);setScannerSheetOpen(false);setScannerOpen(false);setAddOpen(true);setComposer(false);setNotice(t('Найдено: {name}',{name:food.name}))}catch(e:any){setBarcodeMessage(friendlyError(e,t))}finally{setBarcodeBusy(false)}}
 async function runOcr(file:File|null){if(!file)return;setOcrBusy(true);setBarcodeMessage(t('Распознаём таблицу КБЖУ…'));try{const text=await recognizeNutritionLabel(file);setOcrText(text);const values=parseNutritionText(text);setProductMacros(v=>({kcal:values.kcal==null?v.kcal:String(values.kcal),protein:values.protein==null?v.protein:String(values.protein),carbs:values.carbs==null?v.carbs:String(values.carbs),fat:values.fat==null?v.fat:String(values.fat)}));setBarcodeMessage(t('Распознали текст. Сверьте каждое значение с этикеткой перед сохранением.'))}catch(e:any){setBarcodeMessage(e.message?friendlyError(e,t):t('OCR не сработал; заполните значения вручную.'))}finally{setOcrBusy(false)}}
 async function saveCommunityFood(){const vals=Object.fromEntries(Object.entries(productMacros).map(([k,v])=>[k,Number(v)]));if(!barcode||!productName.trim()||Object.values(vals).some(v=>!Number.isFinite(v)||v<0)){setBarcodeMessage(t('Укажите штрихкод, название и корректные КБЖУ на 100 г.'));return}setBarcodeBusy(true);try{const result=await request('/nutrition/catalog',{method:'POST',body:JSON.stringify({barcode,name:productName.trim(),brand:productBrand.trim(),...vals})});const food=macroProduct(result.product,'Общий каталог');if(food){setExtraFoods(x=>[food,...x.filter(item=>item.name!==food.name)]);setQuickFood(food);setAddOpen(true);setComposer(false);qc.invalidateQueries({queryKey:['catalog-items']})}setNotice(t('Продукт сохранён в каталог'))}catch(e:any){setBarcodeMessage(friendlyError(e,t))}finally{setBarcodeBusy(false)}}
 useEffect(()=>{if(!scannerOpen)return;let stopped=false,stream:MediaStream|undefined,raf=0;const start=async()=>{try{const Detector=(window as any).BarcodeDetector;if(!Detector){setBarcodeMessage(t('Камера этого устройства не распознаёт штрихкоды. Введите код вручную ниже.'));return}stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});if(stopped){stream.getTracks().forEach(t=>t.stop());return}const video=videoRef.current;if(!video)return;video.srcObject=stream;await video.play();const detector=new Detector({formats:['ean_13','ean_8','upc_a','upc_e','qr_code']});const scan=async()=>{if(stopped)return;try{const codes=await detector.detect(video);if(codes.length){const found=codes[0].rawValue;setBarcode(found);setScannerOpen(false);lookupBarcode(found);return}}catch{}raf=requestAnimationFrame(scan)};scan()}catch{setBarcodeMessage(t('Не удалось открыть камеру. Разрешите доступ или введите штрихкод вручную.'))}};start();return()=>{stopped=true;cancelAnimationFrame(raf);stream?.getTracks().forEach(t=>t.stop())}},[scannerOpen]);
 useEffect(()=>{if(!addOpen&&!composer&&!personalFormOpen&&!scannerSheetOpen&&!voiceSheetOpen)return;const handleKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){setPersonalFormOpen(false);setAddOpen(false);setComposer(false);setScannerSheetOpen(false);setScannerOpen(false);closeVoiceSheet();setQuickFood(null)}};window.addEventListener('keydown',handleKey);return()=>window.removeEventListener('keydown',handleKey)},[addOpen,composer,personalFormOpen,scannerSheetOpen,voiceSheetOpen]);
 function saveRecipeToDay(){if(!mealName.trim()||!ingredients.length){setRecipeNotice(t('Добавьте название и ингредиенты блюда'));return}add.mutate({day:selected,meal_type:mealType,name:mealName.trim(),calories:Math.round(recipe.calories),protein:recipe.protein==null?null:+recipe.protein.toFixed(1),carbs:recipe.carbs==null?null:+recipe.carbs.toFixed(1),fat:recipe.fat==null?null:+recipe.fat.toFixed(1),ingredients:ingredients.map(i=>`${i.name} — ${i.grams} г`).join(', '),serving_grams:ingredients.reduce((s,i)=>s+i.grams,0)})}
 function saveRecipe(){if(!mealName.trim()||!ingredients.length){setRecipeNotice(t('Добавьте название и ингредиенты блюда'));return}saveSavedRecipe.mutate({name:mealName.trim(),meal_type:mealType,ingredients:ingredients.map(({name,category,kcal,p,c,f,grams})=>({name,category,kcal,p,c,f,grams}))})}
 function quickAdd(food:Food,grams=quickGrams){const scaled=scaleFoodNutrition(food,grams);add.mutate({day:selected,meal_type:mealType,name:food.name,calories:scaled.calories,protein:scaled.protein,carbs:scaled.carbs,fat:scaled.fat,ingredients:`${grams} г`,serving_grams:grams})}
 async function submitPersonalFood(){
  const kcal=parseNutrient(productMacros.kcal);
  const protein=parseNutrient(productMacros.protein);
  const carbs=parseNutrient(productMacros.carbs);
  const fat=parseNutrient(productMacros.fat);
  if(!productName.trim()){setPfError(t('Укажите название продукта.'));return}
  if([kcal,protein,carbs,fat].some(r=>r.kind==='invalid')){setPfError(t('КБЖУ должны быть неотрицательными числами.'));return}
  if(kcal.kind!=='value'){setPfError(t('Укажите калорийность (ккал).'));return}
  const payload:any={name:productName.trim(),brand:productBrand.trim(),kcal:kcal.value,protein:protein.kind==='value'?protein.value:null,carbs:carbs.kind==='value'?carbs.value:null,fat:fat.kind==='value'?fat.value:null};
  const bc=barcode.trim();
  if(bc && !/^\d{8,14}$/.test(bc)){setPfError(t('Штрихкод должен содержать от 8 до 14 цифр.'));return}
  if(bc)payload.barcode=bc;
  setPfError('');savePersonalFood.mutate(payload);
 }
 async function persistExternalFood(food:Food):Promise<Food|null>{
  if(!food.barcode||food.fromCatalog||food.source==='community'||food.source==='builtin')return food;
  try{
   await request('/nutrition/catalog',{method:'POST',body:JSON.stringify({barcode:food.barcode,name:food.name,brand:food.brand||'',kcal:food.kcal,protein:food.p,carbs:food.c,fat:food.f})});
   qc.invalidateQueries({queryKey:['catalog-items']});
   return food;
  }catch(e:any){
   if(e.status===409){
    qc.invalidateQueries({queryKey:['catalog-items']});
    try{
     const existing=await request(`/nutrition/catalog/${encodeURIComponent(food.barcode)}`);
     const resolved=existing?.found?macroProduct(existing.product,existing.source==='community'?'Каталог пользователей':existing.source==='catalog'?'Каталог':'Open Food Facts'):null;
     if(resolved){setNotice(t('Этот продукт уже сохранён другим пользователем — используются значения из общего каталога.'));return resolved}
    }catch{}
    setNotice(t('Этот продукт уже сохранён другим пользователем. Не удалось загрузить сохранённые значения, попробуйте ещё раз.'));
    return null;
   }
   setNotice(t('Не удалось сохранить продукт в каталог: {error}',{error:friendlyError(e,t)}));
   return null;
  }
 }
 async function confirmQuickFood(food:Food,grams:number){const resolved=await persistExternalFood(food);if(resolved)quickAdd(resolved,grams)}
 function addSaved(r:SavedRecipe){const base=r.ingredients.reduce((s,i)=>s+i.grams,0),portion=Number(recipePortions[r.id]||base),ratio=portion/Math.max(1,base),part=(values:(number|null)[])=>values.some(v=>v==null)?null:values.reduce<number>((s,v)=>s+(v as number),0),sum={calories:r.ingredients.reduce((s,i)=>s+i.kcal*i.grams/100,0),protein:part(r.ingredients.map(i=>i.p==null?null:i.p*i.grams/100)),carbs:part(r.ingredients.map(i=>i.c==null?null:i.c*i.grams/100)),fat:part(r.ingredients.map(i=>i.f==null?null:i.f*i.grams/100))};add.mutate({day:selected,meal_type:r.meal_type,name:r.name,calories:Math.round(sum.calories*ratio),protein:sum.protein==null?null:+(sum.protein*ratio).toFixed(1),carbs:sum.carbs==null?null:+(sum.carbs*ratio).toFixed(1),fat:sum.fat==null?null:+(sum.fat*ratio).toFixed(1),ingredients:r.ingredients.map(i=>`${i.name} — ${Math.round(i.grams*ratio)} г`).join(', '),serving_grams:portion})}
 function exportCsv(){const weekMeals=(data.data||[]).filter(m=>m.day>=iso(start)&&m.day<=iso(end));const rows=[[t('Дата'),t('Приём пищи'),t('Блюдо'),t('Граммы'),t('Ккал'),t('Белки, г'),t('Углеводы, г'),t('Жиры, г'),t('Состав')],...(weekMeals.map(m=>[m.day,t(mealTypes.find(([type])=>type===m.meal_type)?.[1]||m.meal_type),m.name,m.serving_grams,m.calories,m.protein??'',m.carbs??'',m.fat??'',m.ingredients||'']))];const csv=buildCsv(rows);const filename=`nutrition-${iso(start)}-${iso(end)}.csv`;void shareFileNative(filename,'text/csv;charset=utf-8',csv).then(handled=>{if(handled)return;const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();URL.revokeObjectURL(url)}).catch(()=>setNotice(t('Не удалось экспортировать CSV')))}
 const macroPercentError=validateMacroPercentages(macroPercents);
 const targetError=validateNutritionTargets({calories:target,protein:proteinTarget,carbs:carbsTarget,fat:fatTarget});
 const validationIssue=targetError||macroPercentError;
 const macroCaloriesTotal=macroCalories({protein:proteinTarget,carbs:carbsTarget,fat:fatTarget});
 function updateCalorieTarget(value:number){setTarget(value);if(autoMacros){const calculated=calculateMacroGrams(value,macroPercents);if(calculated){setProteinTarget(calculated.protein);setCarbsTarget(calculated.carbs);setFatTarget(calculated.fat)}}}
 function updateMacroPercent(key:keyof MacroPercentages,value:number){const next={...macroPercents,[key]:value};setMacroPercents(next);if(autoMacros){const calculated=calculateMacroGrams(target,next);if(calculated){setProteinTarget(calculated.protein);setCarbsTarget(calculated.carbs);setFatTarget(calculated.fat)}}}
 function toggleAutoMacros(enabled:boolean){setAutoMacros(enabled);if(enabled){const calculated=calculateMacroGrams(target,macroPercents);if(calculated){setProteinTarget(calculated.protein);setCarbsTarget(calculated.carbs);setFatTarget(calculated.fat)}}}
 function updateMacroTarget(setter:(value:number)=>void,value:number){setter(value);setAutoMacros(false)}
 function changeWeek(delta:number){
  const next=new Date(selected+'T12:00:00');
  next.setDate(next.getDate()+delta*7);
  setSelected(iso(next));
  setWeekOffset(v=>v+delta);
 }
 function applyParsedPayload(data:any){
  const transcript=String(data?.transcript||'').trim();
  const topMeal=data?.meal_type&&mealTypes.some(([v])=>v===data.meal_type)?String(data.meal_type):mealType;
  const items:ParsedItem[]=Array.isArray(data?.items)?data.items.map((item:any)=>{
   const itemMeal=item?.meal_type&&mealTypes.some(([v])=>v===item.meal_type)?String(item.meal_type):topMeal;
   return {...item,meal_type:itemMeal,checked:Boolean(item.matched)};
  }):[];
  const waterMl=Number(data?.water_ml||0);
  if(!transcript&&!items.length&&waterMl<=0){setVoiceError(t('Ничего не распознано. Попробуйте сказать чётче.'));return}
  setParsedResult({transcript,meal_type:data?.meal_type||null,water_ml:waterMl,items});
  setParsedMealType(topMeal);
  setParsedWaterChecked(waterMl>0);
  setVoiceError('');
 }
 function stopMediaTracks(){
  if(voiceTimerRef.current!==null){window.clearInterval(voiceTimerRef.current);voiceTimerRef.current=null}
  mediaStreamRef.current?.getTracks().forEach(track=>track.stop());
  mediaStreamRef.current=null;
  mediaRecorderRef.current=null;
  setVoiceRecording(false);
 }
 async function uploadVoiceBlob(blob:Blob){
  const signal=voiceRequest.current?.signal;
  if(!signal||signal.aborted)return;
  if(!blob.size){setVoiceBusy(false);setVoiceError(t('Ничего не распознано. Попробуйте сказать чётче.'));return}
  setVoiceBusy(true);setVoiceError('');
  const sendCloud=useCloudRef.current;
  try{
   const params=new URLSearchParams({lang:uiLanguage,speech_lang:uiLanguage});
   if(sendCloud)params.set('cloud','true');
   const data=await request(`/nutrition/voice-parse?${params}`,{
    method:'POST',
    signal,
    headers:{'Content-Type':blob.type||'audio/webm'},
    body:blob,
    timeoutMs:45_000,
   });
   if(signal.aborted)return;
   setVoiceProvider(data.provider==='gemini'?'gemini':sendCloud?'fallback':'local');
   applyParsedPayload(data);
  }catch(e:any){
   if(!signal.aborted)setVoiceError(friendlyError(e,t)||t('Не удалось разобрать фразу. Попробуйте ещё раз.'));
  }finally{if(!signal.aborted)setVoiceBusy(false)}
 }
 async function compressMealPhoto(file:File):Promise<{blob:Blob;contentType:string}>{
  if(typeof Image==='undefined'||typeof document==='undefined'||typeof URL.createObjectURL!=='function'){
   return {blob:file,contentType:file.type||'image/jpeg'};
  }
  const objectUrl=URL.createObjectURL(file);
  try{
   const img=await new Promise<HTMLImageElement>((resolve,reject)=>{
    const el=new Image();
    el.onload=()=>resolve(el);
    el.onerror=()=>reject(new Error('image_load_failed'));
    el.src=objectUrl;
   });
   const maxSide=1024;
   const scale=Math.min(1,maxSide/Math.max(img.width,img.height,1));
   const canvas=document.createElement('canvas');
   canvas.width=Math.max(1,Math.round(img.width*scale));
   canvas.height=Math.max(1,Math.round(img.height*scale));
   const ctx=canvas.getContext('2d');
   if(!ctx)return {blob:file,contentType:file.type||'image/jpeg'};
   ctx.drawImage(img,0,0,canvas.width,canvas.height);
   const jpeg=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',0.82));
   if(jpeg&&jpeg.size>0)return {blob:jpeg,contentType:'image/jpeg'};
   return {blob:file,contentType:file.type||'image/jpeg'};
  }catch{
   return {blob:file,contentType:file.type||'image/jpeg'};
  }finally{
   URL.revokeObjectURL(objectUrl);
  }
 }
 async function parseMealPhoto(file:File){
  if(voiceBusy||voiceRecording)return;
  voiceRequest.current=new AbortController();
  const {signal}=voiceRequest.current;
  setVoiceProvider('gemini');
  setVoiceBusy(true);setVoiceError('');setParsedResult(null);
  try{
   const {blob,contentType}=await compressMealPhoto(file);
   if(signal.aborted)return;
   const data=await request(`/nutrition/photo-parse?lang=${encodeURIComponent(uiLanguage)}`,{
    method:'POST',
    signal,
    headers:{'Content-Type':contentType},
    body:blob,
    timeoutMs:45_000,
   });
   if(signal.aborted)return;
   setVoiceProvider('gemini');
   applyParsedPayload(data);
  }catch(e:any){
   if(!signal.aborted)setVoiceError(friendlyError(e,t)||t('Не удалось разобрать фразу. Попробуйте ещё раз.'));
  }finally{if(!signal.aborted)setVoiceBusy(false)}
 }
 function closeVoiceSheet(){
  voiceRequest.current?.abort();
  setVoiceProvider('local');
  setVoiceTextInput('');
  if(nativeRecordingRef.current){
   nativeRecordingRef.current=false;
   void cancelAudioRecordNative().catch(()=>undefined);
  }
  if(mediaRecorderRef.current&&mediaRecorderRef.current.state!=='inactive'){try{mediaRecorderRef.current.stop()}catch{}}
  stopMediaTracks();
  setVoiceSheetOpen(false);
  setVoiceBusy(false);
  setVoiceError('');
  setVoiceSeconds(0);
 }
 async function parseTypedVoiceText(){
  const text=voiceTextInput.trim();
  if(!text||voiceBusy||voiceRecording)return;
  voiceRequest.current=new AbortController();
  const {signal}=voiceRequest.current;
  setVoiceProvider('local');
  setVoiceBusy(true);setVoiceError('');
  try{
   const data=await request('/nutrition/parse-text',{method:'POST',signal,body:JSON.stringify({text,lang:uiLanguage})});
   if(!signal.aborted)applyParsedPayload(data);
  }catch(e:any){
   if(!signal.aborted)setVoiceError(friendlyError(e,t)||t('Не удалось разобрать фразу. Попробуйте ещё раз.'));
  }finally{if(!signal.aborted)setVoiceBusy(false)}
 }
 async function finishNativeRecording(){
  if(!nativeRecordingRef.current)return;
  nativeRecordingRef.current=false;
  stopMediaTracks();
  const signal=voiceRequest.current?.signal;
  if(!signal||signal.aborted){void cancelAudioRecordNative().catch(()=>undefined);return}
  setVoiceBusy(true);setVoiceError('');
  try{
   const blob=await stopAudioRecordNative();
   if(signal.aborted)return;
   await uploadVoiceBlob(blob);
  }catch(e:any){
   if(signal.aborted)return;
   const code=e?.message?` (${e.message})`:'';
   setVoiceError(`${t('Не удалось получить доступ к микрофону.')}${code}`);
   setVoiceBusy(false);
  }
 }
 async function startVoiceRecording(){
  voiceRequest.current=new AbortController();
  const {signal}=voiceRequest.current;
  setVoiceBusy(true);
  setVoiceError('');setParsedResult(null);
  if(canUseNativeAudioRecord()){
   try{
    await startAudioRecordNative();
    if(signal.aborted){void cancelAudioRecordNative().catch(()=>undefined);return}
    nativeRecordingRef.current=true;
    setVoiceRecording(true);setVoiceSeconds(0);
    const started=Date.now();
    voiceTimerRef.current=window.setInterval(()=>{
     const elapsed=Math.floor((Date.now()-started)/1000);
     setVoiceSeconds(elapsed);
     if(elapsed>=25&&nativeRecordingRef.current){void finishNativeRecording()}
    },250);
   }catch(e:any){
    if(signal.aborted)return;
    nativeRecordingRef.current=false;
    stopMediaTracks();
    const detail=e?.message?` (${e.message})`:'';
    setVoiceError(`${t('Не удалось получить доступ к микрофону.')}${detail}`);
   }finally{if(!signal.aborted)setVoiceBusy(false)}
   return;
  }
  if(typeof navigator==='undefined'||!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){
   setVoiceBusy(false);
   setVoiceError(t('Запись не поддерживается на этом устройстве. Используйте текст ниже.'));return;
  }
  try{
   let stream:MediaStream;
   try{
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
   }catch(firstErr:any){
    const name=firstErr?.name||'';
    if(name==='NotFoundError'||name==='OverconstrainedError'){
     stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
    }else{
     throw firstErr;
    }
   }
   if(signal.aborted){stream.getTracks().forEach(track=>track.stop());return}
   mediaStreamRef.current=stream;
   const preferred=['audio/webm;codecs=opus','audio/webm','audio/mp4'].find(type=>{try{return MediaRecorder.isTypeSupported(type)}catch{return false}});
   let recorder:MediaRecorder;
   try{
    recorder=preferred?new MediaRecorder(stream,{mimeType:preferred}):new MediaRecorder(stream);
   }catch{
    recorder=new MediaRecorder(stream);
   }
   mediaRecorderRef.current=recorder;
   const chunks:Blob[]=[];
   recorder.ondataavailable=(event:BlobEvent)=>{if(event.data?.size)chunks.push(event.data)};
   recorder.onstop=async()=>{
    if(signal.aborted)return;
    const blob=new Blob(chunks,{type:recorder.mimeType||'audio/webm'});
    stopMediaTracks();
    await uploadVoiceBlob(blob);
   };
   recorder.start();
   setVoiceRecording(true);setVoiceSeconds(0);
   const started=Date.now();
   voiceTimerRef.current=window.setInterval(()=>{
    const elapsed=Math.floor((Date.now()-started)/1000);
    setVoiceSeconds(elapsed);
    if(elapsed>=25&&mediaRecorderRef.current?.state==='recording'){mediaRecorderRef.current.stop()}
   },250);
  }catch(e:any){
   if(signal.aborted)return;
   stopMediaTracks();
   const detail=e?.name?` (${e.name})`:'';
   setVoiceError(`${t('Не удалось получить доступ к микрофону.')}${detail}`);
  }finally{if(!signal.aborted)setVoiceBusy(false)}
 }
 function stopVoiceRecording(){
  if(nativeRecordingRef.current){void finishNativeRecording();return}
  if(mediaRecorderRef.current&&mediaRecorderRef.current.state==='recording'){mediaRecorderRef.current.stop()}
 }
 async function confirmParsedItems(){
  if(!parsedResult)return;
  const chosen=parsedResult.items.filter(item=>item.checked&&item.matched&&Number.isInteger(item.grams)&&item.grams>=1&&item.grams<=10000);
  const waterMl=Math.round(Number(parsedResult.water_ml));
  const saveWater=parsedWaterChecked&&Number.isInteger(waterMl)&&waterMl>=1&&waterMl<=5000;
  if(!chosen.length&&!saveWater){setVoiceError(t('Выберите хотя бы один продукт или воду.'));return}
  setVoiceBusy(true);setVoiceError('');
  try{
   for(const item of chosen){
    const ratio=item.grams/100;
    const itemMeal=mealTypes.some(([v])=>v===item.meal_type)?item.meal_type:parsedMealType;
    await request('/nutrition',{method:'POST',body:JSON.stringify({
     day:selected,
     meal_type:itemMeal,
     name:item.name,
     calories:Math.round(item.kcal_per_100g*ratio),
     protein:item.protein_per_100g==null?null:+(item.protein_per_100g*ratio).toFixed(1),
     carbs:item.carbs_per_100g==null?null:+(item.carbs_per_100g*ratio).toFixed(1),
     fat:item.fat_per_100g==null?null:+(item.fat_per_100g*ratio).toFixed(1),
     ingredients:`${item.grams} г`,
     serving_grams:item.grams,
    })});
   }
   if(saveWater){
    const res=await request(`/progress/water/${selected}/add`,{method:'POST',body:JSON.stringify({delta_ml:waterMl})}) as WaterRow;
    upsertWaterCache(qc,res);
   }
   await qc.invalidateQueries({queryKey:['nutrition']});
   void qc.invalidateQueries({queryKey:['progress','nutrition']});
   void qc.invalidateQueries({queryKey:['progress','streak']});
   const summary=chosen.length&&saveWater
    ?t('В дневник добавлено: {count} · +{ml} мл воды',{count:chosen.length,ml:waterMl})
    :chosen.length
     ?t('В дневник добавлено: {count}',{count:chosen.length})
     :t('Добавлена вода: +{ml} мл',{ml:waterMl});
   setParsedResult(null);setVoiceTextInput('');closeVoiceSheet();setNotice(summary);
  }catch(e:any){
   setVoiceError(friendlyError(e,t)||t('Не удалось разобрать фразу. Попробуйте ещё раз.'));
  }finally{setVoiceBusy(false)}
 }
 useEffect(()=>()=>{
  voiceRequest.current?.abort();
  if(nativeRecordingRef.current)void cancelAudioRecordNative().catch(()=>undefined);
  stopMediaTracks();
 },[]);
 function getVoiceStatus(){
  if(parsedResult){
   if(voiceProvider==='fallback')return t('Gemini недоступен. Запись распознал Whisper.');
   if(voiceProvider==='gemini')return 'Google Gemini';
   return t('Голос или текст · локально на сервере');
  }
  if(useCloud)return t('Аудио получит Google Gemini');
  return t('Голос или текст · локально на сервере');
 }
 const voiceStatus=getVoiceStatus();
 function persistTargets(){if(targetError){setNotice(t(targetError.key,formatIssueParams(uiLanguage,targetError.params)));return}const validWater=Number.isInteger(waterTarget)&&waterTarget>=500&&waterTarget<=10000?waterTarget:undefined;saveTarget.mutate({calorie_target:target,protein_target:proteinTarget,carbs_target:carbsTarget,fat_target:fatTarget,...(validWater!==undefined?{water_target_ml:validWater}:{})})}
 const autoCalculated=useMemo(()=>calculateAutoNutritionTargets({sex:bodySex,age:Number(bodyAge),heightCm:Number(bodyHeight),weightKg:Number(bodyWeight.replace(',','.')),activity:bodyActivity,goal:bodyGoal}),[bodySex,bodyAge,bodyHeight,bodyWeight,bodyActivity,bodyGoal]);
 function applyAutoTargets(){if(!autoCalculated)return;setTarget(autoCalculated.calories);setProteinTarget(autoCalculated.protein);setCarbsTarget(autoCalculated.carbs);setFatTarget(autoCalculated.fat);setAutoMacros(false);const validWater=Number.isInteger(waterTarget)&&waterTarget>=500&&waterTarget<=10000?waterTarget:undefined;saveTarget.mutate({calorie_target:autoCalculated.calories,protein_target:autoCalculated.protein,carbs_target:autoCalculated.carbs,fat_target:autoCalculated.fat,...(validWater!==undefined?{water_target_ml:validWater}:{})});setGoalMode('manual')}
 return <section className="nutrition">
  <div className="nutrition-top">
   <div className="week-nav">
    <button type="button" className="icon" onClick={()=>changeWeek(-1)} aria-label={t('Предыдущая неделя')}><ChevronLeft size={18}/></button>
    <button type="button" className="week-label" onClick={()=>{setWeekOffset(0);setSelected(iso(today))}}>
     <b>{fmt(start,{day:'numeric',month:'short'})} — {fmt(end,{day:'numeric',month:'short'})}</b>
     <small>{weekOffset===0?t('Эта неделя'):t('К текущей неделе')}</small>
    </button>
    <button type="button" className="icon" onClick={()=>changeWeek(1)} aria-label={t('Следующая неделя')}><ChevronRight size={18}/></button>
   </div>
   <div className="nutrition-days">{days.map(d=>{const key=iso(d),entries=(data.data||[]).filter(m=>m.day===key);return <button type="button" key={key} aria-pressed={selected===key} className={`nutrition-day ${selected===key?'active':''} ${entries.length?'filled':''}`} onClick={()=>setSelected(key)} aria-label={fmt(d,{weekday:'long',day:'numeric',month:'long'})}><small>{fmt(d,{weekday:'short'}).slice(0,2)}</small><b>{d.getDate()}</b>{entries.length>0&&<i/>}</button>})}</div>
  </div>

  <div className="nutrition-summary">
   <div className="calorie-total"><Flame size={18}/><b>{totals.calories}</b><small>{t('из {target} ккал',{target})}</small></div>
   <div className="macro-bars">{([['Белки',totals.protein,proteinTarget],['Углеводы',totals.carbs,carbsTarget],['Жиры',totals.fat,fatTarget]] as [string,{value:number,incomplete:boolean},number][]).map(([label,total,goal])=><div key={label}><div><span>{t(label)}</span><b>{total.incomplete?'≥':''}{Math.round(total.value)} / {goal} {t('г')}</b></div><i className="macro-progress"><i style={{width:`${Math.min(100,total.value/Math.max(1,goal)*100)}%`}}/></i></div>)}</div>
   {([totals.protein,totals.carbs,totals.fat].some(total=>total.incomplete))&&<small className="macro-incomplete">{t('Часть данных о БЖУ неизвестна')}</small>}
  </div>

  <div className="quick-add-grid" role="group" aria-label={t('Быстро добавить')}>
   <button type="button" className="quick-add-tile primary" onClick={()=>{setQuickFood(null);setFoodSource('catalog');setAddOpen(true)}}><Search size={18}/><span>{t('Поиск')}</span></button>
   <button type="button" className="quick-add-tile" onClick={()=>{setParsedResult(null);setVoiceError('');setVoiceSeconds(0);setVoiceSheetOpen(true)}}><Mic size={18}/><span>{t('Голос')}</span></button>
   <button type="button" className="quick-add-tile" onClick={()=>{setBarcodeMessage('');setScannerSheetOpen(true)}}><Barcode size={18}/><span>{t('Сканер')}</span></button>
   <button type="button" className="quick-add-tile" onClick={()=>{setQuickFood(null);setFoodSource('recent');setRecentFilter('frequent');setAddOpen(true)}}><Clock3 size={18}/><span>{t('Недавние')}</span></button>
   <button type="button" className="quick-add-tile" onClick={()=>{setProductName('');setProductBrand('');setProductMacros({kcal:'',protein:'',carbs:'',fat:''});setBarcode('');setBarcodeMessage('');setPfError('');setPersonalFormOpen(true)}}><Plus size={18}/><span>{t('Своё')}</span></button>
   <button type="button" className="quick-add-tile" onClick={()=>setComposer(true)}><ChefHat size={18}/><span>{t('Рецепт')}</span></button>
  </div>

  {initData&&<div className="water-card">
   <div className="water-head">
    <b><Droplets size={16}/>{t('Вода')}</b>
    <span>{(dayWaterMl/1000).toFixed(1)} / {(waterTarget/1000).toFixed(1)} {t('л')}</span>
   </div>
   <i className="water-progress"><i style={{transform:`scaleX(${Math.min(1,dayWaterMl/Math.max(1,waterTarget))})`}}/></i>
   <div className="water-actions">
    {[200,250,500].map(ml=><button type="button" key={ml} disabled={addWater.isPending} onClick={()=>addWater.mutate(ml)}>+{ml} {t('мл')}</button>)}
    {dayWaterMl>0&&<button type="button" className="water-undo" disabled={addWater.isPending} onClick={()=>addWater.mutate(-200)} aria-label={t('Убрать 200 мл')}><Minus size={14}/>200</button>}
   </div>
  </div>}

  {data.data&&<FoodWeek meals={data.data} dates={days.map(d=>({key:iso(d),label:fmt(d,{weekday:'short'})}))} selected={selected} select={setSelected} target={target}/>}
  {!addOpen&&favorites.error}
  <details className="settings-panel" open={openGoals}>
   <summary><Settings2 size={16}/>{t('Цели и БЖУ')}<span>{target} {t('ккал')}</span></summary>
   <div className="settings-body">
    <div className="segmented" role="group" aria-label={t('Режим расчёта целей')}>
     <button type="button" className={goalMode==='manual'?'active':''} onClick={()=>setGoalMode('manual')}>{t('Вручную')}</button>
     <button type="button" className={goalMode==='auto'?'active':''} onClick={()=>setGoalMode('auto')}>{t('Авто')}</button>
    </div>
    {goalMode==='manual'?<>
     <div className="goal-inputs"><label><input type="number" min="500" max="10000" value={target} aria-label={t('Цель ккал')} onChange={e=>updateCalorieTarget(Number(e.target.value))} onBlur={persistTargets}/>{t('ккал')}</label><label><input type="number" min="0" max="1000" value={proteinTarget} aria-label={t('Цель Б')} onChange={e=>updateMacroTarget(setProteinTarget,Number(e.target.value))} onBlur={persistTargets}/>{t('Б')}</label><label><input type="number" min="0" max="1500" value={carbsTarget} aria-label={t('Цель У')} onChange={e=>updateMacroTarget(setCarbsTarget,Number(e.target.value))} onBlur={persistTargets}/>{t('У')}</label><label><input type="number" min="0" max="500" value={fatTarget} aria-label={t('Цель Ж')} onChange={e=>updateMacroTarget(setFatTarget,Number(e.target.value))} onBlur={persistTargets}/>{t('Ж')}</label></div>
     <div className="macro-calculator"><label className="macro-auto"><input type="checkbox" checked={autoMacros} onChange={e=>toggleAutoMacros(e.target.checked)}/> {t('Автоматически по процентам')}</label><div className="macro-percents"><label>{t('Б')} <input type="number" min="0" max="100" value={macroPercents.protein} aria-label={t('Процент белков')} onChange={e=>updateMacroPercent('protein',Number(e.target.value))}/>%</label><label>{t('У')} <input type="number" min="0" max="100" value={macroPercents.carbs} aria-label={t('Процент углеводов')} onChange={e=>updateMacroPercent('carbs',Number(e.target.value))}/>%</label><label>{t('Ж')} <input type="number" min="0" max="100" value={macroPercents.fat} aria-label={t('Процент жиров')} onChange={e=>updateMacroPercent('fat',Number(e.target.value))}/>%</label></div><small>{t('4/4/9 ккал на грамм · ориентир, не медицинская норма')}</small><div className={`macro-total ${Math.abs(macroCaloriesTotal-target)>25?'warning':''}`}>{t('Из БЖУ:')} <b>{Math.round(macroCaloriesTotal)} {t('ккал')}</b></div>{(validationIssue)&&<div className="error">{t(validationIssue.key,formatIssueParams(uiLanguage,validationIssue.params))}</div>}</div>
    </>:<AutoGoalsForm
      sex={bodySex}
      onSexChange={setBodySex}
      age={bodyAge}
      onAgeChange={setBodyAge}
      height={bodyHeight}
      onHeightChange={setBodyHeight}
      weight={bodyWeight}
      onWeightChange={setBodyWeight}
      activity={bodyActivity}
      onActivityChange={setBodyActivity}
      goal={bodyGoal}
      onGoalChange={setBodyGoal}
      calculated={autoCalculated}
      showFormulaNote
      footer={<button type="button" className="primary-button compact" disabled={!autoCalculated||saveTarget.isPending} onClick={applyAutoTargets}>{t('Применить цели')}</button>}
    />}
    <label className="water-goal-row"><span>{t('Цель воды, мл')}</span><input type="number" min="500" max="10000" step="100" value={waterTarget} onChange={e=>setWaterTarget(Number(e.target.value))} onBlur={persistTargets}/></label>
   </div>
  </details>

  {savedRecipes.length>0&&<details className="settings-panel saved-recipes"><summary><Bookmark size={16}/>{t('Мои блюда')}<span>{savedRecipes.length}</span></summary><div className="saved-list">{savedRecipes.map(r=>{const base=r.ingredients.reduce((s,i)=>s+i.grams,0),portion=Number(recipePortions[r.id]||base),ratio=portion/Math.max(1,base),kcal=r.ingredients.reduce((s,i)=>s+i.kcal*i.grams/100,0)*ratio;return <article key={r.id}><div><b>{r.name}</b><small>{r.ingredients.map(i=>i.name).join(' · ')}</small></div><label><input type="number" min="1" value={portion} onChange={e=>setRecipePortions(v=>({...v,[r.id]:e.target.value}))}/> {t('г')}</label><strong>{Math.round(kcal)} {t('ккал')}</strong><button onClick={()=>addSaved(r)} aria-label={t('Добавить блюдо')}><Plus size={16}/></button><button className="saved-delete" onClick={()=>deleteSavedRecipe.mutate(r.id)} aria-label={t('Удалить рецепт')}><Trash2 size={14}/></button></article>})}</div></details>}

  <div className="log-head"><div><h2>{t('Рацион')}</h2><small>{dayMeals.length?t('Блюд за день: {count} · {kcal} ккал',{count:dayMeals.length,kcal:totals.calories}):t('Пока пусто')}</small></div><div className="log-actions"><button type="button" onClick={exportCsv} disabled={!(data.data||[]).some(m=>m.day>=iso(start)&&m.day<=iso(end))} aria-label={t('Экспорт CSV')} title={t('Экспорт CSV')}><Download size={16}/></button><button type="button" onClick={()=>{setCopyDayError('');setCopyMealType(null);setCopyDayOpen(true)}} disabled={!dayMeals.length||copyDay.isPending} aria-label={t('Копировать день')} title={t('Копировать день')}><Copy size={16}/></button></div></div>
  {yesterdayRepeatable.length>0&&<div className="repeat-meal-row" role="group" aria-label={t('Повторить со вчера')}>{yesterdayRepeatable.map(([type,label])=><button key={type} type="button" className="secondary-button compact repeat-meal-btn" disabled={copyDay.isPending} onClick={()=>copyDay.mutate({source_day:prevDay,target_day:selected,meal_type:type})}><Copy size={13}/><span>{t('Повторить вчерашний: {meal}',{meal:t(label)})}</span></button>)}</div>}

  {data.isLoading&&<p className="nutrition-empty">{t('Загружаем дневник…')}</p>}{data.isError&&<p className="error">{t('Не удалось загрузить питание: {error}',{error:friendlyError(data.error,t)})}</p>}
  {dayMeals.length>0?<div className="meal-groups">{mealTypes.map(([type,label])=>{const meals=dayMeals.filter(m=>m.meal_type===type);if(!meals.length)return null;return <div className="meal-group" key={type}><h3>{t(label)}<span>{meals.reduce((s,m)=>s+m.calories,0)} {t('ккал')}</span><button type="button" className="icon" onClick={()=>{setCopyDayError('');setCopyMealType(type);setCopyDayOpen(true)}} disabled={copyDay.isPending} aria-label={t('Копировать {meal}',{meal:t(label)})} title={t('Копировать {meal}',{meal:t(label)})}><Copy size={14}/></button><button type="button" className="icon" onClick={()=>{setMealType(type);setQuickFood(null);setAddOpen(true)}} aria-label={t('Добавить в {meal}',{meal:t(label)})}><Plus size={15}/></button></h3>{meals.map(m=><article className="meal-entry" key={m.id}><div><div className="meal-heading"><b>{m.name}</b>{favorites.star(mealFood(m),m.serving_grams)}</div><small className="meal-macros">{t('Б')} {m.protein==null?t('н/д'):Math.round(m.protein)} · {t('У')} {m.carbs==null?t('н/д'):Math.round(m.carbs)} · {t('Ж')} {m.fat==null?t('н/д'):Math.round(m.fat)} {t('г')}</small>{m.ingredients&&<small className="meal-ingredients">{localizeIngredientUnits(m.ingredients,uiLanguage)}</small>}</div><span className="meal-kcal">{m.calories} {t('ккал')}</span><label className="meal-portion"><input type="number" aria-label={t('Вес порции')+' · '+m.name} min="1" max="10000" value={portionDraft[m.id]??m.serving_grams} onChange={e=>setPortionDraft(v=>({...v,[m.id]:e.target.value}))} onBlur={e=>{const n=Number(e.target.value);if(Number.isInteger(n)&&n>0&&n<=10000&&n!==m.serving_grams)updatePortion.mutate({id:m.id,serving_grams:n});else setPortionDraft(v=>{const next={...v};delete next[m.id];return next})}}/><small>{t('г')}</small></label><button type="button" className="icon" onClick={()=>remove.mutate(m.id)} aria-label={t('Удалить')}><Trash2 size={14}/></button></article>)}</div>})}</div>:!data.isLoading&&<div className="nutrition-empty"><Utensils size={22}/><b>{t('День пока пустой')}</b><span>{t('Добавьте готовое блюдо или продукт.')}</span></div>}

  {addOpen&&createPortal(<div className="sheet-backdrop" onClick={()=>{setAddOpen(false);setQuickFood(null)}}><section className="sheet food-sheet" role="dialog" aria-modal="true" aria-label={t('Добавить еду')} onClick={e=>e.stopPropagation()}><div className="sheet-head"><div><b>{t('Добавить еду')}</b><small>{t(mealTypes.find(([v])=>v===mealType)?.[1]||'Перекус')}</small></div><button className="icon" onClick={()=>{setAddOpen(false);setQuickFood(null)}} aria-label={t('Закрыть')}><X size={19}/></button></div><div className="sheet-body"><label className="nutrition-search"><Search size={17}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder={t('Найти блюдо или продукт')} autoFocus={foodSource==='catalog'}/>{search&&<button type="button" onClick={()=>setSearch('')} aria-label={t('Очистить поиск')}><X size={15}/></button>}</label><div className="food-source-tabs" role="group" aria-label={t('Источник еды')}><button type="button" className={foodSource==='catalog'?'active':''} aria-pressed={foodSource==='catalog'} onClick={()=>{setQuickFood(null);setFoodSource('catalog');setFoodCategory('Все')}}>{t('Каталог')}</button><button type="button" className={foodSource==='recent'?'active':''} aria-pressed={foodSource==='recent'} disabled={!recentFoods.length} onClick={()=>{setQuickFood(null);setFoodSource('recent');setFoodCategory('Все')}}>{t('Недавние')} {recentFoods.length>0&&<small>{recentFoods.length}</small>}</button><button type="button" className={foodSource==='favorites'?'active':''} aria-pressed={foodSource==='favorites'} onClick={()=>{setQuickFood(null);setFoodSource('favorites');setFoodTypeFilter('all');setSearch('')}}>{t('Избранное')}</button></div>{favorites.error}<div className="segmented food-type-filter">{[['all','Все'],['prepared_meal','Блюда'],['ingredient','Продукты']].map(([value,label])=><button key={value} className={foodTypeFilter===value?'active':''} onClick={()=>{setFoodTypeFilter(value as typeof foodTypeFilter);setFoodCategory('Все')}}>{t(label)}</button>)}</div>{foodSource==='recent'?<div className="meal-type-chips">{([['frequent','Часто'],['favorites','Избранное'],['recent','Недавние'],['breakfast','Завтрак'],['lunch','Обед'],['dinner','Ужин'],['snack','Перекус']] as const).map(([value,label])=><button key={value} type="button" className={recentFilter===value?'active':''} onClick={()=>setRecentFilter(value)}>{t(label)}</button>)}</div>:<div className="meal-type-chips">{mealTypes.map(([value,label])=><button key={value} className={mealType===value?'active':''} onClick={()=>setMealType(value)}>{t(label)}</button>)}</div>}{foodSource==='catalog'&&<div className="food-categories">{foodCategories.map(category=><button key={category} className={foodCategory===category?'active':''} onClick={()=>setFoodCategory(category)}>{localizeCategory(category,uiLanguage)}</button>)}</div>}<div className="food-results">{filtered.slice(0,foodSource==='favorites'?filtered.length:40).map(f=><button key={f.id} className={quickFood?.id===f.id?'selected':''} onClick={()=>{setQuickFood(f);setQuickGrams(f.source==='favorite'?f.servingSize:100)}}><span><b>{f.name}{f.translationStatus==='machine'&&<em className="machine-translation-badge">{machineTranslationLabel}</em>}</b><small><em>{t(f.type==='prepared_meal'?'Блюдо':'Продукт')}</em> · {f.kcal} {t('ккал')} · {t('Б')} {macroLabel(f.p)} · {t('У')} {macroLabel(f.c)} · {t('Ж')} {macroLabel(f.f)} {t('г')} / 100 {t('г')}</small></span><Plus size={16}/></button>)}{!filtered.length&&<p>{foodSource==='favorites'&&!favorites.items.length?(favorites.loading?t('Загрузка…'):t('Нажмите на звезду в дневнике или при выборе продукта')):t('Ничего не найдено. Попробуйте другое название.')}</p>}</div></div>{quickFood&&<div className="food-preview"><div><div className="meal-heading">{favorites.star(quickFood,quickGrams)}<b>{quickFood.name}{quickFood.translationStatus==='machine'&&<em className="machine-translation-badge">{machineTranslationLabel}</em>}</b></div><small>{t(quickFood.type==='prepared_meal'?'Готовое блюдо':'Продукт')} · {quickFood.kcal} {t('ккал')} / 100 {t('г')}</small></div><label><input type="number" min="1" value={quickGrams} onChange={e=>setQuickGrams(Number(e.target.value))} aria-label={t('Вес порции')}/> {t('г')}</label>{quickFood.servings&&quickFood.servings.length>0&&<div className="serving-chips">{quickFood.servings.slice(0,4).map((s:any)=><button type="button" key={`${s.unit}-${s.grams}`} className={Math.round(Number(s.grams)||100)===Math.round(quickGrams)?'active':''} onClick={()=>setQuickGrams(Math.max(1,Math.round(Number(s.grams)||100)))}>{s.description||`${s.amount} ${s.unit}`}</button>)}</div>}<div className="preview-macros"><span>{scaleFoodNutrition(quickFood,quickGrams).calories} {t('ккал')}</span><span>{t('Б')} {macroLabel(scaleFoodNutrition(quickFood,quickGrams).protein)}</span><span>{t('У')} {macroLabel(scaleFoodNutrition(quickFood,quickGrams).carbs)}</span><span>{t('Ж')} {macroLabel(scaleFoodNutrition(quickFood,quickGrams).fat)}</span></div><button className="primary-button" onClick={()=>confirmQuickFood(quickFood,quickGrams)} disabled={add.isPending||!Number.isInteger(quickGrams)||quickGrams<1||quickGrams>10000}>{add.isPending?t('Добавляем…'):t('Добавить')}</button></div>}{!quickFood&&<div className="sheet-actions"><button className="secondary-button" onClick={()=>{setAddOpen(false);setComposer(true)}}><ChefHat size={16}/>{t('Собрать блюдо')}</button><button className="secondary-button" onClick={()=>{setAddOpen(false);showBarcodeOnOpen.current=true;setBarcodeMessage('');setComposer(true)}}><Barcode size={16}/>{t('По штрихкоду')}</button><button className="secondary-button" onClick={()=>{setAddOpen(false);setProductName('');setProductBrand('');setProductMacros({kcal:'',protein:'',carbs:'',fat:''});setBarcode('');setBarcodeMessage('');setPfError('');setPersonalFormOpen(true)}}><Plus size={16}/>{t('Свой продукт')}</button></div>}</section></div>,document.body)}

  {voiceSheetOpen&&createPortal(<div className="sheet-backdrop" onClick={closeVoiceSheet}>
   <section className="sheet voice-sheet" role="dialog" aria-modal="true" aria-label={t('Голосовой ввод')} onClick={e=>e.stopPropagation()}>
    <div className="sheet-head"><div><b>{t('Голосовой ввод')}</b><small>{voiceStatus}</small></div><button type="button" className="icon" onClick={closeVoiceSheet} aria-label={t('Закрыть')}><X size={19}/></button></div>
    <div className="sheet-body voice-sheet-body">
     {!parsedResult?<>
      <button type="button" className={`primary-button voice-record-btn ${voiceRecording?'recording':''}`} disabled={voiceBusy} onClick={()=>voiceRecording?stopVoiceRecording():void startVoiceRecording()}>
       {voiceBusy?<LoaderCircle className="spin" size={18}/>:voiceRecording?<Square size={16}/>:<Mic size={18}/>}
       <span>{voiceBusy?t('Распознаём речь…'):voiceRecording?`${t('Остановить')} · ${t('Идёт запись… {sec} с',{sec:voiceSeconds})}`:t('Начать запись')}</span>
      </button>
      {voiceOptions.data?.gemini&&<label className="secondary-button voice-photo-btn">
       {voiceBusy?<LoaderCircle className="spin" size={17}/>:<Camera size={17}/>}
       <span>{voiceBusy?t('Анализируем фото…'):t('Сфотографировать еду')}</span>
       <input type="file" accept="image/*" capture="environment" disabled={voiceRecording||voiceBusy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void parseMealPhoto(file)}}/>
      </label>}
      <div className="scanner-manual">
       <label className="field">{t('Или напишите, что съели')}<div className="scanner-input-row"><input maxLength={500} disabled={voiceRecording||voiceBusy} value={voiceTextInput} onChange={e=>setVoiceTextInput(e.target.value)} placeholder={t('Например, 200 г творога и банан')} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void parseTypedVoiceText()}}}/><button type="button" className="secondary-button compact" disabled={voiceRecording||voiceBusy||!voiceTextInput.trim()} onClick={()=>void parseTypedVoiceText()}>{t('Разобрать')}</button></div></label>
      </div>
      <small className="voice-hints">{t('Примеры: «На завтрак съел двести граммов творога, банан и выпил стакан воды», «На обед 150 г курицы, на ужин банан».')}</small>
     </>:<div className="voice-confirm">
      {parsedResult.transcript&&<div className="voice-transcript">
       <span>{parsedResult.transcript}</span>
       <button type="button" disabled={voiceBusy} onClick={()=>{
        setVoiceTextInput(parsedResult.transcript);setParsedResult(null);setVoiceError('');
       }}>{t('Исправить текст')}</button>
      </div>}
      {(()=>{
       const updateParsedItem=(idx:number,patch:Partial<ParsedItem>)=>setParsedResult(prev=>prev?{...prev,items:prev.items.map((it,i)=>i===idx?{...it,...patch}:it)}:prev);
       const voiceSourceLabel=(source:string)=>{
        if(source==='personal')return t('личное');
        if(source==='recent')return t('из недавних');
        return t('из каталога');
       };
       const groups=mealTypes.map(([value,label])=>{
        const entries=parsedResult.items.map((item,idx)=>({item,idx})).filter(({item})=>item.meal_type===value);
        const kcal=entries.reduce((sum,{item})=>item.matched&&item.checked?sum+Math.round(item.kcal_per_100g*Math.max(1,item.grams)/100):sum,0);
        return {value,label,entries,kcal};
       }).filter(g=>g.entries.length>0);
       const multiGroup=groups.length>1;
       const activeMeals=new Set(parsedResult.items.length?parsedResult.items.map(it=>it.meal_type):[parsedMealType]);
       return <>
        <div className="meal-type-chips">{mealTypes.map(([value,label])=><button key={value} type="button" className={activeMeals.has(value)?'active':''} onClick={()=>{setParsedMealType(value);setParsedResult(prev=>prev?{...prev,items:prev.items.map(it=>({...it,meal_type:value}))}:prev)}}>{t(label)}</button>)}</div>
        {parsedResult.water_ml>0&&<div className="voice-item voice-water-row">
         <input type="checkbox" checked={parsedWaterChecked} onChange={e=>setParsedWaterChecked(e.target.checked)} aria-label={t('Вода')}/>
         <Droplets size={16} className="voice-water-icon"/>
         <div><b>{t('Вода')}</b></div>
         <label className="meal-portion"><input type="number" min="50" max="5000" step="50" aria-label={t('Вода, мл')} value={parsedResult.water_ml} onChange={e=>{const next=Number(e.target.value);setParsedResult(prev=>prev?{...prev,water_ml:Number.isFinite(next)?next:0}:prev)}}/><small>{t('мл')}</small></label>
        </div>}
        {groups.map(group=><div key={group.value} className="voice-meal-group">
         {multiGroup&&<div className="voice-group-head"><span>{t(group.label)}</span><small>{group.kcal} {t('ккал')}</small></div>}
         {group.entries.map(({item,idx})=>{
          const ratio=Math.max(1,item.grams)/100;
          return <div key={`${item.query}-${idx}`} className={`voice-item ${item.matched?'':'unmatched'}`}>
           <input type="checkbox" checked={item.checked} disabled={!item.matched} onChange={e=>updateParsedItem(idx,{checked:e.target.checked})}/>
           <div>
            <b>{item.name}</b>
            {item.matched?<small>{Math.round(item.kcal_per_100g*ratio)} {t('ккал')} · {t('Б')} {item.protein_per_100g==null?t('н/д'):Math.round(item.protein_per_100g*ratio)} · {t('У')} {item.carbs_per_100g==null?t('н/д'):Math.round(item.carbs_per_100g*ratio)} · {t('Ж')} {item.fat_per_100g==null?t('н/д'):Math.round(item.fat_per_100g*ratio)} · {voiceSourceLabel(item.source)}</small>:<small>{t('Не найдено в каталоге')}</small>}
           </div>
           {item.matched&&<div className="voice-item-controls">
            <label className="meal-portion"><input type="number" min="1" max="10000" value={item.grams} onChange={e=>updateParsedItem(idx,{grams:Number(e.target.value)})}/><small>{t('г')}</small></label>
            <CustomSelect variant="icon" className="voice-move-btn" icon={<ArrowLeftRight size={14}/>} ariaLabel={t('Приём пищи')} title={t('Приём пищи')} value={item.meal_type} options={mealTypes.map(([value,label])=>({value,label:t(label)}))} onChange={value=>updateParsedItem(idx,{meal_type:value})}/>
           </div>}
          </div>;
         })}
        </div>)}
       </>;
      })()}
      <div className="voice-confirm-actions">
       <button type="button" className="secondary-button" disabled={voiceBusy} onClick={()=>{setParsedResult(null);setVoiceError('')}}>{t('Заново')}</button>
       <button type="button" className="primary-button" disabled={voiceBusy} onClick={()=>void confirmParsedItems()}>{voiceBusy?<LoaderCircle className="spin" size={16}/>:null}{t('Добавить в дневник')}</button>
      </div>
     </div>}
     {voiceError&&<p className="error" role="alert">{voiceError}</p>}
    </div>
   </section>
  </div>,document.body)}

  {scannerSheetOpen&&createPortal(<div className="sheet-backdrop" onClick={()=>{setScannerSheetOpen(false);setScannerOpen(false)}}>
   <section className="sheet scanner-sheet" role="dialog" aria-modal="true" aria-label={t('Сканер штрихкодов')} onClick={e=>e.stopPropagation()}>
    <div className="sheet-head"><div><b>{t('Сканер штрихкодов')}</b><small>{t('EAN / UPC · Open Food Facts и общий каталог')}</small></div><button type="button" className="icon" onClick={()=>{setScannerSheetOpen(false);setScannerOpen(false)}} aria-label={t('Закрыть')}><X size={19}/></button></div>
    <div className="sheet-body scanner-sheet-body">
     <button type="button" className="primary-button scanner-launch" onClick={()=>{setScannerOpen(v=>!v);setBarcodeMessage('')}}><Camera size={18}/>{scannerOpen?t('Закрыть камеру'):t('Сканировать')}</button>
     {scannerOpen&&<video ref={videoRef} className="barcode-video" playsInline muted/>}
     <div className="scanner-manual">
      <label className="field">{t('Или введите код вручную')}<div className="scanner-input-row"><input inputMode="numeric" value={barcode} onChange={e=>setBarcode(e.target.value)} placeholder="EAN / UPC"/><button type="button" className="secondary-button compact" onClick={()=>lookupBarcode()} disabled={barcodeBusy||!barcode.trim()}>{barcodeBusy?<LoaderCircle className="spin" size={16}/>:<Search size={16}/>}{t('Найти')}</button></div></label>
     </div>
     {barcodeMessage&&<small className="barcode-message" role="status">{barcodeMessage}</small>}
    </div>
   </section>
  </div>,document.body)}

  {composer&&createPortal(<div className="sheet-backdrop" onClick={()=>{setComposer(false);setScannerOpen(false)}}><section className="sheet recipe-sheet" role="dialog" aria-modal="true" aria-label={t('Собрать блюдо')} onClick={e=>e.stopPropagation()}><div className="sheet-head"><div><b>{t('Собрать блюдо')}</b><small>{t('Свой рецепт')}</small></div><button className="icon" onClick={()=>{setComposer(false);setScannerOpen(false)}} aria-label={t('Закрыть')}><X size={19}/></button></div><div className="sheet-body"><label className="field">{t('Название')}<input value={mealName} onChange={e=>setMealName(e.target.value)} placeholder={t('Например, паста с курицей')}/></label><label className="field">{t('Приём пищи')}<CustomSelect ariaLabel={t('Приём пищи')} value={mealType} options={mealTypes.map(([v,l])=>({value:v,label:t(l)}))} onChange={setMealType}/></label><div className="ingredient-search"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder={t('Найти ингредиент')}/><input type="number" min="1" value={grams} onChange={e=>setGrams(Number(e.target.value))} aria-label={t('Вес в граммах')}/><span>{t('г')}</span></div><div className="ingredient-options">{(search?filtered:catalogFoods).slice(0,10).map(f=><button key={f.id} onClick={()=>chooseFood(f)}><Plus size={14}/>{f.name}<small>{f.kcal} {t('ккал')}</small></button>)}<div className="custom-food"><input value={customName} onChange={e=>setCustomName(e.target.value)} placeholder={t('Свой продукт')}/><input type="number" min="0" value={customKcal} onChange={e=>setCustomKcal(e.target.value)} placeholder={t('ккал')}/><button disabled={!customName||!customKcal} onClick={()=>{chooseFood(enrichFood({name:customName,category:'Своё',kcal:Number(customKcal),p:0,c:0,f:0}));setCustomName('');setCustomKcal('')}} aria-label={t('Добавить свой продукт')}><Plus size={15}/></button></div></div><div className="selected-ingredients">{ingredients.map((i,index)=><div key={`${i.name}-${index}`}><span>{i.name}</span><label><input type="number" min="1" value={i.grams} onChange={e=>setIngredients(v=>v.map((item,n)=>n===index?{...item,grams:Number(e.target.value)}:item))}/> {t('г')}</label><b>{Math.round(i.kcal*i.grams/100)} {t('ккал')}</b><button onClick={()=>setIngredients(v=>v.filter((_,n)=>n!==index))} aria-label={t('Убрать')}><X size={14}/></button></div>)}{!ingredients.length&&<small>{t('Выберите продукты и укажите вес.')}</small>}</div><details ref={barcodeTools} className="advanced-tools" onToggle={e=>{if(!e.currentTarget.open)setScannerOpen(false)}}><summary><Camera size={15}/>{t('Штрихкод и фото')}</summary><div className="ocr-tools"><label className="photo-field"><Camera size={16}/>{t('Фото таблицы КБЖУ')}<input type="file" accept="image/*" capture="environment" onChange={e=>{const file=e.target.files?.[0]||null;setNutritionPhoto(file);if(file)runOcr(file)}}/></label>{nutritionPhoto&&<small>{ocrBusy?t('Распознаём фото…'):nutritionPhoto.name}</small>}{ocrText&&<details><summary>{t('Распознанный текст')}</summary><pre>{ocrText}</pre></details>}<label className="photo-field"><Camera size={16}/>{t('Фото упаковки')}<input type="file" accept="image/*" capture="environment" onChange={e=>setFrontPhoto(e.target.files?.[0]||null)}/></label>{frontPhoto&&<small>{frontPhoto.name}</small>}</div><div className="barcode-tools"><div><Barcode size={17}/><input ref={barcodeField} inputMode="numeric" value={barcode} onChange={e=>setBarcode(e.target.value)} placeholder={t('Штрихкод товара')}/><button onClick={()=>lookupBarcode()} disabled={barcodeBusy}>{barcodeBusy?<LoaderCircle className="spin" size={16}/>:<Search size={16}/>}{t('Найти')}</button></div><button className="camera-button" onClick={()=>{setScannerOpen(v=>!v);setBarcodeMessage('')}}><Camera size={16}/>{scannerOpen?t('Закрыть камеру'):t('Сканировать камерой')}</button>{scannerOpen&&<video ref={videoRef} className="barcode-video" playsInline muted/>}{barcodeMessage&&<small className="barcode-message">{barcodeMessage}</small>}{addProductOpen&&<div className="community-product-form"><b>{t('Добавить продукт в каталог')}</b><label>{t('Название')}<input value={productName} onChange={e=>setProductName(e.target.value)} placeholder={t('Например, молоко 2,5%')}/></label><label>{t('Бренд')}<input value={productBrand} onChange={e=>setProductBrand(e.target.value)} placeholder={t('Производитель')}/></label><div className="community-macros">{([['kcal','Ккал'],['protein','Белки'],['carbs','Углеводы'],['fat','Жиры']] as const).map(([key,label])=><label key={key}>{t(label)}<input type="number" min="0" max="1000" step="0.1" value={productMacros[key]} onChange={e=>setProductMacros(v=>({...v,[key]:e.target.value}))}/></label>)}</div><button onClick={saveCommunityFood} disabled={barcodeBusy||ocrBusy||!productName.trim()||!productMacros.kcal}><Plus size={15}/>{t('Сохранить продукт')}</button><button className="camera-button" onClick={()=>setAddProductOpen(false)}>{t('Закрыть')}</button></div>}</div></details></div><div className="recipe-total"><div><b>{Math.round(recipe.calories)} {t('ккал')}</b><small>{t('Б')} {recipe.protein==null?t('н/д'):recipe.protein.toFixed(1)} · {t('У')} {recipe.carbs==null?t('н/д'):recipe.carbs.toFixed(1)} · {t('Ж')} {recipe.fat==null?t('н/д'):recipe.fat.toFixed(1)} {t('г')}</small></div>{recipeNotice&&<small role="status">{recipeNotice}</small>}<div className="recipe-buttons"><button onClick={saveRecipe} disabled={saveSavedRecipe.isPending}><Bookmark size={15}/>{saveSavedRecipe.isPending?t('Сохраняем…'):t('В рецепты')}</button><button onClick={saveRecipeToDay} disabled={add.isPending}>{add.isPending?t('Добавляем…'):t('В дневник')}</button></div></div></section></div>,document.body)}

  {personalFormOpen&&createPortal(<div className="sheet-backdrop" onClick={()=>setPersonalFormOpen(false)}>
   <section className="sheet recipe-sheet" role="dialog" aria-modal="true" aria-label={t('Мой продукт')} onClick={e=>e.stopPropagation()}>
    <div className="sheet-head"><div><b>{t('Мой продукт')}</b><small>{t('КБЖУ на 100 г')}</small></div><button type="button" className="icon" onClick={()=>setPersonalFormOpen(false)} aria-label={t('Закрыть')}><X size={19}/></button></div>
    <div className="sheet-body">
     <label className="field">{t('Название')}<input value={productName} onChange={e=>setProductName(e.target.value)} placeholder={t('Например, протеиновый батончик')}/></label>
     <label className="field">{t('Бренд (необязательно)')}<input value={productBrand} onChange={e=>setProductBrand(e.target.value)} placeholder={t('Производитель')}/></label>
     {barcodeMessage&&<small role="status">{barcodeMessage}</small>}
     <label className="field">{t('Штрихкод (необязательно)')}<input inputMode="numeric" value={barcode} onChange={e=>setBarcode(e.target.value)} placeholder={t('8–14 цифр')} aria-invalid={!!barcode && !/^\d{8,14}$/.test(barcode.trim())}/></label>
     <div className="community-macros">{([['kcal','Ккал'],['protein','Белки'],['carbs','Углеводы'],['fat','Жиры']] as const).map(([key,label])=><label key={key}>{t(label)}<input type="number" min="0" step="0.1" value={productMacros[key]} onChange={e=>setProductMacros(v=>({...v,[key]:e.target.value}))}/></label>)}</div>
     <small>{t('Значения указываются на 100 г продукта.')}</small>

    </div>
    <div className="sheet-actions personal-actions">
     {pfError&&<p className="error" role="alert">{pfError}</p>}
     <button type="button" className="primary-button" onClick={submitPersonalFood} disabled={savePersonalFood.isPending}>{savePersonalFood.isPending?t('Сохраняем…'):t('Сохранить')}</button></div>
   </section>
  </div>,document.body)}
  <PromptDialog
    open={copyDayOpen}
    title={copyMealType?t('Копировать приём пищи'):t('Копировать день')}
    label={t('Дата назначения')}
    inputType="date"
    initialValue={selected===iso(today)?iso(new Date(new Date(`${selected}T12:00:00`).getTime()+86400000)):iso(today)}
    confirmLabel={t('Копировать')}
    busyLabel={t('Копируем…')}
    busy={copyDay.isPending}
    error={copyDayError}
    validate={(value)=>{
      if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return t('Введите дату в формате ГГГГ-ММ-ДД');
      if(value===selected)return t('Выберите другой день');
      return null;
    }}
    onSubmit={(value)=>copyDay.mutate({target_day:value,meal_type:copyMealType})}
    onCancel={()=>{setCopyDayOpen(false);setCopyMealType(null)}}
  />
 </section>;
}
