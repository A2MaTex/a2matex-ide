import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const MENU_MARGIN = 8;
const MENU_MAX_HEIGHT = 224;
const OPTION_HEIGHT = 32;

/** Shared reference picker: existing inputs/outputs are selected, variable names may be typed freely. */
export function BindingReferenceField({
  id,
  label,
  menuLabel,
  value,
  options,
  allowCustomValue = false,
  placeholder,
  emptyMessage,
  invalid,
  onChange,
}: {
  id: string;
  label: string;
  menuLabel: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  allowCustomValue?: boolean;
  placeholder: string;
  emptyMessage: string;
  invalid: boolean;
  onChange(value: string): void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState('');
  const selected = options.find((option) => option.value === value);
  const matches = options.filter((option) =>
    option.label
      .toLocaleLowerCase()
      .includes((allowCustomValue ? value : query).toLocaleLowerCase()),
  );
  const activeIndex = Math.min(active, matches.length - 1);
  const open = (resetSearch = true) => {
    if (input.current?.matches(':disabled')) return;
    if (resetSearch) setQuery('');
    setActive(0);
    setAnchor(container.current?.getBoundingClientRect() ?? null);
  };
  const choose = (nextValue: string) => {
    if (input.current?.matches(':disabled')) return;
    onChange(nextValue);
    setAnchor(null);
  };

  useEffect(() => {
    if (!anchor) return;
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        (container.current?.contains(event.target) || popup.current?.contains(event.target))
      )
        return;
      setAnchor(null);
    };
    const resize = () => setAnchor(null);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', resize);
    };
  }, [anchor]);
  useEffect(() => {
    if (anchor)
      popup.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [anchor, activeIndex, value, query]);

  const width = Math.max(0, Math.min(anchor?.width ?? 0, window.innerWidth - MENU_MARGIN * 2));
  const below = anchor ? Math.max(0, window.innerHeight - anchor.bottom - MENU_MARGIN) : 0;
  const above = anchor ? Math.max(0, anchor.top - MENU_MARGIN) : 0;
  const height = Math.min(
    MENU_MAX_HEIGHT,
    Math.max(1, matches.length) * OPTION_HEIGHT + MENU_MARGIN,
  );
  const opensBelow = below >= height || below >= above;
  const maxHeight = Math.min(height, opensBelow ? below : above);

  return (
    <div ref={container} className="relative min-w-0">
      <input
        ref={input}
        id={id}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={Boolean(anchor)}
        aria-controls={anchor ? `${id}-options` : undefined}
        aria-activedescendant={
          anchor && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined
        }
        aria-invalid={invalid}
        autoComplete="off"
        spellCheck={false}
        placeholder={anchor && !allowCustomValue ? 'Search…' : placeholder}
        value={allowCustomValue ? value : anchor ? query : (selected?.label ?? '')}
        onFocus={() => open()}
        onClick={() => {
          if (!anchor) open();
        }}
        onBlur={() => setAnchor(null)}
        onChange={(event) => {
          if (allowCustomValue) onChange(event.target.value);
          else setQuery(event.target.value);
          open(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && anchor) {
            event.preventDefault();
            event.stopPropagation();
            setAnchor(null);
          } else if (event.key === 'Tab') {
            setAnchor(null);
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!anchor) open();
            else if (matches.length > 0)
              setActive(
                (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) %
                  matches.length,
              );
          } else if (event.key === 'Enter' && anchor && activeIndex >= 0) {
            event.preventDefault();
            choose(matches[activeIndex]!.value);
          }
        }}
        className={`h-9 w-full min-w-0 rounded-md border bg-background pl-2.5 pr-9 text-xs text-foreground outline-none focus:border-primary ${invalid ? 'border-destructive' : 'border-border'}`}
      />
      <button
        type="button"
        aria-label={`Show ${menuLabel.toLowerCase()}`}
        aria-haspopup="listbox"
        aria-expanded={Boolean(anchor)}
        aria-controls={anchor ? `${id}-options` : undefined}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          if (anchor) setAnchor(null);
          else {
            input.current?.focus();
            open();
          }
        }}
        className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        <ChevronDown className="size-3.5" aria-hidden="true" />
      </button>
      {anchor
        ? createPortal(
            <div
              data-binding-reference-menu
              ref={popup}
              id={`${id}-options`}
              role="listbox"
              aria-label={menuLabel}
              className="fixed z-[110] overflow-y-auto rounded-md border border-border bg-panel p-1 text-xs text-foreground shadow-lg"
              style={{
                pointerEvents: 'auto',
                width,
                maxHeight,
                left: Math.max(
                  MENU_MARGIN,
                  Math.min(anchor.left, window.innerWidth - width - MENU_MARGIN),
                ),
                top: opensBelow ? anchor.bottom : Math.max(MENU_MARGIN, anchor.top - maxHeight),
              }}
            >
              {matches.length === 0 ? (
                <p className="px-2 py-2 text-[11px] text-muted-foreground">{emptyMessage}</p>
              ) : (
                matches.map((option, index) => (
                  <div
                    key={option.value}
                    id={`${id}-option-${index}`}
                    role="option"
                    aria-selected={option.value === value}
                    data-active={index === activeIndex}
                    title={option.label}
                    onPointerMove={() => setActive(index)}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => choose(option.value)}
                    className={`flex h-8 cursor-pointer items-center rounded px-2 ${index === activeIndex ? 'bg-accent text-accent-foreground' : ''}`}
                  >
                    <span className="truncate">{option.label}</span>
                  </div>
                ))
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
