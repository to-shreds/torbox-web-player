import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { hashPassword } from '../lib/auth.mjs';
const password = 'fixture-password-only';
const hash = await hashPassword(password);
const defaultMediaFetch = async () => { throw new Error('video bytes must not pass through Render'); };
async function fixture(t, { providerExtra = {}, mediaFetch = defaultMediaFetch } = {}) {
  const provider = { key: 'fixture-master-key', list: async () => ({ files: [], stale: false }), account: async () => ({ valid: true }), resolveForRelay: async videoId => ({ upstreamUrl: 'https://store.tb-cdn.io/fixture?token=fixture-master-key', file: { id: videoId } }), ...providerExtra };
  const app = createApp({ env: { HOUSEHOLD_PASSWORD_HASH: hash, PUBLIC_ORIGIN: 'https://player.example.test', NODE_ENV: 'production' }, provider, mediaFetch });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.server.closeAllConnections(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = (path, { method = 'GET', data, cookie, csrf, origin = 'https://player.example.test', headers: extraHeaders = {}, redirect = 'follow' } = {}) => fetch(base + path, { method, redirect, headers: { Origin: origin, ...(data ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...extraHeaders }, body: data ? JSON.stringify(data) : undefined });
  const login = async () => { const result = await call('/api/login', { method: 'POST', data: { password } }); const cookie = result.headers.get('set-cookie').split(';')[0]; const data = await result.json(); return { cookie, csrf: data.csrf }; };
  return { ...app, call, login };
}
test('signed-out browsers cannot access protected API routes', async t => {
  const { call } = await fixture(t);
  for (const [path, method] of [['/api/library', 'GET'], ['/api/playback', 'POST'], ['/api/progress', 'PUT'], ['/api/owner/diagnostics', 'POST']]) assert.equal((await call(path, { method, data: method === 'GET' ? undefined : {} })).status, 401);
});
test('invalid/missing configuration fails closed and exposes no secret', async t => {
  const app = createApp({ env: { TORBOX_API_KEY: 'fixture-secret', PUBLIC_ORIGIN: 'https://player.example.test' } }); await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); t.after(() => { app.server.closeAllConnections(); app.server.close(); }); const base = `http://127.0.0.1:${app.server.address().port}`; const session = await (await fetch(base + '/api/session')).json(); assert.equal(session.setupRequired, true); assert.equal(session.authenticated, false); assert.ok(!JSON.stringify(session).includes('fixture-secret')); assert.equal((await fetch(base + '/api/library')).status, 401);
});
test('login rejects a forged origin and wrong password', async t => {
  const { call } = await fixture(t); assert.equal((await call('/api/login', { method: 'POST', data: { password }, origin: 'https://evil.test' })).status, 403); assert.equal((await call('/api/login', { method: 'POST', data: { password: 'wrong' } })).status, 401);
});
test('login cookie is Secure, HttpOnly and SameSite; logout revokes it', async t => {
  const { call } = await fixture(t); const response = await call('/api/login', { method: 'POST', data: { password } }); const header = response.headers.get('set-cookie'); for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(header.includes(attribute)); const auth = { cookie: header.split(';')[0], csrf: (await response.json()).csrf }; assert.equal((await call('/api/library', auth)).status, 200); assert.equal((await call('/api/logout', { ...auth, method: 'POST', data: {} })).status, 200); assert.equal((await call('/api/library', auth)).status, 401);
});
test('CSRF token is required on every authenticated mutation', async t => {
  const { call, login } = await fixture(t), auth = await login(); assert.equal((await call('/api/playback', { cookie: auth.cookie, method: 'POST', data: { viewer: 'viewer-1', videoId: 'torrents:1:0' } })).status, 403);
});
test('owner tools require password re-entry; revoke-all invalidates both sessions', async t => {
  const { call, login } = await fixture(t), a = await login(), b = await login(); assert.equal((await call('/api/owner/diagnostics', { ...a, method: 'POST', data: {} })).status, 403); assert.equal((await call('/api/owner/unlock', { ...a, method: 'POST', data: { password } })).status, 200); assert.equal((await call('/api/owner/diagnostics', { ...a, method: 'POST', data: {} })).status, 200); assert.equal((await call('/api/owner/revoke', { ...a, method: 'POST', data: {} })).status, 200); assert.equal((await call('/api/library', a)).status, 401); assert.equal((await call('/api/library', b)).status, 401);
});
test('arbitrary URL proxy and directory traversal are not exposed', async t => {
  const { call, login } = await fixture(t), auth = await login(); assert.equal((await call('/api/proxy?url=http://127.0.0.1', auth)).status, 404); assert.equal((await call('/media?url=http://127.0.0.1', auth)).status, 404); assert.equal((await call('/lib/auth.mjs')).status, 404); assert.equal((await call('/.env')).status, 404);
});
test('private responses disable caching and frames', async t => {
  const { call } = await fixture(t), response = await call('/api/session'); const policy=response.headers.get('content-security-policy');assert.equal(response.headers.get('cache-control'), 'no-store, private'); assert.equal(response.headers.get('x-frame-options'), 'DENY'); assert.ok(policy.includes("frame-ancestors 'none'")); assert.ok(policy.includes("media-src 'self'"));assert.ok(policy.includes('https://*.tb-cdn.io'));
});

test('playback returns an opaque ticket for direct delivery and progress resumes', async t => {
  const { call, login } = await fixture(t), auth = await login();
  const start = async () => (await call('/api/playback', { ...auth, method: 'POST', data: { viewer: 'viewer-1', videoId: 'torrents:1:0' } })).json();
  const one = await start();
  assert.equal(one.delivery, 'direct'); assert.equal(one.exposesTorBoxToken, true);
  assert.match(one.mediaUrl, /^\/media\/[A-Za-z0-9_-]{43}$/);assert.ok(!JSON.stringify(one).includes('fixture-master-key'));assert.ok(!JSON.stringify(one).includes('tb-cdn'));
  const save = await call('/api/progress', { ...auth, method: 'PUT', data: { viewer: 'viewer-1', videoId: 'torrents:1:0', leaseId: one.leaseId, seq: 1, position: 45, duration: 100 } });
  assert.equal((await save.json()).saved, true); assert.equal((await start()).progress.position, 45);
});
test('playback refuses an actual AVI before creating a browser media ticket',async t=>{
  const providerExtra={resolveForRelay:async videoId=>({upstreamUrl:'https://store.tb-cdn.io/fixture?token=fixture-master-key',file:{id:videoId,title:'Fixture.avi',mime:'video/x-msvideo'}})};
  const {call,login,mediaTickets}=await fixture(t,{providerExtra}),auth=await login();
  const response=await call('/api/playback',{...auth,method:'POST',data:{viewer:'viewer-1',videoId:'torrents:1:0'}}),body=await response.json();
  assert.equal(response.status,415);assert.equal(body.error,'BROWSER_CONTAINER_UNSUPPORTED');assert.equal(mediaTickets.rows.size,0);
});
for (const mime of ['video/x-matroska', 'video/matroska', 'application/octet-stream']) test(`playback permits a conditional MKV with ${mime} and redirects without relaying media`, async t => {
  let mediaFetchCalls = 0;
  const upstreamUrl = 'https://store.tb-cdn.io/fixture.mkv?token=fixture-master-key';
  const providerExtra = { resolveForRelay: async videoId => ({ upstreamUrl, file: { id: videoId, title: 'Fixture.H264.AAC.mkv', mime } }) };
  const { call, login, mediaTickets } = await fixture(t, { providerExtra, mediaFetch: async () => { mediaFetchCalls++; throw new Error('unexpected relay'); } });
  const auth = await login();
  const response = await call('/api/playback', { ...auth, method: 'POST', data: { viewer: 'viewer-1', videoId: 'torrents:1:0' } });
  assert.equal(response.status, 200);
  const playback = await response.json();
  assert.equal(playback.delivery, 'direct');
  assert.equal(playback.conversion, false);
  assert.equal(playback.file.mime, mime);
  assert.match(playback.mediaUrl, /^\/media\/[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(playback).includes('fixture-master-key'));
  assert.equal(mediaTickets.rows.size, 1);
  const media = await call(playback.mediaUrl, { headers: { Range: 'bytes=0-0' }, redirect: 'manual' });
  assert.equal(media.status, 307);
  assert.equal(media.headers.get('location'), upstreamUrl);
  assert.equal(media.headers.get('x-media-delivery'), 'direct');
  assert.equal(mediaFetchCalls, 0);
});
test('media ticket redirects range-preserving to TorBox without relaying video bytes', async t => {
  let mediaFetchCalls=0;
  const {call,login}=await fixture(t,{mediaFetch:async()=>{mediaFetchCalls++;throw new Error('unexpected relay');}}),auth=await login();
  const playback=await (await call('/api/playback',{...auth,method:'POST',data:{viewer:'viewer-1',videoId:'torrents:1:0'}})).json();
  const media=await call(playback.mediaUrl,{headers:{Range:'bytes=0-0'},redirect:'manual'});
  assert.equal(media.status,307);assert.equal(media.headers.get('location'),'https://store.tb-cdn.io/fixture?token=fixture-master-key');
  assert.equal(media.headers.get('x-media-delivery'),'direct');assert.equal(mediaFetchCalls,0);
});
test('media tickets reject another signed-in session and malformed ranges',async t=>{
  const {call,login}=await fixture(t),a=await login(),b=await login();
  const playback=await (await call('/api/playback',{...a,method:'POST',data:{viewer:'viewer-1',videoId:'torrents:1:0'}})).json();
  assert.equal((await call(playback.mediaUrl,{cookie:b.cookie,headers:{Range:'bytes=0-0'},redirect:'manual'})).status,404);
  assert.equal((await call(playback.mediaUrl,{headers:{Range:'bytes=0-1,4-5'},redirect:'manual'})).status,416);
});
test('owner direct redirect can carry the account key without returning it in playback JSON',async t=>{
  const {call,login}=await fixture(t),auth=await login();
  const playbackResponse=await call('/api/playback',{...auth,method:'POST',data:{viewer:'viewer-1',videoId:'torrents:1:0'}});
  const raw=await playbackResponse.text();assert.ok(!raw.includes('fixture-master-key'));
  const playback=JSON.parse(raw);
  const media=await call(playback.mediaUrl,{redirect:'manual'});
  assert.equal(media.status,307);assert.equal(media.headers.get('location'),'https://store.tb-cdn.io/fixture?token=fixture-master-key');
});

test('explicit owner external playback can hand off AVI without replacing the existing browser lease or relaying media',async t=>{
  const providerExtra={resolveForRelay:async videoId=>({upstreamUrl:'https://store.tb-cdn.io/fixture?token=fixture-master-key',file:{id:videoId,title:videoId==='torrents:1:0'?'Fixture.mp4':'Fixture.avi',mime:videoId==='torrents:1:0'?'video/mp4':'video/x-msvideo'}})};
  const {call,login}=await fixture(t,{providerExtra}),auth=await login();
  const data={viewer:'viewer-1',videoId:'torrents:1:0'};
  const existing=await (await call('/api/playback',{...auth,method:'POST',data})).json();
  const external=await call('/api/playback',{...auth,method:'POST',data:{...data,videoId:'torrents:2:0',external:true}});
  assert.equal(external.status,200);const body=await external.json();assert.equal(body.external,true);assert.equal(body.leaseId,undefined);assert.ok(!JSON.stringify(body).includes('fixture-master-key'));
  const saved=await call('/api/progress',{...auth,method:'PUT',data:{...data,leaseId:existing.leaseId,seq:1,position:45,duration:100}});assert.equal((await saved.json()).saved,true);
  const media=await call(body.mediaUrl,{redirect:'manual',headers:{Range:'bytes=0-0'}});assert.equal(media.status,307);assert.equal(media.headers.get('x-media-delivery'),'direct');
  const browser=await call('/api/playback',{...auth,method:'POST',data:{...data,videoId:'torrents:2:0'}});assert.equal(browser.status,415);
});
