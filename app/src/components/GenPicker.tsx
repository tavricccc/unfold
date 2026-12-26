import { useEffect, useRef, useState } from 'react';
import { Icon, providerIcon } from '../icons';
import { EFFORTS, EFFORT_LABEL, MODELS, MODEL_LABEL, type Settings } from '../settings';

/** The model and effort the next lesson (or follow-up) runs with; saved with settings. */
export function GenPicker({ settings, update, showAskFirst = true, up = false }: {
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  showAskFirst?: boolean;
  up?: boolean;
}) {
  return (
    <span className="gp">
      <ModelPick settings={settings} update={update} up={up} />
      {settings.backend !== 'agy' && (
        <Pick label="思考深度" value={settings.effort} options={EFFORTS.map((e) => [e, EFFORT_LABEL[e]])} onPick={(effort) => update({ effort })} up={up} />
      )}
      {showAskFirst && (
        <button
          type="button" className={`chip pb tg${settings.askFirst ? ' on' : ''}`} aria-pressed={settings.askFirst}
          onClick={() => update({ askFirst: !settings.askFirst })} title="開始前先問你想怎麼學；關閉時由 AI 判斷要不要問"
        >{settings.askFirst && <Icon.check />}先問我</button>
      )}
    </span>
  );
}

function useMenuOpen() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', away);
    addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', away); removeEventListener('keydown', esc); };
  }, [open]);
  return { open, setOpen, box };
}

function ModelPick({ settings, update, up }: {
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  up?: boolean;
}) {
  const { open, setOpen, box } = useMenuOpen();
  const isAgy = settings.backend === 'agy';
  const isCodex = settings.backend === 'codex';
  const isClaude = !isAgy && !isCodex;
  const agyLabel = settings.agyModel.trim() || '預設模型';
  const codexLabel = settings.codexModel.trim() || '預設模型';
  const cur = isAgy
    ? (settings.agyModel.trim() || 'Antigravity')
    : isCodex
      ? (settings.codexModel.trim() || 'Codex')
      : MODEL_LABEL[settings.model];
  return (
    <span className="pick" ref={box}>
      <button type="button" className={`chip pb${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={`模型：${cur}`} title="切換引擎與模型">
        {providerIcon(settings.backend)}{cur}<Icon.down />
      </button>
      {open && (
        <span className={`pmenu pmenu-model${up ? ' up' : ''}`} role="menu">
          <span className="ph">{providerIcon('claude')}Claude Code</span>
          {MODELS.map((m) => {
            const on = isClaude && settings.model === m;
            return (
              <button
                type="button" key={m} role="menuitemradio" aria-checked={on}
                className={`po${on ? ' on' : ''}`}
                onClick={() => { update({ backend: 'claude', model: m }); setOpen(false); }}
              >
                {MODEL_LABEL[m]}{on && <Icon.check />}
              </button>
            );
          })}
          <span className="psep" role="separator" />
          <span className="ph">{providerIcon('agy')}Antigravity</span>
          <button
            type="button" role="menuitemradio" aria-checked={isAgy}
            className={`po${isAgy ? ' on' : ''}`}
            onClick={() => { update({ backend: 'agy' }); setOpen(false); }}
          >
            {agyLabel}{isAgy && <Icon.check />}
          </button>
          <span className="psep" role="separator" />
          <span className="ph">{providerIcon('codex')}Codex</span>
          <button
            type="button" role="menuitemradio" aria-checked={isCodex}
            className={`po${isCodex ? ' on' : ''}`}
            onClick={() => { update({ backend: 'codex' }); setOpen(false); }}
          >
            {codexLabel}{isCodex && <Icon.check />}
          </button>
        </span>
      )}
    </span>
  );
}

function Pick<T extends string>({ label, value, options, onPick, up }: {
  label: string; value: T; options: [T, string][]; onPick: (v: T) => void; up?: boolean;
}) {
  const { open, setOpen, box } = useMenuOpen();
  const cur = options.find(([v]) => v === value)?.[1] ?? value;
  return (
    <span className="pick" ref={box}>
      <button type="button" className={`chip pb${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={`${label}：${cur}`} title={label}>
        {cur}<Icon.down />
      </button>
      {open && (
        <span className={`pmenu${up ? ' up' : ''}`} role="menu">
          <span className="ph">{label}</span>
          {options.map(([v, l]) => (
            <button type="button" key={v} role="menuitemradio" aria-checked={v === value} className={`po${v === value ? ' on' : ''}`} onClick={() => { onPick(v); setOpen(false); }}>
              {l}{v === value && <Icon.check />}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
