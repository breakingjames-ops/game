// Regression checks for the static Orbit Arcade catalog. No dependencies.
// Run: node --test tests/arcade.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const catalog = read('../arcade/index.html');

/** Returns the markup of the <article> for a data-game id. */
function card(id) {
  const match = catalog.match(
    new RegExp(`<article[^>]*data-game="${id}"[^>]*>[\\s\\S]*?</article>`),
  );
  assert.ok(match, `catalog has a ${id} card`);
  return match[0];
}

test('Astralis card has one semantic Play link to exactly ../index.html', () => {
  const links = [...card('astralis').matchAll(/<a\b[^>]*>[^<]*<\/a>/g)].map((m) => m[0]);
  assert.equal(links.length, 1);
  assert.match(links[0], /\shref="\.\.\/index\.html"(\s|>)/);
  assert.match(links[0], />Play Astralis<\/a>/);
});

test('the linked Astralis game exists and keeps its original title', () => {
  assert.ok(existsSync(fileURLToPath(new URL('../index.html', import.meta.url))));
  assert.match(read('../index.html'), /<title>Astralis \| N-Body Orbital Gravity/);
});

test('Block Jumper is pending text with no interactive element', () => {
  const html = card('block-jumper');
  assert.match(html, /data-state="pending"/);
  assert.match(html, /not playable yet/i);
  assert.match(html, /awaiting its original build/i);
  assert.doesNotMatch(html, /<(a|button|input|select|textarea|form)\b/i);
  assert.doesNotMatch(html, /\b(href|onclick|tabindex)=/i);
});

test('the catalog has no runtime probe or script', () => {
  assert.doesNotMatch(catalog, /<script\b/i);
  assert.doesNotMatch(catalog, /catalog\.mjs/);
  assert.equal(existsSync(fileURLToPath(new URL('../arcade/catalog.mjs', import.meta.url))), false);
});
