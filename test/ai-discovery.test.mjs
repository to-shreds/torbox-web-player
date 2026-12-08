import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeAiPreferences,buildAiInput,catalogIdentityMatches,resolveSuggestion,verifySuggestions,requestAi,AI_ENDPOINT} from '../public/ai-discovery.js';
const row={title:'The Office',type:'series',year:2005,imdbId:'tt0386676',reason:'Workplace comedy'};
const us={id:'tt0386676',name:'The Office',type:'series',year:'2005–2013',poster:''};
const uk={id:'tt0290978',name:'The Office',type:'series',year:'2001–2003',poster:''};
test('reject wrong remake, wrong type, ambiguous year and malformed id',()=>{
  assert.equal(catalogIdentityMatches(row,us),true);assert.equal(catalogIdentityMatches(row,uk),false);assert.equal(catalogIdentityMatches(row,{...us,type:'movie'}),false);assert.equal(catalogIdentityMatches(row,{...us,id:'https://bad'}),false);assert.equal(catalogIdentityMatches(row,{...us,year:''}),false);
});
test('wrong IMDb suggestion is resolved by exact catalog title/type/year, not by first card',async()=>{
  const result=await resolveSuggestion({...row,imdbId:uk.id},async(path)=>path.includes('/meta?')?{meta:uk}:{metas:[uk,us]});
  assert.equal(result.id,us.id);
  assert.equal(await resolveSuggestion({...row,imdbId:''},async()=>({metas:[us,{...us,id:'tt1111111'}]})),null);
});
test('preserve suggestion order, deduplicate, omit hallucinations and respect cancellation',async()=>{
  const other={title:'Fixture Show',type:'series',year:2024,imdbId:'tt1234567',reason:'Other'};
  const m={id:other.imdbId,name:other.title,type:'series',year:'2024'};
  const api=async path=>path.includes(us.id)?{meta:us}:path.includes(m.id)?{meta:m}:{metas:[]};
  const result=await verifySuggestions([row,other,row,{title:'Fake',year:2005,type:'movie'}],api);
  assert.deepEqual(result.map(r=>r.meta.id),[us.id,m.id]);
  const c=new AbortController();c.abort();assert.deepEqual(await verifySuggestions([row],api,c.signal),[]);
});
test('personalization is off by default, opt-in sends names only',()=>{
  const recent=[{title:'Recent',completed:true,position:10,poster:'secret-url',id:'tt1234567'}],list=[{name:'Saved',year:'2001',poster:'secret-url'}];
  const normal=buildAiInput('test',{},[],recent,list);assert.deepEqual(normal.preferences,[]);assert.deepEqual(normal.exclude,[]);
  const opted=buildAiInput('test',{includeHistory:true,includeWatchlist:true,excludeWatched:true,freeOnly:true,count:4,fallbackModel:'paid-model'},[{query:'before',titles:['Older']}],recent,list);
  assert.deepEqual(opted.preferences,['Saved: Saved (2001)','Recently watched: Recent']);assert.deepEqual(opted.exclude,['Recent']);assert.equal(opted.freeOnly,undefined);assert.equal(opted.fallbackModel,undefined);assert.ok(!JSON.stringify(opted).includes('secret-url'));assert.equal(normalizeAiPreferences({enabled:false}).enabled,false);
});
test('code-free request uses managed policy and sends no credentials',async()=>{
  let calls=0;
  const result=await requestAi({query:'Movie',freeOnly:true},{fetchFn:async(url,opts)=>{
    calls++;assert.equal(url,AI_ENDPOINT);assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,undefined);assert.equal(JSON.parse(opts.body).query,'Movie');
    assert.equal(JSON.parse(opts.body).freeOnly,false);assert.equal(JSON.parse(opts.body).routingVersion,2);
    return Response.json({provider:'openrouter',message:'match',titles:[]});
  }});
  assert.equal(result.provider,'openrouter');assert.equal(calls,1);
});
test('verified results arrive before a slower lookup and cancellation suppresses late cards',async()=>{
  let release;const slow=new Promise(r=>release=r),seen=[];
  const other={title:'Other',year:2024,type:'movie',imdbId:'tt1234567',reason:'Other'};
  const controller=new AbortController();
  const task=verifySuggestions([other,row],async path=>{
    if(path.includes(other.imdbId)){await slow;return {meta:{id:other.imdbId,name:other.title,type:other.type,year:'2024'}};}
    return {meta:us};
  },controller.signal,()=>{},(r,i)=>seen.push([r.meta.id,i]));
  await new Promise(r=>setImmediate(r));assert.deepEqual(seen,[[us.id,1]]);
  controller.abort();release();await task;assert.deepEqual(seen,[[us.id,1]]);
});

test('conversation includes prior clarification, initial request and recent turns, and respects request bounds',()=>{
 const turns=Array.from({length:9},(_,i)=>({query:'Query '+i,message:'Question '+i+'?',titles:['Title '+i]}));
 const result=buildAiInput('British, please',{},turns);
 assert.deepEqual(result.context.map(r=>r.query),['Query 0','Query 4','Query 5','Query 6','Query 7','Query 8']);
 assert.equal(result.context.at(-1).message,'Question 8?');
 assert.deepEqual(result.context.at(-1).titles,['Title 8']);
 assert.deepEqual(buildAiInput('New',{},[]).context,[]);
 const heavy=turns.map((r,i)=>({query:'q'+i+'\\'.repeat(1000),message:'"'.repeat(320),titles:Array(12).fill('\\'.repeat(130))}));
 const history=Array.from({length:20},(_,i)=>({title:i+'\\'.repeat(130),completed:true}));
 const big=buildAiInput('"'.repeat(1000),{includeHistory:true,excludeWatched:true},heavy,history);
 assert.ok(JSON.stringify({...big,freeOnly:false,routingVersion:2}).length<=18000);
 assert.equal(big.context[0].query.slice(0,2),'q0');
});
