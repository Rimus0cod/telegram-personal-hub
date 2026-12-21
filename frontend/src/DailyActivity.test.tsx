import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from './i18n-provider';
import DailyActivity from './DailyActivity';

const mockRequest = vi.fn();
vi.mock('./api/client', () => ({ request: (...args: any[]) => mockRequest(...args) }));
vi.mock('./native/HealthSteps', () => ({ default: ({ goal }: { goal: number }) => <span>steps {goal}</span> }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
});

function open(owner = 1, day = '2026-12-21', android = false) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  cleanup();
  render(
    <QueryClientProvider client={qc}>
      <I18nProvider initial="ru">
        <DailyActivity owner={owner} day={day} android={android} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const water = () => screen.getByRole('progressbar', { name: 'Вода' }) as HTMLProgressElement;

it('reads shared server water and target, adds drinks, and undoes last drink', async () => {
  let ml = 500;
  mockRequest.mockImplementation(async (path: string, opts?: RequestInit) => {
    if (path === '/progress/water') return [{ day: '2026-12-21', ml }];
    if (path === '/auth/me') return { water_target_ml: 2500 };
    if (path === '/progress/water/2026-12-21/add' && opts?.method === 'POST') {
      const { delta_ml } = JSON.parse(String(opts.body));
      ml = Math.max(0, ml + delta_ml);
      return { day: '2026-12-21', ml };
    }
    throw new Error(`Unexpected ${path}`);
  });

  open();
  await waitFor(() => expect(water().value).toBe(500));
  expect(water().max).toBe(2500);

  tap('+250 мл');
  await waitFor(() => expect(water().value).toBe(750));

  tap('Убрать последние 250 мл');
  await waitFor(() => expect(mockRequest).toHaveBeenCalledWith(
    '/progress/water/2026-12-21/add',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ delta_ml: -250 }) }),
  ));
  await waitFor(() => expect(water().value).toBe(500));
});

it('updates water goal via server preferences and keeps steps goal locally', async () => {
  mockRequest.mockImplementation(async (path: string, opts?: RequestInit) => {
    if (path === '/progress/water') return [];
    if (path === '/auth/me') return { water_target_ml: 2200 };
    if (path === '/auth/preferences' && opts?.method === 'PATCH') return { ok: true };
    if (path === '/progress/water/2026-12-21/add' && opts?.method === 'POST') {
      const { delta_ml } = JSON.parse(String(opts.body));
      return { day: '2026-12-21', ml: delta_ml };
    }
    throw new Error(`Unexpected ${path}`);
  });

  open(1, '2026-12-21', true);
  await waitFor(() => expect(water().max).toBe(2200));

  tap('Цели дня');
  fireEvent.change(screen.getByLabelText('Вода, мл'), { target: { value: '1800' } });
  fireEvent.change(screen.getByLabelText('Шаги'), { target: { value: '6500' } });
  tap('Сохранить');

  await waitFor(() => expect(mockRequest).toHaveBeenCalledWith(
    '/auth/preferences',
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ water_target_ml: 1800 }) }),
  ));
  screen.getByText('steps 6500');

  tap('Другой объём');
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '320' } });
  tap('Добавить');
  await waitFor(() => expect(water().value).toBe(320));
});

it('does not claim a failed write succeeded', async () => {
  mockRequest.mockImplementation(async (path: string) => {
    if (path === '/progress/water') return [];
    if (path === '/auth/me') return { water_target_ml: 2200 };
    throw new Error('network error');
  });

  open();
  tap('+250 мл');
  await screen.findByRole('alert');
  expect(water().value).toBe(0);
});

it('shows load error with retry instead of displaying 0 when water fetch fails', async () => {
  let fail = true;
  mockRequest.mockImplementation(async (path: string) => {
    if (path === '/progress/water') {
      if (fail) throw new Error('offline');
      return [{ day: '2026-12-21', ml: 700 }];
    }
    if (path === '/auth/me') return { water_target_ml: 2200 };
    throw new Error(`Unexpected ${path}`);
  });

  open();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Не удалось загрузить данные');
  expect((screen.getByRole('button', { name: '+250 мл' }) as HTMLButtonElement).disabled).toBe(true);

  fail = false;
  tap('Повторить');
  await waitFor(() => expect(water().value).toBe(700));
  expect(screen.queryByRole('alert')).toBeNull();
});
