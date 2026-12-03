'use client';

/**
 * ChoiceSelect — a small dropdown used instead of a native <select> on the vehicle forms.
 * Phones open a native <select> as a full-screen sheet with huge text; this one opens a compact menu right under the
 * field (above it when there is no room below), the same on every screen.
 *
 * - The menu is drawn in a portal with position:fixed, so a card or field with overflow:hidden never clips it.
 * - Click / tap outside, Escape, Tab or scrolling the field off screen closes it.
 * - Keyboard: ↑ ↓ Home End move, Enter / Space pick, letters jump to the first option that starts with them.
 * - The trigger keeps the field's id, so <label htmlFor> and code that focuses the field still work.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export type ChoiceSelectProps = {
  id?: string;
  name?: string;
  value: string;
  options: readonly string[];
  /** the empty choice shown first (picking it clears the field) */
  placeholder?: string;
  onChange: (value: string) => void;
  /** classes for the trigger button (it fills the field box like the old <select>) */
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
};

type Pos = { left: number; width: number; top?: number; bottom?: number; maxH: number };

const GAP = 4;
const EDGE = 8;
const MAX_H = 224; // max-h-56

export function ChoiceSelect({ id, name, value, options, placeholder = 'Choose…', onChange, className, disabled, ...aria }: ChoiceSelectProps) {
  const autoId = useId();
  const listId = `${id || autoId}-list`;
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<Pos | null>(null);
  const typed = useRef({ text: '', at: 0 });

  // the empty choice first, then the options (a saved value that is not in the list is kept and shown)
  const items: { value: string; label: string }[] = [
    { value: '', label: placeholder },
    ...(value && !options.includes(value) ? [value] : []).concat(options as string[]).map((o) => ({ value: o, label: o })),
  ];
  const selectedIdx = Math.max(0, items.findIndex((i) => i.value === value));

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // the field scrolled away: close instead of floating over something else
    if (r.bottom < 0 || r.top > vh) {
      setOpen(false);
      return;
    }
    const box = btn.current?.closest('[data-cs-box]') as HTMLElement | null;
    const a = (box || btn.current!).getBoundingClientRect();
    const width = Math.min(Math.max(a.width, 180), vw - EDGE * 2);
    const left = Math.min(Math.max(a.left, EDGE), vw - EDGE - width);
    const below = vh - a.bottom - GAP - EDGE;
    const above = a.top - GAP - EDGE;
    const want = Math.min(MAX_H, items.length * 40 + 8);
    if (below >= want || below >= above) setPos({ left, width, top: a.bottom + GAP, maxH: Math.max(120, Math.min(MAX_H, below)) });
    else setPos({ left, width, bottom: vh - a.top + GAP, maxH: Math.min(MAX_H, above) });
  }, [items.length]);

  const show = useCallback(() => {
    if (disabled) return;
    setActive(selectedIdx);
    place();
    setOpen(true);
  }, [disabled, selectedIdx, place]);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus({ preventScroll: true });
  }, []);

  const pick = (i: number) => {
    const it = items[i];
    if (it && it.value !== value) onChange(it.value);
    close(true);
  };

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  // focus the list and keep the active row in view
  useEffect(() => {
    if (!open) return;
    list.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  // outside tap / scroll / resize
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (btn.current?.contains(t) || list.current?.contains(t)) return;
      setOpen(false);
    };
    const move = (e: Event) => {
      if (list.current && e.target instanceof Node && list.current.contains(e.target)) return; // scrolling the menu itself
      place();
    };
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('scroll', move, true);
    window.addEventListener('resize', move);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('scroll', move, true);
      window.removeEventListener('resize', move);
    };
  }, [open, place]);

  const jump = (key: string) => {
    const now = Date.now();
    const t = typed.current;
    t.text = now - t.at > 700 ? key : t.text + key;
    t.at = now;
    const q = t.text.toLowerCase();
    const from = open ? active : selectedIdx;
    const order = items.map((_, i) => (from + 1 + i) % items.length);
    const hit = order.find((i) => items[i].value && items[i].label.toLowerCase().startsWith(q)) ?? items.findIndex((i) => i.value && i.label.toLowerCase().startsWith(q));
    return hit != null && hit >= 0 ? hit : -1;
  };

  const onTriggerKey = (e: React.KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      show();
    } else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // like a native select: typing picks without opening
      const i = jump(e.key);
      if (i >= 0 && items[i].value !== value) onChange(items[i].value);
    }
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const last = items.length - 1;
    if (e.key === 'ArrowDown') setActive((a) => Math.min(last, a + 1));
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(last);
    else if (e.key === 'PageDown') setActive((a) => Math.min(last, a + 5));
    else if (e.key === 'PageUp') setActive((a) => Math.max(0, a - 5));
    else if (e.key === 'Enter' || e.key === ' ') pick(active);
    else if (e.key === 'Escape') close(true);
    else if (e.key === 'Tab') {
      setOpen(false);
      btn.current?.focus({ preventScroll: true });
      return; // let Tab move on from the field
    } else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const i = jump(e.key);
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const shown = value || '';
  return (
    <>
      <button
        ref={btn}
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={aria['aria-label']}
        aria-describedby={aria['aria-describedby']}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={onTriggerKey}
        className={
          'cs-trig flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 border-0 bg-transparent text-left outline-none disabled:cursor-not-allowed disabled:opacity-60 ' +
          (className || '')
        }
      >
        <span className={'min-w-0 truncate' + (shown ? '' : ' text-[#7A8599]')}>{shown || placeholder}</span>
        <ChevronDown aria-hidden="true" className={'h-4 w-4 shrink-0 text-[#64748B] transition-transform' + (open ? ' rotate-180' : '')} />
      </button>
      {name && <input type="hidden" name={name} value={value} />}
      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={list}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-labelledby={id}
            aria-activedescendant={`${listId}-${active}`}
            onKeyDown={onListKey}
            style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxH }}
            className="z-[1000] overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white py-1 text-sm text-[#0F172A] shadow-[0_12px_32px_rgba(15,23,42,0.18)] outline-none"
          >
            {items.map((it, i) => {
              const sel = i === selectedIdx;
              return (
                <div
                  key={`${i}-${it.value}`}
                  id={`${listId}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={sel}
                  onPointerMove={() => setActive(i)}
                  onClick={() => pick(i)}
                  className={
                    'flex cursor-pointer select-none items-center justify-between gap-3 px-3 py-2 ' +
                    (i === active ? 'bg-[#EFF6FF] ' : '') +
                    (sel ? 'font-semibold text-[#1D4ED8]' : it.value ? '' : 'text-[#7A8599]')
                  }
                >
                  <span className="min-w-0 truncate">{it.label}</span>
                  {sel && it.value ? <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-[#2563EB]" /> : <span className="h-4 w-4 shrink-0" />}
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
