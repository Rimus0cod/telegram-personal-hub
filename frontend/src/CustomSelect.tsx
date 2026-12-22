import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface CustomSelectOption {
  value: string;
  label: string;
}

interface CustomSelectProps {
  value: string;
  options: ReadonlyArray<CustomSelectOption>;
  onChange: (value: string) => void;
  ariaLabel: string;
  variant?: 'field' | 'icon';
  icon?: ReactNode;
  className?: string;
  title?: string;
  disabled?: boolean;
}

const VIEWPORT_MARGIN = 12;
const MENU_OFFSET = 6;
const ESTIMATED_OPTION_HEIGHT = 40;
const MENU_VERTICAL_PADDING = 8;

export default function CustomSelect({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'field',
  icon,
  className,
  title,
  disabled = false,
}: CustomSelectProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selectedIndex = options.findIndex(opt => opt.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : options[0];

  const closeMenu = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  };

  const openMenu = (initialIndex?: number) => {
    if (disabled || !options.length) return;
    const fallback = selectedIndex >= 0 ? selectedIndex : 0;
    const clamped =
      initialIndex === undefined
        ? fallback
        : Math.max(0, Math.min(options.length - 1, initialIndex));
    setHighlightedIndex(clamped);
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const estimatedHeight = options.length * ESTIMATED_OPTION_HEIGHT + MENU_VERTICAL_PADDING;
    const spaceBelow = viewportH - rect.bottom;
    const spaceAbove = rect.top;
    const openUpward = spaceBelow < estimatedHeight + 16 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      120,
      (openUpward ? spaceAbove : spaceBelow) - VIEWPORT_MARGIN - MENU_OFFSET,
    );

    const style: CSSProperties = { maxHeight };
    if (openUpward) {
      style.bottom = viewportH - rect.top + MENU_OFFSET;
    } else {
      style.top = rect.bottom + MENU_OFFSET;
    }

    if (variant === 'icon') {
      const rightOffset = Math.max(VIEWPORT_MARGIN, viewportW - rect.right);
      const maxWidth = Math.min(260, viewportW - VIEWPORT_MARGIN * 2);
      style.right = Math.min(rightOffset, Math.max(VIEWPORT_MARGIN, viewportW - 168 - VIEWPORT_MARGIN));
      style.minWidth = Math.min(168, maxWidth);
      style.maxWidth = maxWidth;
    } else {
      const maxWidth = Math.max(120, viewportW - VIEWPORT_MARGIN * 2);
      const width = Math.min(Math.max(rect.width, 160), maxWidth);
      const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, viewportW - width - VIEWPORT_MARGIN));
      style.left = left;
      style.width = width;
    }

    setMenuStyle(style);
  }, [open, options.length, variant]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDownCapture = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeMenu(true);
      }
    };

    const handleViewportChange = () => {
      closeMenu(false);
    };

    window.addEventListener('keydown', handleKeyDownCapture, true);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDownCapture, true);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const activeEl = menuRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${highlightedIndex}"]`,
    );
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [open, highlightedIndex]);

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    closeMenu(true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || !options.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        openMenu(selectedIndex >= 0 ? Math.min(options.length - 1, selectedIndex + 1) : 0);
      } else {
        setHighlightedIndex(prev => (prev + 1) % options.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openMenu(selectedIndex >= 0 ? Math.max(0, selectedIndex - 1) : options.length - 1);
      } else {
        setHighlightedIndex(prev => (prev - 1 + options.length) % options.length);
      }
    } else if (event.key === 'Home') {
      event.preventDefault();
      if (!open) openMenu(0);
      else setHighlightedIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      if (!open) openMenu(options.length - 1);
      else setHighlightedIndex(options.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        const picked = options[highlightedIndex];
        if (picked) handleSelect(picked.value);
      }
    }
  };

  const triggerClasses = [
    variant === 'icon' ? 'custom-select-icon-trigger' : 'custom-select-trigger',
    open ? 'open' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        aria-activedescendant={open ? `${listboxId}-opt-${highlightedIndex}` : undefined}
        title={title}
        disabled={disabled}
        className={triggerClasses}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleKeyDown}
      >
        {variant === 'icon' ? (
          icon
        ) : (
          <>
            <span className="custom-select-label">{selectedOption?.label ?? ''}</span>
            <ChevronDown size={16} className="custom-select-chevron" aria-hidden="true" />
          </>
        )}
      </button>
      {open &&
        createPortal(
          <div
            className="custom-select-backdrop"
            onClick={event => {
              event.stopPropagation();
              closeMenu(true);
            }}
          >
            <div
              ref={menuRef}
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel}
              className="custom-select-menu"
              style={menuStyle}
              onClick={event => event.stopPropagation()}
            >
              {options.map((option, index) => {
                const isSelected = option.value === value;
                const isHighlighted = index === highlightedIndex;
                return (
                  <button
                    key={option.value}
                    id={`${listboxId}-opt-${index}`}
                    data-option-index={index}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={-1}
                    className={`custom-select-option${isSelected ? ' selected' : ''}${isHighlighted ? ' highlighted' : ''}`}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    onClick={() => handleSelect(option.value)}
                  >
                    <span>{option.label}</span>
                    {isSelected && <Check size={15} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
