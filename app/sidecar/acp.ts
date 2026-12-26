// Minimal Agent Client Protocol (ACP) stdio client for `agy acp --stdio` and `codex-acp`.
// Speaks line-delimited JSON-RPC 2.0 over stdin/stdout with no extra dependencies.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import type { Cost } from '../src/lesson.ts';
import { inside } from './refs.ts';

export class AcpAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AcpAuthError';
  }
}

export interface AcpPermissionOption {
  optionId: string;
  kind?: string;
  name?: string;
}

export interface AcpToolCall {
  toolCallId?: string;
  title?: string;
  kind?: string;
  locations?: { path?: string }[];
  rawInput?: Record<string, unknown>;
}

export interface AcpRunOptions {
  /** Human-readable server label for error messages (defaults to `agy acp`). */
  label?: string;
  /** Path to ACP executable (defaults to UNFOLD_AGY_PATH or `agy` in PATH). */
  binary?: string;
  /** Working directory passed to `session/new` / `session/resume`. */
  cwd: string;
  /** Reference paths/folders the agent is permitted to read. */
  refs?: string[];
  /** Directories to grant via `--add-dir` (only used with default `agy acp --stdio` args). */
  addDirs?: string[];
  /** Optional session ID to resume. */
  resume?: string;
  /** Optional model ID to request via `session/set_model` / `session/set_config_option`. */
  model?: string;
  /** Optional reasoning effort to request via `session/set_config_option`. */
  effort?: string;
  /** Full prompt text sent in `session/prompt`. */
  prompt: string;
  /** Called as soon as the session ID is known. */
  onSession?: (sessionId: string) => void;
  /** Called for each streamed text chunk from `agent_message_chunk`. */
  onText?: (delta: string, accumulated: string) => void;
  /** Called when the agent reports a tool call starting or updating. */
  onTool?: (tool: AcpToolCall) => void;
  /** Called when the agent reads a file inside `refs`. */
  onRead?: (path: string) => void;
  /** Optional custom CLI args (e.g. `[]` for `codex-acp`, or mock server args in tests). */
  args?: string[];
}

export interface AcpRunResult {
  sessionId: string;
  text: string;
  stopReason?: string;
  model?: string;
  cost: Cost;
}

interface JsonRpcError {
  code?: number;
  message?: string;
  data?: unknown;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: JsonRpcError;
}

/**
 * Extracts a JSON object string from text that may include markdown code fences
 * or brief surrounding prose.
 */
export function extractJson(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const tryParse = (s: string): Record<string, unknown> | undefined => {
    try {
      const parsed = JSON.parse(s);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through to next strategy
    }
    return undefined;
  };

  const direct = tryParse(trimmed);
  if (direct) return direct;

  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) {
    const insideFence = tryParse(fence[1].trim());
    if (insideFence) return insideFence;
  }

  const start = trimmed.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return tryParse(trimmed.slice(start, i + 1));
      }
    }
  }
  return undefined;
}

/** Returns the JSON fragment starting at the first `{`, for streaming partial parsing. */
export function streamingJsonSlice(raw: string): string {
  const idx = raw.indexOf('{');
  return idx >= 0 ? raw.slice(idx) : '';
}

/**
 * Decides whether to approve an ACP tool permission request.
 * Only read/search tools targeting paths inside the learner's attached `refs` are allowed.
 */
export function decidePermission(
  toolCall: AcpToolCall | undefined,
  options: AcpPermissionOption[],
  refs: string[],
  cwd: string = process.cwd(),
): { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' }; readPath?: string } {
  const pick = (predicate: (o: AcpPermissionOption) => boolean) => options.find(predicate);
  const reject = () => {
    const opt = pick((o) => o.kind === 'reject_once') ?? pick((o) => (o.kind ?? '').startsWith('reject'));
    return opt
      ? { outcome: { outcome: 'selected' as const, optionId: opt.optionId } }
      : { outcome: { outcome: 'cancelled' as const } };
  };

  if (!refs.length || !toolCall) return reject();
  const kind = (toolCall.kind ?? '').toLowerCase();
  const isReadOnly = kind === 'read' || kind === 'search' || kind === 'list';
  if (!isReadOnly) return reject();

  const candidatePaths: string[] = [];
  if (Array.isArray(toolCall.locations)) {
    for (const loc of toolCall.locations) {
      if (typeof loc?.path === 'string' && loc.path.trim()) candidatePaths.push(loc.path.trim());
    }
  }
  const input = toolCall.rawInput ?? {};
  for (const key of ['file_path', 'path', 'filePath', 'target']) {
    const v = input[key];
    if (typeof v === 'string' && v.trim()) candidatePaths.push(v.trim());
  }
  if (!candidatePaths.length) return reject();

  const resolved = candidatePaths.map((p) => resolve(cwd, p));
  if (!resolved.every((p) => refs.some((r) => inside(p, r)))) return reject();

  const allow = pick((o) => o.kind === 'allow_once') ?? pick((o) => (o.kind ?? '').startsWith('allow'));
  if (!allow) return reject();
  return {
    outcome: { outcome: 'selected', optionId: allow.optionId },
    ...(kind === 'read' ? { readPath: resolved[0] } : {}),
  };
}

function isAuthError(err: JsonRpcError | Error): boolean {
  const msg = (err.message ?? '').toLowerCase();
  const code = 'code' in err ? err.code : undefined;
  return (
    code === -32000
    || msg.includes('authentication required')
    || msg.includes('sign in')
    || msg.includes('not logged in')
    || msg.includes('unauthorized')
  );
}

function parseUsage(result: Record<string, unknown>, sessionId: string): Cost {
  const meta = (result._meta as Record<string, unknown> | undefined) ?? {};
  const agyMeta = (meta.antigravity as Record<string, unknown> | undefined) ?? {};
  const u = (result.usage as Record<string, unknown> | undefined)
    ?? (agyMeta.turnUsage as Record<string, unknown> | undefined)
    ?? {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    usd: num(u.costUsd ?? u.total_cost_usd),
    session: sessionId,
    input: num(u.inputTokens ?? u.input_tokens),
    output: num(u.outputTokens ?? u.output_tokens),
    cacheRead: num(u.cachedReadTokens ?? u.cacheReadTokens ?? u.cached_input_tokens ?? u.cache_read_input_tokens),
    cacheWrite: num(u.cachedWriteTokens ?? u.cacheWriteTokens ?? u.cache_write_input_tokens ?? u.cache_creation_input_tokens),
  };
}

function spawnAcp(bin: string, args: string[], cwd: string): ChildProcessWithoutNullStreams {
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

/**
 * Runs one turn against an ACP stdio server (`agy acp --stdio` or `codex-acp`) and tears down the child process afterwards.
 */
export async function runAcpPrompt(opts: AcpRunOptions): Promise<AcpRunResult> {
  const label = opts.label || 'agy acp';
  const bin = opts.binary || process.env.UNFOLD_AGY_PATH || 'agy';
  const args = opts.args
    ? [...opts.args]
    : ['acp', '--stdio', ...(opts.addDirs ?? []).flatMap((dir) => ['--add-dir', dir])];

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawnAcp(bin, args, opts.cwd);
  } catch (e) {
    throw new Error(`無法啟動 ${label}：${e instanceof Error ? e.message : String(e)}`);
  }

  let stderrBuf = '';
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderrBuf.length < 4000) stderrBuf += chunk.toString('utf8');
  });

  let nextId = 1;
  let closed = false;
  const pending = new Map<number, {
    resolve: (v: Record<string, unknown>) => void;
    reject: (e: Error) => void;
  }>();

  const rejectAll = (err: Error) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };

  child.on('error', (err) => {
    rejectAll(new Error(`無法啟動 ${label}：${err.message}`));
  });
  const exitPromise = new Promise<void>((resolveExit) => {
    if (closed) return resolveExit();
    child.once('exit', () => resolveExit());
    child.once('error', () => resolveExit());
  });
  child.on('exit', (code, signal) => {
    closed = true;
    if (pending.size > 0) {
      const detail = stderrBuf.trim();
      rejectAll(new Error(`${label} 結束（code=${code ?? 'null'}, signal=${signal ?? 'null'}）${detail ? `：${detail}` : ''}`));
    }
  });

  const writeMsg = (msg: Record<string, unknown>) => {
    if (closed || !child.stdin.writable) return;
    child.stdin.write(JSON.stringify(msg) + '\n');
  };

  const request = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolveReq, rejectReq) => {
      if (closed) {
        rejectReq(new Error(`${label} 已結束`));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve: resolveReq, reject: rejectReq });
      writeMsg({ jsonrpc: '2.0', id, method, params });
    });

  let accumulated = '';
  let prompting = false;
  let activeModel = opts.model;
  const refs = opts.refs ?? [];

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }

    // Response to one of our outgoing requests
    if (msg.id != null && !msg.method) {
      const entry = pending.get(Number(msg.id));
      if (!entry) return;
      pending.delete(Number(msg.id));
      if (msg.error) {
        if (isAuthError(msg.error)) {
          entry.reject(new AcpAuthError(msg.error.message || 'Authentication required'));
        } else {
          entry.reject(new Error(msg.error.message || `ACP error ${msg.error.code ?? ''}`.trim()));
        }
      } else {
        entry.resolve(msg.result ?? {});
      }
      return;
    }

    // Incoming notification from agent
    if (msg.method === 'session/update') {
      if (!prompting) return;
      const update = (msg.params?.update as Record<string, unknown> | undefined) ?? {};
      const kind = update.sessionUpdate;
      if (kind === 'agent_message_chunk') {
        const content = update.content as Record<string, unknown> | undefined;
        if (content?.type === 'text' && typeof content.text === 'string') {
          accumulated += content.text;
          opts.onText?.(content.text, accumulated);
        }
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        opts.onTool?.(update as AcpToolCall);
      }
      return;
    }

    // Incoming request from agent
    if (msg.id != null && msg.method) {
      if (msg.method === 'session/request_permission') {
        const toolCall = msg.params?.toolCall as AcpToolCall | undefined;
        const options = (Array.isArray(msg.params?.options) ? msg.params?.options : []) as AcpPermissionOption[];
        const decision = decidePermission(toolCall, options, refs, opts.cwd);
        if (decision.readPath) opts.onRead?.(decision.readPath);
        writeMsg({ jsonrpc: '2.0', id: msg.id, result: { outcome: decision.outcome } });
      } else {
        writeMsg({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Method not supported: ${msg.method}` },
        });
      }
    }
  });

  try {
    await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    });

    let sessionId = '';
    if (opts.resume) {
      let lastResumeErr: unknown;
      for (const method of ['session/resume', 'session/load'] as const) {
        try {
          const res = await request(method, {
            sessionId: opts.resume,
            cwd: opts.cwd,
            mcpServers: [],
          });
          sessionId = typeof res.sessionId === 'string' && res.sessionId ? res.sessionId : opts.resume;
          if (typeof res.model === 'string' && res.model) activeModel = res.model;
          break;
        } catch (e) {
          if (e instanceof AcpAuthError) throw e;
          lastResumeErr = e;
        }
      }
      if (!sessionId) {
        throw lastResumeErr instanceof Error ? lastResumeErr : new Error(`無法恢復 ${label} session`);
      }
    } else {
      const created = await request('session/new', {
        cwd: opts.cwd,
        mcpServers: [],
      });
      if (typeof created.sessionId !== 'string' || !created.sessionId) {
        throw new Error(`${label} 沒有回傳 sessionId`);
      }
      sessionId = created.sessionId;
      const models = created.models as Record<string, unknown> | undefined;
      if (!activeModel && typeof models?.currentModelId === 'string') {
        activeModel = models.currentModelId;
      }
    }

    opts.onSession?.(sessionId);

    if (opts.model) {
      try {
        await request('session/set_model', { sessionId, modelId: opts.model });
        activeModel = opts.model;
      } catch {
        try {
          await request('session/set_config_option', { sessionId, configId: 'model', value: opts.model });
          activeModel = opts.model;
        } catch {
          // Model override is best-effort; keep the session's active model.
        }
      }
    }

    if (opts.effort) {
      try {
        await request('session/set_config_option', { sessionId, configId: 'reasoning_effort', value: opts.effort });
      } catch {
        // Effort override is best-effort; not all ACP servers expose reasoning_effort.
      }
    }

    prompting = true;
    const res = await request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: opts.prompt }],
    });

    const stopReason = typeof res.stopReason === 'string' ? res.stopReason : undefined;
    return {
      sessionId,
      text: accumulated,
      stopReason,
      model: activeModel,
      cost: parseUsage(res, sessionId),
    };
  } finally {
    rl.close();
    if (!closed) {
      try { child.stdin.end(); } catch { /* ignore */ }
      const force = setTimeout(() => {
        if (!closed) {
          try { child.kill(); } catch { /* ignore */ }
        }
      }, 250);
      await exitPromise;
      clearTimeout(force);
    }
  }
}
