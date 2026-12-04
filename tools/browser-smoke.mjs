import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [chrome, html, scratch] = process.argv.slice(2);
const profile = await mkdtemp(join(resolve(scratch), 'astralis-browser-'));
const start = performance.now();
const child = spawn(chrome, [
  '--headless=new', '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--no-first-run', '--proxy-server=http://127.0.0.1:1', '--remote-debugging-port=0', '--window-size=1280,720',
  `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
const stopped = once(child, 'close');

async function waitFor(read, description) {
  const limit = performance.now() + 10000;
  while (performance.now() < limit) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw Error(`Timed out waiting for ${description}`);
}

let socket;
try {
  const port = await waitFor(async () => {
    const data = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return data.split(/\r?\n/)[0];
  }, 'browser launch');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const awaiting = new Map();
  const pageErrors = [];
  let counter = 0;
  socket.addEventListener('message', event => {
    const m = JSON.parse(event.data);
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.text);
    if (!awaiting.has(m.id)) return;
    const { resolve, reject, timer } = awaiting.get(m.id);
    awaiting.delete(m.id);
    clearTimeout(timer);
    if (m.error) reject(Error(m.error.message));
    else resolve(m.result);
  });
  function send(method, params = {}) {
    const id = ++counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { awaiting.delete(id); reject(Error(`Browser command timed out: ${method}`)); }, 3500);
      awaiting.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function browserValue(expression) {
    const data = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (data.exceptionDetails) throw Error(data.exceptionDetails.text);
    return data.result.value;
  }
  await send('Runtime.enable');
  await send('Page.navigate', { url: pathToFileURL(resolve(html)).href });
  const state = () => browserValue(`(() => {
    const canvas = document.querySelector('#canvas');
    const count = +document.querySelector('#stat-bodies')?.textContent;
    const fps = +document.querySelector('#stat-fps')?.textContent;
    if (!canvas || !count || !fps) return false;
    return { bodies: count, fps, width: canvas.width, height: canvas.height };
  })()`);
  await waitFor(state, 'the default binary preset and canvas');
  await delay(1100);
  const binary = await state();
  assert.equal(binary.bodies, 3);
  assert.ok(binary.width > 0 && binary.height > 0);
  await browserValue(`(() => { const preset = document.querySelector('#preset-select'); preset.value = 'chaos'; preset.dispatchEvent(new Event('change')); })()`);
  await waitFor(async () => {
    const result = await state();
    return result && result.bodies > binary.bodies && result;
  }, 'the larger chaos preset');
  await delay(1100);
  const chaos = await state();
  assert.ok(chaos.bodies > binary.bodies);
  await browserValue(`document.querySelector('#btn-pause').click()`);
  assert.equal(await browserValue(`document.querySelector('#btn-pause').textContent.trim()`), 'Play');
  await browserValue(`document.querySelector('#btn-pause').click()`);
  assert.equal(await browserValue(`document.querySelector('#btn-pause').textContent.trim()`), 'Pause');
  const layouts = [];
  for (const [width, height] of [[320, 568], [390, 844], [720, 720], [1280, 720]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const layout = await waitFor(() => browserValue(`(() => {
      if (innerWidth !== ${width} || innerHeight !== ${height}) return false;
      const controls = Array.from(document.querySelectorAll('button, select'));
      const unreachable = controls.filter(control => {
        const rect = control.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return !rect.width || !rect.height || rect.left < 0 || rect.top < 0 ||
          rect.right > innerWidth || rect.bottom > innerHeight || !control.contains(hit);
      }).map(control => control.id || control.textContent.trim());
      return { width: innerWidth, height: innerHeight, controls: controls.length, unreachable };
    })()`), `control layout at ${width}×${height}`);
    assert.ok(layout.controls >= 13);
    assert.deepEqual(layout.unreachable, [], `Unreachable controls at ${width}×${height}`);
    layouts.push(layout);
  }
  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ binary, chaos, pauseResume: 'PASS', layouts, pageErrors, elapsedMs: performance.now() - start }, null, 2));
  await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]);
} finally {
  socket?.close();
  child.kill();
  await Promise.race([stopped.catch(() => {}), delay(1000)]);
}
