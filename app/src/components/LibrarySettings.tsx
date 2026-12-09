import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../icons';
import {
  exportLessons, gitInit, gitRun, gitSetRemote, gitStatus, importLessons, librarySetDir, libraryStatus, pickLibraryDir,
  type GitAction, type GitStatus, type LibraryStatus,
} from '../library';

type Notify = (text: string, tone: 'ok' | 'err') => void;

const rtf = new Intl.RelativeTimeFormat('zh-TW', { numeric: 'auto' });
function ago(at: number): string {
  const s = (at - Date.now()) / 1000;
  const steps: [number, Intl.RelativeTimeFormatUnit][] = [[60, 'second'], [60, 'minute'], [24, 'hour'], [30, 'day'], [12, 'month']];
  let v = s;
  for (const [n, unit] of steps) {
    if (Math.abs(v) < n) return rtf.format(Math.round(v), unit);
    v /= n;
  }
  return rtf.format(Math.round(v), 'year');
}

const ACTIONS: [GitAction, string][] = [['commit', '提交'], ['pull', '拉取'], ['push', '推送']];

/** On the host: where lessons are kept, syncing them with git, and moving them in and out as files. */
export function LibrarySettings({ onNotify }: { onNotify: Notify }) {
  const [lib, setLib] = useState<LibraryStatus | null>(null);
  const [git, setGit] = useState<GitStatus | null>(null);
  const [remote, setRemote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const takeGit = useCallback((g: GitStatus) => {
    setGit(g);
    setRemote(g.git && g.repo ? g.remote ?? '' : '');
  }, []);

  const refresh = useCallback(() => {
    libraryStatus().then(setLib, (e) => onNotify(`讀不到課程位置：${e}`, 'err'));
    gitStatus().then(takeGit, () => setGit(null));
  }, [onNotify, takeGit]);
  useEffect(refresh, [refresh]);

  const run = async (key: string, f: () => Promise<void>) => {
    setBusy(key);
    try { await f(); } catch (e) { onNotify(String(e), 'err'); gitStatus().then(takeGit, () => {}); } finally { setBusy(null); }
  };

  const moveTo = (path: string | null) => run('dir', async () => {
    const s = await librarySetDir(path);
    setLib(s);
    takeGit(await gitStatus());
    onNotify(s.copied ? `已換位置，帶入 ${s.copied} 堂課` : '已換位置', 'ok');
  });

  const gitAct = (a: GitAction) => run(a, async () => {
    const g = await gitRun(a);
    takeGit(g);
    if (g.git && g.repo && g.note) onNotify(g.note, 'ok');
  });

  if (!lib) return null;
  const repo = git?.git && git.repo ? git : null;
  const remoteDirty = repo ? remote.trim() !== (repo.remote ?? '') : false;
  const repoText = repo && [
    repo.branch,
    repo.changes ? `${repo.changes} 個變更` : '沒有未提交的變更',
    repo.ahead ? `領先 ${repo.ahead}` : '',
    repo.behind ? `落後 ${repo.behind}` : '',
    repo.last ? `上次提交 ${ago(repo.last.at)}` : '',
  ].filter(Boolean).join(' · ');

  return (
    <section className="sec">
      <h2>課程資料</h2>
      <div className="card">
        <div className="row">
          <div className="k">存放位置<span className="kd path" title={lib.path}>{lib.path}</span></div>
          <div className="v fld-row">
            {lib.custom && <button type="button" className="btn" disabled={!!busy} onClick={() => void moveTo(null)}>還原預設</button>}
            <button
              type="button" className="btn" disabled={!!busy}
              onClick={() => void pickLibraryDir().then((p) => { if (p) void moveTo(p); })}
            ><Icon.folderOpen />選擇資料夾</button>
          </div>
        </div>

        {git && !git.git && (
          <div className="row">
            <div className="k">Git 同步<span className="kd bad">找不到 git，先安裝 Git</span></div>
            <div className="v" />
          </div>
        )}

        {git?.git && !git.repo && (
          <div className="row">
            <div className="k">Git 同步<span className="kd">把這個資料夾設成儲存庫，遠端可以之後再加</span></div>
            <form
              className="v fld-row"
              onSubmit={(e) => {
                e.preventDefault();
                void run('init', async () => { takeGit(await gitInit(remote.trim() || undefined)); onNotify('已建立 git 儲存庫', 'ok'); });
              }}
            >
              <input
                className="fld wide" spellCheck={false} value={remote} placeholder="遠端網址（選填）"
                onChange={(e) => setRemote(e.target.value)}
              />
              <button type="submit" className="btn" disabled={!!busy}>建立</button>
            </form>
          </div>
        )}

        {repo && (
          <>
            <div className="row">
              <div className="k">Git<span className="kd">{repoText}</span></div>
              <div className="v fld-row">
                {ACTIONS.map(([a, l]) => (
                  <button
                    key={a} type="button" className="btn"
                    disabled={!!busy || ((a === 'pull') && !repo.upstream) || (a === 'push' && !repo.remote)}
                    onClick={() => void gitAct(a)}
                  >{busy === a ? '…' : l}</button>
                ))}
                <button
                  type="button" className={`btn conn-re${busy === 'sync' ? ' spin' : ''}`}
                  disabled={!!busy || !repo.remote} onClick={() => void gitAct('sync')}
                ><Icon.retry />{busy === 'sync' ? '同步中…' : '同步'}</button>
              </div>
            </div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!remoteDirty || !remote.trim()) return;
                void run('remote', async () => { takeGit(await gitSetRemote(remote.trim())); onNotify('已設定遠端', 'ok'); });
              }}
            >
              <div className="k">遠端</div>
              <div className="v fld-row">
                <input
                  className="fld wide" spellCheck={false} value={remote} placeholder="https://github.com/you/lessons.git"
                  onChange={(e) => setRemote(e.target.value)}
                />
                {remoteDirty && remote.trim() && <button type="submit" className="btn" disabled={!!busy}>儲存</button>}
              </div>
            </form>
          </>
        )}

        <div className="row">
          <div className="k">匯出與匯入</div>
          <div className="v fld-row">
            <button
              type="button" className="btn" disabled={!!busy}
              onClick={() => void run('import', async () => {
                const r = await importLessons();
                if (!r) return;
                onNotify(r.added ? `匯入 ${r.added} 堂課${r.skipped ? `，略過 ${r.skipped} 堂已有的` : ''}` : '這些課程都已經在了', 'ok');
                gitStatus().then(takeGit, () => {});
              })}
            >匯入…</button>
            <button
              type="button" className="btn" disabled={!!busy}
              onClick={() => void run('export', async () => {
                const n = await exportLessons();
                if (n != null) onNotify(`已匯出 ${n} 堂課`, 'ok');
              })}
            ><Icon.out />匯出全部</button>
          </div>
        </div>
      </div>
    </section>
  );
}
