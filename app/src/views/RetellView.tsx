import { useEffect, useState, type ReactNode } from 'react';
import type { Chapter } from '../chapters';
import { Composer } from '../components/Composer';
import { Icon, rich, stripRich } from '../icons';
import type { Pending, Retell } from '../lesson';
import { StillSketch } from '../widgets/StillSketch';

const HEADS = ['你講的', '修正後'];

/**
 * The learner tells a chapter back with the original out of sight. Claude draws what they said and,
 * where something was off, the corrected picture beside it; each try stays, newest first.
 */
export function RetellView({ ch, tries, pending, status, busy, foot, onSend, onStop, onDismiss, onKeep, onDelete, onFollow, onClose }: {
  ch: Chapter;
  /** this chapter's retellings, oldest first */
  tries: Retell[];
  pending?: Pending;
  status: string;
  busy: boolean;
  foot: ReactNode;
  /** missing where nothing can be asked (the demo): the retellings are only shown */
  onSend?: (said: string) => void;
  onStop: () => void;
  onDismiss: () => void;
  onKeep: (id: string, kept: boolean) => void;
  onDelete: (id: string) => void;
  /** asks a follow-up in the chapter and goes back to it */
  onFollow: (q: string) => void;
  onClose: () => void;
}) {
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement).closest('textarea, [role="dialog"]')) onClose();
    };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [onClose]);
  const list = [...tries].reverse();
  return (
    <>
      <header className="bar">
        <div className="crumb"><span>{ch.title}</span><Icon.chevron /><b>換我講</b></div>
        <span className="sp" />
        <button type="button" className="go muted" onClick={onClose}><Icon.left />回到課文</button>
      </header>
      <div className="qbody">
        <div className="rt-col">
          {!list.length && !pending && (
            <div className="rt-intro">
              <h2>不看內容，用自己的話講一遍</h2>
              <p>有哪些東西、誰影響誰、最後為什麼會變成那樣。講錯沒關係，講出來才看得到哪裡卡住。</p>
            </div>
          )}
          {pending && (
            <article className="rt">
              <p className="asked">{pending.question}</p>
              {pending.draft?.text && <p className="rt-text">{rich(pending.draft.text)}</p>}
              {pending.status === 'generating'
                ? <div className="skel"><i /><i style={{ width: '70%' }} /></div>
                : (
                  <div className="perr">
                    <span>{pending.error}</span>
                    <button type="button" className="btn" onClick={() => onSend?.(pending.question)}><Icon.retry />再試一次</button>
                    <button type="button" className="go muted" onClick={onDismiss}>關閉</button>
                  </div>
                )}
            </article>
          )}
          {list.map((r, n) => (
            <article key={r.id} className="rt">
              <p className="asked">{r.said}</p>
              <div className={`rt-pair${r.sketches.length > 1 ? ' two' : ''}`}>
                {r.sketches.map((s, i) => (
                  <figure key={i}>
                    <figcaption>{r.sketches.length > 1 ? HEADS[i] : s.title ?? HEADS[0]}</figcaption>
                    <StillSketch sketch={s} />
                  </figure>
                ))}
              </div>
              <p className="rt-text">{rich(r.text)}</p>
              <div className="rt-act">
                <button type="button" className={`btn${r.kept ? ' on' : ''}`} aria-pressed={!!r.kept} onClick={() => onKeep(r.id, !r.kept)}>
                  {r.kept ? <Icon.check /> : <Icon.pin />}{r.kept ? '已收進思維模型' : '收進思維模型'}
                </button>
                {onSend && n === 0 && r.sketches.length > 1 && <button type="button" className="btn" disabled={busy} onClick={() => setAgain((k) => k + 1)}><Icon.speak />再講一次</button>}
                {onSend && <button type="button" className="ren danger" onClick={() => onDelete(r.id)} aria-label="刪除這次複述" title="刪除"><Icon.trash /></button>}
              </div>
              {onSend && n === 0 && !!r.suggestions?.length && !busy && (
                <div className="sugg">{r.suggestions.map(stripRich).map((s) => <button key={s} type="button" className="sg" onClick={() => onFollow(s)}>{s}</button>)}</div>
              )}
            </article>
          ))}
        </div>
      </div>
      {onSend && <Composer
        busy={busy} status={status} onSubmit={onSend} onStop={onStop} autoFocus focusSignal={again} foot={foot}
        placeholder="它在解釋什麼？怎麼運作的？"
      />}
    </>
  );
}
