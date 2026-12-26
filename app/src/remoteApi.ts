// The API over HTTP, for a browser connected to a host running Unfold with remote access on (the
// host serves this page). Commands go to /api/call, lesson events arrive on one shared WebSocket,
// files from this device are uploaded to the host, and the host's files open in this browser.
import type { Api, Ref } from './api';
import { inferRefKind } from './api';
import { requestPick } from './hostPick';
import type { LessonEvent } from './lesson';

/** Fires when the host no longer accepts this device's login. */
export const authBus = new EventTarget();

async function http<T>(url: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, { credentials: 'same-origin', ...init });
  } catch {
    throw '連不到主機，確認那台電腦開著 Unfold';
  }
  if (r.status === 401) {
    authBus.dispatchEvent(new Event('signed-out'));
    throw '需要重新登入';
  }
  const body = await r.json().catch(() => null);
  if (!r.ok) throw body?.error ?? `主機回應 ${r.status}`;
  return body as T;
}

const post = (body: unknown) =>
  ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) satisfies RequestInit;

const call = <T,>(cmd: string, args: Record<string, unknown> = {}) => http<T>(`/api/call/${cmd}`, post(args));

export const fileUrl = (path: string, download = false) =>
  `/api/file?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`;

/** Sends a file from this device to the host, which keeps it with the app's pasted images. */
export const uploadFile = (file: File) =>
  http<Ref>(`/api/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  });

export async function signIn(password: string): Promise<void> {
  await http('/api/login', post({ password }));
}

export async function signOut(): Promise<void> {
  await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  authBus.dispatchEvent(new Event('signed-out'));
}

export const isSignedIn = () => http<{ authed: boolean }>('/api/me').then((r) => r.authed, () => false);

export interface BrowseEntry { name: string; path: string; kind: 'dir' | 'file' | 'image'; size?: number | null }
export interface BrowseResult { path: string | null; parent: string | null; entries: BrowseEntry[]; truncated?: boolean }

export const browse = (path?: string) => http<BrowseResult>(`/api/browse?path=${encodeURIComponent(path ?? '')}`);

// ---- lesson events: one socket for every listener, reconnecting --------------------------------

const eventSubs = new Set<(e: LessonEvent) => void>();
let sock: WebSocket | null = null;
let retry = 0;
let wasOpen = false;
let retryTimer = 0;

const fan = (e: LessonEvent) => eventSubs.forEach((cb) => cb(e));

function connect() {
  if (sock || !eventSubs.size) return;
  clearTimeout(retryTimer);
  const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  sock = s;
  s.onopen = () => {
    // Events sent while this device was away are gone: reload what is on screen.
    if (wasOpen) fan({ id: '', type: 'resync' });
    wasOpen = true;
    retry = 0;
  };
  s.onmessage = (m) => {
    try { fan(JSON.parse(String(m.data)) as LessonEvent); } catch { /* not an event */ }
  };
  s.onclose = () => {
    if (sock === s) sock = null;
    if (!eventSubs.size) return;
    retryTimer = window.setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
  };
}

// A phone suspends pages in the background and drops their sockets; come back at once.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !sock) { retry = 0; connect(); }
  });
}

// ---- files dropped on the page: uploaded once, then handed to every listener --------------------

type DropCb = (e: { phase: 'over' | 'drop' | 'leave'; paths: string[] }) => void;
const dropSubs = new Set<DropCb>();
let dropWired = false;

function wireDrop() {
  if (dropWired) return;
  dropWired = true;
  let depth = 0;
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  const tell = (e: Parameters<DropCb>[0]) => dropSubs.forEach((cb) => cb(e));
  addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    tell({ phase: 'over', paths: [] });
  });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) tell({ phase: 'leave', paths: [] });
  });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    const files = [...(e.dataTransfer?.files ?? [])];
    tell({ phase: 'leave', paths: [] });
    void Promise.allSettled(files.map(uploadFile)).then((rs) => {
      rs.forEach((r) => { if (r.status === 'rejected') console.error('upload failed', r.reason); });
      const paths = rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value.path] : []));
      if (paths.length) tell({ phase: 'drop', paths });
    });
  });
}

/** The parent folder of a host path (Windows or POSIX), or '' at a drive's root. */
const parentOf = (p: string) => p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');

export function httpApi(): Api {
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
    pickFolders: () => requestPick('folders'),
    pickFiles: () => requestPick('files'),
    inspectRef: (path) => call('inspect_ref', { path }),
    saveClipboardImage: (dataBase64, ext, name) => call('save_clipboard_image', { dataBase64, ext, name }),
    async openPath(path) {
      if (inferRefKind(path) === 'dir') { await requestPick('view', path); return; }
      window.open(fileUrl(path), '_blank', 'noopener');
    },
    async revealPath(path) {
      await requestPick('view', parentOf(path) || path, path);
    },
    onDrop(cb) {
      wireDrop();
      dropSubs.add(cb);
      return () => { dropSubs.delete(cb); };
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
    installBackend: async () => { throw new Error('請在電腦版 Unfold 執行安裝'); },
    loginBackend: async () => { throw new Error('請在電腦版 Unfold 執行登入'); },
    appVersion: () => http<{ version: string }>('/api/health').then((h) => h.version),
    // The host updates itself; a browser always runs the host's version.
    checkUpdate: async () => null,
    async openLink(url) { window.open(url, '_blank', 'noopener'); },
    onLessonEvent(cb) {
      eventSubs.add(cb);
      connect();
      return () => {
        eventSubs.delete(cb);
        if (!eventSubs.size) { clearTimeout(retryTimer); sock?.close(); sock = null; }
      };
    },
    // Visual trials run only in the host's desktop window.
    onVisualTrial() { return () => {}; },
    async trialResult() {},
  };
}
