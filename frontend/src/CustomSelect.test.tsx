// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ArrowLeftRight } from 'lucide-react';
import CustomSelect from './CustomSelect';

const MEAL_OPTIONS = [
  { value: 'breakfast', label: 'Завтрак' },
  { value: 'lunch', label: 'Обед' },
  { value: 'dinner', label: 'Ужин' },
  { value: 'snack', label: 'Перекус' },
] as const;

afterEach(() => {
  cleanup();
});

describe('CustomSelect', () => {
  it('opens listbox on click, selects an option, and closes', () => {
    const onChange = vi.fn();
    render(
      <CustomSelect
        ariaLabel="Приём пищи"
        value="lunch"
        options={MEAL_OPTIONS}
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Приём пищи' });
    expect(trigger.textContent).toContain('Обед');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const listbox = screen.getByRole('listbox', { name: 'Приём пищи' });
    expect(listbox).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Обед' }).getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('option', { name: 'Ужин' }));
    expect(onChange).toHaveBeenCalledWith('dinner');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('supports icon variant', () => {
    const onChange = vi.fn();
    render(
      <CustomSelect
        variant="icon"
        icon={<ArrowLeftRight size={14} />}
        ariaLabel="Приём пищи"
        title="Приём пищи"
        value="breakfast"
        options={MEAL_OPTIONS}
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Приём пищи' });
    expect(trigger.classList.contains('custom-select-icon-trigger')).toBe(true);

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('option', { name: 'Перекус' }));
    expect(onChange).toHaveBeenCalledWith('snack');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes only the dropdown on Escape and stops propagation to window listeners', () => {
    const parentEscape = vi.fn();
    window.addEventListener('keydown', parentEscape);

    try {
      render(
        <CustomSelect
          ariaLabel="Приём пищи"
          value="lunch"
          options={MEAL_OPTIONS}
          onChange={vi.fn()}
        />,
      );

      const trigger = screen.getByRole('combobox', { name: 'Приём пищи' });
      fireEvent.click(trigger);
      expect(screen.getByRole('listbox')).toBeTruthy();

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(parentEscape).not.toHaveBeenCalled();

      // Once closed, Escape reaches parent listeners normally.
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(parentEscape).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', parentEscape);
    }
  });

  it('closes when clicking the backdrop', () => {
    render(
      <CustomSelect
        ariaLabel="Приём пищи"
        value="lunch"
        options={MEAL_OPTIONS}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Приём пищи' }));
    const backdrop = document.querySelector('.custom-select-backdrop');
    expect(backdrop).toBeTruthy();

    fireEvent.click(backdrop!);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('supports keyboard ArrowDown and Enter selection', () => {
    const onChange = vi.fn();
    render(
      <CustomSelect
        ariaLabel="Приём пищи"
        value="breakfast"
        options={MEAL_OPTIONS}
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Приём пищи' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(trigger, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('lunch');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
