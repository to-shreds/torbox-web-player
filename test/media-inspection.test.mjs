import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MediaInspector, INSPECTION_LIMITS, mediaAssetKey } from '../lib/media-inspection.mjs';
import { assessMediaAudio, matchNativeTrack, selectNativeAudioTrack } from '../public/playback-audio.js';

const fixture = name => readFile(new URL('./fixtures/playback/' + name, import.meta.url));
const identity = (name, size) => ({ kind: 'torrent', hash: 'b'.repeat(40), path: 'Season 02/' + name, size });
const source = (name, bytes, url = 'https://fixture.tb-cdn.io/video') => ({
  resolve: async () => ({ mediaIdentity: identity(name, bytes.length) }), link: async () => url
});
function rangeResponse(bytes, request) {
  const [, startValue, endValue] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.Range);
  const start = Number(startValue), end = Math.min(Number(endValue), bytes.length - 1);
  return new Response(bytes.subarray(start, end + 1), { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } });
}

test('reads real audio tags, channel counts, defaults and codecs from MP4, MKV, WebM and Ogg', async () => {
  const fixtures = [
    ['aac-eng.mp4', 'mp4', [['AAC', 'eng', 1]]],
    ['aac-tail.mp4', 'mp4', [['AAC', 'eng', 1]]],
    ['bilingual.mp4', 'mp4', [['AAC', 'fra', 1], ['AAC', 'eng', 1]]],
    ['bilingual.mkv', 'mkv', [['AAC', 'fra', 1], ['AAC', 'eng', 1]]],
    ['no-audio.mp4', 'mp4', []],
    ['silent-aac.mp4', 'mp4', [['AAC', 'eng', 2]]],
    ['quiet-aac.mp4', 'mp4', [['AAC', 'eng', 1]]],
    ['delayed-aac.mkv', 'mkv', [['AAC', 'eng', 1]]],
    ['ac3.mkv', 'mkv', [['AC3', 'eng', 6]]],
    ['eac3.mkv', 'mkv', [['EAC3', 'eng', 6]]],
    ['dca.mkv', 'mkv', [['DTS', 'eng', 2]]],
    ['opus.webm', 'webm', [['Opus', 'eng', 1]]],
    ['tone.ogv', 'ogv', [['Vorbis', '', 1]]]
  ];
  for (const [name, container, expected] of fixtures) {
    const bytes = await fixture(name), requests = [];
    const inspector = new MediaInspector({ fetchFn: async (_url, init) => {
      requests.push(init.headers.Range);
      assert.equal(init.redirect, 'manual');
      assert.equal(init.headers.Authorization, undefined);
      return rangeResponse(bytes, init);
    } });
    const result = await inspector.inspect(source(name, bytes));
    assert.equal(result.state, 'inspected', name + ' ' + result.reason);
    assert.equal(result.container, container, name);
    const audio = result.tracks.filter(track => track.kind === 'audio');
    assert.deepEqual(audio.map(track => [track.codec, track.language, track.channels]), expected, name);
    if (name.startsWith('bilingual')) assert.deepEqual(audio.map(track => track.default), [true, false], name);
    if (name === 'aac-tail.mp4') {
      assert.ok(requests.some(range => Number(range.slice(6).split('-')[0]) > 48000), 'jumps over mdat to moov');
      assert.ok(requests.length * INSPECTION_LIMITS.page < bytes.length, 'does not read the full file');
    }
  }
});

test('metadata cache is exact to torrent path and expires', async () => {
  let now = 0, opens = 0;
  const en = await fixture('aac-eng.mp4'), fr = await fixture('aac-fra.mp4');
  const inspector = new MediaInspector({ now: () => now, fetchFn: async (url, init) => {
    opens++;
    return rangeResponse(url.endsWith('english') ? en : fr, init);
  } });
  const one = source('episode-one.mp4', en, 'https://fixture.tb-cdn.io/english');
  const two = source('episode-two.mp4', fr, 'https://fixture.tb-cdn.io/french');
  const first = await inspector.inspect(one), count = opens;
  assert.deepEqual(await inspector.inspect(one), first);
  assert.equal(opens, count);
  const second = await inspector.inspect(two);
  assert.notEqual(first.asset, second.asset);
  assert.equal(second.tracks.find(row => row.kind === 'audio').language, 'fra');
  now += 7 * 3600000;
  await inspector.inspect(one);
  assert.ok(opens > count + 1);
  assert.notEqual(mediaAssetKey(identity('a', 1)), mediaAssetKey(identity('a', 2)));
});

test('stops before reading an ignored range and rejects an unverified redirect or malformed range', async () => {
  const bytes = await fixture('bilingual.mp4'), target = source('exact.mp4', bytes);
  let count = 0, cancelled = false;
  const probes = [
    ['range-ignored', () => new Response(new ReadableStream({ cancel(){cancelled=true;} }), { status: 200 })],
    ['media-redirect', () => new Response(null,{status:307,headers:{Location:'https://anything.example.invalid/stream'}})],
    ['invalid-range', () => new Response(new Uint8Array(4),{status:206,headers:{'Content-Range':'bytes 1-4/100'}})],
    ['media-rate-limited', () => new Response(null,{status:429})]
  ];
  for (const [reason, respond] of probes) {
    const inspector = new MediaInspector({ fetchFn: async () => { count++; return respond(); } });
    assert.equal((await inspector.inspect(target)).reason,reason);
  }
  assert.equal(count, probes.length);
  assert.equal(cancelled,true);
});

test('metadata probe enforces byte/request limits, cancellation, deadline and concurrency', async () => {
  const bytes=await fixture('aac-tail.mp4'), target=source('tail.mp4',bytes);
  const ceiling = new MediaInspector({limits:{...INSPECTION_LIMITS,requests:1},fetchFn:async (_url,init)=>rangeResponse(bytes,init)});
  assert.equal((await ceiling.inspect(target)).reason,'header-limit');
  const active = new MediaInspector({limits:{...INSPECTION_LIMITS,concurrency:1,timeoutMs:30},
    fetchFn:async (_url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))});
  const keepAlive = setTimeout(()=>{},100);
  try {
    const first=active.inspect(target);
    assert.equal((await active.inspect(target)).reason,'inspection-busy');
    assert.equal((await first).reason,'inspection-timeout');
    const abort = new AbortController(), second = active.inspect(target,abort.signal);
    await Promise.resolve();abort.abort();
    assert.equal((await second).reason,'cancelled');
    assert.equal(active.active,0);
  } finally { clearTimeout(keepAlive); }
});

test('selection follows the exact default track, real codec and browser capabilities, with explicit correction', async () => {
  const bytes = await fixture('bilingual.mkv');
  const inspector = new MediaInspector({ fetchFn: async (_url,init) => rangeResponse(bytes,init) });
  const metadata = await inspector.inspect(source('claims-english.mkv', bytes));
  const native = { canPlayType: () => 'probably' };
  const read = (video, extra = {}) => assessMediaAudio(metadata,{video,mediaCapabilities:null,useCache:false,...extra});
  assert.equal((await read(native)).decision,'foreign');
  const list = [{id:'2',language:'fr',enabled:true},{id:'3',language:'en',enabled:false}];
  const selectable = await read({...native,audioTracks:list});
  assert.equal(selectable.decision,'english');
  assert.equal(selectNativeAudioTrack(list,matchNativeTrack(selectable.preferred,list)),true);
  assert.deepEqual(list.map(track=>track.enabled),[false,true]);
  const corrected = await read(native,{feedback:id=>id==='2'?'english-confirmed':''});
  assert.equal(corrected.decision,'english');
  const unavailable = await read({});
  assert.equal(unavailable.decision,'foreign');
  const codecBytes = await fixture('eac3.mkv');
  const dolby = await new MediaInspector({fetchFn:async (_url,init)=>rangeResponse(codecBytes,init)}).inspect(source('fake.aac.mkv',codecBytes));
  assert.equal((await assessMediaAudio(dolby,{video:native,useCache:false})).decision,'english');
  const rejects = {canPlayType:type=>type.includes('codecs')?'':'maybe'};
  assert.equal((await assessMediaAudio(dolby,{video:rejects,mediaCapabilities:{decodingInfo:async()=>({supported:false})},useCache:false})).decision,'unsupported-audio');
  assert.equal((await assessMediaAudio(dolby,{video:{},useCache:false})).decision,'unknown');
});
