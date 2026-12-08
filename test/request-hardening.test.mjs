import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createApp } from '../server.mjs';
import { hashPassword } from '../lib/auth.mjs';
import { parseVideoId } from '../lib/torbox.mjs';
import { ProgressStore } from '../lib/progress.mjs';

const password = 'fixture-password-only';
const hash = await hashPassword(password);
const ORIGIN = 'https://player.example.test';

async function fixture(t) {
  const provider = {
    key: 'fixture-master-key', list: async () => ({ files: [], stale: false }), account: async () => ({ valid: true }),
    resolveForRelay: async videoId => ({ upstreamUrl: 'https://store.tb-cdn.io/fixture?token=fixture-master-key', file: { id: videoId, title: 'Fixture.mp4', mime: 'video/mp4' } })
  };
  const app = createApp({ env: { HOUSEHOLD_PASSWORD_HASH: hash, PUBLIC_ORIGIN: ORIGIN, NODE_ENV: 'production' }, provider });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const port = app.server.address().port, base = `http://127.0.0.1:${port}`;
  const call = (path, { method = 'GET', body, contentType = 'application/json', cookie, csrf } = {}) => fetch(base + path, {
    method, headers: { Origin: ORIGIN, ...(body !== undefined ? { 'Content-Type': contentType } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body
  });
  const login = async () => {
    const response = await call('/api/login', { method: 'POST', body: JSON.stringify({ password }) });
    return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: (await response.json()).csrf };
  };
  const raw = text => new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1'); let data = '';
    socket.on('data', chunk => { data += chunk; }); socket.on('error', reject);
    socket.on('close', () => resolve(data)); socket.end(text);
  });
  return { app, call, login, raw };
}

test('an unparseable request target is a 400 client error, not an internal failure', async t => {
  const { raw } = await fixture(t);
  const errors = []; const original = console.error; console.error = (...args) => errors.push(args.join(' '));
  try {
    const reply = await raw('GET http://[::1 HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    assert.match(reply, /^HTTP\/1\.1 400 /);
    assert.match(reply, /"BAD_REQUEST"/);
  } finally { console.error = original; }
  assert.deepEqual(errors, []);
});

test('HEAD is answered on read-only public routes without a body', async t => {
  const { call } = await fixture(t);
  for (const path of ['/healthz', '/app.js', '/robots.txt']) {
    const response = await call(path, { method: 'HEAD' });
    assert.equal(response.status, 200, path);
    assert.equal((await response.arrayBuffer()).byteLength, 0, path);
  }
});

test('JSON media type matching ignores case and surrounding whitespace', async t => {
  const { call } = await fixture(t);
  for (const contentType of ['Application/JSON', 'application/json ; charset=utf-8', 'APPLICATION/JSON;charset=UTF-8']) {
    const response = await call('/api/login', { method: 'POST', body: JSON.stringify({ password }), contentType });
    assert.equal(response.status, 200, contentType);
  }
  assert.equal((await call('/api/login', { method: 'POST', body: JSON.stringify({ password }), contentType: 'text/plain' })).status, 415);
});

test('non-string video identifiers are rejected as bad input', async t => {
  for (const value of [['torrents:1:0'], { toString: 1 }, { toString: () => 'torrents:1:0' }, 7, null, undefined]) {
    assert.throws(() => parseVideoId(value), error => error.code === 'BAD_VIDEO_ID' && error.status === 400);
  }
  assert.deepEqual(parseVideoId('torrents:12:3'), { kind: 'torrents', itemId: 12, fileId: 3 });
  const { call, login } = await fixture(t), auth = await login();
  for (const videoId of [['torrents:1:0'], { toString: 1 }]) {
    const response = await call('/api/playback', { method: 'POST', body: JSON.stringify({ viewer: 'viewer-1', videoId }), ...auth });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'BAD_VIDEO_ID');
  }
});

test('progress store evicts the least recently saved rows instead of refusing playback', () => {
  const store = new ProgressStore({ maxRows: 3 });
  const save = (viewer, videoId, position) => {
    const { leaseId } = store.start(viewer, videoId, { sessionId: 's' });
    assert.ok(store.write(viewer, { videoId, leaseId, seq: 1, position, duration: 100 }, 's'));
  };
  save('s/viewer-1', 'torrents:1:0', 10);
  save('s/viewer-1', 'torrents:2:0', 20);
  save('s/viewer-1', 'torrents:3:0', 30);
  save('s/viewer-1', 'torrents:1:0', 15); // refreshes the oldest row's recency
  save('s/viewer-1', 'torrents:4:0', 40); // evicts torrents:2:0, now the least recent
  assert.equal(store.rows.size, 3);
  assert.equal(store.read('s/viewer-1', 'torrents:2:0').position, 0);
  assert.equal(store.read('s/viewer-1', 'torrents:1:0').position, 15);
  assert.equal(store.read('s/viewer-1', 'torrents:4:0').position, 40);
  // Starting another title at capacity still works.
  assert.doesNotThrow(() => store.start('s/viewer-1', 'torrents:5:0', { sessionId: 's' }));
});
