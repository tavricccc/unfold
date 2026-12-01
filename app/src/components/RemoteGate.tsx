import { useEffect, useState, type ReactNode } from 'react';
import { authBus, isSignedIn, signIn } from '../remoteApi';
import { useSettings } from '../settings';
import { HostPicker } from './HostPicker';

/** A device using Unfold over remote access: sign in to the host first, then the app. */
export function RemoteGate({ children }: { children: ReactNode }) {
  // Applies the theme and accent this device last used, so the sign-in page matches the app.
  useSettings({ sync: false });
  const [state, setState] = useState<'checking' | 'out' | 'in'>('checking');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    isSignedIn().then((ok) => setState(ok ? 'in' : 'out'));
    const out = () => setState('out');
    authBus.addEventListener('signed-out', out);
    return () => authBus.removeEventListener('signed-out', out);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setErr('');
    try {
      await signIn(password);
      setPassword('');
      setState('in');
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (state === 'checking') return <div className="gate" />;
  if (state === 'out') {
    return (
      <div className="gate">
        <form className="gate-card" onSubmit={submit}>
          <img src="/icon.png" alt="" width={56} height={56} />
          <h1>Unfold</h1>
          <input
            type="password" autoComplete="current-password" autoFocus placeholder="主機密碼"
            value={password} onChange={(e) => setPassword(e.target.value)} aria-label="主機密碼"
          />
          {err && <div className="gate-err">{err}</div>}
          <button type="submit" className="primary" disabled={!password || busy}>{busy ? '登入中…' : '登入'}</button>
        </form>
      </div>
    );
  }
  return (
    <>
      {children}
      <HostPicker />
    </>
  );
}
