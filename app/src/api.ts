// Backend access. Inside Tauri this calls the Rust commands; in a browser served by a host with
// remote access on, the same commands over HTTP (remoteApi.ts); in any other browser (design review,
// screenshots) an in-memory store seeded with recorded lessons, which the demo build (demo.ts) only reads.
import type { Answer, Draft, Folder, LearnerProfile, Lesson, LessonEvent, LessonMeta, LessonRecord, MentalModel, Note, Part, QuizEntry, ReviewEntry, SearchHit, Widget } from './lesson';
import type { Gen } from './settings';
import { chaptersOf, courseWritten, itemsOf } from './chapters';
import bubble from '../fixtures/bubble.json';
import deriv from '../fixtures/deriv.json';
import pyth from '../fixtures/pyth.json';
import { playableSteps } from '../sidecar/check';
import { httpApi } from './remoteApi';
import { PREVIEW_ARCH, PREVIEW_CODE, PREVIEW_FLOW, PREVIEW_QUIZ, PREVIEW_RETELL, PREVIEW_SCENES, PREVIEW_SKETCH, withScenes } from './preview';
import { DEMO_NOTE, demoLessons, demoMode } from './demo';

/** A reference folder, file or pasted image as the UI shows it. */
export interface Ref { path: string; name: string; kind: 'dir' | 'file' | 'image' }

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i;
export const inferRefKind = (p: string): Ref['kind'] => {
  if (IMAGE_EXT.test(p)) return 'image';
  const last = p.split(/[\\/]/).filter(Boolean).pop() ?? '';
  return last.includes('.') ? 'file' : 'dir';
};

export interface FollowOpts {
  step?: number;
  quote?: string;
  refs?: string[];
}

export const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const isMacApp = inTauri && typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
/** A browser on another device, talking to a host over remote access (the host marks its pages). */
export const remoteMode = !inTauri && typeof window !== 'undefined'
  && ('__UNFOLD_REMOTE__' in window || import.meta.env.VITE_UNFOLD_REMOTE === '1');

/** Request from the sidecar asking the desktop window to trial-run a code visual. */
export interface VisualTrialRequest { id: string; trial: number; widget: Widget; count: number }

export interface Api {
  listLessons(): Promise<LessonMeta[]>;
  searchLessons(query: string): Promise<SearchHit[]>;
  getLesson(id: string): Promise<LessonRecord>;
  setProgress(id: string, step: number): Promise<void>;
  saveQuiz(id: string, sceneKey: string, state: Record<string, QuizEntry>): Promise<void>;
  /** every lesson with answered questions, without the visuals a review does not show */
  reviewLessons(): Promise<LessonRecord[]>;
  saveReview(id: string, sceneKey: string, questionId: string, entry: ReviewEntry): Promise<void>;
  /** marks words, or makes the side note a question is then asked in */
  saveNote(id: string, note: Note): Promise<void>;
  deleteNote(id: string, note: string): Promise<void>;
  /** asks about a side note's words; the answer joins the note */
  askNote(id: string, note: string, question: string, gen: Gen | undefined): Promise<void>;
  /** sends chapter `chapter` (opened by `part`) told back in the learner's words */
  askRetell(id: string, chapter: number, part: number, said: string, gen: Gen | undefined): Promise<void>;
  keepRetell(id: string, retell: string, kept: boolean): Promise<void>;
  deleteRetell(id: string, retell: string): Promise<void>;
  /** the kept retellings of every lesson, newest first */
  listModels(): Promise<MentalModel[]>;
  updateLessonMeta(id: string, patch: { pinned?: boolean; folderId?: string; title?: string }): Promise<void>;
  listFolders(): Promise<Folder[]>;
  createFolder(name: string): Promise<Folder>;
  renameFolder(id: string, name: string): Promise<void>;
  deleteFolder(id: string): Promise<void>;
  /** askFirst: the learner wants Claude to ask before teaching; refs: folders/files/images Claude may read */
  startLesson(question: string, gen?: Gen, askFirst?: boolean, refs?: string[], profile?: LearnerProfile): Promise<string>;
  /** retries a failed first chapter in place */
  retryLesson(id: string, gen?: Gen): Promise<void>;
  /** the system folder picker; empty when the learner cancels */
  pickFolders(): Promise<string[]>;
  /** the system file picker (files & images); empty when the learner cancels */
  pickFiles(): Promise<string[]>;
  /** checks a folder or file (one dropped on the window, say) and names it */
  inspectRef(path: string): Promise<Ref>;
  /** saves a pasted clipboard image into app temp dir and returns a Ref */
  saveClipboardImage(dataBase64: string, ext?: string, name?: string): Promise<Ref>;
  /** opens an attached file or folder with the OS default application */
  openPath(path: string): Promise<void>;
  /** reveals an attached file or folder in the OS file manager */
  revealPath(path: string): Promise<void>;
  /** paths dropped on the window; the callback sees each drag's phase */
  onDrop(cb: (e: { phase: 'over' | 'drop' | 'leave'; paths: string[] }) => void): () => void;
  /** answers to the questions Claude asked; an empty list skips them */
  answerLesson(id: string, answers: Answer[], gen: Gen | undefined): Promise<void>;
  /** writes the rest of a course after a chapter failed or was stopped */
  continueCourse(id: string, gen: Gen | undefined): Promise<void>;
  /** a follow-up asked while reading `chapter` (0-based) */
  continueLesson(id: string, question: string, gen: Gen | undefined, chapter: number, opts?: FollowOpts): Promise<void>;
  /** regenerates an existing chapter (0-based) in place */
  regenerateChapter(id: string, chapter: number, gen: Gen | undefined, instruction?: string): Promise<void>;
  /** removes a follow-up part (1-based part index) */
  deletePart(id: string, part: number): Promise<void>;
  /** clears a failed pending follow-up/course error */
  dismissPending(id: string): Promise<void>;
  renameChapter(id: string, chapter: number, name: string): Promise<void>;
  deleteLesson(id: string): Promise<void>;
  cancelLesson(id: string): Promise<void>;
  claudeStatus(): Promise<string>;
  agyStatus(): Promise<string>;
  codexStatus(): Promise<string>;
  installBackend(backend: 'claude' | 'agy' | 'codex'): Promise<string>;
  loginBackend(backend: 'claude' | 'agy' | 'codex'): Promise<void>;
  /** the preferences kept with the lesson library; null before any were saved */
  getSettings(): Promise<Record<string, unknown> | null>;
  setSettings(settings: Record<string, unknown>): Promise<void>;
  appVersion(): Promise<string>;
  /** a newer release, if one is published; install() downloads it, installs it and restarts */
  checkUpdate(): Promise<{ version: string; install: () => Promise<void> } | null>;
  openLink(url: string): Promise<void>;
  onLessonEvent(cb: (e: LessonEvent) => void): () => void;
  /** Desktop app only: listens for sidecar requests to trial-run a visual in a hidden sandbox. */
  onVisualTrial(cb: (req: VisualTrialRequest) => void): () => void;
  /** Desktop app only: sends the result of a visual trial back to the sidecar. */
  trialResult(id: string, trial: number, problems: string[]): Promise<void>;
}

function tauriApi(): Api {
  const core = import('@tauri-apps/api/core');
  const event = import('@tauri-apps/api/event');
  const call = async <T,>(cmd: string, args?: Record<string, unknown>) => (await core).invoke<T>(cmd, args);
  return {
    listLessons: () => call('list_lessons'),
    searchLessons: (query) => call('search_lessons', { query }),
    getLesson: (id) => call('get_lesson', { id }),
    setProgress: (id, step) => call('set_progress', { id, step }),
    saveQuiz: (id, sceneKey, state) => call('save_quiz', { id, sceneKey, state }),
    reviewLessons: () => call('review_lessons'),
    saveReview: (id, sceneKey, questionId, entry) => call('save_review', { id, sceneKey, questionId, entry }),
    saveNote: (id, note) => call('save_note', { id, note }),
    deleteNote: (id, note) => call('delete_note', { id, note }),
    askNote: (id, note, question, gen) => call('ask_note', { id, note, question, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel }),
    askRetell: (id, chapter, part, said, gen) => call('ask_retell', { id, chapter, part, said, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel }),
    keepRetell: (id, retell, kept) => call('keep_retell', { id, retell, kept }),
    deleteRetell: (id, retell) => call('delete_retell', { id, retell }),
    listModels: () => call('list_models'),
    updateLessonMeta: (id, patch) => call('update_lesson_meta', { id, pinned: patch.pinned, folderId: patch.folderId, title: patch.title }),
    listFolders: () => call('list_folders'),
    createFolder: (name) => call('create_folder', { name }),
    renameFolder: (id, name) => call('rename_folder', { id, name }),
    deleteFolder: (id) => call('delete_folder', { id }),
    startLesson: (question, gen, askFirst, refs, profile) => call('start_lesson', { question, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel, askFirst, refs, profile }),
    retryLesson: (id, gen) => call('retry_lesson', { id, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel }),
    async pickFolders() {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const r = await open({ directory: true, multiple: true, title: '選擇要參考的資料夾' });
      return r == null ? [] : Array.isArray(r) ? r : [r];
    },
    async pickFiles() {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const r = await open({ directory: false, multiple: true, title: '選擇要參考的檔案或圖片' });
      return r == null ? [] : Array.isArray(r) ? r : [r];
    },
    inspectRef: (path) => call('inspect_ref', { path }),
    saveClipboardImage: (dataBase64, ext, name) => call('save_clipboard_image', { dataBase64, ext, name }),
    openPath: (path) => call('open_path', { path }),
    revealPath: (path) => call('reveal_path', { path }),
    onDrop(cb) {
      let off: (() => void) | undefined;
      let dead = false;
      import('@tauri-apps/api/webview').then((m) => m.getCurrentWebview().onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === 'drop') cb({ phase: 'drop', paths: p.paths });
        else if (p.type === 'leave') cb({ phase: 'leave', paths: [] });
        else cb({ phase: 'over', paths: p.type === 'enter' ? p.paths : [] });
      })).then((u) => (dead ? u() : (off = u)));
      return () => { dead = true; off?.(); };
    },
    answerLesson: (id, answers, gen) => call('answer_lesson', { id, answers, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel }),
    continueCourse: (id, gen) => call('continue_course', { id, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel }),
    continueLesson: (id, question, gen, chapter, opts) => call('continue_lesson', {
      id, question, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel, chapter,
      step: opts?.step, quote: opts?.quote, refs: opts?.refs,
    }),
    regenerateChapter: (id, chapter, gen, instruction) => call('regenerate_chapter', {
      id, chapter, model: gen?.model, effort: gen?.effort, backend: gen?.backend, agyModel: gen?.agyModel, codexModel: gen?.codexModel, instruction,
    }),
    deletePart: (id, part) => call('delete_part', { id, part }),
    dismissPending: (id) => call('dismiss_pending', { id }),
    renameChapter: (id, chapter, name) => call('rename_chapter', { id, chapter, name }),
    deleteLesson: (id) => call('delete_lesson', { id }),
    getSettings: () => call('get_settings'),
    setSettings: (settings) => call('set_settings', { settings }),
    cancelLesson: (id) => call('cancel_lesson', { id }),
    claudeStatus: () => call('claude_status'),
    agyStatus: () => call('agy_status'),
    codexStatus: () => call('codex_status'),
    installBackend: (backend) => call('install_backend', { backend }),
    loginBackend: (backend) => call('login_backend', { backend }),
    appVersion: async () => (await import('@tauri-apps/api/app')).getVersion(),
    async checkUpdate() {
      if (isMacApp) return null;
      const { check } = await import('@tauri-apps/plugin-updater');
      const u = await check();
      if (!u) return null;
      return {
        version: u.version,
        async install() {
          await u.downloadAndInstall();
          const { relaunch } = await import('@tauri-apps/plugin-process');
          await relaunch();
        },
      };
    },
    openLink: (url) => call('open_link', { url }),
    onLessonEvent(cb) {
      let off: (() => void) | undefined;
      let dead = false;
      event.then((m) => m.listen<LessonEvent>('lesson-event', (e) => cb(e.payload))).then((u) => (dead ? u() : (off = u)));
      return () => { dead = true; off?.(); };
    },
    onVisualTrial(cb) {
      let off: (() => void) | undefined;
      let dead = false;
      event.then((m) => m.listen<VisualTrialRequest>('visual-trial', (e) => cb(e.payload))).then((u) => (dead ? u() : (off = u)));
      return () => { dead = true; off?.(); };
    },
    trialResult: (id, trial, problems) => call('trial_result', { id, trial, problems }),
  };
}

/** Browser preview only: the questions a broad question gets before the lesson. */
const PREVIEW_ASK = {
  text: '開始之前想先確認兩件事，讓這堂課剛好是你要的。',
  questions: [
    { id: 'scope', text: '你想學到多完整？', options: ['只要弄懂一個重點', '一整課，分幾章從頭教'] },
    { id: 'how', text: '怎麼呈現比較好懂？', options: ['看它動起來', '跟著例題一步步算', '整理比較表'], multi: true },
    { id: 'level', text: '你現在的程度？', options: ['第一次學', '學過但不太懂', '準備考試'] },
  ],
};


/** What the sidecar streams once `n` of a chapter's steps have begun: the playable ones whole, the rest as text. */
function draftOf(L: Lesson, n: number): Draft {
  const steps = L.steps.slice(0, n);
  const ready = playableSteps(steps, n === L.steps.length);
  return {
    mode: 'chapter', title: L.title, subject: L.subject, crumbs: L.crumbs,
    steps: steps.map((st, k) => (k < ready ? st : { text: st.text })), ...(ready ? { ready } : {}),
  };
}


/** Browser preview only: a made-up cost so the cost line has something to show. */
const PREVIEW_COST = { usd: 0.0214, input: 3, output: 2870, cacheRead: 11200, cacheWrite: 4100 };

function mockApi(): Api {
  let shared: Record<string, unknown> | null = null;
  const fixtures = [bubble, pyth, deriv] as { lesson: NonNullable<LessonRecord['lesson']>; model: string }[];
  const questions = ['泡泡排序是怎麼運作的？', '畢氏定理為什麼成立？', '導數到底在算什麼？'];
  const timers = new Map<string, number[]>();
  const now = Date.now();
  const store = new Map<string, LessonRecord>();
  const folders = new Map<string, Folder>();
  if (!demoMode) fixtures.forEach((f, i) => {
    const id = `demo${i}`;
    store.set(id, { id, question: questions[i], status: 'ready', createdAt: now - (i + 1) * 3600e3, step: 0, lesson: f.lesson, model: f.model, cost: PREVIEW_COST });
  });
  const bus = new EventTarget();
  const emit = (e: LessonEvent) => bus.dispatchEvent(new CustomEvent('e', { detail: e }));
  const meta = (r: LessonRecord): LessonMeta => ({
    id: r.id, question: r.question, status: r.status, createdAt: r.createdAt, step: r.step,
    title: r.customTitle ?? r.course?.title ?? r.lesson?.title, customTitle: r.customTitle, subject: r.lesson?.subject,
    total: r.lesson && itemsOf(chaptersOf(r)).length, refs: r.refs?.length,
    course: r.course && { written: courseWritten(r), planned: r.course.outline.length },
    folderId: r.folderId, pinned: r.pinned,
  });
  const pickFixture = (q: string): { lesson: Lesson; model: string } => {
    if (/測驗|考考|練習|題目|檢核/i.test(q)) return { lesson: PREVIEW_QUIZ, model: 'preview' };
    if (/二分|程式碼|追蹤|code|python/i.test(q)) return { lesson: PREVIEW_CODE, model: 'preview' };
    if (/架構|結構|專案|系統/.test(q)) return { lesson: PREVIEW_ARCH, model: 'preview' };
    if (/流程|判斷|迴圈/.test(q)) return { lesson: PREVIEW_FLOW, model: 'preview' };
    if (/畢氏|三角|幾何|證明/i.test(q)) return fixtures[1];
    if (/圖解|光合|植物/.test(q)) return { lesson: PREVIEW_SKETCH, model: 'preview' };
    if (/導數|斜率|微積分|函數/.test(q)) return { lesson: PREVIEW_SCENES, model: 'preview' };
    return fixtures[0];
  };
  /**
   * Streams a fixture's steps from `at` ms on, as the lesson's first chapter or (with `part`) as a
   * chapter in the lesson's pending slot; returns when it lands.
   */
  const playChapter = (id: string, f: { lesson: Lesson; model: string }, t: number[], at: number, part?: Omit<Part, 'lesson'>, next?: string) => {
    const r = store.get(id)!;
    const L = withScenes(f.lesson);
    t.push(window.setTimeout(() => emit({ id, type: 'status', text: '正在寫步驟…' }), at + 400));
    // slow enough to watch the first steps play while the rest is written
    L.steps.forEach((_, i) => t.push(window.setTimeout(() => {
      const d = draftOf(L, i + 1);
      if (part) r.pending!.draft = d; else r.draft = d;
      emit({ id, type: 'partial', lesson: d, more: !!part });
    }, at + 700 + i * 1100)));
    const end = at + 1400 + L.steps.length * 1100;
    t.push(window.setTimeout(() => {
      if (!store.has(id)) return;
      if (part) { r.more = [...(r.more ?? []), { ...part, lesson: L, model: f.model, cost: PREVIEW_COST }]; r.pending = undefined; }
      else Object.assign(r, { status: 'ready', lesson: L, model: f.model, draft: undefined, cost: PREVIEW_COST });
      if (next) r.pending = { question: next, status: 'generating', course: true };
      emit({ id, type: 'ready' });
    }, end));
    return end;
  };
  /** Writes the preview course's chapters from `k` on, one after another. */
  const writeCourse = (id: string, k: number, t: number[], at: number) => {
    const goal = (n: number) => `弄懂${fixtures[n].lesson.title.split('：')[0]}在做什麼`;
    for (let n = k; n < fixtures.length; n++) {
      const next = n + 1 < fixtures.length ? goal(n + 1) : undefined;
      const part = n > 0 ? { question: goal(n), mode: 'chapter' as const, course: true, suggestions: fixtures[n].lesson.suggestions } : undefined;
      at = playChapter(id, fixtures[n], t, at, part, next) + 100;
    }
    t.push(window.setTimeout(() => timers.delete(id), at));
  };
  /** Streams an answer that lands beside the lesson: a side note's, or a retelling's. */
  const playAside = (id: string, pending: NonNullable<LessonRecord['pending']>, text: string, land: (r: LessonRecord, text: string) => void) => {
    const r = store.get(id);
    if (!r || r.status !== 'ready') throw new Error('這一課還沒準備好');
    if (r.pending?.status === 'generating') throw new Error('上一個追問還在生成');
    r.pending = pending;
    const t = [1, 2, 3].map((k) => window.setTimeout(() => {
      if (r.pending !== pending) return;
      pending.draft = { mode: 'text', text: text.slice(0, Math.ceil((text.length * k) / 3)) };
      emit({ id, type: 'partial', lesson: pending.draft, more: true });
    }, k * 350));
    t.push(window.setTimeout(() => { land(r, text); r.pending = undefined; timers.delete(id); emit({ id, type: 'ready' }); }, 1700));
    timers.set(id, t);
  };
  const preview: Api = {
    async listLessons() { return [...store.values()].sort((a, b) => b.createdAt - a.createdAt).map(meta); },
    async searchLessons(query) {
      const q = query.trim().toLowerCase();
      if (!q) return [];
      const terms = q.split(/\s+/);
      const match = (s: string) => { const low = s.toLowerCase(); return terms.every((t) => low.includes(t)); };
      const hits: SearchHit[] = [];
      for (const r of [...store.values()].sort((a, b) => b.createdAt - a.createdAt)) {
        const title = r.customTitle ?? r.course?.title ?? r.lesson?.title ?? r.question;
        if (match(title) || match(r.question)) {
          hits.push({ id: r.id, title, snippet: r.question, step: r.step });
          continue;
        }
        const items = itemsOf(chaptersOf(r));
        const hit = items.find((it) => match(it.text));
        if (hit) hits.push({ id: r.id, title, snippet: hit.text.slice(0, 72), step: hit.i });
      }
      return hits.slice(0, 30);
    },
    async getLesson(id) {
      const r = store.get(id);
      if (!r) throw new Error(`no lesson ${id}`);
      return structuredClone(r);
    },
    async setProgress(id, step) { const r = store.get(id); if (r) r.step = step; },
    async saveQuiz(id, sceneKey, state) {
      const r = store.get(id);
      if (r) r.quiz = { ...r.quiz, [sceneKey]: state };
    },
    async reviewLessons() { return structuredClone([...store.values()].filter((r) => r.lesson && r.quiz)); },
    async saveReview(id, sceneKey, questionId, entry) {
      const r = store.get(id);
      if (r) r.review = { ...r.review, [sceneKey]: { ...r.review?.[sceneKey], [questionId]: entry } };
    },
    async saveNote(id, note) {
      const r = store.get(id);
      if (!r) return;
      const old = r.notes?.find((n) => n.id === note.id);
      r.notes = [...(r.notes ?? []).filter((n) => n.id !== note.id), { ...note, talk: old?.talk }];
    },
    async deleteNote(id, note) {
      const r = store.get(id);
      if (!r) return;
      r.notes = r.notes?.filter((n) => n.id !== note);
      if (r.pending?.note === note) delete r.pending;
    },
    async askNote(id, note, question) {
      playAside(id, { question, status: 'generating', note }, '這裡的意思是：**一次只看相鄰的兩個**，比完就往右移一格。', (r, a) => {
        const n = r.notes?.find((x) => x.id === note);
        if (n) n.talk = [...(n.talk ?? []), { q: question, a, model: 'preview', cost: PREVIEW_COST, at: Date.now() }];
      });
    },
    async askRetell(id, chapter, part, said) {
      playAside(id, { question: said, status: 'generating', at: chapter, retell: part }, PREVIEW_RETELL.text, (r, text) => {
        r.retells = [...(r.retells ?? []), { ...PREVIEW_RETELL, id: `r${Date.now().toString(36)}`, part, said, text, model: 'preview', cost: PREVIEW_COST, at: Date.now() }];
      });
    },
    async keepRetell(id, retell, kept) { const x = store.get(id)?.retells?.find((t) => t.id === retell); if (x) x.kept = kept; },
    async deleteRetell(id, retell) { const r = store.get(id); if (r) r.retells = r.retells?.filter((t) => t.id !== retell); },
    async listModels() {
      return structuredClone([...store.values()].flatMap((r) => (r.retells ?? []).filter((t) => t.kept).map((t) => {
        const sketch = t.sketches[t.sketches.length - 1];
        return { lesson: r.id, retell: t.id, title: sketch.title ?? r.lesson?.title ?? '', at: t.at, sketch };
      }))).sort((a, b) => b.at - a.at);
    },
    async updateLessonMeta(id, patch) {
      const r = store.get(id);
      if (!r) return;
      if (patch.pinned !== undefined) { if (patch.pinned) r.pinned = true; else delete r.pinned; }
      if (patch.folderId !== undefined) { if (patch.folderId.trim()) r.folderId = patch.folderId.trim(); else delete r.folderId; }
      if (patch.title !== undefined) { if (patch.title.trim()) r.customTitle = patch.title.trim(); else delete r.customTitle; }
    },
    async listFolders() { return [...folders.values()].sort((a, b) => a.createdAt - b.createdAt); },
    async createFolder(name) {
      const clean = name.trim();
      if (!clean) throw new Error('資料夾名稱不能是空的');
      const f: Folder = { id: `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: clean, createdAt: Date.now() };
      folders.set(f.id, f);
      return structuredClone(f);
    },
    async renameFolder(id, name) {
      const f = folders.get(id);
      if (!f) throw new Error('找不到這個資料夾');
      f.name = name.trim();
    },
    async deleteFolder(id) {
      folders.delete(id);
      for (const r of store.values()) if (r.folderId === id) delete r.folderId;
    },
    async startLesson(question, _gen, askFirst, refs, profile) {
      const id = `m${Date.now().toString(36)}`;
      store.set(id, {
        id, question, status: 'generating', createdAt: Date.now(), step: 0,
        ...(askFirst ? { askFirst: true } : {}),
        ...(refs?.length ? { refs } : {}),
        ...(profile ? { profile } : {}),
      });
      if (refs?.length) {
        const t: number[] = [];
        timers.set(id, t);
        const paths = ['README.md', 'package.json', 'src-tauri/src/lib.rs', 'sidecar/agent.ts', 'src/App.tsx'];
        paths.forEach((p, k) => t.push(window.setTimeout(() => emit({ id, type: 'status', text: `正在讀 ${p}…` }), 200 + k * 260)));
        playChapter(id, { lesson: PREVIEW_ARCH, model: 'preview' }, t, paths.length * 260);
        return id;
      }
      const t: number[] = [];
      timers.set(id, t);
      if (askFirst || question.length <= 6 || /整課|一整|全部|單元/.test(question)) {
        t.push(window.setTimeout(() => emit({ id, type: 'status', text: '正在想要先問你什麼…' }), 300));
        t.push(window.setTimeout(() => {
          const cur = store.get(id);
          if (!cur) return;
          Object.assign(cur, { status: 'asking', ask: PREVIEW_ASK, model: 'preview', cost: PREVIEW_COST });
          timers.delete(id);
          emit({ id, type: 'ready' });
        }, 1400));
        return id;
      }
      playChapter(id, pickFixture(question), t, 0);
      return id;
    },
    async retryLesson(id) {
      const r = store.get(id);
      if (!r) throw new Error('找不到這一課');
      r.status = 'generating';
      delete r.error;
      delete r.draft;
      const t: number[] = [];
      timers.set(id, t);
      playChapter(id, pickFixture(r.question), t, 0);
    },
    async answerLesson(id, answers) {
      const r = store.get(id);
      if (!r || r.status !== 'asking') throw new Error('這一課沒有在等你回答');
      Object.assign(r, { status: 'generating', answers });
      const t: number[] = [];
      timers.set(id, t);
      if (!answers.some((a) => a.answer.includes('一整課'))) { playChapter(id, pickFixture(r.question), t, 0); return; }
      const course = { title: `${r.question}：整課`, outline: fixtures.map((f) => ({ title: f.lesson.title.split('：')[0], goal: `弄懂${f.lesson.title.split('：')[0]}在做什麼` })) };
      t.push(window.setTimeout(() => emit({ id, type: 'status', text: '正在規劃整課…' }), 200));
      t.push(window.setTimeout(() => { if (!store.has(id)) return; r.course = course; emit({ id, type: 'ready' }); }, 900));
      writeCourse(id, 0, t, 1000);
    },
    async continueCourse(id) {
      const r = store.get(id);
      if (!r?.course) throw new Error('這一課沒有要接著寫的章節');
      const k = courseWritten(r);
      r.pending = { question: r.course.outline[k].goal, status: 'generating', course: true };
      const t: number[] = [];
      timers.set(id, t);
      writeCourse(id, k, t, 100);
    },
    async continueLesson(id, question, _gen, chapter, opts) {
      const r = store.get(id);
      if (!r || r.status !== 'ready') throw new Error('這一課還沒準備好');
      if (r.pending?.status === 'generating') throw new Error('上一個追問還在生成');
      if (opts?.refs?.length) {
        const merged = [...(r.refs ?? [])];
        for (const p of opts.refs) if (!merged.includes(p)) merged.push(p);
        r.refs = merged;
      }
      r.pending = { question, status: 'generating', at: chapter, atStep: opts?.step, quote: opts?.quote, refs: opts?.refs };
      const n = r.more?.length ?? 0;
      const t: number[] = [];
      const done = (part: Part) => t.push(window.setTimeout(() => {
        if (!store.has(id)) return;
        const full: Part = { ...part, ...(opts?.quote ? { quote: opts.quote } : {}), ...(opts?.refs?.length ? { refs: opts.refs } : {}), ...(opts?.step != null ? { atStep: opts.step } : {}) };
        r.more = [...(r.more ?? []), full];
        r.pending = undefined;
        timers.delete(id);
        emit({ id, type: 'ready' });
      }, 2400));
      t.push(window.setTimeout(() => emit({ id, type: 'status', text: '正在想怎麼教…' }), 300));
      if (/測驗|考考|練習|題目|檢核|二分|程式碼|架構|流程/i.test(question)) {
        const f = pickFixture(question);
        const L = withScenes(f.lesson);
        L.steps.forEach((_, i) => t.push(window.setTimeout(() => {
          if (!r.pending) return;
          r.pending.draft = draftOf(L, i + 1);
          emit({ id, type: 'partial', lesson: r.pending.draft, more: true });
        }, 450 + i * 260)));
        done({ question, mode: 'chapter', lesson: L, model: f.model, cost: PREVIEW_COST });
      } else if (n % 2 === 0) {
        const text = '好問題背後通常是同一件事：**每一步只看眼前兩個數字**。所以不用記整個過程，只要跟著當下的核心條件走就好。';
        for (let k = 1; k <= 4; k++) t.push(window.setTimeout(() => {
          if (!r.pending) return;
          r.pending.draft = { mode: 'text', text: text.slice(0, Math.ceil((text.length * k) / 4)) };
          emit({ id, type: 'partial', lesson: r.pending.draft, more: true });
        }, 400 + k * 350));
        done({ question, mode: 'text', at: chapter, text, suggestions: r.lesson!.suggestions, model: 'preview', cost: PREVIEW_COST });
      } else {
        const f = fixtures[(fixtures.findIndex((x) => x.lesson.title === r.lesson!.title) + 1 + n) % fixtures.length];
        const L = withScenes(f.lesson);
        L.steps.forEach((_, i) => t.push(window.setTimeout(() => {
          if (!r.pending) return;
          r.pending.draft = draftOf(L, i + 1);
          emit({ id, type: 'partial', lesson: r.pending.draft, more: true });
        }, 500 + i * 250)));
        done({ question, mode: 'chapter', lesson: L, model: f.model, cost: PREVIEW_COST });
      }
      timers.set(id, t);
    },
    async regenerateChapter(id, chapter) {
      const r = store.get(id);
      if (!r || !r.lesson) throw new Error('這一課還沒準備好');
      const chs = chaptersOf(r);
      const ch = chs[chapter];
      if (!ch) throw new Error('找不到這一章');
      r.pending = { question: ch.question, status: 'generating', at: chapter, replacePart: ch.part };
      emit({ id, type: 'status', text: '正在重新生成這一章…' });
      const t = [window.setTimeout(() => {
        r.pending = undefined;
        timers.delete(id);
        emit({ id, type: 'ready' });
      }, 1200)];
      timers.set(id, t);
    },
    async deletePart(id, part) {
      const r = store.get(id);
      if (!r?.more || part < 1 || part > r.more.length) return;
      r.more.splice(part - 1, 1);
      const tot = itemsOf(chaptersOf(r)).length;
      if (tot > 0 && r.step >= tot) r.step = tot - 1;
    },
    async dismissPending(id) {
      const r = store.get(id);
      if (r?.pending && r.pending.status !== 'generating') delete r.pending;
    },
    async renameChapter(id, chapter, name) {
      const r = store.get(id);
      if (!r) return;
      r.names = { ...r.names };
      if (name.trim()) r.names[chapter] = name.trim(); else delete r.names[chapter];
    },
    async deleteLesson(id) {
      timers.get(id)?.forEach(clearTimeout);
      timers.delete(id);
      store.delete(id);
    },
    async cancelLesson(id) {
      if (!timers.has(id)) throw new Error('這一課已經不在生成了');
      timers.get(id)?.forEach(clearTimeout);
      timers.delete(id);
      const r = store.get(id);
      if (!r) return;
      if (r.pending) Object.assign(r.pending, { status: 'error', error: '你停止了這次生成' });
      else Object.assign(r, { status: 'error', error: '你停止了這次生成' });
      emit({ id, type: 'error', message: '你停止了這次生成' });
    },
    async claudeStatus() { return 'preview'; },
    async agyStatus() { return 'preview'; },
    async codexStatus() { return 'preview'; },
    async installBackend() { throw new Error('請在電腦版 Unfold 執行安裝'); },
    async loginBackend() { throw new Error('請在電腦版 Unfold 執行登入'); },
    async getSettings() { return shared; },
    async setSettings(v) { shared = v; },
    async checkUpdate() { return null; },
    async appVersion() { return 'preview'; },
    async pickFolders() { return ['C:\\Users\\demo\\projects\\unfold']; },
    async pickFiles() { return ['C:\\Users\\demo\\Desktop\\problem.png']; },
    async inspectRef(path) { return { path, name: path.split(/[\\/]/).filter(Boolean).pop() ?? path, kind: inferRefKind(path) }; },
    async saveClipboardImage(_b64, ext = 'png', name) {
      const nm = name || `截圖-${Date.now().toString(36)}.${ext}`;
      return { path: `C:\\Users\\demo\\AppData\\Local\\Unfold\\temp\\${nm}`, name: nm, kind: 'image' };
    },
    async openPath() {},
    async revealPath() {},
    onDrop() { return () => {}; },
    async openLink(url) { open(url, '_blank', 'noopener'); },
    onLessonEvent(cb) {
      const h = (e: Event) => cb((e as CustomEvent<LessonEvent>).detail);
      bus.addEventListener('e', h);
      return () => bus.removeEventListener('e', h);
    },
    onVisualTrial() { return () => {}; },
    async trialResult() {},
  };
  if (!demoMode) return preview;
  // the demo only plays finished lessons: anything that would ask Claude says so instead
  const no = async () => { throw new Error(DEMO_NOTE); };
  const seeded = demoLessons(now).then((list) => { for (const r of list) store.set(r.id, r); });
  /** a read waits for the lessons to be there */
  const after = <A extends unknown[], R>(read: (...args: A) => Promise<R>) => async (...args: A) => { await seeded; return read(...args); };
  return {
    ...preview,
    listLessons: after(preview.listLessons),
    searchLessons: after(preview.searchLessons),
    getLesson: after(preview.getLesson),
    reviewLessons: after(preview.reviewLessons),
    listModels: after(preview.listModels),
    startLesson: no, retryLesson: no, answerLesson: no, continueCourse: no, continueLesson: no, regenerateChapter: no, askNote: no, askRetell: no,
    async claudeStatus() { return 'demo'; },
    async agyStatus() { return 'demo'; },
    async codexStatus() { return 'demo'; },
    async installBackend() { throw new Error('示範版無法安裝'); },
    async loginBackend() { throw new Error('示範版無法登入'); },
    async appVersion() { return 'demo'; },
  };
}

export const api: Api = inTauri ? tauriApi() : remoteMode ? httpApi() : mockApi();
