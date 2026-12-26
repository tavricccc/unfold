// Checks for sidecar/acp.ts: JSON extraction, streaming slice, permission guard, and mock ACP stdio roundtrip.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAuthError, decidePermission, extractJson, runAcpPrompt, streamingJsonSlice } from '../sidecar/acp.ts';

// 1. extractJson
assert.deepEqual(extractJson('{"mode":"text","text":"hi"}'), { mode: 'text', text: 'hi' });
assert.deepEqual(
  extractJson('Here is your answer:\n```json\n{"mode":"text","text":"a}b"}\n```\nDone.'),
  { mode: 'text', text: 'a}b' },
);
assert.deepEqual(
  extractJson('Sure! {"mode":"chapter","title":"T"} hope that helps'),
  { mode: 'chapter', title: 'T' },
);
assert.equal(extractJson('no json here'), undefined);
assert.equal(extractJson('   '), undefined);

// 2. streamingJsonSlice
assert.equal(streamingJsonSlice('```json\n{"mode":"text"'), '{"mode":"text"');
assert.equal(streamingJsonSlice('thinking...'), '');

// 3. decidePermission
const root = join(tmpdir(), 'unfold-acp-ref-test');
const insideFile = join(root, 'notes.md');
const outsideFile = join(tmpdir(), 'secret.txt');
const opts = [
  { optionId: 'allow', kind: 'allow_once' },
  { optionId: 'deny', kind: 'reject_once' },
];
assert.deepEqual(
  decidePermission({ kind: 'read', locations: [{ path: insideFile }] }, opts, [root]),
  { outcome: { outcome: 'selected', optionId: 'allow' }, readPath: insideFile },
);
assert.deepEqual(
  decidePermission({ kind: 'read', locations: [{ path: outsideFile }] }, opts, [root]),
  { outcome: { outcome: 'selected', optionId: 'deny' } },
);
assert.deepEqual(
  decidePermission({ kind: 'write', locations: [{ path: insideFile }] }, opts, [root]),
  { outcome: { outcome: 'selected', optionId: 'deny' } },
);
assert.deepEqual(
  decidePermission({ kind: 'read', locations: [{ path: insideFile }] }, opts, []),
  { outcome: { outcome: 'selected', optionId: 'deny' } },
);

// 4. End-to-end JSON-RPC roundtrip against a mock ACP stdio server
const dir = mkdtempSync(join(tmpdir(), 'unfold-acp-mock-'));
const serverPath = join(dir, 'mock-acp.ts');
writeFileSync(serverPath, `
import { createInterface } from 'node:readline';
const mode = process.env.MOCK_ACP_MODE || 'ok';
const rl = createInterface({ input: process.stdin });
const send = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\\n');
let reqId = 100;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'mock', version: '1.0' } } });
  } else if (msg.method === 'session/new') {
    if (mode === 'auth-error') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-123', models: { currentModelId: 'mock-default' } } });
    }
  } else if (msg.method === 'session/resume') {
    if (mode === 'load-replay') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'resume not supported' } });
    } else if (mode === 'resume-fail') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: 'session not found' } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId } });
    }
  } else if (msg.method === 'session/load') {
    if (mode === 'load-replay') {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"mode":"text","text":"stale-history"}' } } } });
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: 'session not found' } });
    }
  } else if (msg.method === 'session/set_model') {
    if (mode === 'config-option') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'use set_config_option' } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  } else if (msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { configId: msg.params.configId, value: msg.params.value } });
  } else if (msg.method === 'session/prompt') {
    send({ jsonrpc: '2.0', id: ++reqId, method: 'session/request_permission', params: {
      sessionId: 'sess-123',
      toolCall: { kind: 'read', locations: [{ path: ${JSON.stringify(insideFile)} }] },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    }});
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\`\`\`json\\n{"mode":"text",' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-123', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '"text":"ok"}\\n\`\`\`' } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 20 } } });
  }
});
`);

try {
  let seenSid = '';
  const reads: string[] = [];
  const res = await runAcpPrompt({
    binary: process.execPath,
    args: [serverPath],
    cwd: dir,
    refs: [root],
    model: 'mock-pro',
    prompt: 'hello',
    onSession: (id) => { seenSid = id; },
    onRead: (p) => reads.push(p),
  });
  assert.equal(seenSid, 'sess-123');
  assert.equal(res.sessionId, 'sess-123');
  assert.equal(res.model, 'mock-pro');
  assert.equal(res.cost.input, 10);
  assert.equal(res.cost.output, 20);
  assert.deepEqual(extractJson(res.text), { mode: 'text', text: 'ok' });
  assert.deepEqual(reads, [insideFile]);

  // Verify auth error maps to AcpAuthError
  process.env.MOCK_ACP_MODE = 'auth-error';
  await assert.rejects(
    () => runAcpPrompt({ binary: process.execPath, args: [serverPath], cwd: dir, prompt: 'hello' }),
    (err) => err instanceof AcpAuthError,
  );

  // Verify session/load history replay does not pollute current turn output
  process.env.MOCK_ACP_MODE = 'load-replay';
  const replayed = await runAcpPrompt({
    binary: process.execPath,
    args: [serverPath],
    cwd: dir,
    resume: 'sess-123',
    prompt: 'follow-up',
  });
  assert.deepEqual(extractJson(replayed.text), { mode: 'text', text: 'ok' });

  // Verify failed resume throws instead of silently starting a blank session without system prompt
  process.env.MOCK_ACP_MODE = 'resume-fail';
  await assert.rejects(
    () => runAcpPrompt({ binary: process.execPath, args: [serverPath], cwd: dir, resume: 'missing', prompt: 'follow-up' }),
    /session not found/,
  );

  // Verify set_config_option fallback (codex-acp style model + reasoning_effort)
  process.env.MOCK_ACP_MODE = 'config-option';
  const cfg = await runAcpPrompt({
    label: 'codex-acp',
    binary: process.execPath,
    args: [serverPath],
    cwd: dir,
    model: 'gpt-5.4',
    effort: 'high',
    prompt: 'hello',
  });
  assert.equal(cfg.model, 'gpt-5.4');
  assert.deepEqual(extractJson(cfg.text), { mode: 'text', text: 'ok' });
  delete process.env.MOCK_ACP_MODE;
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

console.log('acp checks ok');
