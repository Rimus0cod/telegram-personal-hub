import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from './i18n-provider';
import { TimePicker } from './TimePicker';

afterEach(cleanup);

it('preserves minutes, cancels edits, accepts 24-hour times and clears the schedule',()=>{
  Object.assign(HTMLDialogElement.prototype,{
    showModal(this:HTMLDialogElement){this.setAttribute('open','')},
    close(this:HTMLDialogElement){this.removeAttribute('open')},
  });
  const change=vi.fn();
  const original=Object.getOwnPropertyDescriptor(HTMLDivElement.prototype,'scrollTop');
  const offsets=new WeakMap<HTMLDivElement,number>();
  // Closed dialogs have no layout in WebView. Model its ignored scroll writes.
  Object.defineProperty(HTMLDivElement.prototype,'scrollTop',{
    configurable:true,
    get(){return offsets.get(this)??0},
    set(value:number){if(this.closest('dialog[open]'))offsets.set(this,value)},
  });
  render(<I18nProvider initial="ru"><TimePicker value="00:07" onChange={change}/></I18nProvider>);
  const open=()=>fireEvent.click(screen.getByRole('button',{name:/Время, необязательно/}));
  open();
  expect(screen.getByRole('spinbutton',{name:'Минуты'})).toHaveAttribute('aria-valuenow','7');
  const minutes=screen.getByRole('spinbutton',{name:'Минуты'});
  const position=minutes.scrollTop;
  if(original)Object.defineProperty(HTMLDivElement.prototype,'scrollTop',original);
  else Reflect.deleteProperty(HTMLDivElement.prototype,'scrollTop');
  expect(position).toBe(7*46);
  fireEvent.keyDown(screen.getByRole('spinbutton',{name:'Часы'}),{key:'End'});
  fireEvent.click(screen.getByRole('button',{name:'Отмена'}));
  expect(change).not.toHaveBeenCalled();
  open();
  expect(screen.getByRole('spinbutton',{name:'Часы'})).toHaveAttribute('aria-valuenow','0');
  fireEvent.click(screen.getAllByText('23')[0]);
  fireEvent.click(screen.getByRole('button',{name:'Готово'}));
  expect(change).toHaveBeenCalledWith('23:07');
  open();
  fireEvent.click(screen.getByRole('button',{name:'Без времени'}));
  expect(change).toHaveBeenLastCalledWith('');
});
