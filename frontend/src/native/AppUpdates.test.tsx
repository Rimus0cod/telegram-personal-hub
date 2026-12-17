import '@testing-library/jest-dom/vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {I18nProvider} from '../i18n-provider';
import AppUpdates from './AppUpdates';

const api=vi.hoisted(()=>({request:vi.fn(),prepare:vi.fn(),install:vi.fn(),clear:vi.fn()}));
vi.mock('@capacitor/core',()=>({registerPlugin:()=>api}));
vi.mock('@capacitor/app',()=>({App:{getInfo:async()=>({version:'1.3.1',build:'7'})}}));
vi.mock('../api/client',()=>({request:api.request}));
const release={code:8,version:'1.3.2',size:4194304,sha256:'a'.repeat(64)};
const ui=(tab='home',blocked=false)=><I18nProvider initial="ru"><AppUpdates screen={tab} blocked={blocked}/></I18nProvider>;
afterEach(()=>{cleanup();vi.resetAllMocks()});

it('defers during a workout, downloads on Wi-Fi and requires an explicit install action',async()=>{
  api.request.mockResolvedValue(release);
  api.prepare.mockResolvedValue({ready:true});
  api.install.mockResolvedValueOnce({settings:true}).mockResolvedValue({settings:false});
  const view=render(ui('home',true));
  expect(api.request).not.toHaveBeenCalled();
  view.rerender(ui());
  const install=await screen.findByText('Установить');
  expect(api.prepare).toHaveBeenCalledWith({...release,automatic:true});
  expect(api.install).not.toHaveBeenCalled();
  fireEvent.click(install);
  await screen.findByText(/Разреши установку/);
  expect(api.install).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Установить'));
  await screen.findByText('Обновление готово к установке');
  expect(api.install).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByLabelText('Позже'));
  expect(screen.queryByText('Установить')).toBeNull();
  view.rerender(ui('profile'));
  expect(screen.getByText('Установить')).toBeVisible();
  view.rerender(ui('profile',true));
  expect(screen.queryByText('Установить')).toBeNull();
});

it('allows metered download only on demand and refuses a failed verification',async()=>{
  api.request.mockResolvedValue(release);
  api.prepare.mockResolvedValueOnce({ready:false}).mockRejectedValueOnce(Error());
  render(ui());
  fireEvent.click(await screen.findByText('Скачать'));
  await screen.findByText(/Не удалось проверить/);
  expect(api.prepare).toHaveBeenLastCalledWith({...release,automatic:false});
  expect(api.install).not.toHaveBeenCalled();
  expect(screen.queryByText('Установить')).toBeNull();
});

it('retries from profile, skips current or older builds and cleans stale files',async()=>{
  api.request.mockRejectedValueOnce(Error()).mockResolvedValue({...release,code:7});
  api.clear.mockResolvedValue(undefined);
  render(ui('profile'));
  await screen.findByText(/Не удалось проверить/);
  fireEvent.click(screen.getByText('Проверить'));
  await waitFor(()=>expect(api.clear).toHaveBeenCalledOnce());
  expect(screen.getByText('Установлена последняя версия')).toBeVisible();
  fireEvent(document,new Event('visibilitychange'));
  expect(api.request).toHaveBeenCalledTimes(2);
  expect(api.prepare).not.toHaveBeenCalled();
});
