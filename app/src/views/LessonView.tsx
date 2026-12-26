import {
  Fragment, useCallback, useEffect, useMemo, useRef, useState,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { api, inferRefKind, type FollowOpts, type Ref } from '../api';
import { Composer } from '../components/Composer';
import { useContextMenu, type MenuItem } from '../components/ContextMenu';
import { demoMode } from '../demo';
import { GenPicker } from '../components/GenPicker';
import { NoteCard, NotesMenu } from '../components/Notes';
import { baseName, RefChip, refIcon, resolveSourcePath } from '../components/RefChips';
import { Icon, providerIcon, rich, stripRich } from '../icons';
import { chaptersOf, costsOf, courseWritten, itemsOf, noteItem, passageBefore, placeOf, sceneOf, suggestionsFor, type Chapter, type Item } from '../chapters';
import {
  KIT_KINDS, type Answer, type Ask as Questions, type Board as BoardSpec, type Cost, type Course, type Draft,
  type KitKind, type LessonRecord, type Note, type QuizEntry, type Step, type Widget,
} from '../lesson';
import { kitBody, widgetBody, type QuizRef } from '../kit/doc';
import { canHighlight, hits, offsetsIn, paint, rangeOf } from '../marks';
import { answerText, gradedByClaude, responseText } from '../quiz';
import { DEFAULT_NARR_WIDTH, EFFORT_LABEL, MAX_NARR_WIDTH, MIN_NARR_WIDTH, MODEL_LABEL, type Gen, type Settings } from '../settings';
import { BubbleSort } from '../widgets/BubbleSort';
import { HtmlWidget } from '../widgets/HtmlWidget';
import { PlotWidget } from '../widgets/Plot';
import { SketchDraft } from '../widgets/SketchDraft';
import type { WidgetHandle } from '../widgets/types';
import { RetellView } from './RetellView';

/** Where selected words are: the item, and their offsets in its text when they sit within it. */
interface Spot { item: number; start?: number; end?: number }

/**
 * A lesson reads as one narration beside its visual: the paragraph being read is bright, the ones
 * before it fade, the next one shows faintly. A follow-up's answer lands where Claude chose: a new
 * chapter, more steps in the chapter being read, or a text reply in it.
 */
export function LessonView({ id, initialStep, initialRetell, gen, settings, update, onAsk, onProgress, onDelete, onHome, onNotify }: {
  id: string;
  initialStep?: number;
  /** a retelling to open with, instead of the lesson's text */
  initialRetell?: string;
  gen: Gen;
  settings?: Settings;
  update?: (p: Partial<Settings>) => void;
  onAsk: (q: string, refs?: string[]) => void;
  onProgress: () => void;
  onDelete?: (id: string) => void;
  onHome?: () => void;
  onNotify?: (text: string, tone?: 'info' | 'ok' | 'err') => void;
}) {
  const ctx = useContextMenu();
  const [rec, setRec] = useState<LessonRecord | null>(null);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState('正在讀你的問題…');
  const [step, setStep] = useState(0);
  const [animate, setAnimate] = useState(false);
  const [stageDirty, setStageDirty] = useState(false);
  const [stageExpanded, setStageExpanded] = useState(false);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [draggingFile, setDraggingFile] = useState(false);
  const [quote, setQuote] = useState('');
  const [followRefs, setFollowRefs] = useState<Ref[]>([]);
  const [focusSignal, setFocusSignal] = useState(0);
  const [selPop, setSelPop] = useState<{ text: string; left: number; top: number; spot?: Spot } | null>(null);
  /** the side note that is open, and one just started that is saved with its first question */
  const [openNote, setOpenNote] = useState<string | null>(null);
  const [newNote, setNewNote] = useState<Note | null>(null);
  /** the chapter being told back, by the part that opened it */
  const [telling, setTelling] = useState<number | null>(null);
  const widget = useRef<WidgetHandle>(null);
  const narr = useRef<HTMLDivElement>(null);
  const stageEl = useRef<HTMLDivElement>(null);
  const appliedInitial = useRef(false);
  const openedRetell = useRef(false);
  /** the part a follow-up will be written as; the view moves to its first item when it arrives */
  const jump = useRef<number | null>(null);

  const reportErr = useCallback((msg: string) => {
    onNotify ? onNotify(msg, 'err') : setStatus(msg);
  }, [onNotify]);

  const load = useCallback(() => {
    api.getLesson(id).then((r) => {
      setRec(r);
      if (initialRetell && !openedRetell.current) {
        openedRetell.current = true;
        const told = r.retells?.find((x) => x.id === initialRetell);
        if (told) setTelling(told.part);
      }
      const j = jump.current;
      const allItems = itemsOf(chaptersOf(r));
      const landed = j == null || r.pending ? undefined : allItems.find((it) => it.part === j);
      if (landed) {
        jump.current = null;
        setStep(landed.i); setAnimate(true);
        api.setProgress(id, landed.i).then(onProgress, (e) => console.error('save progress failed', e));
      } else if (!appliedInitial.current && initialStep != null && allItems.length > 0) {
        appliedInitial.current = true;
        const target = Math.max(0, Math.min(initialStep, allItems.length - 1));
        setStep(target); setAnimate(false);
        api.setProgress(id, target).then(onProgress, (e) => console.error('save progress failed', e));
      } else {
        if (r.pending?.status !== 'generating') jump.current = null;
        const clamped = allItems.length ? Math.min(r.step, allItems.length - 1) : r.step;
        setStep(clamped); setAnimate(false);
      }
    }, (e) => setLoadError(String(e)));
  }, [id, initialStep, initialRetell, onProgress]);

  useEffect(() => {
    load();
    return api.onLessonEvent((e) => {
      if (e.type === 'resync') return load();
      if (e.id !== id) return;
      if (e.type === 'status') setStatus(e.text);
      else if (e.type === 'partial') setRec((r) => {
        if (r && e.more && r.pending) return { ...r, pending: { ...r.pending, draft: e.lesson } };
        return r && !e.more && r.status === 'generating' ? { ...r, draft: e.lesson } : r;
      });
      else load();
    });
  }, [id, load]);

  const pushFollowRefs = useCallback((got: Ref[]) => {
    setFollowRefs((cur) => [...cur, ...got.filter((g) => !cur.some((c) => c.path.toLowerCase() === g.path.toLowerCase()))].slice(0, 8));
  }, []);

  const attachFollowPaths = useCallback(async (paths: string[]) => {
    const got: Ref[] = [];
    for (const p of paths) {
      try { got.push(await api.inspectRef(p)); } catch (e) { reportErr(`沒辦法附上：${e}`); }
    }
    if (got.length) pushFollowRefs(got);
  }, [pushFollowRefs, reportErr]);

  useEffect(() => api.onDrop((e) => {
    setDraggingFile(e.phase === 'over');
    if (e.phase === 'drop' && e.paths.length) void attachFollowPaths(e.paths);
  }), [attachFollowPaths]);

  // a chapter still being written plays as far as it is written
  const chs = rec ? chaptersOf(rec, true) : [];
  const flat = itemsOf(chs);
  const total = flat.length;

  const go = useCallback((n: number, anim: boolean) => {
    if (n < 0 || n >= total) return;
    setAnimate(anim);
    setStep(n);
    setSelPop(null);
    api.setProgress(id, n).then(onProgress, (e) => console.error('save progress failed', e));
  }, [id, total, onProgress]);

  const parts = 1 + (rec?.more?.length ?? 0);
  const cur = flat[Math.min(step, Math.max(0, total - 1))];

  const follow = useCallback((q: string, chapter: number, extra?: FollowOpts) => {
    jump.current = parts;
    setStatus('正在讀你的追問…');
    const opts: FollowOpts = {
      step: extra?.step ?? cur?.local,
      quote: extra?.quote ?? (quote.trim() || undefined),
      refs: extra?.refs ?? (followRefs.length ? followRefs.map((r) => r.path) : undefined),
    };
    setQuote('');
    setFollowRefs([]);
    api.continueLesson(id, q, gen, chapter, opts).then(load, (e) => {
      jump.current = null;
      reportErr(`沒辦法追問：${e}`);
      load();
    });
  }, [id, gen, parts, cur?.local, quote, followRefs, load, reportErr]);

  // a follow-up written as a new chapter is opened as soon as its first steps can be played
  const liveLanding = jump.current == null ? undefined : flat.find((it) => it.part === jump.current);
  useEffect(() => {
    if (!liveLanding) return;
    jump.current = null;
    setStep(liveLanding.i); setAnimate(true);
    api.setProgress(id, liveLanding.i).then(onProgress, (e) => console.error('save progress failed', e));
  }, [liveLanding, id, onProgress]);

  const next = useCallback(() => {
    if (widget.current?.busy()) widget.current.finish();
    else go(step + 1, true);
  }, [go, step]);
  const prev = useCallback(() => go(step - 1, false), [go, step]);
  const toChapter = useCallback((c: number) => {
    const first = chs[c]?.items[0];
    if (first) go(first.i, false);
  }, [chs, go]);

  const replay = useCallback(() => {
    widget.current?.replay?.();
  }, []);

  useEffect(() => {
    if (telling != null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.closest('textarea, input, select, [contenteditable], [role="dialog"]')) return;
      if (e.key === 'Escape' && stageExpanded) { e.preventDefault(); setStageExpanded(false); return; }
      if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); next(); }
      else if (e.key === ' ' && !t.closest('button, a')) { e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); prev(); }
      else if (cur && e.key === 'PageDown') { e.preventDefault(); toChapter(cur.chapter + 1); }
      else if (cur && e.key === 'PageUp') { e.preventDefault(); toChapter(chs[cur.chapter].items[0].i < cur.i ? cur.chapter : cur.chapter - 1); }
      else if (total > 0 && e.key.toLowerCase() === 'r') { e.preventDefault(); replay(); }
      else if (total > 0 && e.key.toLowerCase() === 'f') { e.preventDefault(); setStageExpanded((v) => !v); }
      else if (chs.length > 1 && e.key >= '1' && e.key <= '9') {
        const idx = Number(e.key) - 1;
        if (idx < chs.length) { e.preventDefault(); toChapter(idx); }
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [next, prev, toChapter, replay, cur, chs, rec?.status, stageExpanded, total, telling]);

  // The narration moves by scrolling: the wheel steps through it.
  const wheel = useRef({ acc: 0, until: 0 });
  useEffect(() => {
    const el = narr.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // an open side note scrolls instead: it can be longer than the column
      if (e.ctrlKey || (e.target as Element).closest('.note')) return;
      e.preventDefault();
      const w = wheel.current, now = performance.now();
      if (now < w.until) return;
      w.acc += e.deltaY;
      if (Math.abs(w.acc) < 40) return;
      const down = w.acc > 0;
      w.acc = 0; w.until = now + 380;
      if (down) next(); else prev();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [next, prev, rec?.status, telling]);

  // Keep the narration column pinned to its bottom when the active step advances.
  useEffect(() => {
    const box = narr.current;
    // an open side note keeps its own place
    if (!box?.querySelector('.note')) box?.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }, [step, rec, telling]);

  // Paint the marked words of the chapter on show.
  const marked = [...(rec?.notes ?? []), ...(newNote ? [newNote] : [])];
  const markRanges = useRef<{ note: Note; range: Range }[]>([]);
  useEffect(() => {
    markRanges.current = marked.flatMap((note) => {
      const it = noteItem(chs, note);
      const p = it && narr.current?.querySelector(`[data-item="${it.i}"]:not(.next)`);
      const range = p ? rangeOf(p, note) : undefined;
      return range ? [{ note, range }] : [];
    });
    const [asked, plain] = [true, false].map((talk) => markRanges.current.filter((m) => !!m.note.talk?.length === talk).map((m) => m.range));
    paint(plain, asked);
  });
  useEffect(() => () => paint(), []);

  // Floating "針對這段追問" button when highlighting text in narration or board
  const updateSelectionPop = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { setSelPop(null); return; }
    const txt = sel.toString().trim();
    if (txt.length < 2) { setSelPop(null); return; }
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    const el = anc instanceof Element ? anc : anc.parentElement;
    if (!el || el.closest('.note') || (!narr.current?.contains(el) && !el.closest('.board'))) { setSelPop(null); return; }
    const rect = range.getBoundingClientRect();
    if (rect.width < 2 && rect.height < 2) { setSelPop(null); return; }
    const left = Math.max(110, Math.min(window.innerWidth - 110, rect.left + rect.width / 2));
    const top = Math.max(54, rect.top - 10);
    const from = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const para = from?.closest<HTMLElement>('[data-item]');
    // words that run past one paragraph are kept as a quote, without a place in the text
    const spot = para ? { item: Number(para.dataset.item), ...(para.contains(anc) ? offsetsIn(para, range) : {}) } : undefined;
    setSelPop({ text: txt.slice(0, 280), left, top, spot });
  }, []);

  useEffect(() => {
    const onUp = () => requestAnimationFrame(updateSelectionPop);
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement | null)?.closest('.sel-pop')) setSelPop(null);
    };
    addEventListener('mouseup', onUp);
    addEventListener('mousedown', onDown);
    return () => { removeEventListener('mouseup', onUp); removeEventListener('mousedown', onDown); };
  }, [updateSelectionPop]);

  // Reset dirty state when switching chapter/version
  const widgetKey = cur ? `${cur.chapter}-${cur.version}` : '';
  useEffect(() => { setStageDirty(false); }, [widgetKey]);

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = settings?.narrWidth ?? (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--col'), 10) || DEFAULT_NARR_WIDTH);
    let latest = startW;
    setDraggingSplit(true);
    const onMove = (ev: PointerEvent) => {
      latest = Math.max(MIN_NARR_WIDTH, Math.min(MAX_NARR_WIDTH, Math.round(startW + (ev.clientX - startX))));
      document.documentElement.style.setProperty('--col', `${latest}px`);
    };
    const onUp = () => {
      setDraggingSplit(false);
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', onUp);
      update?.({ narrWidth: latest });
    };
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', onUp);
  };

  const askWithQuote = useCallback((text: string) => {
    setQuote(text.trim().slice(0, 280));
    setSelPop(null);
    window.getSelection()?.removeAllRanges();
    setStageExpanded(false);
    setFocusSignal((n) => n + 1);
  }, []);

  const selectInVisual = useCallback((s: { text: string; clientX: number; clientY: number }) => {
    const text = s.text.trim();
    if (text.length < 2) { setSelPop(null); return; }
    setSelPop({ text: text.slice(0, 280), left: Math.max(110, Math.min(window.innerWidth - 110, s.clientX)), top: Math.max(54, s.clientY - 10) });
  }, []);

  const pickFollowFiles = () => api.pickFiles().then(attachFollowPaths, (e) => reportErr(`沒辦法開啟檔案：${e}`));
  const pasteFollowImage = async (b64: string, ext: string, name?: string) => {
    try {
      const ref = await api.saveClipboardImage(b64, ext, name);
      pushFollowRefs([ref]);
    } catch (e) {
      reportErr(`沒辦法貼上圖片：${e}`);
    }
  };

  if (loadError) return <main className="panel plain view-in"><header className="bar" /><div className="empty">讀不到這一課：{loadError}</div></main>;
  if (!rec) return <main className="panel plain"><header className="bar" /></main>;

  const stop = () => api.cancelLesson(id).catch((e) => reportErr(`停不下來：${e}`));
  const foot = <GenFoot gen={gen} settings={settings} update={update} cost={costOf(rec)} />;
  const resumeCourse = () => { setStatus('正在接著寫…'); api.continueCourse(id, gen).then(load, (e) => reportErr(`沒辦法接著寫：${e}`)); };
  const retryFirst = () => { setStatus('正在重新準備這一課…'); api.retryLesson(id, gen).then(load, (e) => { reportErr(`沒辦法重試：${e}`); load(); }); };
  const regenerate = (chapter: number) => {
    setStatus('正在重新生成這一章…');
    api.regenerateChapter(id, chapter, gen).then(load, (e) => { reportErr(`沒辦法重新生成：${e}`); load(); });
  };
  const removePart = (part: number) => {
    api.deletePart(id, part).then(() => {
      onNotify?.('已撤銷追問內容', 'ok');
      load();
      onProgress();
    }, (e) => reportErr(`沒辦法撤銷：${e}`));
  };
  const dismissPending = () => {
    api.dismissPending(id).then(() => { load(); onProgress(); }, (e) => reportErr(`沒辦法關閉：${e}`));
  };

  /** a note on the selected words: in the item they are in, or the one whose visual or board they are on */
  const noteFrom = (pop: NonNullable<typeof selPop>): Note => {
    const { item, start, end } = pop.spot ?? {};
    const it = flat.find((x) => x.i === item) ?? cur;
    // the selection may carry spaces its quote does not
    return { id: `n${Date.now().toString(36)}`, ...placeOf(chs, it), quote: pop.text, ...(start != null ? { start, end } : {}), at: Date.now() };
  };
  const dropSelection = () => { setSelPop(null); window.getSelection()?.removeAllRanges(); };
  const startNote = (n: Note) => { dropSelection(); setStageExpanded(false); setNewNote(n); setOpenNote(n.id); };
  const saveMark = (n: Note) => {
    dropSelection();
    api.saveNote(id, n).then(load, (e) => reportErr(`沒辦法標記：${e}`));
  };
  const closeNote = () => { setOpenNote(null); setNewNote(null); };
  const askInNote = async (n: Note, q: string) => {
    setStatus('正在看這一段…');
    try {
      if (n === newNote) await api.saveNote(id, n);
      await api.askNote(id, n.id, q, gen);
      setNewNote(null);
    } catch (e) {
      reportErr(`沒辦法問：${e}`);
    }
    load();
  };
  const removeNote = (n: Note) => {
    closeNote();
    api.deleteNote(id, n.id).then(load, (e) => reportErr(`沒辦法刪除：${e}`));
  };
  const tellBack = (chapter: number, part: number, said: string) => {
    setStatus('正在聽你講的…');
    api.askRetell(id, chapter, part, said, gen).then(load, (e) => { reportErr(`沒辦法送出：${e}`); load(); });
  };

  // Claude asked before teaching: the learner answers (or skips) here.
  if (rec.status === 'asking' && rec.ask) {
    const send = (answers: Answer[]) => {
      setStatus(answers.length ? '正在讀你的回答…' : '正在想怎麼教…');
      api.answerLesson(id, answers, gen).then(load, (e) => reportErr(`沒辦法開始：${e}`));
    };
    return (
      <main className="panel view-in">
        <header className="bar"><div className="crumb"><b>開始之前</b></div><Refs refs={rec.refs} onError={reportErr} /></header>
        <div className="qbody">
          <QuestionCard key={id} question={rec.question} ask={rec.ask} onSend={send} />
        </div>
        <Composer onSubmit={(q) => onAsk(q)} placeholder="問一個新問題…" foot={foot} />
      </main>
    );
  }

  // Still writing the lesson's first steps, or it failed.
  if (!chs.length) {
    const failed = rec.status === 'error';
    const d = rec.draft;
    return (
      <main className="panel view-in">
        <header className="bar">
          <div className="crumb">
            {d?.crumbs?.map((c) => <Fragment key={c}><span>{c}</span><Icon.chevron /></Fragment>)}
            <b>{failed ? '沒有生成成功' : '正在準備這一課'}</b>
          </div>
          <Refs refs={rec.refs} onError={reportErr} />
        </header>
        <div className="body">
          <div className="narr" ref={narr}><div className="narr-in">
            <Ask question={rec.question} />
            {!!rec.answers?.length && <p className="asked">{rec.answers.map((a) => a.answer).join(' · ')}</p>}
            {rec.course && <Outline course={rec.course} />}
            {d?.title && <h2 className="chap-t">{d.title}</h2>}
            {!failed && <Drafting draft={d} />}
          </div></div>
          <div className="stage">
            {failed ? (
              <div className="empty">
                <p>{rec.error}</p>
                <div className="empty-act">
                  <button type="button" className="btn" onClick={retryFirst}><Icon.retry />再試一次</button>
                  {onDelete && <button type="button" className="btn danger" onClick={() => onDelete(id)}><Icon.trash />刪除這堂課</button>}
                </div>
              </div>
            ) : d?.sketching ? (
              <div className="stage-sketch">
                <SketchDraft svg={d.sketching} />
                <div className="stage-wait">{status}</div>
              </div>
            ) : <div className="stage-wait"><span className="dots"><i /><i /><i /></span><span>{status}</span></div>}
          </div>
        </div>
        <Composer busy={!failed} status={status} onSubmit={(q) => onAsk(q)} placeholder="問一個新問題…" onStop={stop} foot={foot} />
      </main>
    );
  }

  const crumbs = rec.lesson?.crumbs ?? rec.draft?.crumbs ?? [];
  const short = (rec.customTitle ?? rec.course?.title ?? chs[0].written).split(/[：:]/)[0];
  const ch = chs[cur.chapter];
  /** answers that land beside the lesson (a side note, a retelling) are shown there, not in the text */
  const beside = rec.pending && (rec.pending.note != null || rec.pending.retell != null) ? rec.pending : undefined;
  const pend = beside ? undefined : rec.pending;
  const writing = rec.status === 'generating' || rec.pending?.status === 'generating';
  const writingText = writing && !beside;
  const replacingThis = pend?.replacePart != null && pend.at === cur.chapter;
  /** the chapter being written already plays as the last chapter */
  const liveTail = !!chs[chs.length - 1].live;
  const liveDraft = !rec.lesson ? rec.draft : liveTail ? pend?.draft : undefined;
  const pendAt = Math.min(pend?.at ?? chs.length - 1, chs.length - 1);
  const atEnd = ch.items[ch.items.length - 1].i <= step + 1;
  const shownPend = !!pend && pend.replacePart == null && !liveTail && pendAt === cur.chapter && atEnd;
  const unwritten = rec.course ? rec.course.outline.slice(courseWritten(rec) + (liveTail && pend?.course ? 1 : 0)) : [];
  const writingCourse = writing && !!pend?.course;
  /** the step within the chapter: a whole course has too many to count or show at once */
  const inChapter = step - ch.items[0].i;
  const following = inChapter === ch.items.length - 1 ? chs[cur.chapter + 1] : undefined;
  const after = flat[step + 1];
  const scene = sceneOf(ch, cur.version);
  // If a quiz follows a passage in this chapter, carry the clean unannotated text as a side-by-side reference.
  const quizRef = scene.widget.kind === 'quiz' ? passageBefore(ch, cur.version) : undefined;
  const rename = (name: string) => api.renameChapter(id, cur.chapter, name).then(load, (e) => reportErr(`沒辦法改名：${e}`));
  const showChapterMenu = chs.length > 1 || !!rec.course;
  // a course's own chapters are not follow-ups to undo
  const lastPartIdx = rec.more?.at(-1)?.course ? 0 : rec.more?.length ?? 0;

  const handleQuizChange = (state: Record<string, QuizEntry>) => {
    setRec((prevRec) => prevRec ? { ...prevRec, quiz: { ...prevRec.quiz, [widgetKey]: state } } : prevRec);
    api.saveQuiz(id, widgetKey, state).catch((e) => console.error('save quiz failed', e));
  };

  const handleQuizAsk = (questionIds: string[], live?: Record<string, QuizEntry>) => {
    if (writing || scene.widget.kind !== 'quiz' || !scene.widget.quiz) return;
    const saved = live ?? rec.quiz?.[widgetKey] ?? {};
    const asked = scene.widget.quiz.questions.filter((q) => questionIds.includes(q.id));
    const grade = asked.length === 1 && gradedByClaude(asked[0]) && saved[asked[0].id]?.graded && !saved[asked[0].id]?.checked;
    if (grade) {
      const q = asked[0];
      follow(`請批改我在測驗寫的答案。\n題目：「${q.prompt}」\n我的答案：${responseText(q, saved[q.id])}`, cur.chapter, { step: cur.local });
      return;
    }
    const lines = asked.map((q) => `「${q.prompt}」（我答${responseText(q, saved[q.id])}，正解是${answerText(q)}）`);
    if (!lines.length) return;
    const prompt = lines.length === 1
      ? `我在測驗答錯了這題：${lines[0]}。請再換個方式幫我講清楚關鍵觀念。`
      : `我在測驗答錯了這幾題，請幫我重點釐清：\n${lines.map((l) => `- ${l}`).join('\n')}`;
    follow(prompt, cur.chapter, { step: cur.local });
  };

  const told = telling == null ? -1 : chs.findIndex((c) => c.part === telling);
  if (told >= 0) {
    return (
      <main className="panel view-in">
        <RetellView
          ch={chs[told]} tries={(rec.retells ?? []).filter((r) => r.part === telling)} pending={beside?.retell === telling ? beside : undefined}
          status={status} busy={writing} foot={foot}
          onSend={demoMode ? undefined : (said) => tellBack(told, telling!, said)} onStop={stop} onDismiss={dismissPending}
          onKeep={(r, kept) => api.keepRetell(id, r, kept).then(load, (e) => reportErr(`沒辦法收藏：${e}`))}
          onDelete={(r) => api.deleteRetell(id, r).then(load, (e) => reportErr(`沒辦法刪除：${e}`))}
          onFollow={(q) => { setTelling(null); follow(q, told); }}
          onClose={() => setTelling(null)}
        />
      </main>
    );
  }
  // the demo cannot ask, but shows the retellings its lessons came with
  const canTell = demoMode ? !!rec.retells?.some((r) => r.part === ch.part) : !ch.live;
  const tell = () => { closeNote(); setStageExpanded(false); setTelling(ch.part); };

  const openNarrMenu = (e: ReactMouseEvent, item?: Item) => {
    const sel = window.getSelection()?.toString().trim() ?? '';
    const items: MenuItem[] = [];
    if (sel) {
      items.push(
        ...(demoMode ? [] : [{ label: '針對選取內容追問', icon: <Icon.sparkles />, onClick: () => askWithQuote(sel) }]),
        { label: '複製選取文字', icon: <Icon.copy />, kbd: 'Ctrl C', onClick: () => { navigator.clipboard.writeText(sel).catch(() => {}); } },
        { type: 'sep' },
      );
    } else if (item) {
      items.push(
        ...(demoMode ? [] : [{ label: '引用這段來追問', icon: <Icon.quote />, onClick: () => askWithQuote(stripRich(item.text)) }]),
        { label: '複製這段文字', icon: <Icon.copy />, onClick: () => { navigator.clipboard.writeText(stripRich(item.text)).catch(() => {}); } },
        { type: 'sep' },
      );
    }
    items.push(
      { label: '上一步', icon: <Icon.left />, kbd: '←', disabled: step === 0, onClick: prev },
      { label: '下一步', icon: <Icon.right />, kbd: '→', disabled: !after, onClick: next },
      { type: 'sep' },
      ...(demoMode ? [] : [{ label: '重新生成這一章', icon: <Icon.retry />, disabled: writing || !!ch.live, onClick: () => regenerate(cur.chapter) }]),
    );
    if (demoMode) { ctx.open(e, items); return; }
    if (item && item.part > 0 && !writing) {
      items.push({ label: '刪除此追問回覆', icon: <Icon.undo />, danger: true, onClick: () => removePart(item.part) });
    } else if (lastPartIdx > 0 && !writing) {
      items.push({ label: '撤銷上次追問', icon: <Icon.undo />, danger: true, onClick: () => removePart(lastPartIdx) });
    }
    ctx.open(e, items);
  };

  const openStageMenu = (at: { x: number; y: number } | ReactMouseEvent, selection = '') => {
    const items: MenuItem[] = [];
    if (selection) {
      items.push(
        ...(demoMode ? [] : [{ label: '針對選取內容追問', icon: <Icon.sparkles />, onClick: () => askWithQuote(selection) }]),
        { label: '複製選取文字', icon: <Icon.copy />, onClick: () => { navigator.clipboard.writeText(selection).catch(() => {}); } },
        { type: 'sep' },
      );
    }
    items.push(
      { label: '重播這一步的動畫', icon: <Icon.retry />, kbd: 'R', onClick: replay },
      ...(stageDirty ? [{ label: '還原這一步的狀態', icon: <Icon.restart />, onClick: () => widget.current?.reset?.() }] : []),
      { label: stageExpanded ? '還原雙欄檢視' : '全畫面展開舞台', icon: stageExpanded ? <Icon.shrink /> : <Icon.expand />, kbd: 'F', onClick: () => setStageExpanded((v) => !v) },
    );
    ctx.open(at, items);
  };

  return (
    <main className={`panel view-in${stageExpanded ? ' expanded' : ''}${draggingFile ? ' dropping' : ''}`}>
      {draggingFile && <div className="drop-hint" aria-hidden="true"><Icon.paperclip />放開來，附上檔案或圖片一起追問</div>}
      <header className="bar">
        <div className="crumb">
          {crumbs.filter((c) => c !== short).map((c) => <Fragment key={c}><span>{c}</span><Icon.chevron /></Fragment>)}
          <b>{short}</b>
        </div>
        <Refs refs={rec.refs} onError={reportErr} />
        <NotesMenu rec={rec} chs={chs} onPick={(n, item) => { setStageExpanded(false); go(item, false); setOpenNote(n.id); }} />
        {showChapterMenu && (
          <ChapterMenu
            chs={chs} step={step} current={cur.chapter} onPick={toChapter}
            course={rec.course} unwritten={unwritten} writingCourse={writingCourse}
            onResumeCourse={!writing && unwritten.length > 0 ? resumeCourse : undefined}
          />
        )}
        <span className="sp" />
        <Ticks items={ch.items} step={step} go={(n) => go(n, n === step + 1)} />
        <span className="count tnum">{inChapter + 1} / {ch.items.length}</span>
        <button type="button" className="ib" onClick={prev} disabled={step === 0} aria-label="上一步" title="上一步（←）"><Icon.left /></button>
        {after
          ? <button type="button" className="go" onClick={next} title="繼續（→）">{after.chapter !== cur.chapter ? '下一章' : '繼續'}<Icon.right /></button>
          : writingText ? <span className="fin wait">{ch.live ? '正在寫下一步' : replacingThis ? '正在重寫這章' : pend?.course ? '正在寫下一章' : '正在回答'}</span>
          : <span className="fin"><Icon.check />學完了</span>}
      </header>
      <div className={`body${stageExpanded ? ' stage-full' : ' split'}${draggingSplit ? ' dragging' : ''}`}>
        {!stageExpanded && (
          <>
            <div className="narr" ref={narr} onContextMenu={(e) => openNarrMenu(e)}><div className="narr-in">
              {chs.slice(0, cur.chapter).map((c, n) => <Folded key={n} n={n} ch={c} onClick={() => toChapter(n)} />)}
              {ch.planned ? <p className="goal">{ch.question}</p> : (
                <>
                  {ch.items[0]?.quote && <QuoteTag text={ch.items[0].quote} />}
                  {!!ch.items[0]?.attachments?.length && <AttachmentRow paths={ch.items[0].attachments} onError={reportErr} />}
                  <Ask question={ch.question} />
                </>
              )}
              <Title
                key={cur.chapter} ch={ch} onRename={rename}
                onTell={canTell ? tell : undefined}
                onRegenerate={!demoMode && !writing && !ch.live ? () => regenerate(cur.chapter) : undefined}
                onDelete={!demoMode && !writing && !ch.live && ch.part > 0 && !ch.planned ? () => removePart(ch.part) : undefined}
              />
              {replacingThis && pend && (
                pend.status === 'generating' ? (
                  <div className="regen-bar"><span className="dots"><i /><i /><i /></span><span>{status}</span></div>
                ) : (
                  <div className="perr">
                    <span>{pend.error}</span>
                    <button type="button" className="btn" onClick={() => regenerate(cur.chapter)}><Icon.retry />再試一次</button>
                    <button type="button" className="go muted" onClick={dismissPending}>關閉</button>
                  </div>
                )
              )}
              {ch.items.map((it) => it.i <= step + 1 && (
                <Fragment key={it.i}>
                  {it.asked && it.part > 0 && it.i !== ch.items[0].i && (
                    <>
                      {it.quote && <QuoteTag text={it.quote} />}
                      {!!it.attachments?.length && <AttachmentRow paths={it.attachments} onError={reportErr} />}
                      <Ask question={it.asked} />
                    </>
                  )}
                  <p
                    data-item={it.i}
                    className={`para ${it.kind === 'text' ? 'reply ' : ''}${it.i < step ? 'past' : it.i === step ? 'now' : 'next'}`}
                    onContextMenu={(e) => openNarrMenu(e, it)}
                    onClick={(e) => {
                      if (window.getSelection()?.toString().trim()) return;
                      const hit = markRanges.current.find((m) => e.currentTarget.contains(m.range.startContainer) && hits(m.range, e.clientX, e.clientY));
                      if (hit) { setNewNote(null); setOpenNote((n) => (n === hit.note.id ? null : hit.note.id)); return; }
                      if (it.i !== step) go(it.i, it.i === step + 1);
                    }}
                  >{rich(it.text)}</p>
                  {it.i <= step && marked.filter((n) => noteItem(chs, n)?.i === it.i).map((n) => {
                    if (n.id === openNote) {
                      return (
                        <NoteCard
                          key={n.id} note={n} pending={beside?.note === n.id ? beside : undefined} status={status} busy={writing}
                          onAsk={demoMode ? undefined : (q) => void askInNote(n, q)} onStop={stop}
                          onDelete={n === newNote || beside?.note === n.id && writing ? undefined : () => removeNote(n)}
                          onFollow={() => { closeNote(); askWithQuote(n.quote); }} onClose={closeNote}
                        />
                      );
                    }
                    // words marked in the visual have no place in the text to click
                    return n.start == null || !canHighlight
                      ? <button key={n.id} type="button" className="note-chip" onClick={() => { setNewNote(null); setOpenNote(n.id); }}><Icon.marker /><span>{n.quote}</span></button>
                      : null;
                  })}
                  {it.sources && it.i <= step && <Sources files={it.sources} refs={rec.refs} onError={reportErr} />}
                </Fragment>
              ))}
              {ch.live && !after && liveDraft && (
                <>
                  {liveDraft.steps?.[liveDraft.ready ?? 0]?.text && <p className="para next">{rich(liveDraft.steps[liveDraft.ready ?? 0].text)}</p>}
                  <div className="skel"><i /><i style={{ width: '70%' }} /></div>
                </>
              )}
              {!after && !writingText && !shownPend && (
                <div className="done-card">
                  <span className="done-ic"><Icon.check /></span>
                  <div className="done-tx">
                    <b>{unwritten.length > 0 ? '這一章看完了' : '這一課學完了'}</b>
                  </div>
                  <div className="done-act">
                    {canTell && <button type="button" className="go" onClick={tell} title="不看內容，用自己的話講一遍"><Icon.speak />換我講</button>}
                    {unwritten.length > 0 ? (
                      <button type="button" className="go" onClick={resumeCourse}>接著寫下一章<Icon.right /></button>
                    ) : (
                      <>
                        <button type="button" className="go muted" onClick={() => go(0, false)} title="回到第一步"><Icon.restart />重看</button>
                        {onHome && <button type="button" className="go" onClick={onHome}>下一堂課<Icon.right /></button>}
                      </>
                    )}
                  </div>
                </div>
              )}
              {shownPend && pend && (
                <div className="chap-pending">
                  {pend.course ? <p className="goal">{pend.question}</p> : (
                    <>
                      {pend.quote && <QuoteTag text={pend.quote} />}
                      {!!pend.refs?.length && <AttachmentRow paths={pend.refs} onError={reportErr} />}
                      <Ask question={pend.question} />
                    </>
                  )}
                  {pend.draft?.mode === 'chapter' && pend.draft.title && <h2 className="chap-t">{pend.draft.title}</h2>}
                  {writing
                    ? <Drafting draft={pend.draft} />
                    : (
                      <div className="perr">
                        <span>{pend.error}</span>
                        <button type="button" className="btn" onClick={() => (pend.course ? resumeCourse() : follow(pend.question, pendAt, { step: pend.atStep, quote: pend.quote, refs: pend.refs }))}>
                          <Icon.retry />再試一次
                        </button>
                        <button type="button" className="go muted" onClick={dismissPending}>關閉</button>
                      </div>
                    )}
                </div>
              )}
              {following && canTell && <button type="button" className="go tell" onClick={tell} title="不看內容，用自己的話講一遍"><Icon.speak />換我講這一章</button>}
              {following && <Folded n={cur.chapter + 1} ch={following} onClick={() => toChapter(cur.chapter + 1)} />}
            </div></div>
            <div
              className="resizer" role="separator" aria-orientation="vertical" aria-label="調整講解欄寬度"
              title="拖曳調整寬度，雙擊還原"
              onPointerDown={startResize}
              onDoubleClick={() => {
                document.documentElement.style.setProperty('--col', `${DEFAULT_NARR_WIDTH}px`);
                update?.({ narrWidth: DEFAULT_NARR_WIDTH });
              }}
            />
          </>
        )}
        <div className="stage" ref={stageEl} onContextMenu={(e) => openStageMenu(e, window.getSelection()?.toString().trim() ?? '')}>
          <div className="stage-hd">
            <p className="task" key={ch.tasks[cur.local]}>{ch.tasks[cur.local]}</p>
            <div className={`stage-tools${stageDirty || stageExpanded ? ' show' : ''}`}>
              {stageDirty && (
                <button type="button" className="st-btn acc" onClick={() => widget.current?.reset?.()} title="還原為這一步的狀態">
                  <Icon.restart />還原
                </button>
              )}
              <button type="button" className="st-btn" onClick={replay} title="重播這一步的動畫（R）" aria-label="重播這一步的動畫">
                <Icon.retry />
              </button>
              <button
                type="button" className="st-btn" onClick={() => setStageExpanded((v) => !v)}
                title={stageExpanded ? '還原雙欄檢視（F）' : '全畫面展開舞台（F）'}
                aria-label={stageExpanded ? '還原雙欄檢視' : '全畫面展開舞台'}
              >
                {stageExpanded ? <Icon.shrink /> : <Icon.expand />}
              </button>
            </div>
          </div>
          <Board board={ch.boards[cur.local]} />
          <div className="wbox" key={widgetKey}>
            <WidgetFor
              widget={scene.widget} steps={scene.steps} step={cur.local - ch.from[cur.version]} animate={animate}
              handle={widget} onDirtyChange={setStageDirty}
              quizState={rec.quiz?.[widgetKey]}
              quizRef={quizRef}
              onQuizChange={handleQuizChange}
              onSelect={selectInVisual}
              onQuizAsk={writing ? undefined : handleQuizAsk}
              onContextMenu={(pos) => openStageMenu({ x: pos.clientX, y: pos.clientY }, pos.selection)}
              onFix={writing ? undefined : (msg) => follow(`（視覺出錯，請修好它並保持原本的內容）錯誤訊息：${msg}`, cur.chapter, { step: cur.local })}
            />
          </div>
          {stageExpanded && (
            <div className="stage-dock">
              <p className="dock-txt">{rich(cur.text)}</p>
              <div className="dock-ctrl">
                <button type="button" className="ib" onClick={prev} disabled={step === 0} aria-label="上一步"><Icon.left /></button>
                <span className="tnum dock-cnt">{inChapter + 1} / {ch.items.length}</span>
                <button type="button" className="go" onClick={next} disabled={!after}>{after ? '繼續' : '學完了'}{after && <Icon.right />}</button>
              </div>
            </div>
          )}
        </div>
      </div>
      {/* in the body: the panel's entrance transform would move anything fixed inside it */}
      {selPop && createPortal(
        <div className="sel-pop" style={{ left: `${selPop.left}px`, top: `${selPop.top}px` }}>
          {!demoMode && (
            <button type="button" className="sel-ask" onMouseDown={(e) => e.preventDefault()} onClick={() => startNote(noteFrom(selPop))}>
              <Icon.ask />問這裡
            </button>
          )}
          <button type="button" className="sel-ask" onMouseDown={(e) => e.preventDefault()} onClick={() => saveMark(noteFrom(selPop))}>
            <Icon.marker />標記
          </button>
          <button
            type="button" className="sel-cp" aria-label="複製" title="複製"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { navigator.clipboard.writeText(selPop.text).catch(() => {}); setSelPop(null); }}
          >
            <Icon.copy />
          </button>
        </div>,
        document.body,
      )}
      {!stageExpanded && !demoMode && (
        <Composer
          busy={writing} status={status} suggestions={suggestionsFor(rec, ch)} focusOnSlash focusSignal={focusSignal}
          onPasteImage={pasteFollowImage}
          onSubmit={(q) => follow(q, cur.chapter)}
          placeholder={writingCourse ? '整課寫完就能追問，想現在問請先按停止' : quote ? '針對上面引用的內容發問…' : chs.length > 1 ? `追問第 ${cur.chapter + 1} 章第 ${cur.local + 1} 步…` : `追問第 ${cur.local + 1} 步…`}
          onStop={stop}
          head={(quote || followRefs.length > 0) && (
            <>
              {quote && (
                <div className="quote-bar">
                  <Icon.quote />
                  <span>{quote}</span>
                  <button type="button" className="ref-x" aria-label="取消引用" onClick={() => setQuote('')}><Icon.x /></button>
                </div>
              )}
              {followRefs.length > 0 && (
                <div className="refs">
                  {followRefs.map((r) => (
                    <RefChip
                      key={r.path} item={r} compact onError={reportErr}
                      onRemove={() => setFollowRefs((c) => c.filter((x) => x.path !== r.path))}
                    />
                  ))}
                </div>
              )}
            </>
          )}
          foot={
            <GenFoot gen={gen} settings={settings} update={update} cost={costOf(rec)}>
              <button type="button" className="chip pb add-ref" onClick={pickFollowFiles} title="附上檔案或圖片一起追問（也可直接 Ctrl+V 貼截圖）">
                <Icon.paperclip />附檔
              </button>
              {lastPartIdx > 0 && !writing && (
                <button type="button" className="chip pb" onClick={() => removePart(lastPartIdx)} title="撤銷最後一次追問回覆">
                  <Icon.undo />撤銷上次
                </button>
              )}
            </GenFoot>
          }
        />
      )}
    </main>
  );
}

function QuoteTag({ text }: { text: string }) {
  return <p className="asked-q"><Icon.quote /><span>{text}</span></p>;
}

function AttachmentRow({ paths, onError }: { paths: string[]; onError?: (msg: string) => void }) {
  return (
    <div className="asked-refs">
      {paths.map((p) => (
        <RefChip key={p} compact item={{ path: p, name: baseName(p), kind: inferRefKind(p) }} onError={onError} />
      ))}
    </div>
  );
}

/** Interactive reference materials popover in the top bar: click any item to open it directly. */
function Refs({ refs, onError }: { refs?: string[]; onError?: (msg: string) => void }) {
  const ctx = useContextMenu();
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

  if (!refs?.length) return null;
  const items: Ref[] = refs.map((p) => ({ path: p, name: baseName(p), kind: inferRefKind(p) }));
  const openOne = (p: string) => api.openPath(p).catch((e) => onError?.(`無法開啟：${e}`));
  const revealOne = (p: string) => api.revealPath(p).catch((e) => onError?.(`無法開啟檔案總管：${e}`));

  if (items.length === 1) {
    const it = items[0];
    return (
      <button
        type="button" className="refs-badge clickable" title={`${it.path}\n點擊直接開啟`}
        onClick={() => openOne(it.path)}
        onContextMenu={(e) => ctx.open(e, [
          { label: it.kind === 'dir' ? '開啟資料夾' : '開啟檔案', icon: refIcon(it.kind), onClick: () => openOne(it.path) },
          { label: '在檔案總管中顯示', icon: <Icon.folderOpen />, onClick: () => revealOne(it.path) },
          { label: '複製路徑', icon: <Icon.copy />, onClick: () => { navigator.clipboard.writeText(it.path).catch(() => {}); } },
        ])}
      >
        {refIcon(it.kind)}<span>{it.name}</span>
      </button>
    );
  }

  return (
    <div className="refs-w" ref={box}>
      <button type="button" className={`refs-badge clickable${open ? ' on' : ''}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {refIcon(items[0].kind)}
        <span>{items.map((i) => i.name).join('、')}</span>
        <Icon.down />
      </button>
      {open && (
        <div className="refs-pop" role="menu">
          <div className="ph">參考附件（{items.length}）</div>
          {items.map((it) => (
            <div key={it.path} className="rp-row">
              <button
                type="button" className="rp-open" title={it.path}
                onClick={() => { openOne(it.path); setOpen(false); }}
                onContextMenu={(e) => ctx.open(e, [
                  { label: it.kind === 'dir' ? '開啟資料夾' : '開啟檔案', icon: refIcon(it.kind), onClick: () => openOne(it.path) },
                  { label: '在檔案總管中顯示', icon: <Icon.folderOpen />, onClick: () => revealOne(it.path) },
                  { label: '複製路徑', icon: <Icon.copy />, onClick: () => { navigator.clipboard.writeText(it.path).catch(() => {}); } },
                ])}
              >
                {refIcon(it.kind)}
                <span>{it.name}</span>
              </button>
              <button type="button" className="rp-rev" title="在檔案總管中顯示" aria-label="在檔案總管中顯示" onClick={() => { revealOne(it.path); setOpen(false); }}>
                <Icon.folderOpen />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The reference files an answer was written from; clickable to open directly. */
function Sources({ files, refs, onError }: { files: string[]; refs?: string[]; onError?: (msg: string) => void }) {
  const ctx = useContextMenu();
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, 4);
  return (
    <div className="srcs" aria-label="參考的檔案">
      {shown.map((f) => {
        const full = resolveSourcePath(f, refs);
        const kind = inferRefKind(full ?? f);
        const open = () => {
          if (!full) return;
          api.openPath(full).catch((e) => onError?.(`無法開啟 ${f}：${e}`));
        };
        const reveal = () => {
          if (!full) return;
          api.revealPath(full).catch((e) => onError?.(`無法在檔案總管顯示：${e}`));
        };
        return (
          <button
            key={f}
            type="button"
            className={`src${full ? ' link' : ''}`}
            title={full ? `${full}\n點擊打開檔案` : f}
            onClick={open}
            onContextMenu={(e) => {
              if (!full) return;
              ctx.open(e, [
                { label: '開啟檔案', icon: refIcon(kind), onClick: open },
                { label: '在檔案總管中顯示', icon: <Icon.folderOpen />, onClick: reveal },
                { label: '複製路徑', icon: <Icon.copy />, onClick: () => { navigator.clipboard.writeText(full).catch(() => {}); } },
              ]);
            }}
          >
            {refIcon(kind)}{baseName(f)}
          </button>
        );
      })}
      {files.length > shown.length && <button type="button" className="src more" onClick={() => setAll(true)}>+{files.length - shown.length}</button>}
    </div>
  );
}

function Ask({ question }: { question: string }) {
  return <p className="asked">{question}</p>;
}

/** The course's plan, shown while its first chapter is written. */
function Outline({ course }: { course: Course }) {
  return (
    <div className="outline">
      <h2 className="chap-t">{course.title}</h2>
      <ol>{course.outline.map((c, n) => <li key={n}><span className="no tnum">{n + 1}</span><span><b>{c.title}</b><span>{c.goal}</span></span></li>)}</ol>
    </div>
  );
}

/**
 * The questions Claude asked before teaching. Options toggle (several, where the question allows);
 * a line of the learner's own words counts as an answer too.
 */
function QuestionCard({ question, ask, onSend }: { question: string; ask: Questions; onSend: (a: Answer[]) => void }) {
  const [pick, setPick] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const [sent, setSent] = useState(false);
  const toggle = (q: Questions['questions'][number], o: string) => setPick((p) => {
    const cur = p[q.id] ?? [];
    const on = cur.includes(o);
    return { ...p, [q.id]: q.multi ? (on ? cur.filter((x) => x !== o) : [...cur, o]) : (on ? [] : [o]) };
  });
  const answers = ask.questions
    .map((q) => ({ question: q.text, answer: [...(pick[q.id] ?? []), own[q.id]?.trim()].filter(Boolean).join('、') }))
    .filter((a) => a.answer);
  const send = (a: Answer[]) => { if (sent) return; setSent(true); onSend(a); };
  return (
    <div className="qcol">
      <p className="asked">{question}</p>
      {ask.text && <p className="qlead">{rich(ask.text)}</p>}
      {ask.questions.map((q, idx) => (
        <fieldset key={q.id} className="qq" disabled={sent} style={{ animationDelay: `${idx * 55}ms` }}>
          <legend>{q.text}{q.multi && <span className="qm">可複選</span>}</legend>
          <div className="qopts">
            {q.options.map((o) => {
              const on = pick[q.id]?.includes(o) ?? false;
              return <button key={o} type="button" className={`opt${on ? ' on' : ''}`} aria-pressed={on} onClick={() => toggle(q, o)}>{on && <Icon.check />}{o}</button>;
            })}
            <input
              className="own" placeholder="其他…" value={own[q.id] ?? ''} aria-label={`${q.text}：自己寫`}
              onChange={(e) => setOwn((p) => ({ ...p, [q.id]: e.target.value }))}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && answers.length) send(answers); }}
            />
          </div>
        </fieldset>
      ))}
      <div className="qgo">
        <button type="button" className="primary" disabled={sent || !answers.length} onClick={() => send(answers)}>
          {sent ? '準備上課…' : '開始上課'}{!sent && <Icon.right />}
        </button>
        <button type="button" className="go skip" disabled={sent} onClick={() => send([])}>跳過，讓 Claude 決定</button>
        {ask.questions.length > 1 && answers.length > 0 && (
          <span className="qcount tnum">已答 {answers.length} / {ask.questions.length}</span>
        )}
      </div>
    </div>
  );
}

function Drafting({ draft }: { draft?: Draft }) {
  return (
    <>
      {draft?.text && <p className="para reply past">{rich(draft.text)}</p>}
      {draft?.steps?.map((st, k) => <p key={k} className="para past">{rich(st.text)}</p>)}
      <div className="skel"><i /><i style={{ width: '70%' }} /></div>
    </>
  );
}

/**
 * The words beside the visual for a step: worked lines building to a result, and the key values.
 * It changes in place, so the learner sees which line is new.
 */
function Board({ board }: { board?: BoardSpec }) {
  if (!board) return null;
  const lines = board.lines ?? [], values = board.values ?? [];
  return (
    <div className="board">
      {lines.length > 0 && (
        <div className="bd-lines">
          {lines.map((l, k) => <p key={`${k}-${l}`} className={k === lines.length - 1 ? 'last' : ''}>{rich(l)}</p>)}
        </div>
      )}
      {values.length > 0 && (
        <div className="bd-vals">
          {values.map((v) => (
            <div key={v.label} className="bd-v">
              <span>{v.label}</span>
              <b key={v.value} className="tnum">{rich(v.value)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The chapter title with hover actions: rename, regenerate, and (for follow-up chapters) delete. */
function Title({ ch, onRename, onTell, onRegenerate, onDelete }: {
  ch: Chapter;
  onTell?: () => void;
  onRename: (name: string) => void;
  onRegenerate?: () => void;
  onDelete?: () => void;
}) {
  const [edit, setEdit] = useState(false);
  const [val, setVal] = useState(ch.title);
  const save = () => { setEdit(false); if (val.trim() !== ch.title) onRename(val.trim() === ch.written ? '' : val); };
  if (edit) {
    return (
      <input
        className="chap-t chap-in" value={val} autoFocus placeholder={ch.written} aria-label="章節名稱"
        onChange={(e) => setVal(e.target.value)} onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) save();
          if (e.key === 'Escape') { setVal(ch.title); setEdit(false); }
        }}
      />
    );
  }
  return (
    <h2 className="chap-t" onDoubleClick={() => { setVal(ch.title); setEdit(true); }}>
      <span className="chap-tx">{ch.title}</span>
      <span className="chap-acts">
        {onTell && <button type="button" className="ren" onClick={onTell} aria-label="換我講這一章" title="換我講"><Icon.speak /></button>}
        <button type="button" className="ren" onClick={() => { setVal(ch.title); setEdit(true); }} aria-label="重新命名這一章" title="重新命名"><Icon.pencil /></button>
        {onRegenerate && (
          <button type="button" className="ren" onClick={onRegenerate} aria-label="重新生成這一章" title="重新生成這一章"><Icon.retry /></button>
        )}
        {onDelete && (
          <button type="button" className="ren danger" onClick={onDelete} aria-label="刪除此追問章節" title="刪除此追問章節"><Icon.trash /></button>
        )}
      </span>
    </h2>
  );
}

/** A chapter that is not being read: one row that jumps to it. */
function Folded({ n, ch, onClick }: { n: number; ch: Chapter; onClick: () => void }) {
  return (
    <button type="button" className="folded" onClick={onClick}>
      <span className="no tnum">{n + 1}</span>
      <span className="ft">{ch.title}</span>
      <span className="fs tnum">{ch.items.length} 段</span>
    </button>
  );
}

/** The chapter switcher in the top bar, including course outline progress when present. */
function ChapterMenu({ chs, step, current, onPick, course, unwritten, writingCourse, onResumeCourse }: {
  chs: Chapter[];
  step: number;
  current: number;
  onPick: (c: number) => void;
  course?: Course;
  unwritten: Course['outline'];
  writingCourse: boolean;
  onResumeCourse?: () => void;
}) {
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
  const totalCount = course ? Math.max(chs.length, course.outline.length) : chs.length;
  return (
    <div className="chapters" ref={box}>
      <button type="button" className={`chap-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
        {writingCourse && <i className="chap-live" />}
        <span className="tnum">第 {current + 1} / {totalCount} 章</span><Icon.down />
      </button>
      {open && (
        <div className="menu" role="menu">
          {chs.map((c, n) => {
            const read = c.items.filter((it) => it.i <= step).length;
            const pct = c.items.length ? (read / c.items.length) * 100 : 0;
            return (
              <button key={n} type="button" role="menuitem" className={`mi${n === current ? ' on' : ''}`} onClick={() => { onPick(n); setOpen(false); }}>
                <span className="no tnum">{n + 1}</span>
                <span className="mt">
                  <b>{c.title}</b>
                  <span>{c.question}</span>
                  <i className="mi-bar"><i style={{ width: `${pct}%` }} /></i>
                </span>
                <span className="ms tnum">{read} / {c.items.length}</span>
              </button>
            );
          })}
          {unwritten.map((c, n) => (
            <div key={`u-${n}`} className="mi todo">
              <span className="no tnum">{chs.length + n + 1}</span>
              <span className="mt"><b>{c.title}</b><span>{c.goal}</span></span>
              {n === 0 && onResumeCourse ? (
                <button type="button" className="go mi-go" onClick={() => { setOpen(false); onResumeCourse(); }}>接著寫<Icon.right /></button>
              ) : (
                <span className="ms">{n === 0 && writingCourse ? '撰寫中' : '未寫'}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Progress ticks of the chapter being read; hovering previews the step snippet. */
function Ticks({ items, step, go }: { items: Item[]; step: number; go: (n: number) => void }) {
  const [hover, setHover] = useState<{ it: Item; x: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  return (
    <div className="prog" ref={box} onMouseLeave={() => setHover(null)}>
      {items.map((it) => (
        <button
          key={it.i} type="button"
          className={`${it.i < step ? 'd' : it.i === step ? 'n' : ''}${it.kind === 'text' ? ' t' : ''}`}
          onClick={() => go(it.i)}
          onMouseEnter={(e) => {
            const br = box.current?.getBoundingClientRect();
            const tr = e.currentTarget.getBoundingClientRect();
            if (!br) return;
            const raw = tr.left - br.left + tr.width / 2;
            const maxRight = Math.max(0, window.innerWidth - br.left - 132);
            const x = Math.max(120 - br.left, Math.min(maxRight, raw));
            setHover({ it, x });
          }}
          aria-label={`第 ${it.i - items[0].i + 1} 段`}
        />
      ))}
      {hover && (
        <div className="tick-pop" style={{ left: `${hover.x}px` }} role="tooltip">
          <div className="tp-hd">
            <span className="tnum">第 {hover.it.i - items[0].i + 1} 段</span>
          </div>
          <p>{stripRich(hover.it.text)}</p>
        </div>
      )}
    </div>
  );
}

/** Interactive model & effort picker on the left, optional extra chips, live cost popover on the right. */
function GenFoot({ gen, settings, update, cost, children }: {
  gen: Gen; settings?: Settings; update?: (p: Partial<Settings>) => void; cost?: Cost; children?: ReactNode;
}) {
  return (
    <>
      {settings && update
        ? <GenPicker settings={settings} update={update} showAskFirst={false} up />
        : <span className="chip">{providerIcon(gen.backend)}{gen.backend === 'agy' ? (gen.agyModel || 'Antigravity') : gen.backend === 'codex' ? `${gen.codexModel || 'Codex'} · ${EFFORT_LABEL[gen.effort]}` : `${MODEL_LABEL[gen.model]} · ${EFFORT_LABEL[gen.effort]}`}</span>}
      {children}
      {cost && <CostTag cost={cost} />}
    </>
  );
}

export function CostTag({ cost }: { cost: Cost }): ReactNode {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', away);
    addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc); };
  }, [open]);
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const totalIn = cost.input + cost.cacheRead + cost.cacheWrite;
  const hit = totalIn > 0 ? Math.round((cost.cacheRead / totalIn) * 100) : 0;
  return (
    <span className="cost-w" ref={box}>
      <button type="button" className={`cost tnum${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
        本課 {usd(cost.usd)}
      </button>
      {open && (
        <div className="cost-pop" role="dialog" aria-label="本課 Token 用量">
          <div className="cp-row"><span>輸入</span><b className="tnum">{k(cost.input)}</b></div>
          <div className="cp-row"><span>輸出</span><b className="tnum">{k(cost.output)}</b></div>
          <div className="cp-row"><span>快取讀取</span><b className="tnum">{k(cost.cacheRead)}</b></div>
          <div className="cp-row"><span>快取寫入</span><b className="tnum">{k(cost.cacheWrite)}</b></div>
          {totalIn > 0 && <div className="cp-row sep"><span>快取命中率</span><b className="tnum">{hit}%</b></div>}
        </div>
      )}
    </span>
  );
}

const usd = (v: number) => `$${v < 1 ? v.toFixed(3) : v.toFixed(2)}`;

/** Everything the lesson has cost so far, or nothing when none was recorded. */
function costOf(r: LessonRecord): Cost | undefined {
  const all = costsOf(r);
  if (!all.length) return undefined;
  return all.reduce((a, c) => ({
    usd: a.usd + c.usd, input: a.input + c.input, output: a.output + c.output,
    cacheRead: a.cacheRead + c.cacheRead, cacheWrite: a.cacheWrite + c.cacheWrite,
  }));
}

function WidgetFor({
  widget: w, steps, step, animate, handle, onDirtyChange, onFix,
  quizState, quizRef, onQuizChange, onQuizAsk, onContextMenu, onSelect,
}: {
  widget: Widget;
  steps: Step[];
  step: number;
  animate: boolean;
  handle: React.RefObject<WidgetHandle | null>;
  onDirtyChange?: (dirty: boolean) => void;
  onFix?: (message: string) => void;
  quizState?: Record<string, QuizEntry>;
  quizRef?: QuizRef;
  onQuizChange?: (state: Record<string, QuizEntry>) => void;
  onQuizAsk?: (questionIds: string[], state?: Record<string, QuizEntry>) => void;
  onContextMenu?: (pos: { clientX: number; clientY: number; selection: string }) => void;
  onSelect?: (sel: { text: string; clientX: number; clientY: number }) => void;
}) {
  const [err, setErr] = useState('');
  const isKit = (KIT_KINDS as readonly string[]).includes(w.kind) && !!(w as unknown as Record<string, unknown>)[w.kind as KitKind];
  const quizRefText = quizRef?.text;
  const quizRefSource = quizRef?.source;
  const kitHtml = useMemo(
    () => (isKit ? kitBody(w, steps, undefined, quizRefText ? { text: quizRefText, ...(quizRefSource ? { source: quizRefSource } : {}) } : undefined) : ''),
    [isKit, w, steps, quizRefText, quizRefSource],
  );

  /** the page of a visual Claude wrote as code */
  const written = useMemo(() => (w.kind === 'jsx' || w.kind === 'html' ? widgetBody(w, []) : undefined), [w]);

  const body = (() => {
    if (w.kind === 'bubble-sort' && w.values?.length) return <BubbleSort ref={handle} values={w.values} steps={steps} step={step} animate={animate} onDirtyChange={onDirtyChange} />;
    if (w.kind === 'plot' && w.plot) return <PlotWidget ref={handle} spec={w.plot} steps={steps} step={step} animate={animate} onDirtyChange={onDirtyChange} />;
    if (written) {
      return <HtmlWidget ref={handle} html={written} step={step} animate={animate} onContextMenu={onContextMenu} onSelect={onSelect} onError={(m) => setErr((e) => e || m)} />;
    }
    if (isKit) {
      return (
        <HtmlWidget
          ref={handle} html={kitHtml} kit step={step} animate={animate}
          quizState={w.kind === 'quiz' ? quizState : undefined}
          onQuizChange={w.kind === 'quiz' ? onQuizChange : undefined}
          onQuizAsk={w.kind === 'quiz' ? onQuizAsk : undefined}
          onContextMenu={onContextMenu}
          onSelect={onSelect}
          onError={(m) => setErr((e) => e || m)}
        />
      );
    }
    return null;
  })();
  if (!body) return <div className="empty">這一課的元件格式不對，沒辦法顯示。</div>;
  return (
    <>
      {body}
      {err && (
        <div className="werr" role="status">
          <span>這個視覺出了點問題</span>
          {onFix && <button type="button" className="go" onClick={() => { onFix(err); setErr(''); }}>請 Claude 修好<Icon.right /></button>}
          <button type="button" className="ib" onClick={() => setErr('')} aria-label="關閉"><Icon.x /></button>
        </div>
      )}
    </>
  );
}
