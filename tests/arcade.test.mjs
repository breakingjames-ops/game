import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const catalog = readFileSync(new URL('../arcade/index.html', import.meta.url), 'utf8');
const game = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const links = new Map([
  ['astralis', 'astralis-gravity-sandbox'],
  ['coin-collector', 'coin-collector-103'],
  ['physarum', 'physarum-slime-mold'],
]);

function card(id) {
  const match = catalog.match(new RegExp(`<article[^>]*data-game="${id}"[^>]*>[\\s\\S]*?</article>`));
  assert.ok(match, `catalog has a ${id} card`);
  return match[0];
}

test('the catalog has one direct Cloudflare link for each verified title', () => {
  for (const [id, worker] of links) {
    const hrefs = Array.from(card(id).matchAll(/<a\b[^>]*\bhref="([^"]+)"/g), match => match[1]);
    assert.deepEqual(hrefs, [`https://${worker}.domsic-family-preview.workers.dev/`]);
  }
});

test('the repository still contains the original titled Astralis game', () => {
  assert.match(game, /<title>Astralis \| N-Body Orbital Gravity/);
});

test('Block Jumper is pending without an interactive element or runtime probe', () => {
  const pending = card('block-jumper');
  assert.match(pending, /data-state="pending"/);
  assert.match(pending, /awaiting the original build/i);
  assert.doesNotMatch(pending, /<(a|button|input|select|textarea|form)\b/i);
  assert.doesNotMatch(catalog, /<script\b/i);
});

test('the Cloudflare module serves the catalog and stylesheet without a catch-all', async () => {
  const builder = fileURLToPath(new URL('../tools/build-arcade-worker.mjs', import.meta.url));
  const source = execFileSync(process.execPath, [builder]);
  const { default: worker } = await import('data:text/javascript;base64,' + source.toString('base64'));
  const url = 'https://example.com';
  const root = worker.fetch(new Request(url));
  assert.equal(root.status, 200);
  assert.equal(await root.text(), catalog);
  assert.match(worker.fetch(new Request(url + '/styles.css')).headers.get('content-type'), /^text\/css/);
  assert.equal(worker.fetch(new Request(url + '/games/block-jumper/')).status, 404);
  assert.equal(worker.fetch(new Request(url, { method: 'POST' })).status, 405);
  assert.equal(await worker.fetch(new Request(url, { method: 'HEAD' })).text(), '');
});
