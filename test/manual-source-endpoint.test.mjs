import test from 'node:test';
import assert from 'node:assert/strict';
import {MultiSourceLookup,normalizeIndexRows} from '../lib/source-lookup.mjs';
import {cachedExactFileSize} from '../lib/discovery.mjs';
const target={type:'series',id:'tt1234567',season:1,episode:2};
test('manual aggregation keeps expanded results without changing the automatic response',async()=>{
  const rows=Array.from({length:90},(_,i)=>({info_hash:(i+1).toString(16).padStart(40,'0'),imdb_id:target.id,seasons:[1],episodes:[2],raw_title:'Fixture.S01E02.'+(i===89?'480p.XviD':'1080p.H264.AAC')+'.'+i}));
  assert.equal(normalizeIndexRows(rows,target).length,40);
  const sources=normalizeIndexRows(rows,target,240);
  const lookup=new MultiSourceLookup({providers:[{name:'fixture',lookup:async()=>({sources})}]});
  const result=await lookup.lookup(target,{complete:true});
  assert.equal(result.sources.length,40);
  assert.equal(result.allSources.length,90);
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(result)),'allSources'),false);
  assert.equal(result.allSources.some(row=>row.title.includes('480p')),true);
});
test('exact file size never treats a season-pack size or an ambiguous episode as the individual file',()=>{
  const files=[{name:'Fixture.S01E01.mp4',size:400,mime:'video/mp4'},{name:'Fixture.S01E02.mp4',size:600,mime:'video/mp4'},{name:'Fixture.S01E02.srt',size:60}];
  assert.equal(cachedExactFileSize({files},target,{}),600);
  assert.equal(cachedExactFileSize({files:[...files,{name:'Other.S01E02.mkv',size:700,mime:'video/x-matroska'}]},target,{}),null);
  assert.equal(cachedExactFileSize({files:[...files,{name:'Other.S01E02.mkv',size:700,mime:'video/x-matroska'}]},target,{filename:'Fixture.S01E02.mp4'}),600);
  assert.equal(cachedExactFileSize({files:[{name:'Fixture.S01E02-E03.mp4',size:1000}]},target,{}),null);
});
