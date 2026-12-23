import { useEffect, useRef, useState } from 'react';
import { noteItem, type Chapter } from '../chapters';
import { Icon, rich, stripRich } from '../icons';
import type { LessonRecord, Note, Pending } from '../lesson';
import { StillSketch } from '../widgets/StillSketch';

/** A side note, open under the paragraph it belongs to: the words, what was asked, and a line to ask more. */
export function NoteCard({ note, pending, status, busy, onAsk, onStop, onDelete, onFollow, onClose }: {
  note: Note;
  /** the question being answered here, or the one that failed */
  pending?: Pending;
  status: string;
  /** Claude is answering somewhere in this lesson */
  busy: boolean;
  /** missing where nothing can be asked (the demo) */
  onAsk?: (q: string) => void;
  onStop: () => void;
  /** missing for a note that has not been saved yet */
  onDelete?: () => void;
  /** takes the words to the lesson's own question box */
  onFollow: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const box = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const turns = note.talk ?? [];
  const fresh = !turns.length && !pending;
  useEffect(() => { if (fresh) input.current?.focus({ preventScroll: true }); }, [fresh]);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [turns.length, pending?.status, pending?.draft?.text]);
  const send = (q: string) => {
    if (!q.trim() || busy || !onAsk) return;
    onAsk(q.trim());
    setText('');
  };
  return (
    <aside className="note" ref={box} aria-label={`旁註：${note.quote}`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <header>
        <span className="note-q">{note.quote}</span>
        {onAsk && <button type="button" className="ren" onClick={onFollow} title="改在課文裡追問" aria-label="改在課文裡追問"><Icon.quote /></button>}
        {onDelete && <button type="button" className="ren danger" onClick={onDelete} title="刪除" aria-label="刪除這則旁註"><Icon.trash /></button>}
        <button type="button" className="ren" onClick={onClose} title="收起" aria-label="收起"><Icon.x /></button>
      </header>
      {turns.map((t, i) => (
        <div key={i} className="note-turn">
          <p className="note-ask">{t.q}</p>
          <p>{rich(t.a)}</p>
          {t.sketch && <StillSketch sketch={t.sketch} />}
        </div>
      ))}
      {pending && (
        <div className="note-turn">
          <p className="note-ask">{pending.question}</p>
          {pending.draft?.text && <p>{rich(pending.draft.text)}</p>}
          {pending.status === 'generating'
            ? <p className="note-wait"><span className="dots"><i /><i /><i /></span>{status}<button type="button" className="go muted" onClick={onStop}>停止</button></p>
            : <p className="note-wait">{pending.error}<button type="button" className="go" onClick={() => send(pending.question)}>再試一次</button></p>}
        </div>
      )}
      {onAsk && pending?.status !== 'generating' && (
        <form onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <input
            ref={input} value={text} onChange={(e) => setText(e.target.value)} disabled={busy}
            placeholder={busy ? '等目前的回答寫完就能問' : fresh ? '這裡想問什麼？' : '再問一句…'} aria-label="針對這幾個字發問"
          />
          <button type="submit" className="ib" disabled={busy || !text.trim()} aria-label="送出"><Icon.send /></button>
        </form>
      )}
    </aside>
  );
}

/** Every mark and side note of the lesson, in reading order; picking one goes to it. */
export function NotesMenu({ rec, chs, onPick }: { rec: LessonRecord; chs: Chapter[]; onPick: (n: Note, item: number) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', away);
    addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc); };
  }, [open]);
  const list = (rec.notes ?? []).flatMap((note) => {
    const it = noteItem(chs, note);
    return it ? [{ note, it }] : [];
  }).sort((a, b) => a.it.i - b.it.i || (a.note.start ?? 0) - (b.note.start ?? 0));
  if (!list.length) return null;
  return (
    <div className="chapters" ref={box}>
      <button type="button" className={`chap-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
        <Icon.marker /><span className="tnum">{list.length} 則筆記</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          {list.map(({ note, it }) => {
            const last = note.talk?.at(-1);
            return (
              <button key={note.id} type="button" role="menuitem" className="mi mi-note" onClick={() => { setOpen(false); onPick(note, it.i); }}>
                <span className="mt">
                  <b>{note.quote}</b>
                  {last && <span>{last.q}：{stripRich(last.a)}</span>}
                </span>
                <span className="ms tnum">{chs.length > 1 ? `第 ${it.chapter + 1} 章` : ''}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
