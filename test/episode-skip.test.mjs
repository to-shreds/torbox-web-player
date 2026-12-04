import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSettings} from '../public/settings.js';
import {episodeSegmentIdentity, normalizeEpisodeSegments, fetchEpisodeSegments, pickEpisodeSegment} from '../public/playback-lifecycle.js';
const episode={type:'series',id:'tt1234567',season:1,episode:2};
const identity=episodeSegmentIdentity(episode);
const row=(start_sec,end_sec,confidence=.95,submission_count=3)=>({start_sec,end_sec,confidence,submission_count});
const payload={imdb_id:episode.id,season:1,episode:2,media_type:'tv',is_movie:false,recap:row(0,35),intro:row(55,85)};
const segments=normalizeEpisodeSegments(payload,identity);
test('episode skipping is independently opt-in and validated',()=>{
  assert.equal(normalizeSettings({}).skipRecap,'off');assert.equal(normalizeSettings({}).skipIntro,'off');
  assert.equal(normalizeSettings({skipRecap:'auto',skipIntro:'button'}).skipRecap,'auto');
  assert.equal(normalizeSettings({skipRecap:'yes',skipIntro:'button'}).skipRecap,'off');
  assert.equal(normalizeSettings({skipRecap:'yes',skipIntro:'button'}).skipIntro,'button');
});
test('only canonical series episodes are queried',()=>{
  assert.deepEqual(identity,{id:episode.id,season:1,episode:2});
  for(const bad of [{...episode,type:'movie'},{...episode,id:'invalid'},{...episode,season:0},{...episode,episode:0}])assert.equal(episodeSegmentIdentity(bad),null);
});
test('exact episode identity and valid markers are required',()=>{
  assert.equal(segments.length,2);assert.equal(segments[0].type,'recap');
  for(const bad of [{...payload,episode:3},{...payload,imdb_id:'tt7654321'},{...payload,season:2},{...payload,is_movie:true}])assert.deepEqual(normalizeEpisodeSegments(bad,identity),[]);
  for(const bad of [null,row(-1,20),row(9,10),row(60,2),row(0,900),row('0',35)])assert.equal(normalizeEpisodeSegments({...payload,recap:bad},identity).length,1);
  assert.equal(normalizeEpisodeSegments({...payload,no_recap:true},identity).length,1);
});
test('manual buttons appear only inside enabled valid intervals',()=>{
  const modes={skipRecap:'button',skipIntro:'off'};
  assert.equal(pickEpisodeSegment(segments,modes,5,180)?.type,'recap');
  assert.equal(pickEpisodeSegment(segments,modes,5,180)?.auto,false);
  for(const time of [35,40,55,85])assert.equal(pickEpisodeSegment(segments,modes,time,180),null);
  assert.equal(pickEpisodeSegment(segments,modes,5,36),null);
  assert.equal(pickEpisodeSegment(segments,modes,5,Infinity),null);
});
test('auto requires confidence, timely fresh playback and no previous skip or seek',()=>{
  const modes={skipRecap:'auto',skipIntro:'auto'},select=(time,opts={})=>pickEpisodeSegment(segments,modes,time,180,{allowAuto:true,...opts});
  assert.equal(select(1).auto,true);assert.equal(select(56).auto,true);
  assert.equal(select(4).auto,false);assert.equal(select(56,{allowAuto:false}).auto,false);
  assert.equal(select(1,{resumePosition:1}).auto,false);
  assert.equal(select(56,{seekPosition:56}).auto,false);
  assert.equal(select(56,{used:new Set(['intro'])}).auto,false);
  const weak=normalizeEpisodeSegments({...payload,intro:row(55,85,.95,1)},identity);
  assert.equal(pickEpisodeSegment(weak,modes,56,180,{allowAuto:true}).auto,false);
});
test('lookup sends only exact episode identity without credentials, caches exact results',async()=>{
  let calls=0;
  const fetcher=async(url,options)=>{calls++;assert.equal(new URL(url).origin,'https://stremio-web-ai.vercel.app');assert.equal(new URL(url).pathname,'/api/episode-segments');assert.deepEqual(Object.fromEntries(new URL(url).searchParams),{imdb_id:episode.id,season:'1',episode:'2'});assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');return {ok:true,json:async()=>payload};};
  assert.deepEqual(await fetchEpisodeSegments(episode,{fetcher}),segments);
  assert.deepEqual(await fetchEpisodeSegments(episode,{fetcher}),segments);assert.equal(calls,1);
});
test('failed, mismatched and aborted lookups fail open and are not cached as success',async()=>{
  const other={...episode,episode:6};
  assert.deepEqual(await fetchEpisodeSegments(other,{fetcher:async()=>{throw new Error('offline');}}),[]);
  assert.deepEqual(await fetchEpisodeSegments(other,{fetcher:async()=>({ok:true,json:async()=>payload})}),[]);
  const controller=new AbortController();controller.abort();
  assert.deepEqual(await fetchEpisodeSegments(other,{signal:controller.signal,fetcher:async()=>{assert.fail('should not fetch');}}),[]);
  assert.equal((await fetchEpisodeSegments(other,{fetcher:async()=>({ok:true,json:async()=>({...payload,episode:6})})})).length,2);
});
