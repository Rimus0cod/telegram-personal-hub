import '@testing-library/jest-dom/vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {I18nProvider} from '../i18n-provider';
import HealthSteps from './HealthSteps';

const bridge=vi.hoisted(()=>({today:vi.fn(),connect:vi.fn(),disconnect:vi.fn(),settings:vi.fn()}));
vi.mock('@capacitor/core',()=>({registerPlugin:()=>bridge}));
afterEach(()=>{cleanup();vi.clearAllMocks()});

it('does not request access automatically and allows disconnecting after opt-in',async()=>{
  bridge.today.mockResolvedValue({state:'off'});
  bridge.connect.mockResolvedValue({state:'on',count:480});
  bridge.disconnect.mockResolvedValue({state:'off'});
  render(<I18nProvider initial="ru"><HealthSteps owner={7} day="2026-12-17" profile/></I18nProvider>);
  await waitFor(()=>expect(screen.getByText('Подключить')).toBeEnabled());
  expect(bridge.connect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Подключить'));
  fireEvent.click(await screen.findByText('Отключить'));
  await screen.findByText('Подключить');
  expect(bridge.disconnect).toHaveBeenCalledWith({owner:7});
});

it('keeps a known zero distinct from a missing step total',async()=>{
  bridge.today.mockResolvedValueOnce({state:'on',count:0}).mockResolvedValueOnce({state:'on'});
  render(<I18nProvider initial="ru"><HealthSteps owner={7} day="2026-12-17"/></I18nProvider>);
  fireEvent.click(await screen.findByText('0'));
  expect(await screen.findByText('Нет данных')).toBeInTheDocument();
});
