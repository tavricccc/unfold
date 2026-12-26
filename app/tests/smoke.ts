import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserWindow } from 'electron';

export async function run(win: BrowserWindow, script: string) {
  const web = win.webContents;
  const js = (source: string) => web.executeJavaScript(source);
  const until = async (condition: string) => {
    const deadline = Date.now() + 12000;
    while (!await js(`Promise.resolve(${condition}).then(Boolean)`)) {
      if (Date.now() > deadline) throw new Error(condition + ' timed out: ' + await js('document.body.innerText.slice(0,500)'));
      await delay(100);
    }
  };
  assert.equal(await js('typeof require'), 'undefined');
  assert.equal(await js('typeof window.unfold?.invoke'), 'function');
  if (process.argv.includes('--contest')) {
    await until("window.unfold.invoke('list_lessons').then(a=>a.length===9)");
    await until("document.querySelector('.rowl:not(.model)')");
    await js("document.querySelector('.rowl:not(.model)').click()");
  } else {
    assert.equal(await js("window.unfold.invoke('list_lessons').then(a=>a.length)"), 0);
    await until("document.querySelector('.sample-card, .setup-act button:last-child')");
    await js("[...document.querySelectorAll('button')].find(b=>b.matches('.sample-card') || b.textContent.includes('看範例課程')).click()");
    await until("window.unfold.invoke('list_lessons').then(a=>a.length===9)");
  }
  await until("document.querySelector('iframe')");
  await delay(500);
  const frame = web.mainFrame.frames.find(f => f.url === 'about:srcdoc');
  assert.ok(frame);
  assert.equal(await frame.executeJavaScript('typeof window.unfold'), 'undefined');
  assert.ok(await frame.executeJavaScript("document.querySelector('svg, canvas') !== null"));
  const initial = await js("window.unfold.invoke('list_lessons').then(a=>a[0].step)");
  web.sendInputEvent({type:'keyDown', keyCode:'Right'});
  web.sendInputEvent({type:'keyUp', keyCode:'Right'});
  await delay(500);
  await until(`window.unfold.invoke('list_lessons').then(a=>a[0].step > ${initial})`);
  console.log('Sample playback, progress and iframe isolation passed');
  await js("window.unfold.invoke('set_settings',{settings:{theme:'dark'}})");
  assert.equal(await js("window.unfold.invoke('get_settings').then(s=>s.theme)"), 'dark');
  await win.loadURL(web.getURL());
  await until("window.unfold.invoke('list_lessons').then(a=>a.length===9)");
  const password = crypto.randomUUID();
  const port = 20000 + Math.floor(Math.random() * 20000);
  await js(`window.unfold.invoke('remote_set_password',{password:'${password}'})`);
  const config = await js(`window.unfold.invoke('remote_configure',{enabled:true,port:${port},origins:[]})`);
  const origin = config.url;
  assert.equal(origin, 'http://127.0.0.1:' + port);
  const login = await fetch(origin + '/api/login', { method: 'POST', headers: { origin }, body: JSON.stringify({ password }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const call = (cmd: string) => fetch(origin + '/api/call/' + cmd, { method: 'POST', headers: { origin, cookie }, body: '{}' });
  assert.equal((await (await call('list_lessons')).json() as unknown[]).length, 9);
  assert.equal((await call('library_status')).status, 400);
  assert.match(await (await fetch(origin)).text(), /__UNFOLD_REMOTE__/);
  await js(`window.unfold.invoke('remote_configure',{enabled:false,port:${port},origins:[]})`);
  console.log('Remote access and desktop command restrictions passed');
  const child = spawnSync(process.execPath, [script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, input: '{}\n', encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  assert.match(child.stdout, /empty question/, child.stderr);
}
