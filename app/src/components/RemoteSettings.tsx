import { useEffect, useState } from 'react';
import { Icon } from '../icons';
import { remoteConfigure, remoteSetPassword, remoteSignOutAll, remoteStatus, type RemoteStatus } from '../remoteHost';
import { signOut } from '../remoteApi';

/** On the host: serve Unfold to other devices (behind a tunnel), with one password. */
export function RemoteHostSettings({ onNotify }: { onNotify: (text: string, tone: 'ok' | 'err') => void }) {
  const [st, setSt] = useState<RemoteStatus | null>(null);
  const [port, setPort] = useState('');
  const [origin, setOrigin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const take = (s: RemoteStatus) => {
    setSt(s);
    setPort(String(s.port));
    setOrigin(s.origins[0] ?? '');
  };

  useEffect(() => { remoteStatus().then(take, (e) => onNotify(`讀不到遠端存取設定：${e}`, 'err')); }, [onNotify]);

  const run = async (f: () => Promise<RemoteStatus>, ok?: string) => {
    setBusy(true);
    try {
      take(await f());
      if (ok) onNotify(ok, 'ok');
    } catch (e) {
      onNotify(String(e), 'err');
      remoteStatus().then(take, () => {});
    } finally {
      setBusy(false);
    }
  };

  if (!st) return null;
  const portN = Number(port);
  const dirty = portN !== st.port || origin.trim().replace(/\/+$/, '') !== (st.origins[0] ?? '');
  const apply = (enabled: boolean) => run(() => remoteConfigure(enabled, portN, origin.trim() ? [origin.trim()] : []));
  const statusText = st.error ? st.error : st.running ? `正在 ${st.url} 提供服務` : st.hasPassword ? '' : '先設定密碼';

  return (
    <section className="sec">
      <h2>遠端存取</h2>
      <div className="card">
        <div className="row">
          <div className="k">讓其他裝置連進來<span className={`kd${st.error ? ' bad' : ''}`}>{statusText}</span></div>
          <div className="v">
            <button
              type="button" role="switch" aria-checked={st.enabled} disabled={busy || (!st.enabled && !st.hasPassword)}
              className={`sw-btn${st.enabled ? ' on' : ''}`} onClick={() => apply(!st.enabled)}
            ><i /></button>
          </div>
        </div>
        <div className="row">
          <div className="k">密碼<span className="kd">{st.hasPassword ? '已設定，改密碼會登出所有裝置' : '至少 8 個字元'}</span></div>
          <form
            className="v fld-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (password.length < 8) return;
              void run(() => remoteSetPassword(password), '已更新密碼').then(() => setPassword(''));
            }}
          >
            <input
              className="fld" type="password" autoComplete="new-password" value={password}
              placeholder={st.hasPassword ? '新密碼' : '設定密碼'} onChange={(e) => setPassword(e.target.value)}
            />
            <button type="submit" className="btn" disabled={busy || password.length < 8}>儲存</button>
          </form>
        </div>
        <div className="row">
          <div className="k">公開網址<span className="kd">Tunnel 指到 127.0.0.1:{port || st.port}</span></div>
          <div className="v fld-row">
            <input
              className="fld wide" inputMode="url" spellCheck={false} value={origin}
              placeholder="https://unfold.example.com" onChange={(e) => setOrigin(e.target.value)}
            />
          </div>
        </div>
        <div className="row">
          <div className="k">連接埠</div>
          <div className="v fld-row">
            <input
              className="fld num tnum" inputMode="numeric" value={port}
              onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
            />
            {dirty && <button type="button" className="btn" disabled={busy || portN < 1024} onClick={() => apply(st.enabled)}>套用</button>}
          </div>
        </div>
        {st.hasPassword && (
          <div className="row">
            <div className="k">登出所有裝置</div>
            <div className="v">
              <button type="button" className="btn danger" disabled={busy} onClick={() => run(remoteSignOutAll, '已登出所有裝置')}>
                <Icon.out />登出
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/** On a device using a host: leave it. */
export function RemoteDeviceSettings() {
  return (
    <div className="row">
      <div className="k">登出這台裝置</div>
      <div className="v">
        <button type="button" className="btn" onClick={() => void signOut()}><Icon.out />登出</button>
      </div>
    </div>
  );
}
