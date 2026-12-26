import author from '../assets/author.png';
import { useEffect, useState } from 'react';
import { api, inDesktop, isMacApp, remoteMode } from '../api';
import { LibrarySettings } from '../components/LibrarySettings';
import { RemoteDeviceSettings, RemoteHostSettings } from '../components/RemoteSettings';
import { Icon, providerIcon } from '../icons';
import {
  BACKENDS, BACKEND_LABEL, EFFORTS, EFFORT_LABEL, FONT_SIZE_LABEL, LEARNER_LEVELS, LEVEL_LABEL, MODEL_LABEL, STYLE_LABEL, TEACH_STYLES,
  type Accent, type FontSize, type Model, type Settings, type Theme,
} from '../settings';

const GITHUB = 'tavricccc';
const THEMES: [Theme, string][] = [['light', '淺色'], ['dark', '深色'], ['system', '跟隨系統']];
const ACCENTS: [Accent, string, string][] = [['orange', '橘', '#c4521b'], ['teal', '青', '#0d7480'], ['coral', '珊瑚', '#c43b3b'], ['mono', '石板', '#1f3038']];
const SIZES: FontSize[] = ['sm', 'md', 'lg'];
const MODELS: [Model, string][] = [['sonnet', '快，適合大部分問題'], ['opus', '最強，適合難題，比較慢'], ['haiku', '最快，講解比較簡短']];

export function SettingsView({ settings, update, claude, onRecheck, onShowShortcuts, onNotify }: {
  settings: Settings;
  onNotify: (text: string, tone: 'ok' | 'err') => void;
  update: (p: Partial<Settings>) => void;
  claude: { ok: boolean; text: string };
  onRecheck?: () => Promise<void>;
  onShowShortcuts?: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [installingBackend, setInstallingBackend] = useState(false);
  const [version, setVersion] = useState('');
  type Upd = { s: 'idle' | 'checking' | 'latest' | 'installing' } | { s: 'found'; version: string; install: () => Promise<void> } | { s: 'error'; msg: string };
  const [upd, setUpd] = useState<Upd>({ s: 'idle' });
  useEffect(() => { api.appVersion().then(setVersion, () => {}); }, []);

  const checkUpdate = async () => {
    setUpd({ s: 'checking' });
    try {
      const u = await api.checkUpdate();
      setUpd(u ? { s: 'found', ...u } : { s: 'latest' });
    } catch (e) { setUpd({ s: 'error', msg: String(e) }); }
  };
  const install = (u: () => Promise<void>) => {
    setUpd({ s: 'installing' });
    u().catch((e) => setUpd({ s: 'error', msg: String(e) }));
  };

  const recheck = async () => {
    if (!onRecheck || checking) return;
    setChecking(true);
    try { await onRecheck(); } finally { setChecking(false); }
  };

  const installBackend = async () => {
    if (installingBackend) return;
    setInstallingBackend(true);
    try {
      await api.installBackend(settings.backend);
      onNotify(`${BACKEND_LABEL[settings.backend]} 已安裝`, 'ok');
      await onRecheck?.();
    } catch (e) {
      onNotify(String(e), 'err');
    } finally {
      setInstallingBackend(false);
    }
  };

  const loginBackend = async () => {
    try {
      await api.loginBackend(settings.backend);
      onNotify('已開啟登入終端機，完成後可點「重新檢查」', 'ok');
    } catch (e) {
      onNotify(String(e), 'err');
    }
  };

  return (
    <main className="panel plain view-in">
      <header className="bar"><div className="crumb"><b>設定</b></div></header>
      <div className="sc"><div className="scol">
        <section className="sec">
          <h2>外觀與閱讀</h2>
          <div className="card">
            <div className="row">
              <div className="k">主題</div>
              <div className="v"><div className="seg">{THEMES.map(([t, l]) => <button key={t} type="button" className={settings.theme === t ? 'on' : ''} onClick={() => update({ theme: t })}>{l}</button>)}</div></div>
            </div>
            <div className="row">
              <div className="k">強調色</div>
              <div className="v"><div className="sws">{ACCENTS.map(([a, l, c]) => (
                <button key={a} type="button" className={`swc${settings.accent === a ? ' on' : ''}`} onClick={() => update({ accent: a })} aria-pressed={settings.accent === a}>
                  <i style={{ background: c, boxShadow: a === 'mono' ? 'inset 0 0 0 1px var(--line-2)' : undefined }}>{settings.accent === a && <span style={{ color: '#fff' }}><Icon.check /></span>}</i>{l}
                </button>
              ))}</div></div>
            </div>
            <div className="row">
              <div className="k">講解字級</div>
              <div className="v"><div className="seg">{SIZES.map((sz) => <button key={sz} type="button" className={settings.fontSize === sz ? 'on' : ''} onClick={() => update({ fontSize: sz })}>{FONT_SIZE_LABEL[sz]}</button>)}</div></div>
            </div>
            <div className="row">
              <div className="k">減少動態效果</div>
              <div className="v">
                <button
                  type="button" role="switch" aria-checked={settings.reducedMotion}
                  className={`sw-btn${settings.reducedMotion ? ' on' : ''}`}
                  onClick={() => update({ reducedMotion: !settings.reducedMotion })}
                ><i /></button>
              </div>
            </div>
          </div>
        </section>

        <section className="sec">
          <h2>學習者設定</h2>
          <div className="card">
            <div className="row">
              <div className="k">程度與身分<span className="kd">調整新課程的深度與預設背景</span></div>
              <div className="v">
                <div className="seg">
                  {LEARNER_LEVELS.map((lv) => (
                    <button
                      key={lv} type="button"
                      className={settings.profile.level === lv ? 'on' : ''}
                      onClick={() => update({ profile: { ...settings.profile, level: lv } })}
                    >{LEVEL_LABEL[lv]}</button>
                  ))}
                </div>
              </div>
            </div>
            <div className="row">
              <div className="k">講解風格<span className="kd">偏好直覺比喻、公式推導或例題練習</span></div>
              <div className="v">
                <div className="seg">
                  {TEACH_STYLES.map((st) => (
                    <button
                      key={st} type="button"
                      className={settings.profile.style === st ? 'on' : ''}
                      onClick={() => update({ profile: { ...settings.profile, style: st } })}
                    >{STYLE_LABEL[st]}</button>
                  ))}
                </div>
              </div>
            </div>
            <div className="row top">
              <div className="k">自訂教學指示<span className="kd">新開的課都會照你的習慣教</span></div>
              <div className="v v-col">
                <textarea
                  className="prof-ta"
                  rows={3}
                  maxLength={600}
                  value={settings.profile.custom}
                  placeholder="例如：專有名詞保留英文、不要跳過推導步驟、每次講完重點出一題隨堂測驗…"
                  onChange={(e) => update({ profile: { ...settings.profile, custom: e.target.value } })}
                />
                {settings.profile.custom.trim() && (
                  <div className="prof-foot">
                    <span className="tnum">{settings.profile.custom.length} / 600</span>
                    <button type="button" className="go muted" onClick={() => update({ profile: { ...settings.profile, custom: '' } })}>清除</button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        <section className="sec">
          <h2>AI 引擎</h2>
          <div className="card">
            <div className="row">
              <div className="k">引擎</div>
              <div className="v">
                <div className="seg">
                  {BACKENDS.map((b) => (
                    <button key={b} type="button" className={settings.backend === b ? 'on' : ''} onClick={() => update({ backend: b })}>
                      {providerIcon(b)}{BACKEND_LABEL[b]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="row one">
              <div className={`conn${claude.ok ? '' : ' bad'}`}>
                <span className="ok">{claude.ok ? <Icon.check /> : '!'}</span>
                <div className="conn-t">
                  <div className="t">{claude.text}</div>
                  <div className="d">
                    {settings.backend === 'agy'
                      ? (claude.ok ? '透過 ACP (agy acp) 使用你電腦上的 Antigravity CLI' : '先安裝 agy 並執行 agy login，再點右側重新檢查')
                      : settings.backend === 'codex'
                        ? (claude.ok ? '透過 ACP (codex-acp) 使用你電腦上的 Codex' : '先安裝 @agentclientprotocol/codex-acp 並登入 Codex，再點右側重新檢查')
                        : (claude.ok ? '透過 Agent SDK 使用你電腦上的 Claude Code' : '先安裝並登入 Claude Code，再點右側重新檢查')}
                  </div>
                </div>
                <div className="conn-act">
                  {inDesktop && !claude.ok && (
                    <button type="button" className="btn pri conn-re" onClick={installBackend} disabled={installingBackend}>
                      {installingBackend ? '安裝中…' : '安裝'}
                    </button>
                  )}
                  {inDesktop && (
                    <button type="button" className="btn conn-re" onClick={loginBackend} disabled={installingBackend}>
                      登入
                    </button>
                  )}
                  {onRecheck && (
                    <button type="button" className={`btn conn-re${checking ? ' spin' : ''}`} onClick={recheck} disabled={checking || installingBackend}>
                      <Icon.retry />{checking ? '檢查中…' : '重新檢查'}
                    </button>
                  )}
                </div>
              </div>
            </div>
            {settings.backend === 'agy' ? (
              <div className="row">
                <div className="k">指定模型<span className="kd">留白使用 agy 預設模型</span></div>
                <div className="v v-col">
                  <input
                    type="text"
                    className="prof-ta"
                    value={settings.agyModel}
                    placeholder="例如：gemini-2.5-pro（留白使用預設）"
                    maxLength={120}
                    onChange={(e) => update({ agyModel: e.target.value })}
                  />
                </div>
              </div>
            ) : settings.backend === 'codex' ? (
              <>
                <div className="row">
                  <div className="k">指定模型<span className="kd">留白使用 Codex 預設模型</span></div>
                  <div className="v v-col">
                    <input
                      type="text"
                      className="prof-ta"
                      value={settings.codexModel}
                      placeholder="例如：gpt-5.4（留白使用預設）"
                      maxLength={120}
                      onChange={(e) => update({ codexModel: e.target.value })}
                    />
                  </div>
                </div>
                <div className="row">
                  <div className="k">思考深度</div>
                  <div className="v"><div className="seg">{EFFORTS.map((e) => <button key={e} type="button" className={settings.effort === e ? 'on' : ''} onClick={() => update({ effort: e })} aria-pressed={settings.effort === e}>{EFFORT_LABEL[e]}</button>)}</div></div>
                </div>
              </>
            ) : (
              <>
                <div className="row top">
                  <div className="k">出課模型</div>
                  <div className="v"><div className="mlist">{MODELS.map(([m, d]) => (
                    <button key={m} type="button" className={`mopt${settings.model === m ? ' on' : ''}`} onClick={() => update({ model: m })}>
                      <b>{MODEL_LABEL[m]}</b><span>{d}</span>
                    </button>
                  ))}</div></div>
                </div>
                <div className="row">
                  <div className="k">思考深度</div>
                  <div className="v"><div className="seg">{EFFORTS.map((e) => <button key={e} type="button" className={settings.effort === e ? 'on' : ''} onClick={() => update({ effort: e })} aria-pressed={settings.effort === e}>{EFFORT_LABEL[e]}</button>)}</div></div>
                </div>
              </>
            )}
            <div className="row">
              <div className="k">開始前先問我</div>
              <div className="v">
                <button
                  type="button" role="switch" aria-checked={settings.askFirst}
                  className={`sw-btn${settings.askFirst ? ' on' : ''}`}
                  onClick={() => update({ askFirst: !settings.askFirst })}
                ><i /></button>
              </div>
            </div>
          </div>
        </section>
        {inDesktop && <LibrarySettings onNotify={onNotify} />}
        {inDesktop && <RemoteHostSettings onNotify={onNotify} />}
        <section className="sec">
          <h2>其他</h2>
          <div className="card">
            {onShowShortcuts && (
              <div className="row">
                <div className="k">鍵盤快捷鍵</div>
                <div className="v">
                  <button type="button" className="btn" onClick={onShowShortcuts}><Icon.keyboard />檢視全部<span className="kbd">?</span></button>
                </div>
              </div>
            )}
            <div className="row">
              <div className="k">版本{!isMacApp && <span className="kd">{upd.s === 'latest' ? '已是最新版' : upd.s === 'error' ? `檢查失敗：${upd.msg}` : upd.s === 'found' ? `有新版本 ${upd.version}` : ''}</span>}</div>
              <div className="v">
                <span className="ver tnum">{version}</span>
                {remoteMode || isMacApp ? null : upd.s === 'found' ? (
                  <button type="button" className="btn" onClick={() => install(upd.install)}><Icon.retry />更新並重新啟動</button>
                ) : (
                  <button type="button" className={`btn conn-re${upd.s === 'checking' || upd.s === 'installing' ? ' spin' : ''}`} onClick={checkUpdate} disabled={upd.s === 'checking' || upd.s === 'installing'}>
                    <Icon.retry />{upd.s === 'checking' ? '檢查中…' : upd.s === 'installing' ? '正在更新…' : '檢查更新'}
                  </button>
                )}
              </div>
            </div>
            {remoteMode && <RemoteDeviceSettings />}
            <div className="row one">
              <div className="author">
                <img src={author} alt="" width={36} height={36} />
                <b>{GITHUB}</b>
                <button type="button" className="btn" onClick={() => api.openLink(`https://github.com/${GITHUB}`).catch((e) => console.error('open link failed', e))}><Icon.out />GitHub</button>
              </div>
            </div>
          </div>
        </section>
      </div></div>
    </main>
  );
}
