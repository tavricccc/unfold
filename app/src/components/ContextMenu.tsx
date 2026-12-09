import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type MouseEvent as ReactMouseEvent, type ReactNode,
} from 'react';
import { Icon } from '../icons';

export type MenuItem =
  | { type: 'sep' }
  | { type: 'label'; text: string }
  | {
      type?: 'item';
      label: string;
      icon?: ReactNode;
      kbd?: string;
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      onClick?: () => void;
      children?: MenuItem[];
    };

export type MenuAction = Extract<MenuItem, { label: string }>;

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

interface Ctx {
  open: (at: { x: number; y: number } | ReactMouseEvent, items: MenuItem[]) => void;
  close: () => void;
}

const ContextMenuContext = createContext<Ctx>({ open: () => {}, close: () => {} });

export const useContextMenu = () => useContext(ContextMenuContext);

const HANDLED = Symbol('unfold.ctx.handled');

function isAction(it: MenuItem): it is MenuAction {
  return it.type !== 'sep' && it.type !== 'label';
}

function insertTextIntoField(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const next = el.value.slice(0, start) + text + el.value.slice(end);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, next);
  else el.value = next;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  const caret = start + text.length;
  el.setSelectionRange(caret, caret);
}

/** Provides a unified custom right-click menu across the whole app, suppressing raw WebView menus. */
export function ContextMenuProvider({ children, fallbackItems }: {
  children: ReactNode;
  fallbackItems?: () => MenuItem[];
}) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const fallbackRef = useRef(fallbackItems);
  fallbackRef.current = fallbackItems;

  const close = useCallback(() => setMenu(null), []);

  const open = useCallback((at: { x: number; y: number } | ReactMouseEvent, items: MenuItem[]) => {
    if (!items.length) return;
    if ('clientX' in at) {
      at.preventDefault();
      at.stopPropagation();
      (at.nativeEvent as unknown as Record<symbol, boolean>)[HANDLED] = true;
      setMenu({ x: at.clientX, y: at.clientY, items });
    } else {
      setMenu({ x: at.x, y: at.y, items });
    }
  }, []);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if ((e as unknown as Record<symbol, boolean>)[HANDLED]) return;
      e.preventDefault();
      const target = e.target as HTMLElement | null;

      // Editable text fields get native-feeling Cut / Copy / Paste / Select All.
      const field = target?.closest('textarea, input') as HTMLTextAreaElement | HTMLInputElement | null;
      if (field && !['checkbox', 'radio', 'range', 'button', 'submit'].includes(field.type)) {
        const start = field.selectionStart ?? 0;
        const end = field.selectionEnd ?? 0;
        const hasSel = end > start;
        const selText = hasSel ? field.value.slice(start, end) : '';
        const readOnly = field.readOnly || field.disabled;
        const items: MenuItem[] = [
          {
            label: '剪下', icon: <Icon.scissors />, kbd: 'Ctrl X', disabled: !hasSel || readOnly,
            onClick: () => {
              navigator.clipboard.writeText(selText).catch(() => {});
              field.focus();
              insertTextIntoField(field, '');
            },
          },
          {
            label: '複製', icon: <Icon.copy />, kbd: 'Ctrl C', disabled: !hasSel,
            onClick: () => { navigator.clipboard.writeText(selText).catch(() => {}); field.focus(); },
          },
          {
            label: '貼上', icon: <Icon.clipboard />, kbd: 'Ctrl V', disabled: readOnly,
            onClick: async () => {
              field.focus();
              // Prefer pasting a clipboard image into composer if one is present
              if (navigator.clipboard.read) {
                try {
                  const clips = await navigator.clipboard.read();
                  for (const item of clips) {
                    const imgType = item.types.find((t) => t.startsWith('image/'));
                    if (imgType) {
                      const blob = await item.getType(imgType);
                      field.dispatchEvent(new CustomEvent('unfold-paste-image', { bubbles: true, detail: { blob, type: imgType } }));
                      return;
                    }
                  }
                } catch { /* fall back to text */ }
              }
              try {
                const txt = await navigator.clipboard.readText();
                if (txt) insertTextIntoField(field, txt);
              } catch { /* clipboard unavailable */ }
            },
          },
          { type: 'sep' },
          {
            label: '全選', kbd: 'Ctrl A', disabled: !field.value.length,
            onClick: () => { field.focus(); field.select(); },
          },
        ];
        setMenu({ x: e.clientX, y: e.clientY, items });
        return;
      }

      const sel = window.getSelection()?.toString().trim() ?? '';
      if (sel) {
        setMenu({
          x: e.clientX, y: e.clientY,
          items: [{ label: '複製', icon: <Icon.copy />, kbd: 'Ctrl C', onClick: () => { navigator.clipboard.writeText(sel).catch(() => {}); } }],
        });
        return;
      }

      const fb = fallbackRef.current?.() ?? [];
      if (fb.length) setMenu({ x: e.clientX, y: e.clientY, items: fb });
      else setMenu(null);
    };
    window.addEventListener('contextmenu', onContextMenu);
    return () => window.removeEventListener('contextmenu', onContextMenu);
  }, []);

  return (
    <ContextMenuContext.Provider value={{ open, close }}>
      {children}
      {menu && <MenuPopup x={menu.x} y={menu.y} items={menu.items} onClose={close} />}
    </ContextMenuContext.Provider>
  );
}

function MenuPopup({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ idx: number; items: MenuItem[]; anchor: DOMRect } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(x, window.innerWidth - r.width - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - r.height - pad));
    setPos({ left, top });
  }, [x, y, items]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('.ctx-menu')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      const actionIdxs = items.flatMap((it, i) => (isAction(it) && !it.disabled ? [i] : []));
      if (!actionIdxs.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const curPos = actionIdxs.indexOf(active);
        setActive(actionIdxs[(curPos + 1) % actionIdxs.length]);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const curPos = actionIdxs.indexOf(active);
        setActive(actionIdxs[(curPos - 1 + actionIdxs.length) % actionIdxs.length]);
      } else if (e.key === 'Enter' && active >= 0) {
        const it = items[active];
        if (it && isAction(it) && !it.disabled && !it.children) {
          e.preventDefault();
          onClose();
          it.onClick?.();
        }
      }
    };
    const dismiss = () => onClose();
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [active, items, onClose]);

  return (
    <>
      <div
        ref={ref}
        className="ctx-menu"
        role="menu"
        style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {items.map((it, i) => {
          if (it.type === 'sep') return <div key={i} className="ctx-sep" role="separator" />;
          if (it.type === 'label') return <div key={i} className="ctx-lbl">{it.text}</div>;
          const hasSub = !!it.children?.length;
          return (
            <button
              key={i}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              className={`ctx-it${active === i ? ' on' : ''}${it.danger ? ' danger' : ''}`}
              onMouseEnter={(e) => {
                setActive(i);
                if (hasSub) setSub({ idx: i, items: it.children!, anchor: e.currentTarget.getBoundingClientRect() });
                else setSub(null);
              }}
              onClick={(e) => {
                if (it.disabled) return;
                if (hasSub) {
                  setSub({ idx: i, items: it.children!, anchor: e.currentTarget.getBoundingClientRect() });
                  return;
                }
                onClose();
                it.onClick?.();
              }}
            >
              <span className="ctx-ic">{it.checked ? <Icon.check /> : it.icon}</span>
              <span className="ctx-tx">{it.label}</span>
              {it.kbd && <kbd className="ctx-kbd">{it.kbd}</kbd>}
              {hasSub && <span className="ctx-ar"><Icon.chevron /></span>}
            </button>
          );
        })}
      </div>
      {sub && <SubMenu anchor={sub.anchor} items={sub.items} onClose={onClose} />}
    </>
  );
}

function SubMenu({ anchor, items, onClose }: { anchor: DOMRect; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: anchor.right + 4, top: anchor.top - 4 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    const rightSpace = window.innerWidth - anchor.right - pad;
    const left = rightSpace >= r.width + 4 ? anchor.right + 4 : Math.max(pad, anchor.left - r.width - 4);
    const top = Math.max(pad, Math.min(anchor.top - 4, window.innerHeight - r.height - pad));
    setPos({ left, top });
  }, [anchor, items]);

  return (
    <div
      ref={ref}
      className="ctx-menu ctx-sub"
      role="menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((it, i) => {
        if (it.type === 'sep') return <div key={i} className="ctx-sep" role="separator" />;
        if (it.type === 'label') return <div key={i} className="ctx-lbl">{it.text}</div>;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            disabled={it.disabled}
            className={`ctx-it${it.danger ? ' danger' : ''}`}
            onClick={() => {
              if (it.disabled) return;
              onClose();
              it.onClick?.();
            }}
          >
            <span className="ctx-ic">{it.checked ? <Icon.check /> : it.icon}</span>
            <span className="ctx-tx">{it.label}</span>
          </button>
        );
      })}
    </div>
  );
}
