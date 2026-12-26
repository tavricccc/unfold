// Checks for sidecar/codex.ts: JSONL parsing, usage mapping, resume, and auth error mapping.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractJson } from '../sidecar/acp.ts';
import { CodexAuthError, runCodexPrompt } from '../sidecar/codex.ts';

const dir = mkdtempSync(join(tmpdir(), 'unfold-codex-mock-'));
const mockPath = join(dir, 'mock-codex.ts');
writeFileSync(mockPath, `
const mode = process.env.MOCK_CODEX_MODE || 'ok';
const send = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  if (mode === 'auth-error') {
    send({ type: 'error', message: '401 Unauthorized: please run codex login' });
    send({ type: 'turn.failed', error: { message: '401 Unauthorized: please run codex login' } });
    process.exit(1);
  }
  send({ type: 'thread.started', thread_id: 'thr-456' });
  send({ type: 'turn.started' });
  send({ type: 'item.started', item: { id: 'i0', type: 'web_search' } });
  send({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: JSON.stringify({ mode: 'text', text: 'got:' + input.trim() }) } });
  send({ type: 'turn.completed', usage: { input_tokens: 120, cached_input_tokens: 40, cache_write_input_tokens: 0, output_tokens: 25 } });
});
`);

try {
  let seenSid = '';
  const phases: string[] = [];
  const res = await runCodexPrompt({
    binary: process.execPath,
    args: [mockPath],
    cwd: dir,
    model: 'gpt-5.4',
    prompt: 'hello codex',
    onSession: (id) => { seenSid = id; },
    onPhase: (p) => phases.push(p),
  });
  assert.equal(seenSid, 'thr-456');
  assert.equal(res.sessionId, 'thr-456');
  assert.equal(res.model, 'gpt-5.4');
  assert.equal(res.cost.input, 120);
  assert.equal(res.cost.cacheRead, 40);
  assert.equal(res.cost.output, 25);
  assert.deepEqual(extractJson(res.text), { mode: 'text', text: 'got:hello codex' });
  assert.equal(phases.length, 1);

  process.env.MOCK_CODEX_MODE = 'auth-error';
  await assert.rejects(
    () => runCodexPrompt({ binary: process.execPath, args: [mockPath], cwd: dir, prompt: 'hi' }),
    (err) => err instanceof CodexAuthError,
  );
  delete process.env.MOCK_CODEX_MODE;
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

console.log('codex checks ok');
