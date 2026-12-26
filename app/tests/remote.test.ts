import { describe, expect, test, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import WebSocket from 'ws';
import { createRemote, secretName } from '../electron/remote';

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length) {
    cleanup.pop()?.();
  }
});

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unfold-remote-test-'));
  const dist = path.join(dir, 'dist');
  const data = path.join(dir, 'data');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(data, 'lessons'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ version: '0.1.0-test' }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<!doctype html><html><head><title>Unfold</title></head><body>ok</body></html>',
    'utf8',
  );
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log(1);', 'utf8');
  fs.writeFileSync(
    path.join(dist, 'manifest.webmanifest'),
    JSON.stringify({ name: 'Unfold' }),
    'utf8',
  );
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, dist, data };
}

function pickPort(): number {
  return 15000 + Math.floor(Math.random() * 20000);
}

async function loginCookie(base: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: base,
    },
    body: JSON.stringify({ password }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') ?? '';
  expect(setCookie).toContain('unfold=');
  expect(setCookie).toContain('HttpOnly');
  expect(setCookie).toContain('SameSite=Strict');
  return setCookie.split(';')[0];
}

describe('remote', () => {
  test('secretName matches Rust policy', () => {
    for (const n of [
      '.env',
      '.env.local',
      'server.pem',
      'tls.key',
      'id_ed25519',
      'id_rsa.pub',
      'credentials',
      '.credentials.json',
      'vault.kdbx',
    ]) {
      expect(secretName(n)).toBe(true);
    }
    for (const n of [
      '.env.example',
      '.env.sample',
      'readme.md',
      'keyboard.ts',
      'notes.txt',
      'id_rsa_notes.md',
      'credentials.md',
    ]) {
      expect(secretName(n)).toBe(false);
    }
  });

  test('auth, origin checks, command dispatch, upload, file, browse, assets, and websocket', async () => {
    const { data, dist } = makeTempEnv();
    const port = pickPort();
    const dispatched: Array<{ cmd: string; args: any }> = [];

    const remote = createRemote(data, dist, async (cmd, args) => {
      dispatched.push({ cmd, args });
      if (cmd === 'echo') return { ok: true, args };
      throw new Error(`unknown cmd: ${cmd}`);
    });
    cleanup.push(() => remote.close());

    // Cannot enable without password
    await expect(
      remote.commands.remote_configure({ enabled: true, port, origins: [] }),
    ).rejects.toThrow('先設定密碼再開啟遠端存取');

    // Short password rejected
    await expect(remote.commands.remote_set_password({ password: 'short' })).rejects.toThrow(
      '密碼至少 8 個字元',
    );

    // Invalid port / origin rejected
    await remote.commands.remote_set_password({ password: 'correct-horse-battery' });
    await expect(
      remote.commands.remote_configure({ enabled: true, port: 80, origins: [] }),
    ).rejects.toThrow('連接埠要在 1024 到 65535 之間');
    await expect(
      remote.commands.remote_configure({
        enabled: true,
        port,
        origins: ['https://example.com/subpath'],
      }),
    ).rejects.toThrow('不是網址');

    const st = await remote.commands.remote_configure({
      enabled: true,
      port,
      origins: ['https://unfold.example.com/'],
    });
    expect(st.running).toBe(true);
    expect(st.url).toBe(`http://127.0.0.1:${port}`);
    expect(st.origins).toEqual(['https://unfold.example.com']);

    const base = st.url as string;

    // Health and unauthenticated me
    const healthRes = await fetch(`${base}/api/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(healthRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(healthRes.headers.get('cache-control')).toBe('no-store');
    expect(await healthRes.json()).toEqual({ unfold: true, version: '0.1.0-test' });

    const meUnauth = await fetch(`${base}/api/me`).then((r) => r.json());
    expect(meUnauth).toEqual({ authed: false });

    // Protected route rejects unauthenticated
    const unauthCall = await fetch(`${base}/api/call/echo`, {
      method: 'POST',
      headers: { origin: base },
    });
    expect(unauthCall.status).toBe(401);

    // SPA index.html injects remote marker + CSP + X-Frame-Options
    const indexRes = await fetch(`${base}/lessons/123`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('x-frame-options')).toBe('DENY');
    expect(indexRes.headers.get('content-security-policy')).toContain(`ws://127.0.0.1:${port}`);
    const html = await indexRes.text();
    expect(html).toContain('<head><script>window.__UNFOLD_REMOTE__=1</script>');

    // Static assets & manifest
    const jsRes = await fetch(`${base}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('cache-control')).toContain('immutable');
    const manRes = await fetch(`${base}/manifest.webmanifest`);
    expect(manRes.status).toBe(200);
    expect(manRes.headers.get('content-type')).toContain('application/manifest+json');

    // Wrong origin on login refused
    const badOriginLogin = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ password: 'correct-horse-battery' }),
    });
    expect(badOriginLogin.status).toBe(403);

    // Login succeeds and sets cookie
    const cookie = await loginCookie(base, 'correct-horse-battery');
    const meAuth = await fetch(`${base}/api/me`, { headers: { cookie } }).then((r) => r.json());
    expect(meAuth).toEqual({ authed: true });

    // Command call works & remote_* commands blocked
    const callRes = await fetch(`${base}/api/call/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, cookie },
      body: JSON.stringify({ hello: 'world' }),
    });
    expect(callRes.status).toBe(200);
    expect(await callRes.json()).toEqual({ ok: true, args: { hello: 'world' } });
    expect(dispatched.length).toBe(1);

    const blockedRemoteCmd = await fetch(`${base}/api/call/remote_status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, cookie },
      body: '{}',
    });
    expect(blockedRemoteCmd.status).toBe(403);

    // Sensitive path refused in call
    const secretCall = await fetch(`${base}/api/call/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, cookie },
      body: JSON.stringify({ path: path.join(data, '.env') }),
    });
    expect(secretCall.status).toBe(400);

    // Allowed origin from config works
    const allowedOriginCall = await fetch(`${base}/api/call/echo`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://unfold.example.com',
        cookie,
      },
      body: JSON.stringify({ from: 'tunnel' }),
    });
    expect(allowedOriginCall.status).toBe(200);

    // Raw upload + /api/file serve with sandbox CSP
    const uploadRes = await fetch(`${base}/api/upload?name=note.txt`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        origin: base,
        cookie,
      },
      body: 'hello remote',
    });
    expect(uploadRes.status).toBe(200);
    const uploaded = (await uploadRes.json()) as { path: string; name: string; kind: string };
    expect(uploaded.name).toBe('note.txt');
    expect(uploaded.kind).toBe('file');

    const fileRes = await fetch(
      `${base}/api/file?path=${encodeURIComponent(uploaded.path)}`,
      { headers: { cookie } },
    );
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get('content-security-policy')).toContain('sandbox;');
    expect(await fileRes.text()).toBe('hello remote');

    // Secret file cannot be uploaded
    const secretUpload = await fetch(`${base}/api/upload?name=.env`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        origin: base,
        cookie,
      },
      body: 'SECRET=1',
    });
    expect(secretUpload.status).toBe(400);

    // Multipart upload via busboy
    const form = new FormData();
    form.append('file', new Blob(['multipart body'], { type: 'text/plain' }), 'multi.txt');
    const mpRes = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: { origin: base, cookie },
      body: form,
    });
    expect(mpRes.status).toBe(200);
    const mpUploaded = (await mpRes.json()) as { path: string; name: string };
    expect(mpUploaded.name).toBe('multi.txt');
    expect(fs.readFileSync(mpUploaded.path, 'utf8')).toBe('multipart body');

    // Unlisted sensitive path (remote.json) refused by /api/file
    const cfgFileRes = await fetch(
      `${base}/api/file?path=${encodeURIComponent(path.join(data, 'remote.json'))}`,
      { headers: { cookie } },
    );
    expect(cfgFileRes.status).toBe(403);

    // Browse root & data dir (remote.json hidden)
    const browseRoot = await fetch(`${base}/api/browse`, { headers: { cookie } }).then((r) =>
      r.json(),
    );
    expect(browseRoot.path).toBeNull();
    expect(Array.isArray(browseRoot.entries)).toBe(true);
    const browseData = await fetch(
      `${base}/api/browse?path=${encodeURIComponent(data)}`,
      { headers: { cookie } },
    ).then((r) => r.json());
    expect(browseData.entries.some((e: { name: string }) => e.name === 'remote.json')).toBe(false);

    // WebSocket receives lesson-event only, ignores other events
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { origin: base, cookie },
    });
    const received = new Promise<string>((resolve, reject) => {
      ws.once('message', (m) => resolve(String(m)));
      ws.once('error', reject);
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    remote.broadcast('visual-trial', { ignored: true });
    remote.broadcast('lesson-event', { id: 'abc', type: 'done' });
    expect(JSON.parse(await received)).toEqual({ id: 'abc', type: 'done' });

    // Sign out all closes open sockets and invalidates cookie
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    await remote.commands.remote_sign_out_all({});
    await closed;

    const meAfterSignOut = await fetch(`${base}/api/me`, { headers: { cookie } }).then((r) =>
      r.json(),
    );
    expect(meAfterSignOut).toEqual({ authed: false });
  });

  test('rate limits repeated login failures', async () => {
    const { data, dist } = makeTempEnv();
    const port = pickPort();
    const remote = createRemote(data, dist, async () => null);
    cleanup.push(() => remote.close());

    await remote.commands.remote_set_password({ password: 'right-password-123' });
    await remote.commands.remote_configure({ enabled: true, port, origins: [] });
    const base = `http://127.0.0.1:${port}`;

    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${base}/api/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify({ password: 'wrong' }),
      });
      expect(r.status).toBe(401);
    }
    const sixth = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ password: 'right-password-123' }),
    });
    expect(sixth.status).toBe(429);
  });

  test('start restores server from saved config', async () => {
    const { data, dist } = makeTempEnv();
    const port = pickPort();
    const first = createRemote(data, dist, async () => null);
    await first.commands.remote_set_password({ password: 'persist-password' });
    await first.commands.remote_configure({ enabled: true, port, origins: [] });
    first.close();

    // Wait briefly for OS socket release
    await new Promise((r) => setTimeout(r, 150));

    const second = createRemote(data, dist, async () => null);
    cleanup.push(() => second.close());
    second.start();

    let ok = false;
    for (let i = 0; i < 20; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.status === 200) {
          ok = true;
          break;
        }
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    expect(ok).toBe(true);
  });
});
