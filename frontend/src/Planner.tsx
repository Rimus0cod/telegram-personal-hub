import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TimePicker } from './TimePicker';
import { ArrowLeft, ArrowRight, Check, Clock3, FileText, Hash, ListTodo, Pencil, Trash2, X } from 'lucide-react';
import { useI18n } from './i18n-provider';
import './planner.css';

type PlanTask = { id:number; title:string; completed:boolean; scheduled_date:string|null; scheduled_time:string|null; tags:string[] };
const iso = (date:Date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
const mondayOf = (date:Date) => { const value=new Date(date.getFullYear(),date.getMonth(),date.getDate()); value.setDate(value.getDate()-(value.getDay()+6)%7); return value; };
const shiftDate = (key:string, days:number) => { const value=new Date(`${key}T12:00:00`); value.setDate(value.getDate()+days); return iso(value); };

export default function Planner({request,initData,openDay}:{openDay:(day:string)=>void;request:(path:string,options?:RequestInit)=>Promise<any>;initData:string}) {
 const {t,formatDate}=useI18n(); const qc=useQueryClient(); const today=iso(new Date());
 const [selected,setSelected]=useState(today),[title,setTitle]=useState(''),[time,setTime]=useState(''),[tagsText,setTagsText]=useState(''),[editing,setEditing]=useState<PlanTask|null>(null),[showInbox,setShowInbox]=useState(false),[localError,setLocalError]=useState('');
 const start=mondayOf(new Date(`${selected}T12:00:00`));
 const days=useMemo(()=>Array.from({length:7},(_,i)=>{const d=new Date(start);d.setDate(start.getDate()+i);return iso(d)}),[iso(start)]);
 const tasks=useQuery({queryKey:['tasks','all'],queryFn:()=>request('/tasks?status=all') as Promise<PlanTask[]>,enabled:!!initData});

 const saveTask=useMutation({mutationFn:(payload:any)=>request(editing?`/tasks/${editing.id}`:'/tasks',{method:editing?'PATCH':'POST',body:JSON.stringify(payload)}),onSuccess:()=>{qc.invalidateQueries({queryKey:['tasks']});setTitle('');setTime('');setTagsText('');setEditing(null);setLocalError('')},onError:()=>setLocalError(t('Не удалось сохранить дело.'))});
 const toggle=useMutation({mutationFn:(task:PlanTask)=>request(`/tasks/${task.id}`,{method:'PATCH',body:JSON.stringify({completed:!task.completed})}),onSuccess:()=>qc.invalidateQueries({queryKey:['tasks']}),onError:()=>setLocalError(t('Не удалось обновить дело.'))});
 const remove=useMutation({mutationFn:(task:PlanTask)=>request(`/tasks/${task.id}`,{method:'DELETE'}),onSuccess:()=>qc.invalidateQueries({queryKey:['tasks']}),onError:()=>setLocalError(t('Не удалось удалить дело.'))});

 const dayTasks=(tasks.data||[]).filter(task=>task.scheduled_date===selected).sort((a,b)=>(a.scheduled_time||'99:99').localeCompare(b.scheduled_time||'99:99'));
 const inbox=(tasks.data||[]).filter(task=>!task.scheduled_date);
 const completed=dayTasks.filter(task=>task.completed).length;

 function submitTask(event:FormEvent){event.preventDefault();if(!title.trim())return;const tags=tagsText.split(/[ ,]+/).map(tag=>tag.replace(/^#/,'').trim()).filter(Boolean);saveTask.mutate({title:title.trim(),scheduled_date:selected,scheduled_time:time||null,tags});}
 function editTask(task:PlanTask){setEditing(task);setTitle(task.title);setTime(task.scheduled_time||'');setTagsText((task.tags||[]).join(', '));}
 return <section className="planner">
  <div className="planner-week-head"><div><span className="planner-eyebrow"><ListTodo size={14}/>{t('План недели')}</span><h2>{formatDate(new Date(`${selected}T12:00:00`),{month:'long',year:'numeric'})}</h2></div><div className="planner-week-controls"><button type="button" onClick={()=>setSelected(shiftDate(selected,-7))} aria-label={t('Предыдущая неделя')}><ArrowLeft size={17}/></button><button type="button" onClick={()=>setSelected(today)}>{t('Сегодня')}</button><button type="button" onClick={()=>setSelected(shiftDate(selected,7))} aria-label={t('Следующая неделя')}><ArrowRight size={17}/></button></div></div>
  <div className="planner-week" role="tablist" aria-label={t('Дни недели')}>{days.map(day=><button type="button" role="tab" aria-selected={selected===day} className={`planner-day ${selected===day?'selected':''} ${day===today?'today':''}`} key={day} onClick={()=>setSelected(day)}><small>{formatDate(new Date(`${day}T12:00:00`),{weekday:'short'})}</small><b>{new Date(`${day}T12:00:00`).getDate()}</b><i className={(tasks.data||[]).some(task=>task.scheduled_date===day)?'has-items':''}/></button>)}</div>
  {!initData&&<p className="planner-empty">{t('Откройте Mini App через Telegram, чтобы сохранять план.')}</p>}
  {initData&&<>
   <div className="planner-day-title"><div><span>{formatDate(new Date(`${selected}T12:00:00`),{weekday:'long',day:'numeric',month:'long'})}</span><small>{t('Выполнено {done} из {total}',{done:completed,total:dayTasks.length})}</small></div><span className="planner-progress"><i style={{width:dayTasks.length?`${completed/dayTasks.length*100}%`:'0%'}}/></span></div>
   {localError&&<p className="planner-error" role="alert">{localError}</p>}
   <form className="planner-task-form" onSubmit={submitTask}><input className="planner-task-title" value={title} onChange={e=>setTitle(e.target.value)} placeholder={t('Добавить дело на этот день')} maxLength={200}/><div className="planner-fields"><TimePicker value={time} onChange={setTime}/><label className="planner-tags-input"><Hash size={15}/><input aria-label={t('Теги через запятую')} value={tagsText} onChange={e=>setTagsText(e.target.value)} placeholder={t('работа, личное')}/></label><button type="submit" disabled={!title.trim()||saveTask.isPending} aria-label={editing?t('Сохранить'):t('Добавить')}><Check size={17}/></button>{editing&&<button type="button" className="cancel-edit" onClick={()=>{setEditing(null);setTitle('');setTime('');setTagsText('')}} aria-label={t('Отмена')}><X size={17}/></button>}</div></form>
   {tasks.isLoading&&<p className="planner-empty">{t('Загружаем план…')}</p>}{tasks.isError&&<p className="planner-error">{t('Не удалось загрузить план.')}</p>}
   <div className="planner-tasks">{dayTasks.map(task=><article className={`planner-task ${task.completed?'is-done':''}`} key={task.id}><button className="planner-check" type="button" onClick={()=>toggle.mutate(task)} aria-label={task.completed?t('Отметить невыполненным'):t('Отметить выполненным')}>{task.completed&&<Check size={15}/>}</button><div className="planner-task-info"><b>{task.title}</b><div className="planner-task-meta">{task.scheduled_time&&<span className="planner-time"><Clock3 size={12}/>{task.scheduled_time}</span>}{(task.tags||[]).map(tag=><span className="planner-tag" key={tag}>#{tag}</span>)}</div></div><button type="button" className="planner-icon" onClick={()=>editTask(task)} aria-label={t('Редактировать дело')}><Pencil size={15}/></button><button type="button" className="planner-icon" onClick={()=>remove.mutate(task)} aria-label={t('Удалить дело')}><Trash2 size={15}/></button></article>)}</div>
   {!dayTasks.length&&!tasks.isLoading&&<div className="planner-empty"><span>✦</span><b>{t('Пока свободный день')}</b><small>{t('Добавьте дело выше или оставьте место для отдыха.')}</small></div>}
   {!!inbox.length&&<div className="planner-inbox"><button type="button" onClick={()=>setShowInbox(v=>!v)}><span>{t('Без даты')} <i>{inbox.length}</i></span><span>{showInbox?'−':'+'}</span></button>{showInbox&&inbox.map(task=><article key={task.id}><span>{task.title}</span><button type="button" onClick={()=>request(`/tasks/${task.id}`,{method:'PATCH',body:JSON.stringify({scheduled_date:selected})}).then(()=>qc.invalidateQueries({queryKey:['tasks']})).catch(()=>setLocalError(t('Не удалось обновить дело.')))}>{t('Запланировать на этот день')}</button></article>)}</div>}
   <button type="button" className="hub-link" onClick={()=>openDay(selected)}><FileText size={18}/>{t('Дневник')} · {formatDate(new Date(selected+'T12:00:00'),{day:'numeric',month:'long'})}</button>
  </>}
 </section>;
}
