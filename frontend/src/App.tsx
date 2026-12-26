import { useState, useEffect, useCallback, useRef, useLayoutEffect } from 'react';
import { configureWidgets, useHomeWidgets } from './native/homeWidgets';
import { App as CapacitorApp } from '@capacitor/app';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Deferred, lazyScreen } from './lazyScreen';
import './nutrition.css';
import './planner.css';
import { useI18n } from './i18n-provider';
import { friendlyError, LANGUAGE_LABELS, SUPPORTED_LANGUAGES } from './i18n';
import { request, type ApiError } from './api/client';
import {
  getTelegramInitData,
  getTelegramUser,
  getTelegramWebApp,
  initTelegramWebApp,
  useTelegramBackButton,
  useTelegramHomeScreen,
} from './api/telegram';
import { ensureTmaSession } from './api/tmaSession';
import { getActiveSession, getProgramDetail, listPrograms, getSessionHistory } from './workout/api';
import { workoutKeys } from './workout/queryKeys';
import { findNextScheduledWorkout } from './workout/schedule-utils';
import { useStartWorkoutSession } from './workout/useStartWorkoutSession';
import {
  clearActiveWorkoutSnapshot,
  clearAllUserWorkoutCaches,
  loadActiveWorkoutSnapshot,
  saveActiveWorkoutSnapshot,
} from './workout/gym/offlineWorkoutSnapshot';
import { Plus, Search, Trash2, RefreshCw, Pencil, X, Check, Copy, BookOpen, ArrowLeft, CalendarDays, UserRound, Home, Utensils, Dumbbell, Play, Download, LogOut, ChartNoAxesCombined, ChevronRight, Target, ListTodo, Mic, Bell } from 'lucide-react';
import { TodayFood, TodayStreak, Body, Progress, useLocalDay } from './Fitness';
import { localDay } from './native/homeWidgets';
import {
  getMobileAuthSnapshot,
  hydrateMobileSession,
  logoutMobileSession,
  subscribeMobileAuth,
} from './api/mobileAuth';
import { isNativeAndroid, cancelFocusTimerNotification } from './native/timerNotification';
import { copyTextNative } from './native/nativeUtils';
import AppUpdates from './native/AppUpdates';
import DailyActivity from './DailyActivity';
import HealthSteps from './native/HealthSteps';
import OnboardingCard from './OnboardingCard';
import { useAndroidBackButton } from './native/useAndroidBackButton';
import { useThemePreference, type ThemePreference } from './theme';
import { useVoiceAiPreference } from './voiceAiPreference';
import { useTabSwipe, type SwipeDirection } from './useTabSwipe';
import './style.css';
import './fitness.css';
type Tab='home'|'tasks'|'notes'|'workout'|'progress'|'profile'|'nutrition';
const SWIPE_TABS:readonly Tab[]=['home','workout','nutrition','progress','profile'];
const TAB_TITLES:Record<Tab,string>={home:'Сегодня',tasks:'План',notes:'Дневник',workout:'Тренировки',progress:'Прогресс',profile:'Профиль',nutrition:'Питание'};
const Nutrition = lazyScreen(() => import('./Nutrition'));
const Planner = lazyScreen(() => import('./Planner'));
const NoteMarkdown = lazyScreen(() => import('./NoteMarkdown'));
const WorkoutHome = lazyScreen(() => import('./workout/WorkoutHome'));
const AndroidLoginScreen = lazyScreen(() => import('./native/AndroidLoginScreen'));
const AndroidTimerPilotScreen = lazyScreen<{ onClose?: () => void }>(() => import('./native/AndroidTimerPilotScreen'));

type Entry={id:number|string;title:string;content:string;updated_at:string;day?:string};
type DayEntry={day:string;content:string;updated_at:string};
function DeleteNoteDialog({entry,close,confirm}:{entry:Entry;close:()=>void;confirm:()=>void}) {
 const {t}=useI18n();
 const ref=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{
   const dialog=ref.current!;
   dialog.showModal();
   return ()=>dialog.close();
 },[]);
 return <dialog className="delete-note" ref={ref} aria-labelledby="delete-note-title"
    onCancel={close} onClick={e=>{if(e.target===e.currentTarget)close()}}>
   <div>
     <h2 id="delete-note-title">{t('Удалить эту заметку?')}</h2>
     <p>{entry.title}</p>
     <div className="hub-row">
       <button type="button" className="secondary-button" onClick={close}>{t('Отмена')}</button>
       <button type="button" className="primary-button" onClick={confirm}>{t('Удалить')}</button>
     </div>
   </div>
 </dialog>
}
export default function App(){
 const { t, language, setLanguage, formatDate, formatNumber } = useI18n();
 const { preference: themePref, setPreference: setThemePref } = useThemePreference();
 const { enabled: voiceAiEnabled, setEnabled: setVoiceAiEnabled } = useVoiceAiPreference();
 const [tab,setTab]=useState<Tab>('home'),[swipeAnim,setSwipeAnim]=useState<{dir:SwipeDirection;seq:number}|null>(null),[draft,setDraft]=useState(''),[noteContent,setNoteContent]=useState(''),[editingNote,setEditingNote]=useState<Entry|null>(null),[viewingNote,setViewingNote]=useState<Entry|null>(null),[searchText,setSearchText]=useState(''),[query,setQuery]=useState(''),[notice,setNotice]=useState('');
 const stageRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{
   const rememberHeight=()=>{
     document.documentElement.style.setProperty('--before-ime',window.innerHeight+'px');
   };
   const onFocus=(event:FocusEvent)=>{
     if(event.relatedTarget instanceof HTMLInputElement || event.relatedTarget instanceof HTMLTextAreaElement)return;
     if(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)rememberHeight();
   };
   document.addEventListener('focusin',onFocus);
   return ()=>document.removeEventListener('focusin',onFocus);
 },[]);
 const [deleteEntry,setDeleteEntry]=useState<Entry|null>(null);
 const [preview,setPreview]=useState(false);
 const [openGoals,setOpenGoals]=useState(false);
 const [selectedDay,setSelectedDay]=useState<string|null>(null);
 const [fromPlan,setFromPlan]=useState(false);
 const day=useLocalDay();
 function go(next:Tab,swipeDir?:SwipeDirection|null){
   let dir:SwipeDirection|null=swipeDir??null;
   if(swipeDir===undefined&&next!==tab){
     const fromIdx=SWIPE_TABS.indexOf(tab==='tasks'||tab==='notes'?'profile':tab);
     const toIdx=SWIPE_TABS.indexOf(next);
     if(fromIdx>=0&&toIdx>=0)dir=toIdx>fromIdx?'left':'right';
   }
   setSwipeAnim(dir?prev=>({dir,seq:(prev?.seq??0)+1}):null);
   setNotice(''); setPreview(false); setOpenGoals(false); setViewingNote(null); setDeleteEntry(null); setSelectedDay(null);
   setFromPlan(false); setNoteComposerOpen(false); setTab(next); window.scrollTo(0,0);
 }
 function openDay(key:string){
   go('notes'); setSearchText(''); setQuery(''); setFromPlan(tab==='tasks'||fromPlan); setSelectedDay(key);
 }
 const [showDiagnostics,setShowDiagnostics]=useState(false);
 const [diagTapCount,setDiagTapCount]=useState(0);
 const [noteComposerOpen,setNoteComposerOpen]=useState(false);
 const [workoutFullscreen,setWorkoutFullscreen]=useState(false);
 const initData=getTelegramInitData();
 const [mobileAuth,setMobileAuth]=useState(()=>getMobileAuthSnapshot());
 useEffect(()=>{
  let previous=getMobileAuthSnapshot().session?.user.id;
  const unsub=subscribeMobileAuth(snapshot=>{
   if(previous && previous!==snapshot.session?.user.id){
    qc.clear();
    go('home'); setDraft(''); setNoteContent(''); setEditingNote(null); setSearchText(''); setQuery(''); setShowDiagnostics(false);
   }
   previous=snapshot.session?.user.id;
   setMobileAuth(snapshot);
  });
  if(isNativeAndroid()&&!initData){void hydrateMobileSession()}
  return unsub;
 },[initData]);
 const authToken=initData||mobileAuth.session?.accessToken||'';
 const telegramUser=getTelegramUser();
 const qc=useQueryClient(); const me=useQuery({queryKey:['me'],queryFn:()=>request('/auth/me'),retry:false,enabled:!!authToken});
 const voiceOptions=useQuery({
   queryKey:['nutrition-voice-options'],
   enabled:tab==='profile'&&!!authToken,
   retry:false,
   staleTime:5*60_000,
   queryFn:()=>request('/nutrition/voice-options') as Promise<{gemini:boolean}>,
 });
 const profileName=[me.data?.first_name,me.data?.last_name].filter(Boolean).join(' ')||telegramUser?.first_name||mobileAuth.session?.user?.first_name||t('Профиль');
 const journalEnabled=!!authToken&&tab==='notes';
 const notes=useQuery({queryKey:['notes',query],queryFn:()=>request<Entry[]>('/notes?q='+encodeURIComponent(query)),enabled:journalEnabled});
 const days=useQuery({queryKey:['planner-day','list',query],queryFn:()=>request<DayEntry[]>('/planner/days?q='+encodeURIComponent(query)),enabled:journalEnabled});
 const selectedEntry=useQuery({queryKey:['planner-day',selectedDay],queryFn:()=>request<DayEntry>('/planner/days/'+selectedDay),enabled:journalEnabled&&!!selectedDay});
 function dayNote(row:DayEntry):Entry{
   return {...row,id:'day-'+row.day,title:formatDate(new Date(row.day+'T12:00:00'),{day:'numeric',month:'long',year:'numeric'})};
 }
 function editEntry(entry:Entry){
   setPreview(false);setEditingNote(entry);setDraft(entry.title);setNoteContent(entry.content);setViewingNote(null);
   setNoteComposerOpen(true);window.scrollTo(0,0);
 }
 useEffect(()=>{
   if(selectedDay&&selectedEntry.data?.day===selectedDay&&!selectedEntry.isFetching&&!selectedEntry.isError){
     editEntry(dayNote(selectedEntry.data));setSelectedDay(null);
   }
 },[selectedDay,selectedEntry.data,selectedEntry.isFetching,selectedEntry.isError]);
 const activeWorkout=useQuery({queryKey:workoutKeys.sessions.active(),queryFn:({signal})=>getActiveSession(signal),enabled:!!authToken,retry:false});
 const currentUserKey=me.data?.id??mobileAuth.session?.user?.id??telegramUser?.id??null;
 const isOfflineWorkoutError=Boolean(activeWorkout.isError&&activeWorkout.error&&((activeWorkout.error as ApiError).code==='network'||(activeWorkout.error as ApiError).code==='timeout'));
 const offlineActiveWorkout=isOfflineWorkoutError?loadActiveWorkoutSnapshot(currentUserKey):null;
 const resolvedActiveWorkout=activeWorkout.data??offlineActiveWorkout??null;
 useEffect(()=>{
  if(!currentUserKey)return;
  if(activeWorkout.data){saveActiveWorkoutSnapshot(currentUserKey,activeWorkout.data)}
  else if(activeWorkout.isSuccess&&activeWorkout.data===null){clearActiveWorkoutSnapshot(currentUserKey)}
 },[activeWorkout.data,activeWorkout.isSuccess,currentUserKey]);
 const activePrograms=useQuery({queryKey:workoutKeys.programs.list({status:'active',limit:10}),queryFn:({signal})=>listPrograms({status:'active',limit:10},signal),enabled:!!authToken&&!activeWorkout.isLoading&&!resolvedActiveWorkout&&!activeWorkout.isError});
 const primaryProgramId=activePrograms.data?.items?.[0]?.id;
 const activeProgramDetail=useQuery({queryKey:workoutKeys.programs.detail(primaryProgramId??0),queryFn:({signal})=>getProgramDetail(primaryProgramId!,signal),enabled:!!authToken&&!activeWorkout.isLoading&&!resolvedActiveWorkout&&!activeWorkout.isError&&primaryProgramId!==undefined});
 const nextScheduled=activeProgramDetail.data?findNextScheduledWorkout(activeProgramDetail.data):null;
 const todayScheduled=nextScheduled?.isToday?nextScheduled:null;
 const completedFilter={status:'completed' as const,limit:1};
 const latest=useQuery({
   queryKey:[...workoutKeys.sessions.history(completedFilter),'widget',me.data?.id,day],
   queryFn:({signal})=>getSessionHistory(completedFilter,signal),
   enabled:!!authToken&&!!me.data?.id&&tab==='home'&&!resolvedActiveWorkout&&!activeWorkout.isError,retry:false
 });
 const recent=latest.data?.items?.[0];
 const finishedToday=recent?.finished_at&&localDay(new Date(recent.finished_at))===day?recent:null;
 const openWidget=useCallback((target:string)=>{
  setShowDiagnostics(false); setOpenGoals(false); setViewingNote(null); setDeleteEntry(null); setNoteComposerOpen(false); setSelectedDay(null);
  setTab(target==='progress'?'progress':['nutrition','add','favorites'].includes(target)?'nutrition':'workout');
  window.scrollTo(0,0);
 },[]);
 const nativeOwner=import.meta.env.MODE==='android'&&!initData?mobileAuth.session?.user.id:null;
 const activityOwner=nativeOwner??me.data?.id;
 const widgetLink=useHomeWidgets(
  nativeOwner??null,
  me.data, resolvedActiveWorkout??(activeWorkout.isSuccess?null:undefined), nextScheduled,
  activePrograms.isSuccess && (!primaryProgramId || activeProgramDetail.isSuccess), openWidget
 );
 const startWorkout=useStartWorkoutSession({onStarted:()=>setTab('workout')});
 const homeScreen=useTelegramHomeScreen();
 const showHomeScreenShortcut=homeScreen.canAdd&&homeScreen.status!=='added'&&homeScreen.status!=='unsupported';
 useEffect(()=>{initTelegramWebApp();if(isNativeAndroid())void cancelFocusTimerNotification()},[]);
 useEffect(()=>{
  if(!authToken)return;
  let lastSyncAt=0;
  const syncOnResume=()=>{
   const now=Date.now();
   if(now-lastSyncAt<10_000)return;
   lastSyncAt=now;
   void qc.invalidateQueries({queryKey:['me']});
   void qc.invalidateQueries({queryKey:workoutKeys.sessions.active()});
   void qc.invalidateQueries({queryKey:['tasks']});
   void qc.invalidateQueries({queryKey:['notes']});
   void qc.invalidateQueries({queryKey:['nutrition']});
   void qc.invalidateQueries({queryKey:['workouts','sessions','history']});
   void qc.invalidateQueries({queryKey:['planner-day']}); void qc.invalidateQueries({queryKey:['progress']});
  };
  const onVis=()=>{if(document.visibilityState==='visible')syncOnResume()};
  document.addEventListener('visibilitychange',onVis);
  let disposed=false;
  let capHandle:{remove:()=>Promise<void>}|null=null;
  if(isNativeAndroid()){
   void CapacitorApp.addListener('appStateChange',(s)=>{if(!disposed&&s.isActive)syncOnResume()})
    .then(h=>{if(disposed)void h.remove().catch(()=>undefined);else capHandle=h})
    .catch(()=>undefined);
  }
  return()=>{
   disposed=true;
   document.removeEventListener('visibilitychange',onVis);
   if(capHandle)void capHandle.remove().catch(()=>undefined);
  };
 },[authToken,qc]);
 const inWorkoutFullscreen=tab==='workout'&&workoutFullscreen;
 function back(){
  if(deleteEntry){setDeleteEntry(null);return true}
  if(document.querySelector('.custom-select-backdrop,.sheet-backdrop,.dialog-backdrop')){
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));return true
  }
  const dialog=document.querySelector('dialog.time-dialog[open]');
  if(dialog){dialog.dispatchEvent(new Event('cancel'));return true}
  if(showDiagnostics){setShowDiagnostics(false);return true}
  if(viewingNote){setViewingNote(null);return true}
  if(noteComposerOpen){setNoteComposerOpen(false);return true}
  if(tab==='notes'||tab==='tasks'){go(tab==='notes'&&fromPlan?'tasks':'profile');return true}
  if(tab!=='home'){go('home');return true}
  return false;
 }
 useTelegramBackButton(tab==='tasks'||tab==='notes',back);
 useAndroidBackButton(back);
 function refreshEntries(){
   void qc.invalidateQueries({queryKey:['notes']});
   void qc.invalidateQueries({queryKey:['planner-day']});
 }
 function saveDay(day:string,content:string){
   return request('/planner/days/'+day,{method:'PUT',body:JSON.stringify({content})});
 }
 const addNote=useMutation({mutationFn:()=>request('/notes',{method:'POST',body:JSON.stringify({title:draft,content:noteContent})}),onSuccess:()=>{setDraft('');setNoteContent('');setEditingNote(null);setNoteComposerOpen(false);setNotice(t('Заметка сохранена'));qc.invalidateQueries({queryKey:['notes']})},onError:(e:any)=>setNotice(friendlyError(e,t))});
 const toggleReminder=useMutation({mutationFn:(enabled:boolean)=>request('/auth/reminder',{method:'PATCH',body:JSON.stringify({enabled,hour:20,tz_offset_min:-new Date().getTimezoneOffset()})}),onSuccess:()=>void qc.invalidateQueries({queryKey:['me']}),onError:(e:any)=>setNotice(friendlyError(e,t))});
 const reminderEnabled=Boolean(me.data?.evening_reminder_enabled);
 const updateNote=useMutation({mutationFn:({n,title,content}:any)=>n.day?saveDay(n.day,content):request(`/notes/${n.id}`,{method:'PATCH',body:JSON.stringify({title,content})}),onSuccess:()=>{setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(false);setNotice(t('Заметка обновлена'));refreshEntries()},onError:(e:any)=>setNotice(friendlyError(e,t))});
 const remove=useMutation({mutationFn:(n:Entry)=>n.day?saveDay(n.day,''):request(`/notes/${n.id}`,{method:'DELETE'}),onSuccess:(_data,n)=>{if(editingNote?.id===n.id){setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(false)}if(viewingNote?.id===n.id)setViewingNote(null);setNotice(t('Заметка удалена'));refreshEntries()},onError:(e:any)=>setNotice(t('Не удалось удалить заметку: {error}',{error:friendlyError(e,t)}))});
 useEffect(()=>{const timer=setTimeout(()=>setQuery(searchText.trim()),250);return()=>clearTimeout(timer)},[searchText]);
 useEffect(()=>{if(!viewingNote||deleteEntry)return;const handleKey=(event:KeyboardEvent)=>{if(event.key==='Escape')setViewingNote(null)};window.addEventListener('keydown',handleKey);return()=>window.removeEventListener('keydown',handleKey)},[viewingNote,deleteEntry]);
 async function copyNote(note:any){try{await copyTextNative(`${note.title}\n\n${note.content||''}`);setNotice(t('Текст заметки скопирован'))}catch{setNotice(t('Не удалось скопировать текст на этом устройстве'))}}
 const list=[...(notes.data??[]),...(days.data??[]).map(dayNote)].sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at));
 const authExpired=Boolean((me.error as ApiError|null)?.isAuthExpired||(activeWorkout.error as ApiError|null)?.isAuthExpired);
 useEffect(()=>{
  if(!initData)return;
  let cancelled=false;
  void ensureTmaSession(initData,telegramUser?.id).then(session=>{
   if(cancelled||!session)return;
   const meErr=qc.getQueryState(['me'])?.error as ApiError|null|undefined;
   const activeErr=qc.getQueryState(workoutKeys.sessions.active())?.error as ApiError|null|undefined;
   if(meErr?.isAuthExpired)void qc.invalidateQueries({queryKey:['me']});
   if(activeErr?.isAuthExpired)void qc.invalidateQueries({queryKey:workoutKeys.sessions.active()});
  });
  return()=>{cancelled=true};
 },[initData,telegramUser?.id,qc]);
 async function handleMobileLogout(){await logoutMobileSession();clearAllUserWorkoutCaches();qc.clear();setNotice('')}
 const tabSwipe=useTabSwipe({
  tabs:SWIPE_TABS,
  current:tab,
  stageRef,
  enabled:!inWorkoutFullscreen&&!viewingNote&&!deleteEntry&&!noteComposerOpen&&!showDiagnostics&&SWIPE_TABS.includes(tab),
  onSelect:(next,dir)=>go(next,dir),
 });
 if(showDiagnostics){return <Deferred><AndroidTimerPilotScreen onClose={()=>setShowDiagnostics(false)}/></Deferred>}
 if(isNativeAndroid()&&!initData&&mobileAuth.hydrated&&!mobileAuth.session){return <Deferred><AndroidLoginScreen/></Deferred>}
 return <main className={inWorkoutFullscreen?'workout-main-fullscreen':undefined} {...tabSwipe}>
 {!inWorkoutFullscreen&&<header>
   {(tab==='tasks'||tab==='notes')&&<button type="button" className="icon" onClick={back} aria-label={t('Назад')}><ArrowLeft/></button>}
   <h1>{t(TAB_TITLES[tab])}</h1>
   {tab==='home'&&<span className="hub-date">{formatDate(new Date(day+'T12:00:00'),{weekday:'short',day:'numeric',month:'long'})}</span>}
 </header>}
 <div ref={stageRef} className={swipeAnim?`tab-stage tab-stage-${swipeAnim.dir}`:'tab-stage'} onAnimationEnd={e=>{if(e.target===e.currentTarget)setSwipeAnim(null)}}>
 {!authToken&&<section className="card warning">{t('Откройте приложение через Telegram-бота, чтобы войти и сохранять свои данные. В обычном браузере Telegram не передаёт данные безопасного входа.')}</section>}
 {authExpired&&<section className="card warning auth-expired-banner" role="alert">
   <span>{t('Сессия Telegram истекла. Откройте приложение заново через бота.')}</span>
   <button type="button" className="secondary-button compact" onClick={()=>{const wa=getTelegramWebApp();if(typeof wa?.close==='function')wa.close();else window.location.reload()}}>{t('Открыть заново')}</button>
 </section>}
 {notice&&<button type="button" role="status" aria-live="polite" className="notice" onClick={()=>setNotice('')}>{notice} <span>×</span></button>}
 {nativeOwner&&import.meta.env.VITE_PREVIEW!=='true'&&<AppUpdates key={'updates-'+nativeOwner} screen={tab}
   blocked={!!resolvedActiveWorkout||activeWorkout.isLoading||activeWorkout.isError||inWorkoutFullscreen}/>}
 {tab==='profile'&&authToken&&<>
   <section className="hub-panel identity"><span className="avatar">{telegramUser?.photo_url?<img src={telegramUser.photo_url} alt=""/>:profileName[0]}</span><div><b>{profileName}</b>{(me.data?.username||mobileAuth.session?.user?.username)&&<small>@{me.data?.username||mobileAuth.session?.user?.username}</small>}<small onClick={()=>{if(!isNativeAndroid())return;const next=diagTapCount+1;if(next>=5){setDiagTapCount(0);setShowDiagnostics(true)}else{setDiagTapCount(next)}}}>{isNativeAndroid()?'Personal Hub · Android':'Telegram'}</small></div></section>
   <Body day={day} profile/>
   {nativeOwner&&<HealthSteps key={nativeOwner} owner={nativeOwner} day={day} profile/>}
   <section className="hub-panel hub-tools">
     <button type="button" className="hub-link" onClick={()=>{go('nutrition');setOpenGoals(true)}}><Target/>{t('Цели и БЖУ')}<ChevronRight/></button>
     <button type="button" className="hub-link" onClick={()=>go('tasks')}><ListTodo/>{t('План')}<ChevronRight/></button>
     <button type="button" className="hub-link" onClick={()=>go('notes')}><BookOpen/>{t('Дневник')}<ChevronRight/></button>
   </section>
   <section className="hub-panel settings">
     <b>{t('Язык')}</b>
     <div className="language-switch" role="group" aria-label={t('Язык')}>
       {SUPPORTED_LANGUAGES.map(code => (
         <button
           type="button"
           key={code}
           className={language === code ? 'active' : ''}
           aria-pressed={language === code}
           onClick={() => setLanguage(code)}
         >
           {LANGUAGE_LABELS[code]}
         </button>
       ))}
     </div>
     <b>{t('Тема')}</b>
     <div className="language-switch" role="group" aria-label={t('Тема')}>
       {(['system', 'light', 'dark'] as ThemePreference[]).map(mode => (
         <button
           type="button"
           key={mode}
           className={themePref === mode ? 'active' : ''}
           aria-pressed={themePref === mode}
           onClick={() => setThemePref(mode)}
         >
           {t(mode === 'system' ? 'Системная' : mode === 'light' ? 'Светлая' : 'Тёмная')}
         </button>
       ))}
     </div>
     {voiceOptions.data?.gemini && (
       <button
         type="button"
         role="switch"
         aria-checked={voiceAiEnabled}
         className="setting-toggle"
         onClick={() => setVoiceAiEnabled(!voiceAiEnabled)}
       >
         <span className={`setting-toggle-icon ${voiceAiEnabled ? 'on' : ''}`} aria-hidden="true">
           <Mic size={17} />
         </span>
         <span className="setting-toggle-copy">
           <b>{t('ИИ-распознавание голоса')}</b>
           <small>
             {voiceAiEnabled
               ? t('Аудио обрабатывается через Google Gemini')
               : t('Локально на сервере (Whisper)')}
           </small>
         </span>
         <span className={`toggle-pill ${voiceAiEnabled ? 'on' : ''}`} aria-hidden="true">
           <span className="toggle-thumb" />
         </span>
       </button>
     )}
     {me.data && (
       <div className={`plan-card ${me.data.is_pro ? 'is-pro' : ''}`}>
         <div className="plan-card-head">
           <b>{t('Тариф')}</b>
           <span className={`plan-badge ${me.data.is_pro ? 'is-pro' : ''}`}>
             {me.data.is_pro ? 'Pro' : 'Free'}
           </span>
         </div>
         <small>
           {me.data.is_pro
             ? t('Активен до {date}', {
                 date: me.data.pro_until
                   ? formatDate(new Date(me.data.pro_until), { day: 'numeric', month: 'long', year: 'numeric' })
                   : '—',
               })
             : me.data.pro_enforcement_enabled
               ? t('ИИ-запросов сегодня: {used} из {limit}', {
                   used: me.data.ai_daily_used ?? 0,
                   limit: me.data.ai_daily_limit ?? 0,
                 })
               : t('Ранний доступ — все функции открыты')}
         </small>
       </div>
     )}
     {me.data && (
       <button
         type="button"
         role="switch"
         aria-checked={reminderEnabled}
         className="setting-toggle"
         disabled={toggleReminder.isPending}
         onClick={() => toggleReminder.mutate(!reminderEnabled)}
       >
         <span className={`setting-toggle-icon ${reminderEnabled ? 'on' : ''}`} aria-hidden="true">
           <Bell size={17} />
         </span>
         <span className="setting-toggle-copy">
           <b>{t('Вечернее напоминание')}</b>
           <small>
             {reminderEnabled
               ? t('В 20:00 в Telegram, если за день нет записей')
               : t('Напоминания отключены')}
           </small>
         </span>
         <span className={`toggle-pill ${reminderEnabled ? 'on' : ''}`} aria-hidden="true">
           <span className="toggle-thumb" />
         </span>
       </button>
     )}
     {import.meta.env.MODE === 'android' && isNativeAndroid() && (
       <button
         type="button"
         className="hub-link"
         onClick={() => { void configureWidgets().catch(() => setNotice(t('Добавить на рабочий стол'))); }}
       >
         <Plus size={14} />
         <span>{t('Виджеты')}</span>
       </button>
     )}
     {isNativeAndroid() && mobileAuth.session && (
       <button type="button" className="hub-link" onClick={() => void handleMobileLogout()}>
         <LogOut size={14} />
         <span>{t('Выйти')}</span>
       </button>
     )}
   </section>
 </>}
 {tab==='progress'&&authToken&&<Progress day={day}/>}
 {tab==='home'&&<>
 {authToken&&<TodayStreak day={day}/>}
 {authToken&&me.data&&!resolvedActiveWorkout&&<OnboardingCard key={me.data.id} profile={me.data} day={day} onSaved={msg=>setNotice(msg)}/>}
 {authToken&&<TodayFood day={day} profile={me.data} profileError={me.isError} onOpen={()=>go('nutrition')}/>}
 {finishedToday&&!resolvedActiveWorkout&&<section className="home-workout-card">
   <div className="home-workout-info">
     <span className="home-workout-badge"><Check size={15}/>{t('Завершена')}</span>
     <b>{finishedToday.name}</b>
   </div>
   <b>{finishedToday.unknown_actual_sets?'≥':''}{formatNumber(finishedToday.actual_volume)} {t('кг')}</b>
 </section>}
 {resolvedActiveWorkout&&<section className="home-workout-card active" aria-label={t('Активная тренировка')}>
  <div className="home-workout-info">
   <span className="home-workout-badge"><Dumbbell size={14}/>{t('Активна')}</span>
   <b>{resolvedActiveWorkout.name}</b>
   <small>{t('Выполнено подходов: {done} из {total}',{done:formatNumber(resolvedActiveWorkout.completed_sets),total:formatNumber(resolvedActiveWorkout.working_sets)})}</small>
  </div>
  <button type="button" className="primary-button compact" onClick={()=>setTab('workout')}><Play size={15}/><span>{t('Продолжить тренировку')}</span></button>
 </section>}
 {!resolvedActiveWorkout&&!activeWorkout.isError&&todayScheduled&&<section className="home-workout-card today" aria-label={t('Тренировка на сегодня')}>
  <div className="home-workout-info">
   <span className="home-workout-badge"><CalendarDays size={14}/>{t('Тренировка на сегодня')}</span>
   <b>{todayScheduled.entry.title||todayScheduled.entry.template_name||todayScheduled.programName}</b>
   <small>{todayScheduled.programName} · {t('Неделя {num}',{num:formatNumber(todayScheduled.week.week_number)})}</small>
  </div>
  <button type="button" className="primary-button compact" disabled={activeWorkout.isLoading||startWorkout.isStarting||Boolean(resolvedActiveWorkout)} onClick={()=>void startWorkout.startFromSchedule(todayScheduled.programId,todayScheduled.week.id,todayScheduled.entry.id,{name:todayScheduled.entry.title||todayScheduled.entry.template_name||todayScheduled.programName})}><Play size={15}/><span>{startWorkout.isStarting?t('Запуск…'):t('Начать')}</span></button>
 </section>}
 {authToken&&!resolvedActiveWorkout&&!activeWorkout.isLoading&&!activeWorkout.isError&&(activePrograms.isError||activeProgramDetail.isError)&&<div className="home-workout-error" role="alert"><span>{t('Не удалось загрузить расписание тренировок.')}</span><button type="button" className="secondary-button compact" disabled={activePrograms.isFetching||activeProgramDetail.isFetching} onClick={()=>{if(activePrograms.isError)void activePrograms.refetch();else void activeProgramDetail.refetch()}}><RefreshCw size={14}/><span>{t('Повторить')}</span></button></div>}
 {authToken&&!resolvedActiveWorkout&&!activeWorkout.isLoading&&!activeWorkout.isError&&!activePrograms.isLoading&&!activePrograms.isError&&!(primaryProgramId!==undefined&&activeProgramDetail.isLoading)&&!activeProgramDetail.isError&&!todayScheduled&&<section className="home-workout-card free" aria-label={t('Свободная тренировка')}>
  <div className="home-workout-info">
   <span className="home-workout-badge"><Dumbbell size={14}/>{t('Свободная тренировка')}</span>
   <b>{t('Быстрый старт без программы')}</b>
  </div>
  <button type="button" className="primary-button compact" disabled={startWorkout.isStarting||Boolean(resolvedActiveWorkout)} onClick={()=>void startWorkout.startFree()}><Play size={15}/><span>{startWorkout.isStarting?t('Запуск…'):t('Начать')}</span></button>
 </section>}
 {activeWorkout.isError&&!offlineActiveWorkout&&!authExpired&&<div className="home-workout-error" role="alert"><span>{t('Не удалось загрузить активную тренировку.')}</span><button type="button" className="secondary-button compact" disabled={activeWorkout.isFetching} onClick={()=>void activeWorkout.refetch()}><RefreshCw size={14}/><span>{t('Повторить')}</span></button></div>}
 {!resolvedActiveWorkout&&startWorkout.error&&<div className="home-workout-error" role="alert"><span>{startWorkout.error.message}</span>{startWorkout.error.canRetry&&<button type="button" className="secondary-button compact" disabled={startWorkout.isStarting} onClick={()=>void startWorkout.retryLast()}><RefreshCw size={14}/><span>{t('Повторить')}</span></button>}</div>}
 {showHomeScreenShortcut&&<button type="button" className="home-shortcut-btn" onClick={homeScreen.addToHomeScreen}><Download size={16}/><span>{t('Добавить на рабочий стол')}</span></button>}
 {authToken&&activityOwner&&<DailyActivity key={activityOwner+':'+day} owner={activityOwner} day={day} android={!!nativeOwner}/>}
 {authToken&&<Body day={day}/>}</>}
 {(tab==='tasks'||fromPlan)&&<div hidden={tab!=='tasks'}><Deferred><Planner openDay={openDay} request={request} initData={authToken}/></Deferred></div>}
 {tab==='notes'&&<><div className="section-head"><button className="secondary-button compact" onClick={()=>openDay(localDay())}><CalendarDays size={16}/>{t('Заметка дня')}</button><button className="primary-button compact" onClick={()=>{setPreview(false);setSelectedDay(null);setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(true)}}><Plus size={16}/>{t('Заметка')}</button></div>{selectedDay&&(selectedEntry.isError?<button onClick={()=>void selectedEntry.refetch()}>{t('Не удалось загрузить заметку дня.')} {t('Повторить')}</button>:<p>{t('Загрузка…')}</p>)}{noteComposerOpen&&<form className="note-form" onSubmit={e=>{e.preventDefault();if(!authToken){setNotice(t('Откройте Mini App через Telegram, чтобы сохранять заметки.'));return}if(!draft.trim()){setNotice(t('Добавьте заголовок заметки.'));return}if(editingNote)updateNote.mutate({n:editingNote,title:draft.trim(),content:noteContent});else addNote.mutate()}}><input readOnly={!!editingNote?.day} maxLength={200} value={draft} onChange={e=>setDraft(e.target.value)} placeholder={editingNote?t('Заголовок заметки'):t('Новая заметка')} disabled={!authToken}/><button type="button" className="secondary-button compact" onClick={()=>setPreview(v=>!v)}>{preview?t('Редактировать'):t('Предпросмотр')}</button>{preview?<div className="daily-journal-preview"><Deferred><NoteMarkdown content={noteContent}/></Deferred></div>:<textarea maxLength={20000} value={noteContent} onChange={e=>setNoteContent(e.target.value)} placeholder={t('Текст заметки…')} rows={4} disabled={!authToken}/>}<div className="editor-meta"><small>{formatNumber(noteContent.length)} / {formatNumber(20000)}</small><div className="form-actions"><button type="button" className="secondary" onClick={()=>{setEditingNote(null);setDraft('');setNoteContent('');setNoteComposerOpen(false)}}><X size={16}/>{t('Отмена')}</button><button type="submit" disabled={!authToken||!!editingNote?.day&&!noteContent.trim()||!draft.trim()||addNote.isPending||updateNote.isPending}>{addNote.isPending||updateNote.isPending?<RefreshCw className="spin" size={16}/>:editingNote?<Check size={16}/>:<Plus size={16}/>} {addNote.isPending||updateNote.isPending?t('Сохраняем…'):editingNote?t('Сохранить'):t('Добавить')}</button></div></div></form>}<label className="search"><Search size={17}/><input maxLength={100} value={searchText} onChange={e=>setSearchText(e.target.value)} placeholder={t('Поиск по заметкам')}/>{searchText&&<button type="button" className="clear-search" onClick={()=>setSearchText('')} aria-label={t('Очистить поиск')}><X size={16}/></button>}</label>{notes.isFetching&&authToken&&<p className="inline-loading"><RefreshCw className="spin" size={15}/> {t('Обновляем…')}</p>}{days.isError&&<p className="error">{t('Не удалось загрузить заметку дня.')}</p>}{notes.isError&&<p className="error">{t('Не удалось загрузить заметки: {error}',{error:friendlyError(notes.error,t)})}</p>}<div className="notes-list">{list.map((n:Entry)=><article className={`note-card ${editingNote?.id===n.id?'editing':''}`} key={n.id}><button className="note-open" onClick={()=>setViewingNote(n)} aria-label={t('Открыть заметку: {title}',{title:n.title})}><span className="note-card-title">{n.title}</span><span className="note-preview">{n.content||t('Нет текста')}</span><span className="note-date">{formatDate(new Date(n.updated_at),{day:'numeric',month:'short'})}</span></button><div className="note-actions"><button className="icon" onClick={()=>{editEntry(n)}} aria-label={t('Редактировать')}><Pencil size={15}/></button><button className="icon danger-icon" onClick={()=>setDeleteEntry(n)} aria-label={t('Удалить заметку')}><Trash2 size={15}/></button></div></article>)}</div>{notes.isSuccess&&days.isSuccess&&!list.length&&<p className="empty">{query?t('Ничего не найдено.'):t('Пока заметок нет.')}</p>}</>}
 {tab==='workout'&&<Deferred><WorkoutHome widgetLink={widgetLink} initData={authToken} activeSession={resolvedActiveWorkout} activeSessionLoading={activeWorkout.isLoading} activeSessionError={offlineActiveWorkout?null:activeWorkout.error} onFullscreenChange={setWorkoutFullscreen}/></Deferred>}
 {tab==='nutrition'&&<Deferred><Nutrition openGoals={openGoals} widgetLink={widgetLink} request={request} initData={authToken} setNotice={setNotice}/></Deferred>}
 </div>
 {viewingNote&&<div className="note-reader-backdrop" onClick={()=>setViewingNote(null)}><section className="note-reader" role="dialog" aria-modal="true" aria-labelledby="reader-title" onClick={e=>e.stopPropagation()}><div className="reader-toolbar"><button type="button" className="reader-back" onClick={()=>setViewingNote(null)}><ArrowLeft size={17}/>{t('К заметкам')}</button><button type="button" className="icon" onClick={()=>setViewingNote(null)} aria-label={t('Закрыть')}><X size={19}/></button></div><div className="reader-meta"><span><BookOpen size={15}/> {t('Заметка')}</span><span><CalendarDays size={14}/>{formatDate(new Date(viewingNote.updated_at),{day:'numeric',month:'long',year:'numeric'})}</span></div><h2 id="reader-title" className="reader-title">{viewingNote.title}</h2><div className="reader-content">{viewingNote.content?<Deferred><NoteMarkdown content={viewingNote.content} reader/></Deferred>:<span className="reader-empty">{t('В этой заметке пока нет текста.')}</span>}</div><div className="reader-actions"><button type="button" className="reader-copy" onClick={()=>copyNote(viewingNote)}><Copy size={16}/>{t('Копировать')}</button><button type="button" onClick={()=>{editEntry(viewingNote)}}><Pencil size={16}/>{t('Редактировать')}</button><button type="button" className="reader-delete" onClick={()=>setDeleteEntry(viewingNote)}><Trash2 size={16}/>{t('Удалить')}</button></div></section></div>}
 {deleteEntry&&<DeleteNoteDialog entry={deleteEntry} close={()=>setDeleteEntry(null)}
   confirm={()=>{remove.mutate(deleteEntry);setDeleteEntry(null)}}/>}
 {!inWorkoutFullscreen&&<nav>{([['home',Home],['workout',Dumbbell],['nutrition',Utensils],['progress',ChartNoAxesCombined],['profile',UserRound]] as const).map(([value,Icon])=>{
   const current=tab==='tasks'||tab==='notes'?'profile':tab;
   return <button type="button" className={current===value?'active':''} aria-current={current===value?'page':undefined} onClick={()=>go(value)} key={value}><Icon size={20}/><span>{t(TAB_TITLES[value])}</span></button>
 })}</nav>}</main>
}
