import { useEffect, useState } from 'react';
import { call } from '../desktop';
import { inDesktop, isMacApp } from '../api';
import { Icon } from '../icons';

/** The window's own title bar: optional sidebar toggle on the left, drag strip, and (in the app) window buttons. */
export function TitleBar({ sidebarOpen, onToggleSidebar }: {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
} = {}) {
  const [max, setMax] = useState(false);
  const [fs, setFs] = useState(false);
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    const onF = () => setFocused(true);
    const onB = () => setFocused(false);
    addEventListener('focus', onF);
    addEventListener('blur', onB);
    return () => { removeEventListener('focus', onF); removeEventListener('blur', onB); };
  }, []);

  useEffect(() => {
    if (!inDesktop) return;
    const sync = (state: { max: boolean; fs: boolean }) => {
      setMax(state.max);
      setFs(state.fs);
    };
    call<Parameters<typeof sync>[0]>('window_state').then(sync, console.error);
    return window.unfold.listen('window-state', sync);
  }, []);

  const act = (action: string) => () => call('window_action', { action }).catch(console.error);

  return (
    <div className={`tbar${isMacApp ? ' mac' : ''}${fs ? ' fs' : ''}${focused ? '' : ' blur'}`}>
      {onToggleSidebar && (
        <button
          type="button" className={`tb-side${sidebarOpen === false ? ' off' : ''}`}
          onClick={onToggleSidebar} aria-label={sidebarOpen === false ? '展開側邊欄' : '收合側邊欄'}
          title={`${sidebarOpen === false ? '展開' : '收合'}側邊欄（Ctrl B）`} tabIndex={-1}
        >
          <Icon.sidebar />
        </button>
      )}
      <span className="tb-sp" />
      {inDesktop && !isMacApp && (
        <>
          <button type="button" className="wb" onClick={act('minimize')} aria-label="最小化" tabIndex={-1}>
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 5h8" stroke="currentColor" /></svg>
          </button>
          <button type="button" className="wb" onClick={act('toggleMaximize')} aria-label={max ? '還原' : '最大化'} tabIndex={-1}>
            {max
              ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"><rect x="1" y="3" width="6" height="6" rx="1" /><path d="M3 3V2a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H7" /></svg>
              : <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"><rect x="1" y="1" width="8" height="8" rx="1.2" /></svg>}
          </button>
          <button type="button" className="wb close" onClick={act('close')} aria-label="關閉" tabIndex={-1}>
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" /></svg>
          </button>
        </>
      )}
    </div>
  );
}
