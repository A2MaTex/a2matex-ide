import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

const MENU_MARGIN = 8;
const MENU_WIDTH = 192;
const MENU_MAX_HEIGHT = 240;
const OPTION_HEIGHT = 32;

interface SourceOption {
  value: string;
  label: string;
  disabled?: boolean;
}

/** A compact source chooser whose popup cannot escape the inspector's viewport. */
export function BindingSourceSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: SourceOption[];
  onChange(value: string): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [active, setActive] = useState(0);
  const enabled = options.flatMap((option, index) => (option.disabled ? [] : [index]));
  const selected = options.findIndex((option) => option.value === value);
  const open = () => {
    setActive(selected >= 0 && !options[selected].disabled ? selected : (enabled[0] ?? 0));
    setAnchor(trigger.current?.getBoundingClientRect() ?? null);
  };
  const choose = (index: number) => {
    if (trigger.current?.matches(':disabled') || !options[index] || options[index].disabled) return;
    setAnchor(null);
    trigger.current?.focus();
    onChange(options[index].value);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Tab') {
      setAnchor(null);
      return;
    }
    if (event.key === 'Escape' && anchor) {
      event.preventDefault();
      event.stopPropagation();
      setAnchor(null);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (anchor) choose(active);
      else open();
      return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (!anchor) {
        open();
        return;
      }
      const position = enabled.indexOf(active);
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? enabled.length - 1
            : (position + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
      setActive(enabled[next] ?? 0);
    }
  };
  useEffect(() => {
    if (!anchor) return;
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        (trigger.current?.contains(event.target) || popup.current?.contains(event.target))
      )
        return;
      setAnchor(null);
    };
    const resize = () => setAnchor(null);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', resize);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [anchor]);
  useEffect(() => {
    if (anchor)
      popup.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [anchor, active]);

  const width = Math.max(
    0,
    Math.min(Math.max(MENU_WIDTH, anchor?.width ?? 0), window.innerWidth - MENU_MARGIN * 2),
  );
  const below = anchor ? Math.max(0, window.innerHeight - anchor.bottom - MENU_MARGIN) : 0;
  const above = anchor ? Math.max(0, anchor.top - MENU_MARGIN) : 0;
  const height = Math.min(MENU_MAX_HEIGHT, options.length * OPTION_HEIGHT + MENU_MARGIN);
  const opensBelow = below >= height || below >= above;
  const maxHeight = Math.min(height, opensBelow ? below : above);
  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={Boolean(anchor)}
        aria-controls={anchor ? `${id}-options` : undefined}
        aria-activedescendant={anchor ? `${id}-option-${active}` : undefined}
        onKeyDown={onKeyDown}
        onClick={() => (anchor ? setAnchor(null) : open())}
        onBlur={() => setAnchor(null)}
        className="inline-flex h-6 min-w-0 max-w-[55%] shrink-0 items-center gap-1 rounded-md px-1 text-[11px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate">{options[selected]?.label ?? 'Select source'}</span>
        <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
      </button>
      {anchor
        ? createPortal(
            <div
              data-binding-source-menu
              ref={popup}
              id={`${id}-options`}
              role="listbox"
              aria-label={label}
              className="fixed z-[110] overflow-y-auto rounded-md border border-border bg-panel p-1 text-xs text-foreground shadow-lg"
              style={{
                pointerEvents: 'auto',
                width,
                maxHeight,
                left: Math.max(
                  MENU_MARGIN,
                  Math.min(anchor.right - width, window.innerWidth - width - MENU_MARGIN),
                ),
                top: opensBelow ? anchor.bottom : Math.max(MENU_MARGIN, anchor.top - maxHeight),
              }}
            >
              {options.map((option, index) => (
                <div
                  key={option.value}
                  id={`${id}-option-${index}`}
                  role="option"
                  aria-selected={option.value === value}
                  aria-disabled={option.disabled || undefined}
                  data-active={index === active}
                  onPointerMove={() => {
                    if (!option.disabled) setActive(index);
                  }}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => choose(index)}
                  className={`flex h-8 items-center rounded px-2 ${option.disabled ? 'text-muted-foreground' : index === active ? 'cursor-pointer bg-accent text-accent-foreground' : 'cursor-pointer'}`}
                >
                  {option.label}
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
