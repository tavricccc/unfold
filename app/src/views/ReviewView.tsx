import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Icon, subjectIcon } from '../icons';
import { kitBody } from '../kit/doc';
import type { QuizEntry } from '../lesson';
import { dueItems, missedDeck, INTERVALS, MISSED_DAYS, MASTERED, reviewed, SITTING, type ReviewItem } from '../review';
import { rich } from '../rich';
import { HtmlWidget } from '../widgets/HtmlWidget';

/** One question to answer now; `again` when it was missed earlier in this sitting. */
interface Turn { item: ReviewItem; again?: boolean }

/**
 * A sitting of spaced review: the due questions one at a time, each drawn as it was in its lesson.
 * A missed one comes back at the end until it is right, with the first answer setting the regular schedule.
 * The missed deck records each retry so a pending mistake survives leaving the session.
 */
export function ReviewView({ onOpen, onHome, onNotify, missedOnly = false }: {
  missedOnly?: boolean;
  onOpen: (id: string, step: number) => void;
  onHome: () => void;
  onNotify: (text: string, tone?: 'info' | 'ok' | 'err') => void;
}) {
  const [turns, setTurns] = useState<Turn[] | null>(null);
  const [summary, setSummary] = useState('');
  const [left, setLeft] = useState(0);
  const [pos, setPos] = useState(0);
  const [result, setResult] = useState<{ ok: boolean; days?: number; mastered?: boolean } | null>(null);
  const [firsts, setFirsts] = useState<{ item: ReviewItem; ok: boolean }[]>([]);
  const [error, setError] = useState('');
  /** the turn already recorded: the frame may report its state more than once */
  const recorded = useRef(-1);
  const nextBtn = useRef<HTMLButtonElement>(null);

  const start = useCallback(() => {
    setTurns(null); setError('');
    api.reviewLessons().then((records) => {
      const now = Date.now();
      const deck = missedOnly ? missedDeck(records, now) : undefined;
      const due = deck?.due ?? dueItems(records, now);
      if (deck) {
        const next = deck.next ? ' · 下次複習 ' + new Date(deck.next).toLocaleDateString('zh-TW') : '';
        setSummary(`學習中 ${deck.learning} 題 · 已記牢 ${deck.mastered} 題${next}`);
      }
      recorded.current = -1;
      setPos(0); setResult(null); setFirsts([]);
      setLeft(Math.max(0, due.length - SITTING));
      setTurns(due.slice(0, SITTING).map((item) => ({ item })));
    }, (e) => setError(String(e)));
  }, [missedOnly]);
  useEffect(start, [start]);

  const turn = turns?.[pos];

  const onAnswer = (state: Record<string, QuizEntry>) => {
    const e = turn && state[turn.item.question.id];
    if (!turn || !e?.checked || recorded.current === pos) return;
    recorded.current = pos;
    const { item, again } = turn;
    if (!e.ok) setTurns((ts) => ts && [...ts, { item: { ...item, count: item.count + 1 }, again: true }]);
    if (again && !missedOnly) { setResult({ ok: e.ok }); return; }
    const entry = reviewed(again ? { ...item, box: 0, missedBox: 0 } : item, e.ok, Date.now());
    const days = missedOnly ? MISSED_DAYS[entry.missedBox ?? 0] : INTERVALS[entry.box];
    setResult({ ok: e.ok, days, mastered: missedOnly && entry.missedBox === MASTERED });
    if (!again) setFirsts((l) => [...l, { item, ok: e.ok }]);
    api.saveReview(item.lessonId, item.sceneKey, item.question.id, entry)
      .catch((err) => onNotify(`這題的複習結果沒有存起來：${err}`, 'err'));
  };

  const next = () => { setResult(null); setPos((p) => p + 1); };

  // The answer was given inside the frame; bring the keyboard back so Enter goes on.
  useEffect(() => { if (result) nextBtn.current?.focus(); }, [result]);

  if (error) {
    return (
      <Shell missedOnly={missedOnly}>
        <div className="empty">
          <p>讀不到要複習的題目：{error}</p>
          <button type="button" className="btn" onClick={start}><Icon.retry />再試一次</button>
        </div>
      </Shell>
    );
  }
  if (!turns) return <Shell missedOnly={missedOnly} />;

  if (!turn) {
    const missed = firsts.filter((f) => !f.ok).map((f) => f.item);
    return (
      <Shell missedOnly={missedOnly}>
        <div className="rv-end">
          <h2>{firsts.length ? `第一次就答對 ${firsts.length - missed.length} / ${firsts.length} 題` : turns.length ? '這次的題目都略過了' : '現在沒有要複習的題目'}</h2>
          {!turns.length && summary && <p className="rv-note">{summary}</p>}
          {!turns.length && <p className="rv-note">{missedOnly ? '答錯的題目會立刻加入，連續答對六次後移出。' : '做過測驗的題目，會在你快忘記的時候出現在這裡。'}</p>}
          {missed.length > 0 && (
            <div className="rv-missed">
              <h3>{missedOnly ? '這次答錯的題目' : '明天會再考這幾題'}</h3>
              {missed.map((m) => (
                <button key={`${m.lessonId} ${m.sceneKey} ${m.question.id}`} type="button" onClick={() => onOpen(m.lessonId, m.step)}>
                  {subjectIcon(m.subject)}
                  <span><b>{rich(m.question.prompt)}</b><span>{m.lessonTitle}</span></span>
                  <Icon.right />
                </button>
              ))}
            </div>
          )}
          <div className="rv-act">
            {left > 0 && <button type="button" className="primary" onClick={start}>再複習 {Math.min(left, SITTING)} 題<Icon.right /></button>}
            <button type="button" className={left > 0 ? 'btn' : 'primary'} onClick={onHome}>回首頁</button>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell missedOnly={missedOnly} count={`${pos + 1} / ${turns.length}`}>
      <div className="rv">
        <Question key={pos} item={turn.item} onAnswer={onAnswer} />
        <div className="rv-foot">
          <button type="button" className="rv-from" onClick={() => onOpen(turn.item.lessonId, turn.item.step)} title="打開這一課">
            {subjectIcon(turn.item.subject)}<span>{turn.item.lessonTitle}</span>
          </button>
          <span className="rv-when" role="status">
            {result && (!result.ok ? '等一下再考一次' : result.mastered ? '已記牢' : result.days ? `${result.days} 天後再考` : '這次記住了')}
          </span>
          {result
            ? <button ref={nextBtn} type="button" className="primary" onClick={next}>{pos + 1 < turns.length ? '下一題' : '完成'}<Icon.right /></button>
            : <button type="button" className="btn" onClick={next}>略過</button>}
        </div>
      </div>
    </Shell>
  );
}

function Shell({ count, children, missedOnly }: { missedOnly: boolean; count?: string; children?: React.ReactNode }) {
  return (
    <main className="panel plain view-in">
      <header className="bar">
        <div className="crumb"><b>{missedOnly ? '錯題複習' : '複習'}</b></div>
        <span className="sp" />
        {count && <span className="count tnum">{count}</span>}
      </header>
      {children}
    </main>
  );
}

/** The question alone, in the quiz it came from. */
function Question({ item, onAnswer }: { item: ReviewItem; onAnswer: (state: Record<string, QuizEntry>) => void }) {
  const { question, passage } = item;
  const html = useMemo(
    () => kitBody({ kind: 'quiz', quiz: { questions: [question], once: true } }, [{ text: '', focus: [question.id] }], undefined, passage),
    [question, passage],
  );
  return <div className="wbox"><HtmlWidget html={html} kit step={0} animate={false} onQuizChange={onAnswer} /></div>;
}
