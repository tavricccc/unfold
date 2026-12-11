import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Icon, rich } from '../icons';
import type { LessonMeta, ReviewEntry } from '../lesson';
import { MASTERED, cardsOf, dueCards, grade, isRight, summarize, whenLabel, type Card } from '../review';

/** Every lesson's review cards; lessons that fail to load are left out. */
export async function loadDeck(lessons: LessonMeta[]): Promise<Card[]> {
  const ready = lessons.filter((l) => l.status === 'ready' || l.status === 'asking' || l.status === 'error');
  const recs = await Promise.all(ready.map((l) => api.getLesson(l.id).catch(() => null)));
  return recs.flatMap((r) => (r ? cardsOf(r) : []));
}

/**
 * How many questions are due today, kept fresh as lessons come and go and whenever the learner
 * moves to another screen (`viewKey`), since a quiz just taken or a review just done changes it.
 */
export function useDueCount(lessons: LessonMeta[], viewKey: string): number {
  const [n, setN] = useState(0);
  // Only the list of lessons matters here, not their progress.
  const sig = lessons.map((l) => `${l.id}:${l.status}`).join(',');
  const latest = useRef(lessons);
  latest.current = lessons;
  useEffect(() => {
    let dead = false;
    loadDeck(latest.current).then((cards) => { if (!dead) setN(dueCards(cards, Date.now()).length); }, () => {});
    return () => { dead = true; };
  }, [sig, viewKey]);
  return n;
}

type Phase = 'pick' | 'checked';

/**
 * Today's review: each due question once more, with the explanation right after it is checked.
 * A miss goes back to the end of today's queue, so the session ends with every question answered right once.
 */
export function ReviewView({ lessons, onOpen, onHome, onNotify }: {
  lessons: LessonMeta[];
  onOpen: (id: string, step: number) => void;
  onHome: () => void;
  onNotify: (text: string, tone?: 'info' | 'ok' | 'err') => void;
}) {
  const [cards, setCards] = useState<Card[] | null>(null);
  const [queue, setQueue] = useState<Card[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [phase, setPhase] = useState<Phase>('pick');
  const [stats, setStats] = useState({ right: 0, wrong: 0, total: 0 });
  /** one per question shown, so each new question animates in once */
  const [turn, setTurn] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let dead = false;
    // Loaded once per visit: review keeps its own queue while it runs.
    loadDeck(lessons).then((all) => {
      if (dead) return;
      const due = dueCards(all, Date.now());
      setCards(all);
      setQueue(due);
      setStats({ right: 0, wrong: 0, total: due.length });
    }, (e) => { if (!dead) { setCards([]); onNotify(`讀不到複習題：${e}`, 'err'); } });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const card = queue[0];
  const q = card?.question;
  const multi = (q?.answer.length ?? 0) > 1;
  const right = q ? isRight(q, picked) : false;

  const toggle = useCallback((k: number) => {
    if (phase !== 'pick' || !q) return;
    setPicked((p) => (multi ? (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]) : (p[0] === k ? [] : [k])));
  }, [phase, q, multi]);

  const check = useCallback(() => {
    if (!card || !q || !picked.length || phase !== 'pick') return;
    const ok = isRight(q, picked);
    const entry = grade(card.entry, ok, Date.now());
    api.saveReview(card.lessonId, card.key, entry).catch((e) => onNotify(`沒辦法存複習紀錄：${e}`, 'err'));
    // Keep the new state so a second try today starts from it.
    const updated = { ...card, entry };
    setCards((all) => all?.map((c) => (c.key === card.key && c.lessonId === card.lessonId ? updated : c)) ?? all);
    setQueue((qs) => [updated, ...qs.slice(1)]);
    setStats((s) => (ok ? { ...s, right: s.right + 1 } : { ...s, wrong: s.wrong + 1 }));
    setPhase('checked');
  }, [card, q, picked, phase, onNotify]);

  const next = useCallback(() => {
    if (phase !== 'checked' || !card) return;
    const ok = right;
    setQueue((qs) => (ok ? qs.slice(1) : [...qs.slice(1), qs[0]]));
    setPicked([]);
    setPhase('pick');
    setTurn((n) => n + 1);
    requestAnimationFrame(() => boxRef.current?.focus());
  }, [phase, card, right]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target instanceof Element ? e.target : document.body;
      if (t.closest('textarea, input, select, [contenteditable]')) return;
      if (e.key === 'Enter') {
        // Enter checks or moves on, even right after clicking an option; other buttons keep it.
        if (t.closest('button') && !t.closest('.rv-opt')) return;
        e.preventDefault();
        if (phase === 'pick') check(); else next();
        return;
      }
      const n = Number(e.key);
      if (phase === 'pick' && q && Number.isInteger(n) && n >= 1 && n <= q.options.length) {
        e.preventDefault();
        toggle(n - 1);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [phase, q, check, next, toggle]);

  const sum = useMemo(() => (cards ? summarize(cards, Date.now()) : null), [cards]);

  let body;
  if (!cards) {
    body = <div className="rv-empty"><div className="skel"><i /><i style={{ width: '60%' }} /></div></div>;
  } else if (card && q) {
    const done = stats.right;
    body = (
      <div className="qcol rv" key={turn}>
        <div className="rv-top">
          <button type="button" className="rv-src" onClick={() => onOpen(card.lessonId, card.item)} title="回到這堂課的這個測驗">
            <Icon.book />{card.lessonTitle}<Icon.out />
          </button>
          <span className="qcount tnum">{Math.min(done + 1, stats.total)} / {stats.total}</span>
        </div>
        <div className="bar2 rv-bar" aria-hidden="true"><i style={{ width: `${stats.total ? (done / stats.total) * 100 : 0}%` }} /></div>
        <div className="qq rv-q" ref={boxRef} tabIndex={-1} role="group" aria-labelledby="rv-prompt">
          <p id="rv-prompt" className="rv-prompt">{rich(q.prompt)}{multi && <span className="qm">可複選</span>}</p>
          <div className="rv-opts">
            {q.options.map((o, k) => {
              const on = picked.includes(k);
              const isAns = q.answer.includes(k);
              const cls = phase === 'checked' ? (isAns ? ' good' : on ? ' bad' : ' dim') : on ? ' on' : '';
              return (
                <button
                  key={k} type="button" className={`rv-opt${cls}`} aria-pressed={on} disabled={phase === 'checked'}
                  onClick={() => toggle(k)}
                >
                  <span className="rv-k tnum">{k + 1}</span>
                  <span className="rv-o">{rich(o)}</span>
                  {phase === 'checked' && isAns && <Icon.check />}
                </button>
              );
            })}
          </div>
        </div>
        {phase === 'pick' && q.hint && card.entry && card.entry.lapses > 1 && (
          <p className="rv-hint"><b>提示</b>{rich(q.hint)}</p>
        )}
        {phase === 'checked' && (
          <div className={`rv-fb ${right ? 'good' : 'bad'}`} role="status">
            <b>{right ? '答對了' : '還差一點'}</b>
            <span>{right ? nextLine(card.entry) : '等一下會再考一次這題。'}</span>
            {q.explanation && <p>{rich(q.explanation)}</p>}
          </div>
        )}
        <div className="qgo">
          {phase === 'pick' ? (
            <button type="button" className="primary" disabled={!picked.length} onClick={check}>檢查<kbd>Enter</kbd></button>
          ) : (
            <button type="button" className="primary" onClick={next}>{queue.length > 1 || !right ? '下一題' : '完成'}<kbd>Enter</kbd></button>
          )}
          <span className="qcount">數字鍵選答案</span>
        </div>
      </div>
    );
  } else {
    const hadSession = stats.total > 0;
    body = (
      <div className="qcol rv-end">
        <div className="done-ic rv-ic">{hadSession ? <Icon.check /> : <Icon.book />}</div>
        {hadSession ? (
          <>
            <h2>今天的複習完成了</h2>
            <p className="qlead">
              {stats.total} 題全部答對過一次{stats.wrong ? `，途中錯了 ${stats.wrong} 次` : '，一次都沒錯'}。
              {sum?.next ? `下一次是${whenLabel(sum.next, Date.now())}，${sum.nextCount} 題。` : ''}
            </p>
          </>
        ) : cards.length ? (
          <>
            <h2>今天沒有要複習的題目</h2>
            <p className="qlead">
              {sum?.next ? `下一次是${whenLabel(sum.next, Date.now())}，${sum.nextCount} 題。` : ''}
              目前有 {sum?.learning ?? 0} 題在複習中，{sum?.mastered ?? 0} 題已經記牢。
            </p>
          </>
        ) : (
          <>
            <h2>還沒有錯題</h2>
            <p className="qlead">
              上課時隨堂測驗答錯的題目會來到這裡，照遺忘曲線在隔天、三天、一週後再考你一次，答對就越隔越久，直到記牢為止。
            </p>
          </>
        )}
        <div className="qgo">
          <button type="button" className="primary" onClick={onHome}>
            {cards.length ? '回去學新的' : '去上一堂課'}<Icon.right />
          </button>
        </div>
        {cards.length > 0 && sum && <Boxes cards={cards} />}
      </div>
    );
  }

  return (
    <main className="panel plain view-in">
      <header className="bar"><div className="crumb"><b>複習</b></div></header>
      <section className="qbody">{body}</section>
    </main>
  );
}

function nextLine(entry?: ReviewEntry): string {
  if (!entry || entry.box >= MASTERED) return '這題已經記牢了，不會再出現。';
  return `${whenLabel(entry.due, Date.now())}再考一次。`;
}

/** How many questions sit in each box: today, then further and further out, then learned. */
function Boxes({ cards }: { cards: Card[] }) {
  const labels = ['今天', '1 天', '3 天', '1 週', '2 週', '5 週', '記牢'];
  const counts = labels.map((_, b) => cards.filter((c) => Math.min(c.entry?.box ?? 0, labels.length - 1) === b).length);
  const max = Math.max(1, ...counts);
  return (
    <div className="rv-boxes" aria-label="各階段的題數">
      {labels.map((l, b) => (
        <div key={l} className="rv-box">
          <span className="rv-col"><i style={{ height: `${(counts[b] / max) * 100}%` }} /></span>
          <b className="tnum">{counts[b]}</b>
          <span>{l}</span>
        </div>
      ))}
    </div>
  );
}
