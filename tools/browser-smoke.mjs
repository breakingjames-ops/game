// Astralis browser smoke + input/layout/timing harness (KAN-15 baseline, extended for KAN-17 / Game #6).
//
//   node tools/browser-smoke.mjs <chrome.exe> <index.html> <scratch-dir>
//
// Starts headless Chrome with a throwaway profile and drives the exact local HTML file over the DevTools protocol
// using DevTools mouse, keyboard and touch events. One caveat is labelled below: window blur is
// a dispatched Event, not an OS focus change. Public game and synthetic bodies only; no network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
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

const PRESET_COUNTS = { binary: 3, solar: 5, figure8: 3, accretion: 91, chaos: 18 };
const ARCHETYPES = ['asteroid', 'rocky', 'gas', 'star', 'black_hole'];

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
  const consoleErrors = [];
  let counter = 0;
  socket.addEventListener('message', event => {
    const m = JSON.parse(event.data);
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      pageErrors.push(d.exception?.description ?? d.text);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
    }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleErrors.push(m.params.entry.text);
    if (!awaiting.has(m.id)) return;
    const { resolve, reject, timer } = awaiting.get(m.id);
    awaiting.delete(m.id);
    clearTimeout(timer);
    if (m.error) reject(Error(m.error.message));
    else resolve(m.result);
  });
  function send(method, params = {}, timeoutMs = 3500) {
    const id = ++counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { awaiting.delete(id); reject(Error(`Browser command timed out: ${method}`)); }, timeoutMs);
      awaiting.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function browserValue(expression, { awaitPromise = false, timeoutMs } = {}) {
    const data = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise }, timeoutMs);
    if (data.exceptionDetails) throw Error(data.exceptionDetails.exception?.description ?? data.exceptionDetails.text);
    return data.result.value;
  }
  await send('Runtime.enable');
  await send('Log.enable');
  // Make document.hasFocus() true so real key events reach the page like a focused window.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const version = await send('Browser.getVersion');

  /* ---- real input helpers ---- */
  const mouse = (type, x, y, button = 'none', buttons = 0) => send('Input.dispatchMouseEvent', {
    type, x, y, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1,
  });
  const wheel = (x, y, deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  async function key(k, code, vk, { text, repeat = false } = {}) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text, autoRepeat: repeat });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  }
  const space = opts => key(' ', 'Space', 32, { text: ' ', ...opts });
  const escape = () => key('Escape', 'Escape', 27);
  const enter = () => key('Enter', 'Enter', 13, { text: '\r' });
  const arrowDown = () => key('ArrowDown', 'ArrowDown', 40);
  const centerOf = selector => browserValue(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
  })()`);
  async function click(selector) {
    const { x, y, hit } = await centerOf(selector);
    assert.ok(hit, `${selector} is covered at its center`);
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, 'left', 1);
    await mouse('mouseReleased', x, y, 'left', 0);
  }
  const page = expression => browserValue(expression);
  const hudHasInk = () => page(`(() => {
    const c = document.querySelector('#hud');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
    return false;
  })()`);
  const nextFrames = () => delay(80);
  const setPreset = value => page(`(() => {
    const p = document.querySelector('#preset-select'); p.value = ${JSON.stringify(value)};
    p.dispatchEvent(new Event('change')); return bodies.length;
  })()`);
  const bodyCount = () => page('bodies.length');

  await send('Page.navigate', { url: pathToFileURL(resolve(html)).href });
  const state = () => browserValue(`(() => {
    const canvas = document.querySelector('#canvas');
    const count = +document.querySelector('#stat-bodies')?.textContent;
    const fps = +document.querySelector('#stat-fps')?.textContent;
    if (!canvas || !count || !fps) return false;
    return { bodies: count, fps, width: canvas.width, height: canvas.height };
  })()`);
  await waitFor(state, 'the default binary preset and canvas');
  const { root: accessRoot } = await send('DOM.getDocument');
  async function assertPressed(selector, expected) {
    const observed = await page(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      return [button.getAttribute('aria-pressed'), button.classList.contains('active')];
    })()`);
    assert.deepEqual(observed, [String(expected), expected], 'Pressed state for ' + selector);
    const { nodeId } = await send('DOM.querySelector', { nodeId: accessRoot.nodeId, selector });
    const { nodes: [control] } = await send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    assert.equal(control.role.value, 'button', 'Accessible role for ' + selector);
    const pressed = control.properties.find(property => property.name === 'pressed');
    assert.equal(String(pressed?.value?.value), String(expected), 'Accessible pressed state for ' + selector);
  }
  for (const [selector, initial] of [
    ['#btn-merge', true], ['#btn-shatter', false],
    ['#btn-grid', true], ['#btn-trails', true], ['#btn-audio', false]
  ]) await assertPressed(selector, initial);
  for (const type of ARCHETYPES) {
    await assertPressed('.archetype-btn[data-type="' + type + '"]', type === 'asteroid');
  }

  await page("document.querySelector('#btn-shatter').focus()");
  await enter();
  await assertPressed('#btn-shatter', true);
  await assertPressed('#btn-merge', false);
  await click('#btn-merge');
  await assertPressed('#btn-merge', true);
  await assertPressed('#btn-shatter', false);
  await page("document.querySelector('#btn-grid').focus()");
  await space();
  await assertPressed('#btn-grid', false);
  await space();
  await assertPressed('#btn-grid', true);

  await click('.archetype-btn[data-type="rocky"] .dot');
  for (const type of ARCHETYPES) {
    await assertPressed('.archetype-btn[data-type="' + type + '"]', type === 'rocky');
  }
  await page("document.querySelector('.archetype-btn[data-type=asteroid]').focus()");
  await enter();
  await assertPressed('.archetype-btn[data-type="asteroid"]', true);
  await assertPressed('.archetype-btn[data-type="rocky"]', false);
  for (const [selector, initial] of [
    ['#btn-grid', true], ['#btn-trails', true], ['#btn-audio', false]
  ]) {
    await click(selector);
    await assertPressed(selector, !initial);
    await click(selector);
    await assertPressed(selector, initial);
  }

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

  /* ---- layouts, window sizes and resize ---- */
  async function layoutAt(width, height, { help = false } = {}) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await waitFor(() => browserValue(`(() => {
      const canvas = document.querySelector('#canvas');
      return innerWidth === ${width} && innerHeight === ${height} &&
        canvas.width === ${width} && canvas.height === ${height};
    })()`), `viewport and resized canvas ${width}×${height}`);
    if (help) await page(`document.querySelector('#btn-help').click()`);
    const layout = await page(`(() => {
      const controls = Array.from(document.querySelectorAll('button, select')).filter(c => !c.closest('[hidden]'));
      const unreachable = controls.filter(control => {
        const rect = control.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return !rect.width || !rect.height || rect.left < 0 || rect.top < 0 ||
          rect.right > innerWidth || rect.bottom > innerHeight || !control.contains(hit);
      }).map(control => control.id || control.textContent.trim());
      const canvas = document.querySelector('#canvas');
      return { width: innerWidth, height: innerHeight, help: ${help}, controls: controls.length, unreachable,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
        canvasMatchesWindow: canvas.width === innerWidth && canvas.height === innerHeight };
    })()`);
    if (help) await page(`document.querySelector('#btn-help').click()`);
    assert.ok(layout.controls >= (help ? 15 : 14), `control count at ${width}×${height}`);
    assert.deepEqual(layout.unreachable, [], `Unreachable controls at ${width}×${height}${help ? ' with help open' : ''}`);
    assert.equal(layout.horizontalOverflow, false, `horizontal overflow at ${width}×${height}`);
    assert.ok(layout.canvasMatchesWindow, `canvas size follows window at ${width}×${height}`);
    return layout;
  }

  // Input scenarios run at 1280×720 on a freshly loaded Binary preset.
  await layoutAt(1280, 720);
  await setPreset('binary');
  const input = {};

  // 1. Left-press on empty canvas, blur away, return and release: no launch, preview clears, fresh drag launches one body.
  await mouse('mouseMoved', 640, 160);
  await mouse('mousePressed', 640, 160, 'left', 1);
  await mouse('mouseMoved', 600, 170, 'left', 1);
  await nextFrames();
  assert.equal(await page('state.isDragging'), true);
  assert.equal(await hudHasInk(), true, 'launch preview should be visible during a drag');
  // Labelled caveat: this is a dispatched blur event, not a real OS focus change.
  await page(`window.dispatchEvent(new Event('blur'))`);
  await nextFrames();
  assert.equal(await page('state.isDragging'), false);
  assert.equal(await hudHasInk(), false, 'preview clears on blur');
  await mouse('mouseReleased', 600, 170, 'left', 0);
  assert.equal(await bodyCount(), 3, 'release after blur must not launch');
  await mouse('mousePressed', 640, 160, 'left', 1);
  await mouse('mouseMoved', 620, 170, 'left', 1);
  await mouse('mouseReleased', 620, 170, 'left', 0);
  assert.equal(await bodyCount(), 4, 'fresh drag launches exactly one body');
  input.blurCancel = 'PASS (synthetic blur event)';

  // 2. Escape cancels an in-progress launch; the later release adds nothing.
  await mouse('mousePressed', 700, 160, 'left', 1);
  await mouse('mouseMoved', 680, 170, 'left', 1);
  await escape();
  await nextFrames();
  assert.equal(await page('state.isDragging'), false);
  assert.equal(await hudHasInk(), false);
  await mouse('mouseReleased', 680, 170, 'left', 0);
  assert.equal(await bodyCount(), 4);
  input.escapeCancelsLaunch = 'PASS';

  // 3. Right-drag pans, wheel zooms; neither is affected by menu activity and menus do not affect the canvas.
  const cam0 = await page('({ x: state.camera.x, y: state.camera.y, zoom: state.camera.zoom })');
  await mouse('mousePressed', 500, 300, 'right', 2);
  await mouse('mouseMoved', 560, 340, 'right', 2);
  const cam1 = await page('({ x: state.camera.x, y: state.camera.y })');
  assert.equal(cam1.x, cam0.x + 60);
  assert.equal(cam1.y, cam0.y + 40);
  await escape();
  await mouse('mouseMoved', 600, 340, 'right', 2);
  assert.equal((await page('state.camera.x')), cam1.x, 'Escape stops an in-progress pan');
  await mouse('mouseReleased', 600, 340, 'right', 0);
  await wheel(500, 300, -100);
  const zoomIn = await page('state.camera.zoom');
  assert.ok(zoomIn > cam0.zoom, 'wheel over canvas zooms in');
  const menu = await centerOf('#controls');
  await wheel(menu.x, menu.y, -100);
  assert.equal(await page('state.camera.zoom'), zoomIn, 'wheel over a menu leaves the canvas alone');
  const camBefore = await page('({ x: state.camera.x, y: state.camera.y })');
  await mouse('mousePressed', menu.x, menu.y, 'right', 2);
  await mouse('mouseMoved', menu.x + 40, menu.y - 20, 'right', 2);
  await mouse('mouseReleased', menu.x + 40, menu.y - 20, 'right', 0);
  assert.deepEqual(await page('({ x: state.camera.x, y: state.camera.y })'), camBefore, 'right-drag on a menu does not pan');
  await mouse('mousePressed', menu.x, menu.y, 'left', 1);
  assert.equal(await page('state.isDragging'), false, 'press on a menu does not start a launch');
  await mouse('mouseReleased', menu.x, menu.y, 'left', 0);
  await page('state.camera.zoom = 1; state.camera.x = canvas.width / 2; state.camera.y = canvas.height / 2;');
  input.panZoomAndMenuIsolation = 'PASS';

  // 4. Keyboard on focusable controls keeps native behavior; Space from the canvas toggles pause once.
  const paused = () => page('state.paused');
  await page(`document.querySelector('#btn-grid').focus()`);
  const grid0 = await page('state.showGrid');
  await space();
  assert.equal(await page('state.showGrid'), !grid0, 'Space on a focused button presses it once');
  assert.equal(await paused(), false, 'Space on a focused button does not pause');
  await page(`document.querySelector('#btn-trails').focus()`);
  const trails0 = await page('state.showTrails');
  await enter();
  assert.equal(await page('state.showTrails'), !trails0, 'Enter on a focused button presses it once');
  await page(`document.querySelector('#preset-select').focus()`);
  await arrowDown();
  assert.equal(await page(`document.querySelector('#preset-select').value`), 'solar', 'ArrowDown works on the focused preset menu');
  assert.equal(await bodyCount(), PRESET_COUNTS.solar);
  assert.equal(await paused(), false);
  await page(`document.querySelector('#canvas').focus()`);
  await space();
  assert.equal(await paused(), true, 'Space from the canvas pauses once');
  await space({ repeat: true });
  assert.equal(await paused(), true, 'a held Space does not repeat-toggle');
  await space();
  assert.equal(await paused(), false);
  input.keyboard = 'PASS';

  // 5. Help opens, Escape closes it and returns focus to its button.
  await click('#btn-help');
  assert.equal(await page(`document.querySelector('#help-panel').hidden`), false);
  assert.equal(await page(`document.querySelector('#btn-help').getAttribute('aria-expanded')`), 'true');
  await escape();
  assert.equal(await page(`document.querySelector('#help-panel').hidden`), true);
  assert.equal(await page('document.activeElement.id'), 'btn-help');
  input.help = 'PASS';
  await setPreset('binary');

  /* ---- each preset and each button, with real clicks ---- */
  const presets = {};
  for (const [name, expected] of Object.entries(PRESET_COUNTS)) {
    assert.equal(await setPreset(name), expected, `${name} body count`);
    await delay(150);
    presets[name] = { initial: expected, after150ms: await bodyCount() };
    assert.ok(presets[name].after150ms >= 1 && presets[name].after150ms <= expected);
  }
  await setPreset('binary');
  const buttons = { accessibility: 'PASS' };
  await click('#btn-pause'); assert.equal(await paused(), true);
  await click('#btn-pause'); assert.equal(await paused(), false); buttons.pause = 'PASS';
  await click('#btn-shatter'); assert.equal(await page('state.collisionMode'), 'shatter');
  await click('#btn-merge'); assert.equal(await page('state.collisionMode'), 'merge'); buttons.collisions = 'PASS';
  await click('#btn-grid'); const gridNow = await page('state.showGrid');
  await click('#btn-grid'); assert.equal(await page('state.showGrid'), !gridNow); buttons.grid = 'PASS';
  await click('#btn-trails'); const trailsNow = await page('state.showTrails');
  await click('#btn-trails'); assert.equal(await page('state.showTrails'), !trailsNow); buttons.trails = 'PASS';
  await click('#btn-audio'); assert.equal(await page('state.audioEnabled'), true);
  await click('#btn-audio'); assert.equal(await page('state.audioEnabled'), false); buttons.audio = 'PASS';
  for (const type of ARCHETYPES) {
    await click(`.archetype-btn[data-type="${type}"]`);
    assert.equal(await page('state.selectedArchetype'), type);
  }
  buttons.archetypes = 'PASS';
  await click('#btn-clear'); assert.equal(await bodyCount(), 0); buttons.clear = 'PASS';
  await setPreset('binary');

  /* ---- steady frame timing (RAF intervals) and body counts; no thresholds asserted, report only ---- */
  async function sampleFrames(label, setup, ms = 2000) {
    const bodiesAtStart = await page(setup);
    await delay(300);
    const stamps = await browserValue(`new Promise(resolve => {
      const t = [];
      (function frame(now) { t.push(now); if (now - t[0] < ${ms}) requestAnimationFrame(frame); else resolve(t); })(performance.now());
    })`, { awaitPromise: true, timeoutMs: ms + 2500 });
    const intervals = stamps.slice(1).map((v, i) => v - stamps[i]).sort((a, b) => a - b);
    const at = q => intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * q))];
    const result = {
      label, bodiesAtStart, bodiesAtEnd: await bodyCount(), frames: intervals.length,
      meanFps: +(1000 * intervals.length / (stamps.at(-1) - stamps[0])).toFixed(1),
      medianMs: +at(0.5).toFixed(2), p95Ms: +at(0.95).toFixed(2), maxMs: +intervals.at(-1).toFixed(2),
      displayedFps: await page(`+document.querySelector('#stat-fps').textContent`),
    };
    assert.ok(result.frames > 5 && Number.isFinite(result.meanFps), `${label}: RAF samples collected`);
    return result;
  }
  const timing = [
    await sampleFrames('binary', `loadPreset('binary'); bodies.length`),
    await sampleFrames('chaos', `loadPreset('chaos'); bodies.length`),
    await sampleFrames('synthetic-stress-150', `(() => {
      loadPreset('accretion');
      for (let i = 0; i < 59; i++) {
        const a = (i / 59) * Math.PI * 2, r = 400 + i * 3;
        bodies.push({ id: 1000 + i, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: -Math.sin(a) * 5, vy: Math.cos(a) * 5,
          mass: 0.2, radius: 2, color: '#e2e8f0', type: 'asteroid', trail: [] });
      }
      return bodies.length;
    })()`),
  ];
  await setPreset('binary');

  const layouts = [];
  const sizes = [[1366, 768], [1280, 720], [1280, 800], [1024, 600], [800, 480], [720, 720], [640, 360], [320, 568], [360, 640], [390, 844],
    [760, 720], [1100, 720]]; // 760 and 1100 px added for Game #2; each runs with help closed and open below.
  for (const [width, height] of sizes) {
    layouts.push(await layoutAt(width, height));
    layouts.push(await layoutAt(width, height, { help: true }));
  }
  // Evidence summary for the Game #2 widths: layoutAt already asserted these, so a covered control would have thrown.
  const game2Widths = [760, 1100].map(width => {
    const rows = layouts.filter(layout => layout.width === width);
    assert.deepEqual(rows.map(row => row.help), [false, true], `${width}px ran with help closed and open`);
    return {
      width, height: rows[0].height, helpStates: rows.map(row => row.help ? 'open' : 'closed'),
      controls: rows.map(row => row.controls),
      coveredControls: rows.reduce((total, row) => total + row.unreachable.length, 0),
      canvasMatchesWindow: rows.every(row => row.canvasMatchesWindow),
    };
  });
  assert.ok(game2Widths.every(row => row.coveredControls === 0), 'zero covered controls at 760 and 1100 px');

  // Keep the seven phone-width touch cases from the original narrow-layout draft (Game #3).
  const touchLayouts = [];
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  async function tap(selector) {
    const { x, y, hit } = await centerOf(selector);
    assert.ok(hit, `${selector} is covered at its touch target`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [601, 720], [641, 720], [681, 720], [720, 720]]) {
    await layoutAt(width, height);
    await tap('#btn-shatter');
    assert.equal(await page('state.collisionMode'), 'shatter', `collision mode at ${width}px`);
    await tap('.archetype-btn[data-type="rocky"]');
    assert.equal(await page('state.selectedArchetype'), 'rocky', `archetype at ${width}px`);
    const wasPaused = await paused();
    await tap('#btn-pause');
    assert.equal(await paused(), !wasPaused, `pause at ${width}px`);
    await tap('#btn-pause');
    assert.equal(await paused(), wasPaused, `resume at ${width}px`);
    await tap('#btn-merge');
    assert.equal(await page('state.collisionMode'), 'merge', `collision reset at ${width}px`);
    await tap('.archetype-btn[data-type="asteroid"]');
    assert.equal(await page('state.selectedArchetype'), 'asteroid', `archetype reset at ${width}px`);
    assert.equal(await page("document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.id"), 'canvas');
    touchLayouts.push({ width, height, result: 'PASS' });
  }
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });

  // Resize round trip: layout stays reachable, canvas follows, the body count is preserved and a drag in flight is dropped.
  await layoutAt(1280, 720);
  const resize = [];
  const bodiesBeforeResize = await bodyCount();
  await mouse('mousePressed', 640, 160, 'left', 1);
  assert.equal(await page('state.isDragging'), true);
  for (const [width, height] of [[390, 844], [1280, 720], [1024, 600]]) {
    const layout = await layoutAt(width, height);
    assert.equal(await page('state.isDragging'), false, 'resize drops an in-flight drag');
    resize.push({ width, height, controls: layout.controls });
  }
  await mouse('mouseReleased', 600, 160, 'left', 0);
  assert.equal(await bodyCount(), bodiesBeforeResize, 'resize and late release do not change the body count');

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);
  console.log(JSON.stringify({
    environment: {
      chrome: version.product, userAgent: version.userAgent, host: `${os.platform()} ${os.release()} ${os.arch()}`,
      cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, node: process.version, headless: 'new',
    },
    binary, chaos, pauseResume: 'PASS', input, presets, buttons, timing, resize, layouts, game2Widths, touchLayouts, pageErrors, consoleErrors,
    notChecked: ['physical Chromebook hardware or touchpad', 'real OS-level window blur', 'hosted Pages release'],
    elapsedMs: performance.now() - start,
  }, null, 2));
  await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]);
} finally {
  socket?.close();
  child.kill();
  await Promise.race([stopped.catch(() => {}), delay(1000)]);
}
