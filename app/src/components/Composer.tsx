import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../icons';
import { stripRich } from '../rich';
import { blobToImageData } from './RefChips';

/** The pill-shaped question box with the travelling glow; transitions gracefully to a rounded card when multi-line. */
export function Composer({
  onSubmit, onStop, onPasteImage, placeholder, busy, status, big, autoFocus, suggestions, head, foot, focusOnSlash, focusSignal,
}: {
  onSubmit: (q: string) => void;
  onStop?: () => void;
  onPasteImage?: (dataBase64: string, ext: string, name?: string) => void;
  placeholder: string;
  busy?: boolean;
  status?: string;
  big?: boolean;
  autoFocus?: boolean;
  suggestions?: string[];
  /** optional chips / quote bar rendered directly above the input box */
  head?: ReactNode;
  /** the line under the box: model, attachments, cost, hints */
  foot?: ReactNode;
  /** press "/" outside inputs to focus this composer */
  focusOnSlash?: boolean;
  /** bump to focus this composer programmatically */
  focusSignal?: number;
}) {
  const [text, setText] = useState('');
  const [multi, setMulti] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const pasteCbRef = useRef(onPasteImage);
  pasteCbRef.current = onPasteImage;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextH = Math.min(el.scrollHeight, 160);
    el.style.height = `${nextH}px`;
    setMulti(text.includes('\n') || nextH > (big ? 52 : 44));
  }, [text, big]);

  useEffect(() => {
    if (focusSignal) ref.current?.focus();
  }, [focusSignal]);

  useEffect(() => {
    if (!focusOnSlash) return;
    const onSlash = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.closest('textarea, input, select, [contenteditable], [role="dialog"]')) return;
      e.preventDefault();
      ref.current?.focus();
    };
    addEventListener('keydown', onSlash);
    return () => removeEventListener('keydown', onSlash);
  }, [focusOnSlash]);

  // Listen for custom image-paste event dispatched by the custom context menu's "貼上" action
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onCustomPaste = (ev: Event) => {
      const detail = (ev as CustomEvent<{ blob?: Blob }>).detail;
      if (!detail?.blob || !pasteCbRef.current) return;
      blobToImageData(detail.blob).then(({ base64, ext }) => pasteCbRef.current?.(base64, ext), () => {});
    };
    el.addEventListener('unfold-paste-image', onCustomPaste);
    return () => el.removeEventListener('unfold-paste-image', onCustomPaste);
  }, []);

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onPasteImage) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItems = items.filter((it) => it.kind === 'file' && it.type.startsWith('image/'));
    if (!imgItems.length) return;
    e.preventDefault();
    for (const it of imgItems) {
      const file = it.getAsFile();
      if (!file) continue;
      blobToImageData(file).then(({ base64, ext }) => onPasteImage(base64, ext, file.name || undefined), () => {});
    }
  };

  const send = (q = text) => {
    const v = q.trim();
    if (!v || busy) return;
    onSubmit(v);
    setText('');
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { ref.current?.blur(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className={big ? 'ask' : 'composer'}>
      {!big && busy && status && <div className="status"><span className="dots"><i /><i /><i /></span>{status}</div>}
      {!big && !busy && suggestions && suggestions.length > 0 && (
        <div className="sugg">{suggestions.map(stripRich).map((s) => <button key={s} type="button" className="sg" onClick={() => send(s)}>{s}</button>)}</div>
      )}
      {head && <div className="comp-head">{head}</div>}
      <div className={`glow${busy ? ' live' : text ? '' : ' quiet'}${multi ? ' multi' : ''}`}>
        <div className="box">
          <textarea
            ref={ref} rows={1} value={text} autoFocus={autoFocus} placeholder={placeholder}
            onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onPaste={handlePaste} aria-label={placeholder}
          />
          {busy && onStop
            ? <button type="button" className="send stop" aria-label="停止生成" title="停止生成" onClick={onStop}><Icon.stop /></button>
            : <button type="button" className="send" aria-label="送出" disabled={busy || !text.trim()} onClick={() => send()}><Icon.send /></button>}
        </div>
      </div>
      {foot && <div className="under">{foot}</div>}
    </div>
  );
}
