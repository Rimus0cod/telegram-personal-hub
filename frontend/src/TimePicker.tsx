import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Clock3, X } from 'lucide-react';
import { useI18n } from './i18n-provider';

const pad = (n: number) => String(n).padStart(2, '0');
const step = 46;

function Wheel({ size, initial, label, change }: {
  size: number; initial: number; label: string; change: (n: number) => void;
}) {
  const wheel = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState(initial);
  // The parent opens the native dialog in a layout effect. A closed dialog
  // has no scrollable layout, so position the wheels only after showModal().
  useEffect(() => { wheel.current!.scrollTop = initial * step }, [initial]);
  function select(n: number) {
    setSelected(n);
    change(n);
  }
  function jump(n: number) {
    const next = Math.max(0, Math.min(size - 1, n));
    wheel.current!.scrollTop = next * step;
    select(next);
  }
  return <div className="time-wheel" ref={wheel} tabIndex={0} role="spinbutton"
    aria-label={label} aria-valuenow={selected} aria-valuemin={0} aria-valuemax={size - 1}
    onKeyDown={e => {
      const keys: Record<string, number> = {
        ArrowUp: selected + 1, ArrowDown: selected - 1, Home: 0, End: size - 1,
        PageUp: selected + 5, PageDown: selected - 5,
      };
      if (Object.hasOwn(keys, e.key)) { e.preventDefault(); jump(keys[e.key]) }
    }}
    onScroll={e => select(Math.max(0, Math.min(size - 1, Math.round(e.currentTarget.scrollTop / step))))}
    style={{'--step': step+'px'} as React.CSSProperties}>
    {Array.from({length:size}, (_, n) =>
      <div key={n} aria-hidden="true" className={selected===n?'chosen':''} onClick={()=>jump(n)}>{pad(n)}</div>)}
  </div>;
}

export function TimePicker({value,onChange}:{value:string;onChange:(time:string)=>void}) {
  const {t} = useI18n();
  const [open,setOpen] = useState(false);
  return <>
    <button className="time-trigger" type="button" aria-label={t('Время, необязательно')+(value?' '+value:'')}
      aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <Clock3 size={16}/>{value || t('Время')}
    </button>
    {open && <TimeDialog value={value} onChange={onChange} close={()=>setOpen(false)}/>}
  </>;
}

function TimeDialog({value,onChange,close}:{value:string;onChange:(time:string)=>void;close:()=>void}) {
  const {t}=useI18n();
  const ref=useRef<HTMLDialogElement>(null);
  const [start]=useState(()=>{
    const now=new Date();
    return value ? value.split(':').map(Number) : [now.getHours(),now.getMinutes()];
  });
  const [hour,setHour]=useState(start[0]);
  const [minute,setMinute]=useState(start[1]);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    const scroll=document.body.style.overflow;
    document.body.style.overflow='hidden';
    return ()=>{document.body.style.overflow=scroll;dialog.close()};
  },[]);
  return <dialog ref={ref} className="time-dialog" aria-label={t('Время')}
    onCancel={close} onClick={e=>{if(e.target===e.currentTarget)close()}}>
    <div className="time-content">
      <div className="hub-row"><h2>{t('Время')}</h2><button type="button" aria-label={t('Отмена')} onClick={close}><X size={21}/></button></div>
      <div className="time-columns">
        <Wheel size={24} label={t('Часы')} initial={start[0]} change={setHour}/>
        <b>:</b>
        <Wheel size={60} label={t('Минуты')} initial={start[1]} change={setMinute}/>
      </div>
      <div className="hub-row">
        <button type="button" className="secondary-button" onClick={()=>{onChange('');close()}}>{t('Без времени')}</button>
        <button type="button" className="primary-button" onClick={()=>{onChange(pad(hour)+':'+pad(minute));close()}}>{t('Готово')}</button>
      </div>
    </div>
  </dialog>;
}
