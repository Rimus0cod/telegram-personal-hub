import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {I18nProvider} from './i18n-provider';
import DailyActivity from './DailyActivity';

vi.mock('./native/HealthSteps',()=>({default:({goal}:{goal:number})=><span>steps {goal}</span>}));
afterEach(()=>{cleanup();vi.restoreAllMocks();localStorage.clear()});
function open(owner=1,day='2026-12-21',android=false){
  cleanup();
  render(<I18nProvider initial="ru"><DailyActivity owner={owner} day={day} android={android}/></I18nProvider>);
}
const tap=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));
const water=()=>screen.getByRole('progressbar',{name:'Вода'}) as HTMLProgressElement;

it('persists drinks and undo separately by owner and day',()=>{
  open(); tap('+250 мл'); tap('+500 мл');
  open(2); expect(water().value).toBe(0);
  open(1,'2026-12-22'); expect(water().value).toBe(0);
  open(); expect(water().value).toBe(750);
  tap('Убрать последние 500 мл');
  open(); expect(water().value).toBe(250);
});
it('keeps goals across days and supports a custom drink',()=>{
  open(1,undefined,true);tap('Цели дня');
  fireEvent.change(screen.getByLabelText('Вода, мл'),{target:{value:'1700'}});
  fireEvent.change(screen.getByLabelText('Шаги'),{target:{value:'6500'}});
  tap('Сохранить'); open(1,'2026-12-22',true);
  expect(water().max).toBe(1700);
  screen.getByText('steps 6500');
  tap('Другой объём');
  fireEvent.change(screen.getByRole('spinbutton'),{target:{value:'320'}});
  tap('Добавить'); expect(water().value).toBe(320);
});
it('does not claim a failed write succeeded',()=>{
  open();vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error()});
  tap('+250 мл');screen.getByRole('alert');expect(water().value).toBe(0);
});
