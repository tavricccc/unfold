import { useCallback, useEffect, useRef, useState } from 'react';
import { onPickRequest, type PickRequest } from '../hostPick';
import { Icon } from '../icons';
import { browse, fileUrl, uploadFile, type BrowseResult } from '../remoteApi';

const LAST = 'unfold.hostPick.last';
const readLast = () => { try { return localStorage.getItem(LAST) ?? ''; } catch { return ''; } };
const saveLast = (p: string) => { try { localStorage.setItem(LAST, p); } catch { /* private mode */ } };

const size = (n?: number | null) => {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
};

/** The host's folders, for a device using Unfold over remote access: pick references, or look inside one. */
export function HostPicker() {
  const [req, setReq] = useState<PickRequest | null>(null);
  const [dir, setDir] = useState<BrowseResult | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const focusRow = useRef<HTMLButtonElement>(null);

  const open = useCallback(async (path?: string) => {
    setBusy(true);
    setErr('');
    try {
      const r = await browse(path);
      setDir(r);
      if (r.path) saveLast(r.path);
    } catch (e) {
      setErr(String(e));
      if (path) setDir((d) => d ?? { path: null, parent: null, entries: [] });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => onPickRequest((r) => {
    setReq((cur) => { cur?.resolve([]); return r; });
    setPicked([]);
    setDir(null);
    void open(r.start ?? (r.mode === 'view' ? '' : readLast()));
  }), [open]);

  const finish = useCallback((paths: string[]) => {
    req?.resolve(paths);
    setReq(null);
  }, [req]);

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); finish([]); } };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [req, finish]);

  useEffect(() => { focusRow.current?.scrollIntoView({ block: 'center' }); }, [dir]);

  if (!req) return null;
  const mode = req.mode;
  const at = dir?.path ?? null;
  const title = mode === 'folders' ? '附上主機上的資料夾' : mode === 'files' ? '附上檔案' : at?.split(/[\\/]/).filter(Boolean).pop() ?? '主機';

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setErr('');
    const rs = await Promise.allSettled([...files].map(uploadFile));
    setBusy(false);
    const failed = rs.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    const paths = rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value.path] : []));
    if (failed && !paths.length) { setErr(`上傳失敗：${failed.reason}`); return; }
    finish([...picked, ...paths]);
  };

  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) finish([]); }}>
      <div className="cmdk hp" role="dialog" aria-label={title}>
        <div className="hp-head">
          <button
            type="button" className="hp-ic" aria-label="上一層" disabled={!at || busy}
            onClick={() => void open(dir?.parent ?? '')}
          ><Icon.left /></button>
          <div className="hp-tt">
            <b>{title}</b>
            {at && <span className="hp-path" title={at}>{at}</span>}
          </div>
          <button type="button" className="hp-ic" aria-label="關閉" onClick={() => finish([])}><Icon.x /></button>
        </div>
        <div className={`hp-list${busy ? ' busy' : ''}`}>
          {err && <div className="hp-err">{err}</div>}
          {dir && !dir.entries.length && !err && <div className="cmd-empty">這個資料夾是空的</div>}
          {dir?.entries.map((en) => {
            const isFocus = !!req.focus && en.path.toLowerCase() === req.focus.toLowerCase();
            const on = picked.includes(en.path);
            const pickable = mode === 'files' && en.kind !== 'dir';
            return (
              <button
                key={en.path} type="button" ref={isFocus ? focusRow : undefined}
                className={`hp-it${on ? ' on' : ''}${isFocus ? ' focus' : ''}`}
                onClick={() => {
                  if (en.kind === 'dir') return void open(en.path);
                  if (pickable) return setPicked((p) => (on ? p.filter((x) => x !== en.path) : [...p, en.path]));
                  if (mode === 'view') window.open(fileUrl(en.path), '_blank', 'noopener');
                }}
                disabled={mode === 'folders' && en.kind !== 'dir'}
              >
                <span className="hp-k">{en.kind === 'dir' ? <Icon.folder /> : en.kind === 'image' ? <Icon.image /> : <Icon.file />}</span>
                <span className="hp-n">{en.name}</span>
                {pickable && on ? <span className="hp-ck"><Icon.check /></span> : <span className="hp-sz tnum">{size(en.size)}</span>}
                {en.kind === 'dir' && <span className="hp-go"><Icon.right /></span>}
              </button>
            );
          })}
          {dir?.truncated && <div className="hp-more">只列出前 5000 項</div>}
        </div>
        {mode !== 'view' && (
          <div className="hp-foot">
            {mode === 'files' && (
              <>
                <input ref={fileInput} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
                <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>
                  <Icon.paperclip />從這台裝置上傳
                </button>
              </>
            )}
            <span className="hp-sp" />
            {mode === 'folders' ? (
              <button type="button" className="primary" disabled={!at || busy} onClick={() => at && finish([at])}>
                附上這個資料夾
              </button>
            ) : (
              <button type="button" className="primary" disabled={!picked.length || busy} onClick={() => finish(picked)}>
                {picked.length ? `附上 ${picked.length} 個` : '選擇檔案'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
