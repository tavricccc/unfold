import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { LearnerLevel, LearnerProfile, TeachStyle } from './lesson';

export type { LearnerLevel, LearnerProfile, TeachStyle };

export type Theme = 'light' | 'dark' | 'system';
export type Accent = 'teal' | 'orange' | 'coral' | 'mono';
const ACCENTS: Accent[] = ['teal', 'orange', 'coral', 'mono'];
export type Backend = 'claude' | 'agy' | 'codex';
export const BACKENDS: Backend[] = ['claude', 'agy', 'codex'];
export const BACKEND_LABEL: Record<Backend, string> = { claude: 'Claude Code', agy: 'Antigravity', codex: 'Codex' };
export type Model = 'sonnet' | 'opus' | 'haiku';
/** How hard the model thinks. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export type FontSize = 'sm' | 'md' | 'lg';
const FONT_SIZES: FontSize[] = ['sm', 'md', 'lg'];
export const LEARNER_LEVELS: LearnerLevel[] = ['auto', 'junior', 'high', 'college', 'pro'];
export const TEACH_STYLES: TeachStyle[] = ['balanced', 'intuitive', 'rigorous', 'practice'];

/**
 * askFirst: always ask the learner before teaching a new lesson (otherwise Claude decides)
 * fontSize: reading size of lesson narration
 * reducedMotion: user-level reduced motion override
 * sidebarOpen: whether the left sidebar is expanded
 * narrWidth: custom pixel width of the narration column in LessonView
 * profile: learner background and teaching preferences
 */
export interface Settings {
  theme: Theme;
  accent: Accent;
  backend: Backend;
  model: Model;
  agyModel: string;
  codexModel: string;
  effort: Effort;
  askFirst: boolean;
  fontSize: FontSize;
  reducedMotion: boolean;
  sidebarOpen: boolean;
  narrWidth: number;
  profile: Required<LearnerProfile>;
}

const KEY = 'unfold.settings';
export const DEFAULT_NARR_WIDTH = 380;
export const MIN_NARR_WIDTH = 280;
export const MAX_NARR_WIDTH = 560;

const DEFAULT_PROFILE: Required<LearnerProfile> = {
  level: 'auto',
  style: 'balanced',
  custom: '',
};

const DEFAULTS: Settings = {
  theme: 'system',
  accent: 'orange',
  backend: 'claude',
  model: 'sonnet',
  agyModel: '',
  codexModel: '',
  effort: 'low',
  askFirst: false,
  fontSize: 'md',
  reducedMotion: false,
  sidebarOpen: true,
  narrWidth: DEFAULT_NARR_WIDTH,
  profile: DEFAULT_PROFILE,
};

function clampNarr(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_NARR_WIDTH;
  return Math.max(MIN_NARR_WIDTH, Math.min(MAX_NARR_WIDTH, Math.round(n)));
}

function cleanProfile(raw: unknown): Required<LearnerProfile> {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<LearnerProfile>;
  return {
    level: p.level && LEARNER_LEVELS.includes(p.level) ? p.level : DEFAULT_PROFILE.level,
    style: p.style && TEACH_STYLES.includes(p.style) ? p.style : DEFAULT_PROFILE.style,
    custom: typeof p.custom === 'string' ? p.custom.slice(0, 600) : '',
  };
}

/** Kept with the lesson library and synced; the rest (layout) stays on each device. */
const SHARED = ['theme', 'accent', 'backend', 'model', 'agyModel', 'codexModel', 'effort', 'askFirst', 'fontSize', 'reducedMotion', 'profile'] as const;
const sharedOf = (s: Settings) => Object.fromEntries(SHARED.map((k) => [k, s[k]]));
const pickShared = (raw: Record<string, unknown>) =>
  Object.fromEntries(SHARED.filter((k) => k in raw).map((k) => [k, raw[k]]));

function clean(raw: Record<string, unknown>): Settings {
  try {
    const s = { ...DEFAULTS, ...raw } as Settings;
    if (!(['light', 'dark', 'system'] as unknown[]).includes(s.theme)) s.theme = DEFAULTS.theme;
    if (!(BACKENDS as unknown[]).includes(s.backend)) s.backend = DEFAULTS.backend;
    if (!(MODELS as unknown[]).includes(s.model)) s.model = DEFAULTS.model;
    s.agyModel = typeof raw.agyModel === 'string' ? raw.agyModel.slice(0, 120) : '';
    s.codexModel = typeof raw.codexModel === 'string' ? raw.codexModel.slice(0, 120) : '';
    s.askFirst = Boolean(s.askFirst);
    if (!ACCENTS.includes(s.accent)) s.accent = DEFAULTS.accent;
    if (!EFFORTS.includes(s.effort)) s.effort = DEFAULTS.effort;
    if (!FONT_SIZES.includes(s.fontSize)) s.fontSize = DEFAULTS.fontSize;
    s.reducedMotion = Boolean(s.reducedMotion);
    s.sidebarOpen = raw.sidebarOpen === undefined ? true : Boolean(raw.sidebarOpen);
    s.narrWidth = clampNarr(s.narrWidth);
    s.profile = cleanProfile(raw.profile);
    return s;
  } catch {
    return DEFAULTS;
  }
}

function load(): Settings {
  try {
    return clean(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
  } catch {
    return DEFAULTS;
  }
}

export const MODEL_LABEL: Record<Model, string> = { sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku' };
export const EFFORT_LABEL: Record<Effort, string> = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
export const FONT_SIZE_LABEL: Record<FontSize, string> = { sm: '精簡', md: '標準', lg: '舒適' };
export const LEVEL_LABEL: Record<LearnerLevel, string> = {
  auto: '不指定',
  junior: '國中',
  high: '高中',
  college: '大學／研究',
  pro: '工程／自學',
};
export const STYLE_LABEL: Record<TeachStyle, string> = {
  balanced: '均衡',
  intuitive: '直覺比喻',
  rigorous: '嚴謹推導',
  practice: '例題練習',
};

/** What a generation is asked to run with. */
export interface Gen { backend?: Backend; model: Model; effort: Effort; agyModel?: string; codexModel?: string }
export const genOf = (s: Settings): Gen => ({
  backend: s.backend,
  model: s.model,
  effort: s.effort,
  ...(s.backend === 'agy' && s.agyModel.trim() ? { agyModel: s.agyModel.trim() } : {}),
  ...(s.backend === 'codex' && s.codexModel.trim() ? { codexModel: s.codexModel.trim() } : {}),
});
export const profileOf = (s: Settings): LearnerProfile | undefined => {
  const { level, style, custom } = s.profile;
  const trimmed = custom.trim();
  if (level === 'auto' && style === 'balanced' && !trimmed) return undefined;
  return { level, style, ...(trimmed ? { custom: trimmed } : {}) };
};
export const MODELS: Model[] = ['sonnet', 'opus', 'haiku'];

/**
 * Settings live in localStorage and are applied to <html> as data-* attributes and CSS variables.
 * With `sync` (the default) the shared ones are also kept with the lesson library on the host, so
 * every device and a git-synced library share them.
 */
export function useSettings({ sync = true }: { sync?: boolean } = {}) {
  const [s, setS] = useState<Settings>(load);
  const latest = useRef(s);
  latest.current = s;
  // A write waiting or in flight: copies read meanwhile are older than what is on screen.
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef(0);
  const writing = () => timer.current !== undefined || inFlight.current > 0;

  useEffect(() => {
    if (!sync) return;
    let alive = true;
    const pull = () => {
      if (writing()) return;
      api.getSettings().then((remote) => {
        if (!alive || writing()) return;
        if (remote) setS((o) => clean({ ...o, ...pickShared(remote) }));
        else api.setSettings(sharedOf(latest.current)).catch(() => {});
      }, () => {});
    };
    pull();
    const off = api.onLessonEvent((e) => { if (e.type === 'settings' || e.type === 'resync') pull(); });
    return () => { alive = false; off(); };
  }, [sync]);

  const push = () => {
    if (!sync) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      inFlight.current++;
      api.setSettings(sharedOf(latest.current))
        .catch((e) => console.error('could not save settings', e))
        .finally(() => { inFlight.current--; });
    }, 400);
  };

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(s));
    const root = document.documentElement;
    root.dataset.accent = s.accent;
    root.dataset.size = s.fontSize;
    root.dataset.motion = s.reducedMotion ? 'reduced' : 'normal';
    root.style.setProperty('--col', `${clampNarr(s.narrWidth)}px`);
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { root.dataset.theme = s.theme === 'system' ? (mq.matches ? 'dark' : 'light') : s.theme; };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [s]);
  const update = (p: Partial<Settings>) => {
    setS((o) => ({
      ...o,
      ...p,
      ...(p.narrWidth !== undefined ? { narrWidth: clampNarr(p.narrWidth) } : {}),
      ...(p.profile !== undefined ? { profile: cleanProfile({ ...o.profile, ...p.profile }) } : {}),
    }));
    if (SHARED.some((k) => k in p)) push();
  };
  return [s, update] as const;
}
