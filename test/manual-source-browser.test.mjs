import test from 'node:test';
import assert from 'node:assert/strict';
import { manualSourceMetadata,filterManualSources } from '../public/discover.js';
import { normalizeSources,MAX_SOURCES,MAX_MANUAL_SOURCES } from '../public/source-client.js';
import { mergeProviderSources } from '../lib/source-lookup.mjs';
test('manual SD discovery distinguishes literal 480p, DVD/SD and unknown',()=>{
  assert.deepEqual(manualSourceMetadata({title:'Fixture.S01E03.480p.WEBRip'}).resolution,['480p']);
  assert.deepEqual(manualSourceMetadata({title:'Fixture.S01E03.DVDRip.XviD'}).resolution,['Other SD']);
  assert.deepEqual(manualSourceMetadata({title:'Fixture.S01E03.HDTV'}).resolution,['Unknown']);
});
test('manual filters combine across fields, OR within each field, and retain unknown rows by default',()=>{
  const rows=[{title:'Fixture.S01E03.480p.AAC',languages:['en'],size:500e6,seeders:12,cached:false},{title:'Fixture.S01E03.720p.AAC',languages:['en'],size:800e6,seeders:3,cached:true},{title:'Fixture.S01E03.480p.DTS',languages:['fr'],size:400e6,seeders:20,cached:true},{title:'Untyped'}];
  assert.equal(filterManualSources(rows,{}).length,4);
  assert.deepEqual(filterManualSources(rows,{resolution:['480p','720p'],language:['English'],maxMB:600,minSeeders:10}),[rows[0]]);
  assert.deepEqual(filterManualSources(rows,{resolution:['Unknown']}),[rows[3]]);
  assert.equal(filterManualSources(rows,{sort:'size-small'}).at(-1),rows[3]);
});
test('manual scope retains low-ranked copies beyond the automatic limit',()=>{
  const raw=Array.from({length:75},(_,i)=>({hash:(i+1).toString(16).padStart(40,'0'),title:'Fixture.S01E03.'+(i===74?'480p.XviD.AVI':'1080p.H264.AAC.MP4')+'.'+i}));
  assert.equal(normalizeSources(raw).length,MAX_SOURCES);
  const full=normalizeSources(raw,MAX_MANUAL_SOURCES);
  assert.equal(full.length,75);
  assert.equal(mergeProviderSources([full]).length,40);
  assert.equal(mergeProviderSources([full],MAX_MANUAL_SOURCES).length,75);
  assert.equal(filterManualSources(full,{resolution:['480p']}).length,1);
});
