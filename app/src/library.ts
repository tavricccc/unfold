// Where the lesson library lives, git sync, and export/import (Tauri only: never served over HTTP).

export interface LibraryStatus {
  path: string;
  custom: boolean;
  defaultPath: string;
  copied?: number;
}

export type GitStatus =
  | { git: false }
  | { git: true; repo: false }
  | {
    git: true; repo: true;
    branch: string | null;
    changes: number;
    ahead: number;
    behind: number;
    upstream: string | null;
    remote: string | null;
    last: { at: number; message: string } | null;
    note?: string | null;
  };

export type GitAction = 'sync' | 'commit' | 'pull' | 'push';

const call = async <T,>(cmd: string, args?: Record<string, unknown>) =>
  (await import('@tauri-apps/api/core')).invoke<T>(cmd, args);

export const libraryStatus = () => call<LibraryStatus>('library_status');
export const librarySetDir = (path: string | null) => call<LibraryStatus>('library_set_dir', { path });
export const gitStatus = () => call<GitStatus>('library_git_status');
export const gitInit = (remote?: string) => call<GitStatus>('library_git_init', { remote });
export const gitSetRemote = (url: string) => call<GitStatus>('library_git_remote', { url });
export const gitRun = (action: GitAction) => call<GitStatus>('library_git', { action });

export async function pickLibraryDir(): Promise<string | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const r = await open({ directory: true, multiple: false, title: '選擇課程要存放的資料夾' });
  return typeof r === 'string' ? r : null;
}

const FILTER = [{ name: 'Unfold 課程', extensions: ['json'] }];

/** Asks where to save, then exports; null when the learner cancels. */
export async function exportLessons(ids?: string[], name = 'unfold-lessons'): Promise<number | null> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const safe = name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'unfold-lessons';
  const path = await save({ title: '匯出課程', defaultPath: `${safe}.json`, filters: FILTER });
  if (!path) return null;
  return call<number>('export_lessons', { path, ids });
}

/** Asks for a file, then imports it; null when the learner cancels. */
export async function importLessons(): Promise<{ added: number; skipped: number } | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const path = await open({ title: '匯入課程', multiple: false, directory: false, filters: FILTER });
  if (typeof path !== 'string') return null;
  return call('import_lessons', { path });
}

const REPORT_FILTER = [{ name: '學習歷程（網頁，可另存為 PDF）', extensions: ['html'] }];

/** Asks where to save the learning-portfolio report, then writes it; the path, or null when the learner cancels. */
export async function saveReport(html: string, fileName: string): Promise<string | null> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({ title: '匯出學習歷程', defaultPath: fileName, filters: REPORT_FILTER });
  if (!path) return null;
  await call('save_report', { path, html });
  return path;
}

/** Opens the report just saved in the system's default browser. */
export const openReport = () => call<void>('open_report');
