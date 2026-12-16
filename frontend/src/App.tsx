import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import Nutrition from './Nutrition';
import Planner from './Planner';
import FocusTimer from './focus/FocusTimer';
import { useFocusTimer } from './focus/useFocusTimer';
import { classifyDeliveryError } from './focus/delivery';
import { useI18n } from './i18n-provider';
import { friendlyError, LANGUAGE_LABELS, SUPPORTED_LANGUAGES } from './i18n';
import type { CompletedSession } from './focus/timer';
import { request, type ApiError } from './api/client';
import {
  getTelegramInitData,
  getTelegramUser,
  getTelegramWebApp,
  initTelegramWebApp,
  useTelegramBackButton,
  useTelegramHomeScreen,
} from './api/telegram';
import WorkoutHome from './workout/WorkoutHome';
import { getActiveSession, getProgramDetail, listPrograms } from './workout/api';
import { workoutKeys } from './workout/queryKeys';
import { findNextScheduledWorkout } from './workout/schedule-utils';
import { useStartWorkoutSession } from './workout/useStartWorkoutSession';
import { CloudSun, CheckSquare, StickyNote, Timer, Plus, Search, Trash2, Sun, Cloud, CloudRain, CloudSnow, CloudFog, CloudLightning, LocateFixed, RefreshCw, Droplets, Wind, Sunrise, Sunset, Pencil, X, Check, MapPin, Copy, BookOpen, ArrowLeft, CalendarDays, UserRound, Home, Utensils, Dumbbell, Globe, Play, Download } from 'lucide-react';
import { loadWeatherLocation, saveWeatherLocation } from './weather-location';
import './style.css';

type Tab='home'|'tasks'|'notes'|'workout'|'focus'|'weather'|'nutrition';
const TAB_TITLES:Record<Tab,string>={home:'Главная',tasks:'План',notes:'Заметки',workout:'Тренировки',focus:'Фокус',weather:'Погода',nutrition:'Питание'};
function prepareNoteMarkdown(source:string){
 const lines=source.replace(/\r\n?/g,'\n').split('\n');
 const isPipeRow=(line:string)=>line.includes('|')&&line.split('|').length>=3;
 for(let i=0;i<lines.length;){
  if(!isPipeRow(lines[i])||/^\s*\|?\s*:?-{3,}/.test(lines[i])){i++;continue}
  let end=i;while(end<lines.length&&isPipeRow(lines[end]))end++;
  if(end-i>=2&&!/^\s*\|?\s*:?-{3,}/.test(lines[i+1])){
   const columns=lines[i].split('|').length-1;
   lines.splice(i+1,0,Array(columns+1).fill('---').join(' | '));
   end++;
  }
  i=end;
 }
 return lines.join('\n');
}
function weatherInfo(code:number,isDay=true){
 if(code===0)return {label:'Ясно',Icon:isDay?Sun:CloudSun};
 if([1,2].includes(code))return {label:'Переменная облачность',Icon:CloudSun};
 if(code===3)return {label:'Облачно',Icon:Cloud};
 if([45,48].includes(code))return {label:'Туман',Icon:CloudFog};
 if([51,53,55,56,57,61,63,65,66,67,80,81,82].includes(code))return {label:'Дождь',Icon:CloudRain};
 if([71,73,75,77,85,86].includes(code))return {label:'Снег',Icon:CloudSnow};
 if([95,96,99].includes(code))return {label:'Гроза',Icon:CloudLightning};
 return {label:'Переменная облачность',Icon:CloudSun};
}
export default function App(){
 const { t, language, setLanguage, formatDate, formatNumber } = useI18n();
 const [tab,setTab]=useState<Tab>('home'),[draft,setDraft]=useState(''),[noteContent,setNoteContent]=useState(''),[editingNote,setEditingNote]=useState<any>(null),[viewingNote,setViewingNote]=useState<any>(null),[city,setCity]=useState(''),[selectedCityName,setSelectedCityName]=useState(''),[cityOptions,setCityOptions]=useState<any[]>([]),[searchingCities,setSearchingCities]=useState(false),[loadingWeather,setLoadingWeather]=useState(false),[searchText,setSearchText]=useState(''),[query,setQuery]=useState(''),[notice,setNotice]=useState('');
 const [profileOpen,setProfileOpen]=useState(false),[avatarError,setAvatarError]=useState(false);
 const [noteComposerOpen,setNoteComposerOpen]=useState(false);
 const [weatherSearchOpen,setWeatherSearchOpen]=useState(false);
 const [workoutFullscreen,setWorkoutFullscreen]=useState(false);
 const [weatherPath,setWeatherPath]=useState(()=>{const saved=loadWeatherLocation();if(saved?.mode==='auto')return `/weather?latitude=${saved.latitude}&longitude=${saved.longitude}`;if(saved?.mode==='manual')return `/weather?city=${encodeURIComponent(saved.city)}`;return '/weather';});
 const telegram=getTelegramWebApp();
 const initData=getTelegramInitData();
 const telegramUser=getTelegramUser();
 const avatarUrl=telegramUser?.photo_url;
 const qc=useQueryClient(); const me=useQuery({queryKey:['me'],queryFn:()=>request('/auth/me'),retry:false,enabled:!!initData});
 const profileName=[me.data?.first_name,me.data?.last_name].filter(Boolean).join(' ')||telegramUser?.first_name||t('Профиль');
 const tasks=useQuery({queryKey:['tasks','all'],queryFn:()=>request('/tasks?status=all') as Promise<any[]> ,enabled:!!initData});
 const notes=useQuery({queryKey:['notes',query],queryFn:()=>request('/notes?q='+encodeURIComponent(query)) as Promise<any[]>,enabled:!!initData});
 const weather=useQuery({queryKey:['weather',weatherPath],queryFn:()=>request(weatherPath) as Promise<any>,enabled:!!initData,retry:false});
 const activeWorkout=useQuery({queryKey:workoutKeys.sessions.active(),queryFn:({signal})=>getActiveSession(signal),enabled:!!initData,retry:false});
 const activePrograms=useQuery({queryKey:workoutKeys.programs.list({status:'active',limit:10}),queryFn:({signal})=>listPrograms({status:'active',limit:10},signal),enabled:!!initData&&!activeWorkout.isLoading&&!activeWorkout.data&&!activeWorkout.isError});
 const primaryProgramId=activePrograms.data?.items?.[0]?.id;
 const activeProgramDetail=useQuery({queryKey:workoutKeys.programs.detail(primaryProgramId??0),queryFn:({signal})=>getProgramDetail(primaryProgramId!,signal),enabled:!!initData&&!activeWorkout.isLoading&&!activeWorkout.data&&!activeWorkout.isError&&primaryProgramId!==undefined});
 const nextScheduled=activeProgramDetail.data?findNextScheduledWorkout(activeProgramDetail.data):null;
 const todayScheduled=nextScheduled?.isToday?nextScheduled:null;
 const startWorkout=useStartWorkoutSession({onStarted:()=>setTab('workout')});
 const homeScreen=useTelegramHomeScreen();
 const showHomeScreenShortcut=homeScreen.canAdd&&homeScreen.status!=='added'&&homeScreen.status!=='unsupported';
 useEffect(()=>{initTelegramWebApp()},[]);
 const inWorkoutFullscreen=tab==='workout'&&workoutFullscreen;
 useTelegramBackButton(tab==='weather',()=>setTab('home'));
 const addNote=useMutation({mutationFn:()=>request('/notes',{method:'POST',body:JSON.stringify({title:draft,content:noteContent})}),onSuccess:()=>{setDraft('');setNoteContent('');setEditingNote(null);setNoteComposerOpen(false);setNotice(t('Заметка сохранена'));qc.invalidateQueries({queryKey:['notes']})},onError:(e:any)=>setNotice(friendlyError(e,t))});
 const updateNote=useMutation({mutationFn:({n,title,content}:any)=>request(`/notes/${n.id}`,{method:'PATCH',body:JSON.stringify({title,content})}),onSuccess:()=>{setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(false);setNotice(t('Заметка обновлена'));qc.invalidateQueries({queryKey:['notes']})},onError:(e:any)=>setNotice(friendlyError(e,t))});
 const remove=useMutation({mutationFn:(n:any)=>request(`/notes/${n.id}`,{method:'DELETE'}),onSuccess:(_data,n)=>{if(editingNote?.id===n.id){setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(false)}if(viewingNote?.id===n.id)setViewingNote(null);setNotice(t('Заметка удалена'));qc.invalidateQueries({queryKey:['notes']})},onError:(e:any)=>setNotice(t('Не удалось удалить заметку: {error}',{error:friendlyError(e,t)}))});
 const record=useMutation({mutationFn:(session:CompletedSession)=>request('/focus/sessions',{method:'POST',body:JSON.stringify({duration:session.durationMinutes,mode:session.mode,completed:true,started_at:new Date(session.startedAt).toISOString(),finished_at:new Date(session.finishedAt).toISOString(),...(session.clientId?{client_id:session.clientId}:{})})}),onSuccess:(_data,session)=>{qc.invalidateQueries({queryKey:['stats']});focusTimer.markSaved(session)},onError:(error,session)=>focusTimer.markFailed(session,classifyDeliveryError(error))});
 const focusTimer=useFocusTimer({onComplete:session=>record.mutate(session)});
 const stats=useQuery({queryKey:['stats'],queryFn:()=>request('/focus/stats'),enabled:!!initData});
 useEffect(()=>{if(!initData||city.trim().length<2||city.trim()===selectedCityName){setCityOptions([]);setSearchingCities(false);return}let active=true;setSearchingCities(true);const timer=setTimeout(()=>request('/weather/search?city='+encodeURIComponent(city.trim())).then((results:any[])=>{if(active)setCityOptions(results)}).catch((e:any)=>{if(active)setNotice(t('Не удалось найти город: {error}',{error:friendlyError(e,t)}))}).finally(()=>{if(active)setSearchingCities(false)}),300);return()=>{active=false;clearTimeout(timer)}},[city,selectedCityName]);
 useEffect(()=>{const timer=setTimeout(()=>setQuery(searchText.trim()),250);return()=>clearTimeout(timer)},[searchText]);
 useEffect(()=>{if(!viewingNote)return;const handleKey=(event:KeyboardEvent)=>{if(event.key==='Escape')setViewingNote(null)};window.addEventListener('keydown',handleKey);return()=>window.removeEventListener('keydown',handleKey)},[viewingNote]);
 async function chooseCity(name=city,latitude?:number,longitude?:number){if(!name.trim())return;setLoadingWeather(true);setNotice('');try{const params=new URLSearchParams({city:name.trim()});if(latitude!=null&&longitude!=null){params.set('latitude',String(latitude));params.set('longitude',String(longitude))}const path=`/weather?${params.toString()}`;const r=await request(path);setWeatherPath(path);qc.setQueryData(['weather',path],r);const selected=r.city||name;saveWeatherLocation({mode:'manual',city:selected,...(latitude!=null&&longitude!=null?{latitude,longitude}:{})});setCityOptions([]);setSelectedCityName(selected);setCity(selected);setNotice('')}catch(e:any){setNotice(t('Не удалось загрузить погоду: {error}',{error:friendlyError(e,t)}))}finally{setLoadingWeather(false)}}
 function useCurrentLocation(){if(!navigator.geolocation){setNotice(t('Геолокация недоступна в этом приложении.'));return}setLoadingWeather(true);setNotice(t('Определяем местоположение…'));navigator.geolocation.getCurrentPosition(async position=>{try{const {latitude,longitude}=position.coords;const path=`/weather?latitude=${latitude}&longitude=${longitude}`;const data=await request(path);setWeatherPath(path);qc.setQueryData(['weather',path],data);const selected=data.city||t('Моё местоположение');saveWeatherLocation({mode:'auto',latitude,longitude,city:selected});setSelectedCityName(selected);setCity(selected);setNotice('')}catch(e:any){setNotice(t('Не удалось загрузить погоду: {error}',{error:friendlyError(e,t)}))}finally{setLoadingWeather(false)}},error=>{setLoadingWeather(false);setNotice(error.code===1?t('Разрешите доступ к местоположению в настройках Telegram.'):t('Не удалось определить местоположение.'))},{enableHighAccuracy:false,timeout:10000,maximumAge:300000})}
 function confirmDeleteNote(note:any){const removeNote=()=>remove.mutate(note);const message=t('Удалить эту заметку?');if(telegram?.showConfirm){telegram.showConfirm(message,(confirmed:boolean)=>{if(confirmed)removeNote()})}else if(window.confirm(message))removeNote()}
 async function copyNote(note:any){try{await navigator.clipboard.writeText(`${note.title}\n\n${note.content||''}`);setNotice(t('Текст заметки скопирован'))}catch{setNotice(t('Не удалось скопировать текст на этом устройстве'))}}
 const list=tab==='notes'?notes.data:[];
 const currentWeather=weather.data?.current;
  const currentCondition=weatherInfo(currentWeather?.weather_code??0,currentWeather?.is_day!==0);
 const locationSource=weather.data?.location_source as string|undefined;
 const locationLabel=locationSource==='geolocation'?'Определено автоматически':locationSource==='saved'?'Последнее местоположение':locationSource==='manual'?'Выбрано вручную':'Местоположение';
 const authExpired=Boolean((me.error as ApiError|null)?.isAuthExpired||(activeWorkout.error as ApiError|null)?.isAuthExpired);
 function cycleLanguage(){const idx=SUPPORTED_LANGUAGES.indexOf(language);const next=SUPPORTED_LANGUAGES[(idx+1)%SUPPORTED_LANGUAGES.length];setLanguage(next)}
 return <main className={inWorkoutFullscreen?'workout-main-fullscreen':undefined}>{!inWorkoutFullscreen&&<header><h1>{tab==='home'?(me.data?.first_name?t('Привет, {name}',{name:me.data.first_name}):t('Главная')):t(TAB_TITLES[tab])}</h1><div className="header-actions"><button type="button" className="lang-toggle" onClick={cycleLanguage} aria-label={t('Язык: {lang}',{lang:LANGUAGE_LABELS[language]})} title={LANGUAGE_LABELS[language]}><Globe size={15}/><span>{language.toUpperCase()}</span></button><div className="profile-menu"><button className="avatar" onClick={()=>setProfileOpen(v=>!v)} aria-label={t('Открыть профиль')} aria-haspopup="dialog" aria-expanded={profileOpen} title={t('Профиль')}>{avatarUrl&&!avatarError?<img src={avatarUrl} alt="" onError={()=>setAvatarError(true)}/>:me.data?.first_name?.[0]||telegramUser?.first_name?.[0]||<UserRound size={18}/>}</button>{profileOpen&&<div className="profile-popover" role="dialog" aria-label={t('Профиль')}><b>{profileName}</b>{me.data?.username&&<small>@{me.data.username}</small>}<small>Telegram</small><div className="language-switch" role="group" aria-label={t('Язык')}>{SUPPORTED_LANGUAGES.map(code=><button type="button" key={code} className={language===code?'active':''} aria-pressed={language===code} onClick={()=>setLanguage(code)}>{LANGUAGE_LABELS[code]}</button>)}</div>{showHomeScreenShortcut&&<button type="button" className="home-shortcut-popover-btn" onClick={homeScreen.addToHomeScreen}><Download size={14}/><span>{t('Добавить на рабочий стол')}</span></button>}<button type="button" onClick={()=>setProfileOpen(false)}>{t('Закрыть')}</button></div>}</div></div></header>}
 {!initData&&<section className="card warning">{t('Откройте приложение через Telegram-бота, чтобы войти и сохранять свои данные. В обычном браузере Telegram не передаёт данные безопасного входа.')}</section>}
 {authExpired&&<section className="card warning" role="alert">{t('Сессия Telegram истекла. Откройте приложение заново через бота.')}</section>}
 {notice&&<button className="notice" onClick={()=>setNotice('')}>{notice} <span>×</span></button>}
 {tab==='home'&&<><button className="home-weather" onClick={()=>{setWeatherSearchOpen(!weather.data);setTab('weather')}}><currentCondition.Icon size={34}/><div><b>{currentWeather?.temperature_2m!=null?`${Math.round(currentWeather.temperature_2m)}° · ${t(currentCondition.label)}`:weather.isLoading?t('Загружаем погоду…'):t('Выберите город')}</b><small>{weather.data?.city||t('Прогноз на 5 дней')}</small></div><span className="chevron">›</span></button>
 {activeWorkout.data&&<section className="home-workout-card active" aria-label={t('Активная тренировка')}>
  <div className="home-workout-info">
   <span className="home-workout-badge"><Dumbbell size={14}/>{t('Активна')}</span>
   <b>{activeWorkout.data.name}</b>
   <small>{t('Выполнено подходов: {done} из {total}',{done:formatNumber(activeWorkout.data.completed_sets),total:formatNumber(activeWorkout.data.working_sets)})}</small>
  </div>
  <button type="button" className="primary-button compact" onClick={()=>setTab('workout')}><Play size={15}/><span>{t('Продолжить тренировку')}</span></button>
 </section>}
 {!activeWorkout.data&&!activeWorkout.isError&&todayScheduled&&<section className="home-workout-card today" aria-label={t('Тренировка на сегодня')}>
  <div className="home-workout-info">
   <span className="home-workout-badge"><CalendarDays size={14}/>{t('Тренировка на сегодня')}</span>
   <b>{todayScheduled.entry.title||todayScheduled.entry.template_name||todayScheduled.programName}</b>
   <small>{todayScheduled.programName} · {t('Неделя {num}',{num:formatNumber(todayScheduled.week.week_number)})}</small>
  </div>
  <button type="button" className="primary-button compact" disabled={activeWorkout.isLoading||startWorkout.isStarting||Boolean(activeWorkout.data)} onClick={()=>void startWorkout.startFromSchedule(todayScheduled.programId,todayScheduled.week.id,todayScheduled.entry.id,{name:todayScheduled.entry.title||todayScheduled.entry.template_name||todayScheduled.programName})}><Play size={15}/><span>{startWorkout.isStarting?t('Запуск…'):t('Начать')}</span></button>
 </section>}
 {initData&&!activeWorkout.data&&!activeWorkout.isLoading&&!activeWorkout.isError&&(activePrograms.isError||activeProgramDetail.isError)&&<div className="home-workout-error" role="alert"><span>{t('Не удалось загрузить расписание тренировок.')}</span><button type="button" className="secondary-button compact" disabled={activePrograms.isFetching||activeProgramDetail.isFetching} onClick={()=>{if(activePrograms.isError)void activePrograms.refetch();else void activeProgramDetail.refetch()}}><RefreshCw size={14}/><span>{t('Повторить')}</span></button></div>}
 {initData&&!activeWorkout.data&&!activeWorkout.isLoading&&!activeWorkout.isError&&!activePrograms.isLoading&&!activePrograms.isError&&!(primaryProgramId!==undefined&&activeProgramDetail.isLoading)&&!activeProgramDetail.isError&&!todayScheduled&&<section className="home-workout-card free" aria-label={t('Свободная тренировка')}>
  <div className="home-workout-info">
   <span className="home-workout-badge"><Dumbbell size={14}/>{t('Свободная тренировка')}</span>
   <b>{t('Быстрый старт без программы')}</b>
  </div>
  <button type="button" className="primary-button compact" disabled={startWorkout.isStarting||Boolean(activeWorkout.data)} onClick={()=>void startWorkout.startFree()}><Play size={15}/><span>{startWorkout.isStarting?t('Запуск…'):t('Начать')}</span></button>
 </section>}
 {activeWorkout.isError&&!authExpired&&<div className="home-workout-error" role="alert"><span>{t('Не удалось загрузить активную тренировку.')}</span><button type="button" className="secondary-button compact" disabled={activeWorkout.isFetching} onClick={()=>void activeWorkout.refetch()}><RefreshCw size={14}/><span>{t('Повторить')}</span></button></div>}
 {!activeWorkout.data&&startWorkout.error&&<div className="home-workout-error" role="alert"><span>{startWorkout.error.message}</span>{startWorkout.error.canRetry&&<button type="button" className="secondary-button compact" disabled={startWorkout.isStarting} onClick={()=>void startWorkout.retryLast()}><RefreshCw size={14}/><span>{t('Повторить')}</span></button>}</div>}
 {showHomeScreenShortcut&&<button type="button" className="home-shortcut-btn" onClick={homeScreen.addToHomeScreen}><Download size={16}/><span>{t('Добавить на рабочий стол')}</span></button>}
 <div className="home-grid"><button className="home-tile" onClick={()=>setTab('tasks')}><CheckSquare size={20}/><div><b>{tasks.data?.filter(t=>!t.completed).length??'—'}</b><span>{t('План')}</span></div></button><button className="home-tile" onClick={()=>setTab('notes')}><StickyNote size={20}/><div><b>{notes.data?.length??'—'}</b><span>{t('Заметки')}</span></div></button><button className="home-tile" onClick={()=>setTab('workout')}><Dumbbell size={20}/><div><b>{activeWorkout.data?t('Активна'):t('Тренировки')}</b><span>{activeWorkout.data?activeWorkout.data.name:t('Зал и программы')}</span></div></button><button className="home-tile" onClick={()=>setTab('nutrition')}><Utensils size={20}/><div><b>{t('Дневник')}</b><span>{t('Питание')}</span></div></button></div></>}
 {tab==='tasks'&&<Planner request={request} initData={initData}/>}

 {tab==='notes'&&<><div className="section-head"><div><b>{t('Заметки')}</b><small>{notes.data?.length??0}</small></div><button className="primary-button compact" onClick={()=>{setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(true)}}><Plus size={16}/>{t('Заметка')}</button></div>{noteComposerOpen&&<form className="note-form" onSubmit={e=>{e.preventDefault();if(!initData){setNotice(t('Откройте Mini App через Telegram, чтобы сохранять заметки.'));return}if(!draft.trim()){setNotice(t('Добавьте заголовок заметки.'));return}if(editingNote)updateNote.mutate({n:editingNote,title:draft.trim(),content:noteContent});else addNote.mutate()}}><input maxLength={200} value={draft} onChange={e=>setDraft(e.target.value)} placeholder={editingNote?t('Заголовок заметки'):t('Новая заметка')} disabled={!initData}/><textarea maxLength={20000} value={noteContent} onChange={e=>setNoteContent(e.target.value)} placeholder={t('Текст заметки…')} rows={4} disabled={!initData}/><div className="editor-meta"><small>{formatNumber(noteContent.length)} / {formatNumber(20000)}</small><div className="form-actions"><button type="button" className="secondary" onClick={()=>{setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(false)}}><X size={16}/>{t('Отмена')}</button><button type="submit" disabled={!initData||!draft.trim()||addNote.isPending||updateNote.isPending}>{addNote.isPending||updateNote.isPending?<RefreshCw className="spin" size={16}/>:editingNote?<Check size={16}/>:<Plus size={16}/>} {addNote.isPending||updateNote.isPending?t('Сохраняем…'):editingNote?t('Сохранить'):t('Добавить')}</button></div></div></form>}<label className="search"><Search size={17}/><input value={searchText} onChange={e=>setSearchText(e.target.value)} placeholder={t('Поиск по заметкам')}/>{searchText&&<button type="button" className="clear-search" onClick={()=>setSearchText('')} aria-label={t('Очистить поиск')}><X size={16}/></button>}</label>{notes.isFetching&&initData&&<p className="inline-loading"><RefreshCw className="spin" size={15}/> {t('Обновляем…')}</p>}{notes.isError&&<p className="error">{t('Не удалось загрузить заметки: {error}',{error:friendlyError(notes.error,t)})}</p>}<div className="notes-list">{list?.map((n:any)=><article className={`note-card ${editingNote?.id===n.id?'editing':''}`} key={n.id}><button className="note-open" onClick={()=>setViewingNote(n)} aria-label={t('Открыть заметку: {title}',{title:n.title})}><span className="note-card-title">{n.title}</span><span className="note-preview">{n.content||t('Нет текста')}</span><span className="note-date">{formatDate(new Date(n.updated_at),{day:'numeric',month:'short'})}</span></button><div className="note-actions"><button className="icon" onClick={()=>{setEditingNote(n);setDraft(n.title);setNoteContent(n.content);setNoteComposerOpen(true);window.scrollTo({top:0,behavior:'smooth'})}} aria-label={t('Редактировать')}><Pencil size={15}/></button><button className="icon danger-icon" onClick={()=>confirmDeleteNote(n)} aria-label={t('Удалить заметку')}><Trash2 size={15}/></button></div></article>)}</div>{notes.data?.length===0&&<p className="empty">{query?t('Ничего не найдено.'):t('Пока заметок нет.')}</p>}</>}
 {tab==='workout'&&<WorkoutHome initData={initData} activeSession={activeWorkout.data??null} activeSessionLoading={activeWorkout.isLoading} activeSessionError={activeWorkout.error} onFullscreenChange={setWorkoutFullscreen}/>}
 {tab==='weather'&&<><div className="weather-toolbar"><button className="location-button" onClick={useCurrentLocation} disabled={!initData||loadingWeather}><LocateFixed size={16}/><span>{t('Моё местоположение')}</span></button><button className="icon" onClick={()=>setWeatherSearchOpen(v=>!v)} aria-label={t('Изменить город')} title={t('Изменить город')}><Search size={18}/></button><button className="icon" onClick={()=>weather.refetch()} disabled={!initData||weather.isFetching} aria-label={t('Обновить погоду')} title={t('Обновить')}><RefreshCw className={weather.isFetching?'spin':''} size={17}/></button></div>{weatherSearchOpen&&<div className="weather-search-panel"><form className="city-form" onSubmit={e=>{e.preventDefault();const result=cityOptions[0];chooseCity(result?.name||city,result?.latitude,result?.longitude)}}><input value={city} onChange={e=>setCity(e.target.value)} placeholder={t('Город')}/><button aria-label={t('Найти город')} disabled={!initData||city.trim().length<2||loadingWeather}>{searchingCities?<RefreshCw className="spin"/>:<Search/>}</button></form>{cityOptions.length>0&&<div className="city-options">{cityOptions.map((c:any)=><button key={`${c.id}-${c.latitude}`} onClick={()=>chooseCity(c.name,c.latitude,c.longitude)}><MapPin size={17}/><span><b>{c.name}</b><small>{[c.admin1,c.country].filter(Boolean).join(', ')}</small></span></button>)}</div>}</div>}{loadingWeather&&<div className="weather-loading"><span className="loader"/> {t('Определяем погоду…')}</div>}{weather.isError&&(weather.error as any)?.status!==400&&!loadingWeather&&<p className="error">{t('Погоду не удалось загрузить: {error}',{error:friendlyError(weather.error,t)})}</p>}{weather.data&&<><section className="climate"><div className="climate-top"><div><b>{weather.data.city||t('Моё местоположение')}</b>{locationSource&&<small>{t(locationLabel)}</small>}</div><small>{currentWeather?.time?formatDate(new Date(currentWeather.time),{hour:'2-digit',minute:'2-digit'}):''}</small></div><div className="climate-main"><currentCondition.Icon size={44}/><strong>{Math.round(currentWeather?.temperature_2m??0)}°</strong><div><span>{t(currentCondition.label)}</span><small>{t('Ощущается {temp}°',{temp:Math.round(currentWeather?.apparent_temperature??0)})}</small></div></div><div className="weather-metrics"><div><Droplets size={16}/><b>{currentWeather?.relative_humidity_2m}%</b><small>{t('Влажность')}</small></div><div><Wind size={16}/><b>{Math.round(currentWeather?.wind_speed_10m??0)} {t('км/ч')}</b><small>{t('Ветер')}</small></div></div></section><div className="forecast">{weather.data.daily?.time.map((d:string,i:number)=>{const info=weatherInfo(weather.data.daily.weather_code[i]);const Icon=info.Icon;return <div className="day" key={d}><b>{i===0?t('Сегодня'):formatDate(new Date(`${d}T12:00:00`),{weekday:'short'})}</b><Icon size={20}/><small>{Math.round(weather.data.daily.temperature_2m_min[i])}° / {Math.round(weather.data.daily.temperature_2m_max[i])}°</small><small className="rain-chance"><Droplets size={11}/>{weather.data.daily.precipitation_probability_max?.[i]??0}%</small></div>})}</div><div className="sun-times"><span><Sunrise size={15}/>{weather.data.daily?.sunrise?.[0]?formatDate(new Date(weather.data.daily.sunrise[0]),{hour:'2-digit',minute:'2-digit'}):'—'}</span><span><Sunset size={15}/>{weather.data.daily?.sunset?.[0]?formatDate(new Date(weather.data.daily.sunset[0]),{hour:'2-digit',minute:'2-digit'}):'—'}</span></div></>}</>}
 {tab==='focus'&&<FocusTimer timer={focusTimer} stats={stats.data} statsError={stats.isError?friendlyError(stats.error,t):null} saveError={record.isError?friendlyError(record.error,t):null} saving={record.isPending}/>}
 {tab==='nutrition'&&<Nutrition request={request} initData={initData} setNotice={setNotice}/>}
 {viewingNote&&<div className="note-reader-backdrop" onClick={()=>setViewingNote(null)}><section className="note-reader" role="dialog" aria-modal="true" aria-labelledby="reader-title" onClick={e=>e.stopPropagation()}><div className="reader-toolbar"><button className="reader-back" onClick={()=>setViewingNote(null)}><ArrowLeft size={17}/>{t('К заметкам')}</button><button className="icon" onClick={()=>setViewingNote(null)} aria-label={t('Закрыть')}><X size={19}/></button></div><div className="reader-meta"><span><BookOpen size={15}/> {t('ЗАМЕТКА')}</span><span><CalendarDays size={14}/>{formatDate(new Date(viewingNote.updated_at),{day:'numeric',month:'long',year:'numeric'})}</span></div><h2 id="reader-title" className="reader-title">{viewingNote.title}</h2><div className="reader-content">{viewingNote.content?<ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize]} components={{a:({node,...props})=><a {...props} target="_blank" rel="noopener noreferrer"/>}}>{prepareNoteMarkdown(viewingNote.content)}</ReactMarkdown>:<span className="reader-empty">{t('В этой заметке пока нет текста.')}</span>}</div><div className="reader-actions"><button className="reader-copy" onClick={()=>copyNote(viewingNote)}><Copy size={16}/>{t('Копировать')}</button><button onClick={()=>{setEditingNote(viewingNote);setDraft(viewingNote.title);setNoteContent(viewingNote.content||'');setViewingNote(null);setNoteComposerOpen(true);window.scrollTo({top:0,behavior:'smooth'})}}><Pencil size={16}/>{t('Редактировать')}</button><button className="reader-delete" onClick={()=>confirmDeleteNote(viewingNote)}><Trash2 size={16}/>{t('Удалить')}</button></div></section></div>}
 {!inWorkoutFullscreen&&<nav>{([['home','Главная',Home],['tasks','План',CheckSquare],['notes','Заметки',StickyNote],['nutrition','Питание',Utensils],['workout','Тренировки',Dumbbell],['focus','Фокус',Timer]] as const).map(([value,label,Icon])=><button className={tab===value?'active':''} aria-current={tab===value?'page':undefined} onClick={()=>{if(tab!==value)setNotice('');setTab(value);window.scrollTo(0,0)}} key={value}><Icon size={18}/><span>{t(label)}</span></button>)}</nav>}</main>
}
