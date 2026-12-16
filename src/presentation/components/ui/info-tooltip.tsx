import { Info } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const TOOLTIP_MARGIN = 8;
const TOOLTIP_WIDTH = 320;
const TOOLTIP_MAX_HEIGHT = 300;
const TOOLTIP_OPEN_EVENT = 'a2matex:info-tooltip-open';

/** Portalled so help is not clipped by the scrolling node inspector. */
export function InfoTooltip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const show = () => {
    document.dispatchEvent(new CustomEvent(TOOLTIP_OPEN_EVENT, { detail: id }));
    setAnchor(trigger.current?.getBoundingClientRect() ?? null);
  };
  const close = () => setAnchor(null);
  const contains = useCallback(
    (target: EventTarget | null) =>
      target instanceof Node &&
      (trigger.current?.contains(target) || content.current?.contains(target)),
    [],
  );

  useEffect(() => {
    if (!anchor) return;
    const dismiss = (event: Event) => {
      if (!contains(event.target)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    const onOtherHelp = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) close();
    };
    document.addEventListener(TOOLTIP_OPEN_EVENT, onOtherHelp);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener(TOOLTIP_OPEN_EVENT, onOtherHelp);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', close);
    };
  }, [anchor, contains, id]);

  const width = Math.min(TOOLTIP_WIDTH, window.innerWidth - TOOLTIP_MARGIN * 2);
  const height = Math.min(TOOLTIP_MAX_HEIGHT, window.innerHeight - TOOLTIP_MARGIN * 2);
  return (
    <span className="inline-flex shrink-0 items-center align-middle">
      <button
        ref={trigger}
        type="button"
        data-info-tooltip-trigger
        aria-label={`${label} help`}
        aria-describedby={anchor ? id : undefined}
        onPointerEnter={show}
        onPointerLeave={(event) => {
          if (!contains(event.relatedTarget)) close();
        }}
        onFocus={show}
        onBlur={(event) => {
          if (!contains(event.relatedTarget)) close();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          show();
        }}
        className="grid size-5 place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Info aria-hidden="true" className="size-3.5" />
      </button>
      {anchor
        ? createPortal(
            <div
              ref={content}
              id={id}
              role="tooltip"
              data-info-tooltip
              onPointerLeave={(event) => {
                if (!contains(event.relatedTarget)) close();
              }}
              className="fixed z-[120] overflow-y-auto rounded-lg border border-border bg-panel p-3 text-xs font-normal leading-5 text-foreground shadow-xl whitespace-pre-line break-words"
              style={{
                pointerEvents: 'auto',
                width,
                maxHeight: height,
                left: Math.max(
                  TOOLTIP_MARGIN,
                  Math.min(
                    anchor.right + TOOLTIP_MARGIN + width <= window.innerWidth
                      ? anchor.right
                      : anchor.left - width,
                    window.innerWidth - width - TOOLTIP_MARGIN,
                  ),
                ),
                top:
                  anchor.top + height + TOOLTIP_MARGIN <= window.innerHeight
                    ? Math.max(TOOLTIP_MARGIN, anchor.top)
                    : undefined,
                bottom:
                  anchor.top + height + TOOLTIP_MARGIN > window.innerHeight
                    ? Math.max(TOOLTIP_MARGIN, window.innerHeight - anchor.bottom)
                    : undefined,
              }}
            >
              <strong className="mb-1 block">{label}</strong>
              {children}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
