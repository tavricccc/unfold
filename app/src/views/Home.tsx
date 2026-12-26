import { useCallback, useEffect, useState } from 'react';
import { api, inDesktop, type Ref } from '../api';
import { Composer } from '../components/Composer';
import { DEMO_NOTE, demoMode } from '../demo';
import { GenPicker } from '../components/GenPicker';
import { RefChip } from '../components/RefChips';
import { Icon, subjectIcon } from '../icons';
import { readingOf } from '../chapters';
import type { LessonMeta, MentalModel } from '../lesson';
import { dueItems } from '../review';
import { BACKEND_LABEL, type Settings } from '../settings';
import { StillSketch } from '../widgets/StillSketch';

const TRY_SETS = [
  ['為什麼月亮有時圓有時缺？', '用動畫證明畢氏定理', '疫苗怎麼讓身體記住病毒？', '泡泡排序怎麼運作？'],
  ['二分搜尋的程式碼怎麼一步步跑？', '光合作用的光反應與碳反應', '工業革命為什麼從英國開始？', '通膨和升息之間是什麼關係？'],
  ['用隨堂測驗考考我導數觀念', '為什麼冰塊會浮在水上？', '《論語・學而》首章在講什麼？', '整課：從頭學懂二次函數'],
];
/** With a folder/file attached: questions about a project or documents. */
const REF_TRY = ['這個專案的架構長怎樣？', '從啟動到畫面出來，程式怎麼跑？', '核心的原理是什麼？', '整理這些文件的重點'];
/** With an image/screenshot attached. */
const IMG_TRY = ['一步步教我解這張圖裡的題目', '解釋這張圖在講什麼觀念', '整理這張圖的重點並出題考我'];

/** How many questions are due for review; counted again when the window comes back, as days pass. */
function useDueCount(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let dead = false;
    const count = () => {
      if (document.visibilityState === 'hidden') return;
      api.reviewLessons().then((rs) => { if (!dead) setN(dueItems(rs, Date.now()).length); }, (e) => console.error('count due reviews failed', e));
    };
    count();
    document.addEventListener('visibilitychange', count);
    addEventListener('focus', count);
    return () => { dead = true; document.removeEventListener('visibilitychange', count); removeEventListener('focus', count); };
  }, []);
  return n;
}

/** How many mental models show before the rest are asked for: each is a live drawing. */
const MODELS_SHOWN = 3;

/** The retellings the learner kept, across every lesson. */
function Models({ open, lessons }: { open: (id: string, retell: string) => void; /** how many there are: a change means models may have come or gone */ lessons: number }) {
  const [list, setList] = useState<MentalModel[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let dead = false;
    api.listModels().then((m) => { if (!dead) setList(m); }, (e) => console.error('list mental models failed', e));
    return () => { dead = true; };
  }, [lessons]);
  if (!list.length) return null;
  const rest = list.length - MODELS_SHOWN;
  return (
    <div className="cont">
      <h2>思維模型</h2>
      <div className="cont-list">
        {(all ? list : list.slice(0, MODELS_SHOWN)).map((m) => (
          <button key={m.retell} type="button" className="rowl model" onClick={() => open(m.lesson, m.retell)}>
            <StillSketch sketch={m.sketch} />
            <b>{m.title}</b>
          </button>
        ))}
      </div>
      {!all && rest > 0 && <button type="button" className="go muted" onClick={() => setAll(true)}>還有 {rest} 個<Icon.down /></button>}
    </div>
  );
}

const INSTALL = 'irm https://claude.ai/install.ps1 | iex';
const RELEASES = 'https://github.com/tavricccc/unfold/releases/latest';

export function Home({ lessons, settings, update, onAsk, open, onError, onNotify, claude, onRecheck, onSamples, onReview }: {
  lessons: LessonMeta[]; settings: Settings; update: (p: Partial<Settings>) => void;
  claude: { ok: boolean; text: string }; onRecheck: () => void;
  /** adds the lessons that ship with the app and opens the first (desktop only) */
  onSamples?: () => void;
  onReview: () => void;
  /** refs: folders, files or pasted images attached to the new lesson */
  onAsk: (q: string, refs?: string[]) => void; open: (id: string, retell?: string) => void; onError: (msg: string) => void;
  onNotify?: (text: string, tone: 'ok' | 'err') => void;
}) {
  const due = useDueCount();
  const [setIdx, setSetIdx] = useState(0);
  const [refs, setRefs] = useState<Ref[]>([]);
  const [dragging, setDragging] = useState(false);
  const [installing, setInstalling] = useState(false);

  const installBackend = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      await api.installBackend(settings.backend);
      onNotify?.(`${BACKEND_LABEL[settings.backend]} 已安裝，接著可點「登入」`, 'ok');
      onRecheck();
    } catch (e) {
      onError(String(e));
    } finally {
      setInstalling(false);
    }
  };

  const loginBackend = async () => {
    try {
      await api.loginBackend(settings.backend);
      onNotify?.('已開啟登入終端機，完成後可點「重新檢查」', 'ok');
    } catch (e) {
      onError(String(e));
    }
  };

  const pushRefs = useCallback((got: Ref[]) => {
    setRefs((cur) => [...cur, ...got.filter((g) => !cur.some((c) => c.path.toLowerCase() === g.path.toLowerCase()))].slice(0, 16));
  }, []);

  const attach = useCallback(async (paths: string[]) => {
    const got: Ref[] = [];
    for (const p of paths) {
      try { got.push(await api.inspectRef(p)); } catch (e) { onError(`沒辦法附上：${e}`); }
    }
    if (got.length) pushRefs(got);
  }, [onError, pushRefs]);

  const pickFolders = () => api.pickFolders().then(attach, (e) => onError(`沒辦法開啟資料夾：${e}`));
  const pickFiles = () => api.pickFiles().then(attach, (e) => onError(`沒辦法開啟檔案：${e}`));
  const pasteImage = async (b64: string, ext: string, name?: string) => {
    try {
      const ref = await api.saveClipboardImage(b64, ext, name);
      pushRefs([ref]);
    } catch (e) {
      onError(`沒辦法貼上圖片：${e}`);
    }
  };

  useEffect(() => api.onDrop((e) => {
    setDragging(e.phase === 'over');
    if (e.phase === 'drop' && e.paths.length) void attach(e.paths);
  }), [attach]);

  const ask = (q: string) => { onAsk(q, refs.map((r) => r.path)); setRefs([]); };
  const hasImage = refs.some((r) => r.kind === 'image');
  const hasDir = refs.some((r) => r.kind === 'dir');
  const tries = refs.length ? (hasImage && !hasDir ? IMG_TRY : REF_TRY) : TRY_SETS[setIdx];

  const active = lessons
    .filter((l) => l.status === 'asking' || l.status === 'generating' || (l.status === 'ready' && l.total && !readingOf(l).done))
    .slice(0, 3);
  const recent = demoMode ? lessons : active.length > 0 ? active : lessons.filter((l) => l.status === 'ready').slice(0, 3);
  const sectionLabel = demoMode ? '示範課程' : active.length > 0 ? '接著學' : '最近學過';

  return (
    <main className={`panel plain view-in${dragging ? ' dropping' : ''}`}>
      {dragging && <div className="drop-hint" aria-hidden="true"><Icon.paperclip />放開來，附上檔案、圖片或資料夾</div>}
      <header className="bar"><div className="crumb"><b>問一問</b></div></header>
      <section className="home">
        <div className="col">
          <svg className="art" width="200" height="118" viewBox="0 0 200 118" aria-hidden="true">
            <g className="fold-l">
              <path className="f f2" d="M18 92 54 70 54 30 18 52z" />
              <path className="ln2" d="M26 60l20-12M26 68l14-8" />
            </g>
            <g className="fold-m1">
              <path className="f" d="M54 70 92 84 92 44 54 30z" />
              <path className="ln2" d="M64 46l18 6M64 54l14 5" />
            </g>
            <g className="fold-m2">
              <path className="f f2" d="M92 84 130 62 130 22 92 44z" />
              <circle className="acc" cx="111" cy="52" r="6" />
            </g>
            <g className="fold-r">
              <path className="f" d="M130 62 182 80 182 40 130 22z" />
              <path className="ln2" d="M140 36l30 10M140 44l22 7M140 52l26 9" />
            </g>
            <path d="M14 104h172" stroke="var(--line-2)" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
          <h1>今天想<em>弄懂</em>什麼？</h1>
          <p className="lead">問一個問題、貼一張截圖或丟進檔案，它會一步一步展開成一堂可以動手玩的課。</p>
          {demoMode && (
            <div className="setup">
              <div className="setup-t"><span>{DEMO_NOTE}</span></div>
              <div className="setup-act">
                <button type="button" className="btn" onClick={() => api.openLink(RELEASES)}>下載 Unfold<Icon.out /></button>
              </div>
            </div>
          )}
          {!claude.ok && (
            <div className="setup" role="status">
              <div className="setup-t">
                {settings.backend === 'agy' ? (
                  <>
                    <b>要問自己的問題，先裝好 Antigravity CLI (agy)</b>
                    <span>點右側「安裝」讓 Unfold 自動安裝，裝好後點「登入」完成 Google 帳號授權。</span>
                    <code className="setup-cmd">irm https://antigravity.google/cli/install.ps1 | iex</code>
                  </>
                ) : settings.backend === 'codex' ? (
                  <>
                    <b>要問自己的問題，先裝好 Codex ACP (codex-acp)</b>
                    <span>點右側「安裝」讓 Unfold 自動安裝 <code>@agentclientprotocol/codex-acp</code>，再點「登入」完成授權。</span>
                    <code className="setup-cmd">npm i -g @agentclientprotocol/codex-acp</code>
                  </>
                ) : (
                  <>
                    <b>要問自己的問題，先裝好 Claude Code</b>
                    <span>點右側「安裝」讓 Unfold 自動安裝，裝好後點「登入」（需要 Claude 付費方案或 API 帳號）。</span>
                    <code className="setup-cmd">{INSTALL}</code>
                  </>
                )}
                {onSamples && <span>還沒裝好也沒關係，可以先看做好的範例課程。</span>}
              </div>
              <div className="setup-act">
                {inDesktop ? (
                  <>
                    <button type="button" className="btn pri" onClick={installBackend} disabled={installing}>
                      {installing ? '安裝中…' : '安裝'}
                    </button>
                    <button type="button" className="btn" onClick={loginBackend} disabled={installing}>登入</button>
                  </>
                ) : (
                  <button type="button" className="btn" onClick={() => navigator.clipboard.writeText(settings.backend === 'agy' ? 'irm https://antigravity.google/cli/install.ps1 | iex' : settings.backend === 'codex' ? 'npm i -g @agentclientprotocol/codex-acp' : INSTALL).catch(() => onError('沒辦法複製'))}>複製</button>
                )}
                <button type="button" className="btn" onClick={onRecheck} disabled={installing}><Icon.retry />重新檢查</button>
                {onSamples && <button type="button" className="btn" onClick={onSamples}><Icon.book />看範例課程</button>}
              </div>
            </div>
          )}
          {!demoMode && <>
          <Composer
            big autoFocus focusOnSlash onSubmit={ask} onPasteImage={pasteImage}
            placeholder={refs.length ? (hasImage && !hasDir ? '問這張圖：解題、觀念、哪裡看不懂…' : '問這些資料：架構、原理、某份文件在講什麼…') : '問一個問題，或貼上題目截圖…'}
            head={refs.length > 0 && (
              <div className="refs">
                {refs.map((r) => (
                  <RefChip
                    key={r.path} item={r} onError={onError}
                    onRemove={() => setRefs((cur) => cur.filter((c) => c.path !== r.path))}
                  />
                ))}
              </div>
            )}
            foot={<>
              <GenPicker settings={settings} update={update} />
              <span className="refs">
                <button type="button" className="chip pb add-ref" onClick={pickFiles} title="附上檔案或圖片（也可直接 Ctrl+V 貼截圖或拖進視窗）">
                  <Icon.paperclip />檔案／圖片
                </button>
                <button type="button" className="chip pb add-ref" onClick={pickFolders} title="附上資料夾，讓它照裡面的專案或文件來教">
                  <Icon.folder />資料夾
                </button>
              </span>
              <span className="hint">Enter 送出 · Ctrl+V 貼截圖</span>
            </>}
          />
          <div className="try">
            <span className="lbl">試試</span>
            {!refs.length && (
              <button
                type="button" className="try-next" onClick={() => setSetIdx((i) => (i + 1) % TRY_SETS.length)}
                aria-label="換一組範例問題" title="換一組"
              >
                <Icon.shuffle />
              </button>
            )}
            {tries.map((t) => <button key={t} type="button" className="sg" onClick={() => ask(t)}>{t}</button>)}
          </div>
          </>}
          {claude.ok && lessons.length === 0 && onSamples && (
            <button type="button" className="sample-card" onClick={onSamples}>
              <span className="ic"><Icon.book /></span>
              <span><b>第一次用？先看九堂做好的範例課</b><br /><span>月相、斜拋、疫苗、二分搜尋、工業革命，還有一整套二次函數，不用等生成</span></span>
              <span className="go">打開<Icon.right /></span>
            </button>
          )}
          {due > 0 && (
            <button type="button" className="sample-card" onClick={onReview}>
              <span className="ic"><Icon.restart /></span>
              <b>有 {due} 題該複習了</b>
              <span className="go">開始<Icon.right /></span>
            </button>
          )}
          {recent.length > 0 && (
            <div className="cont">
              <h2>{sectionLabel}</h2>
              <div className="cont-list">
                {recent.map((l) => {
                  const waiting = l.status === 'asking';
                  const live = l.status === 'generating';
                  const { done, pct } = readingOf(l);
                  return (
                    <button key={l.id} type="button" className={`rowl${waiting ? ' ask-card' : ''}`} onClick={() => open(l.id)}>
                      <span className="rowl-top">
                        <span className="ic">{subjectIcon(l.subject)}</span>
                        {waiting && <span className="badge acc">等你回答</span>}
                        {live && <span className="badge live"><i />準備中</span>}
                        {done && <span className="badge done">已學完</span>}
                      </span>
                      <b>{l.title ?? l.question}</b>
                      <span className="foot">
                        {waiting ? (
                          <span className="when">回答幾個問題就能開始</span>
                        ) : live ? (
                          <span className="when">正在展開課程內容…</span>
                        ) : (
                          <>
                            <span className="bar2"><i style={{ width: `${pct}%` }} /></span>
                            <span className="when tnum">{l.step + 1} / {l.total} 步</span>
                          </>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <Models lessons={lessons.length} open={open} />
        </div>
      </section>
    </main>
  );
}
