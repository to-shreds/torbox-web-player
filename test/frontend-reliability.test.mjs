import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PlaybackPreparationCache } from '../public/playback-lifecycle.js';
import { applySourceMemory, rememberSourceSuccess, sourceMemory } from '../public/source-memory.js';
import { createRequestWindow, WARM_PREPARE_CEILING } from '../public/discover.js';

const KEY = 'torbox-source-memory-v1';
const read = file => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function memoryStore(initial = {}) {
  const values = new Map(Object.entries(initial)); let reads = 0;
  return {
    values, get reads() { return reads; },
    getItem: key => { reads++; return values.has(key) ? values.get(key) : null; },
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => values.delete(key)
  };
}

test('a full preparation cache evicts idle rows before one a Play is waiting on', async () => {
  const cache = new PlaybackPreparationCache({ maxEntries: 2 }), wanted = deferred(), controller = new AbortController();
  let wantedSignal;
  const play = cache.get('chosen', signal => { wantedSignal = signal; return wanted.promise; }, { signal: controller.signal });
  await cache.get('warm-1', () => 'one');
  await cache.get('warm-2', () => 'two'); // at capacity: the idle warm-1 goes, not the awaited Play
  assert.equal(wantedSignal.aborted, false);
  assert.ok(cache.rows.has('chosen'));
  assert.ok(!cache.rows.has('warm-1'));
  wanted.resolve('ready');
  assert.equal(await play, 'ready');
});

test('a preparation cache whose rows are all awaited still makes room', async () => {
  const cache = new PlaybackPreparationCache({ maxEntries: 1 }), first = deferred(), controller = new AbortController();
  const waiting = cache.get('first', () => first.promise, { signal: controller.signal });
  await Promise.resolve();
  assert.equal(await cache.get('second', () => 'second'), 'second');
  assert.equal(cache.rows.size, 1);
  first.resolve('late');
  await assert.rejects(waiting, error => error.name === 'AbortError');
});

test('source memory is read from storage once per source list', () => {
  const titles = { 'movie:tt0000001': { quality: '', sources: { ['a'.repeat(40)]: { hash: 'a'.repeat(40), successes: 2, updatedAt: 1 } } } };
  const store = memoryStore({ [KEY]: JSON.stringify({ titles }) });
  const sources = Array.from({ length: 50 }, (_, n) => ({ hash: n ? n.toString(16).padStart(40, '0') : 'a'.repeat(40) }));
  const ranked = applySourceMemory({ type: 'movie', id: 'tt0000001' }, sources, store);
  assert.equal(store.reads, 1);
  assert.equal(ranked[0].memoryBonus > 0, true);
  assert.equal(ranked.slice(1).every(row => row.memoryBonus === 0), true);
});

test('saved source memory is bounded to the most recently used titles and sources', () => {
  const titles = {};
  for (let n = 0; n < 450; n++) titles[`movie:tt${String(n).padStart(7, '0')}`] = { quality: '', updatedAt: n + 1, sources: {} };
  // A title saved before rows carried their own timestamp is ranked by its newest source.
  titles['movie:tt9999999'] = { quality: '', sources: { ['f'.repeat(40)]: { hash: 'f'.repeat(40), successes: 1, updatedAt: 10_000 } } };
  const busy = { quality: '', updatedAt: 5_000, sources: {} };
  for (let n = 0; n < 60; n++) { const hash = n.toString(16).padStart(40, '0'); busy.sources[hash] = { hash, successes: 1, updatedAt: n + 1 }; }
  titles['movie:tt8888888'] = busy;
  const store = memoryStore({ [KEY]: JSON.stringify({ titles }) });
  const target = { type: 'movie', id: 'tt7777777' };
  assert.equal(rememberSourceSuccess(target, { hash: 'e'.repeat(40) }, store), true);
  const saved = JSON.parse(store.values.get(KEY));
  assert.equal(Object.keys(saved.titles).length, 400);
  assert.ok(saved.titles['movie:tt7777777'], 'the title just used is kept');
  assert.ok(saved.titles['movie:tt9999999'], 'a legacy row with a recent source is kept');
  assert.ok(!saved.titles['movie:tt0000000'], 'the least recently used title is dropped');
  assert.equal(Object.keys(saved.titles['movie:tt8888888'].sources).length, 40);
  assert.ok(saved.titles['movie:tt8888888'].sources[(59).toString(16).padStart(40, '0')]);
  assert.ok(!saved.titles['movie:tt8888888'].sources[(0).toString(16).padStart(40, '0')]);
  assert.equal(sourceMemory(target, { hash: 'e'.repeat(40) }, store).successes, 1);
});

test('warm-ups stop while recent preparation requests approach the server limit', () => {
  let now = 0;
  const window = createRequestWindow({ now: () => now });
  assert.ok(WARM_PREPARE_CEILING >= 1 && WARM_PREPARE_CEILING < 8, 'leave room under the 8-per-minute server limit');
  for (let n = 0; n < WARM_PREPARE_CEILING; n++) window.note();
  assert.equal(window.count(), WARM_PREPARE_CEILING);
  now = 59_999;
  assert.equal(window.count(), WARM_PREPARE_CEILING);
  now = 60_000;
  assert.equal(window.count(), 0);
});

test('service worker shell lists the exact module URLs that pages import', async () => {
  const sw = await read('sw.js');
  const constants = Object.fromEntries([...sw.matchAll(/const (\w+)='([^']+)';/g)].map(match => [match[1], match[2]]));
  const shell = new Set([...sw.matchAll(/[`'](\.\/[^`']+)[`']/g)].map(match => match[1].replace(/\$\{(\w+)\}/g, (_, name) => constants[name])));
  const names = new Map([...shell].map(url => [url.split('?')[0], url]));
  const files = (await readdir(new URL('../public/', import.meta.url))).filter(file => file.endsWith('.js'));
  let checked = 0;
  for (const file of files) {
    const js = await read(file);
    for (const match of js.matchAll(/(?:from |import\()\s*['`](\.\/[^'`?]+\.js)(\?v=[^'`]+)?['`]/g)) {
      const listed = names.get(match[1]);
      if (!listed || !match[2]) continue;
      const imported = match[1] + match[2].replace(/\$\{(\w+)\}/g, (_, name) => constants[name] ?? `\${${name}}`);
      if (imported.includes('${')) continue; // a token from the importing module's own constants
      assert.equal(listed, imported, `${file} imports ${imported} but the service worker caches ${listed}`);
      checked++;
    }
  }
  assert.ok(checked > 20, `checked ${checked} imports`);
});

test('the app no longer registers an unversioned service worker beside the boot loader', async () => {
  const [app, boot] = await Promise.all([read('app.js'), read('boot.js')]);
  assert.ok(!app.includes('serviceWorker.register'));
  assert.ok(boot.includes("navigator.serviceWorker.register(`./sw.js?v=${BUILD}`"));
});

test('progress saves after the finish keep the title marked completed', async () => {
  const app = await read('app.js');
  const save = app.slice(app.indexOf('async function saveProgress('), app.indexOf('\n}', app.indexOf('async function saveProgress(')));
  assert.match(save, /recordRecent\(context\.playbackContext, position, duration, \{ completed: context\.completedRecorded === true \}\)/);
});
