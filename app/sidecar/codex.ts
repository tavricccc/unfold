// Minimal non-interactive runner for OpenAI `codex exec --json`.
// Speaks one-way stdin prompt -> stdout JSONL events with no extra dependencies.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Cost } from '../src/lesson.ts';

export class CodexAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodexAuthError';
  }
}

export interface CodexRunOptions {
  /** Path to `codex` executable (defaults to UNFOLD_CODEX_PATH or `codex` in PATH). */
  binary?: string;
  /** Working directory passed to the child process. */
  cwd: string;
  /** Additional readable directories (`--add-dir`, new sessions only). */
  addDirs?: string[];
  /** Optional session/thread ID to resume via `codex exec resume`. */
  resume?: string;
  /** Optional model ID passed via `-m`. */
  model?: string;
  /** Optional reasoning effort passed via `--effort`. */
  effort?: string;
  /** Full prompt text written to stdin. */
  prompt: string;
  /** Called when `thread.started` provides the session/thread ID. */
  onSession?: (sessionId: string) => void;
  /** Called when an `agent_message` item arrives. */
  onText?: (text: string) => void;
  /** Called when Codex starts a web search or tool item. */
  onPhase?: (phase: string) => void;
  /** Optional custom args (mainly for testing against a mock JSONL script). */
  args?: string[];
}

export interface CodexRunResult {
  sessionId: string;
  text: string;
  model?: string;
  cost: Cost;
}

function isAuthError(msg: string): boolean {
  const s = msg.toLowerCase();
  return (
    s.includes('not logged in')
    || s.includes('please log in')
    || s.includes('codex login')
    || s.includes('authentication required')
    || s.includes('unauthorized')
    || s.includes('invalid_api_key')
    || s.includes('incorrect api key')
    || s.includes('status":401')
    || s.includes('401 unauthorized')
  );
}

function spawnCodex(bin: string, args: string[], cwd: string): ChildProcessWithoutNullStreams {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return spawn(comspec, ['/d', '/c', bin, ...args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }
  return spawn(bin, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

function mapEffort(effort?: string): string | undefined {
  if (!effort) return undefined;
  if (effort === 'max') return 'xhigh';
  return effort;
}

/**
 * Runs one turn against `codex exec --json` (or `codex exec resume <id> --json`).
 */
export async function runCodexPrompt(opts: CodexRunOptions): Promise<CodexRunResult> {
  const bin = opts.binary || process.env.UNFOLD_CODEX_PATH || 'codex';
  const effort = mapEffort(opts.effort);
  const args = opts.args ? [...opts.args] : (() => {
    const a: string[] = opts.resume ? ['exec', 'resume', opts.resume] : ['exec'];
    a.push('--json', '--skip-git-repo-check', '-c', 'approval_policy="never"');
    if (!opts.resume) {
      a.push('--sandbox', 'read-only');
      for (const dir of opts.addDirs ?? []) {
        a.push('--add-dir', dir);
      }
    }
    if (opts.model) a.push('-m', opts.model);
    if (effort) a.push('--effort', effort);
    a.push('-');
    return a;
  })();

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawnCodex(bin, args, opts.cwd);
  } catch (e) {
    throw new Error(`無法啟動 codex：${e instanceof Error ? e.message : String(e)}`);
  }

  let stderrBuf = '';
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderrBuf.length < 4000) stderrBuf += chunk.toString('utf8');
  });

  let sessionId = opts.resume ?? '';
  let lastText = '';
  let failMessage = '';
  let usage: Record<string, unknown> = {};
  let spawnErr: Error | undefined;

  child.on('error', (err) => {
    spawnErr = new Error(`無法啟動 codex：${err.message}`);
  });

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
    child.once('error', () => resolveExit({ code: null, signal: null }));
  });

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = ev.type;
    if (type === 'thread.started' && typeof ev.thread_id === 'string' && ev.thread_id) {
      sessionId = ev.thread_id;
      opts.onSession?.(sessionId);
      return;
    }

    if (type === 'item.started' || type === 'item.completed') {
      const item = ev.item as Record<string, unknown> | undefined;
      const itemType = item?.type;
      if (type === 'item.started') {
        if (itemType === 'web_search') opts.onPhase?.('正在網路上查最新資料…');
        else if (itemType === 'command_execution' || itemType === 'file_read' || itemType === 'mcp_tool_call') {
          opts.onPhase?.('正在讀資料…');
        }
        return;
      }
      if (itemType === 'agent_message' && typeof item?.text === 'string') {
        lastText = item.text;
        opts.onText?.(lastText);
      }
      return;
    }

    if (type === 'turn.completed' && ev.usage && typeof ev.usage === 'object') {
      usage = ev.usage as Record<string, unknown>;
      return;
    }

    if (type === 'turn.failed') {
      const err = ev.error as Record<string, unknown> | undefined;
      if (typeof err?.message === 'string' && err.message) failMessage = err.message;
      return;
    }

    if (type === 'error' && typeof ev.message === 'string' && ev.message) {
      failMessage = ev.message;
    }
  });

  try {
    child.stdin.write(opts.prompt);
    child.stdin.end();
  } catch {
    // Process may have exited early; exit handler below reports the error.
  }

  const { code, signal } = await exitPromise;
  rl.close();

  if (spawnErr) throw spawnErr;

  const detail = failMessage || stderrBuf.trim();
  if (failMessage || (code !== 0 && !lastText)) {
    if (isAuthError(detail)) throw new CodexAuthError(detail || 'Authentication required');
    throw new Error(detail || `codex 執行失敗（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`);
  }

  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const cost: Cost = {
    usd: 0,
    session: sessionId || undefined,
    input: num(usage.input_tokens),
    output: num(usage.output_tokens),
    cacheRead: num(usage.cached_input_tokens),
    cacheWrite: num(usage.cache_write_input_tokens),
  };

  return {
    sessionId,
    text: lastText,
    model: opts.model,
    cost,
  };
}
