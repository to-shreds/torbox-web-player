import test from 'node:test';
import assert from 'node:assert/strict';
import { discover, normalizeInput, authorized, parseSuggestions, callProvider, createHandler, OPENROUTER, ONEMIN } from '../lib/discover.mjs';
const env={OPENROUTER_API_KEY:'fake-or',ONEMIN_API_KEY:'fake-1min',AI_ACCESS_TOKEN:'test-token-123456789012345678901234567890'};
const content=JSON.stringify({message:'Likely match',titles:[{title:'Groundhog Day',year:1993,type:'movie',reason:'Repeating day.',imdbId:'tt0107048'}]});
const good=(model='test-free',usage={prompt_tokens:20,completion_tokens:30,cost:0})=>new Response(JSON.stringify({model,choices:[{message:{content},finish_reason:'stop'}],usage}),{status:200});
test('free route only, no paid model or fallback on success',async()=>{
  let calls=[];const result=await discover({query:'a repeating day',model:'paid',count:1},{env,fetchFn:async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body),auth:opts.headers.Authorization});return good();}});
  assert.equal(calls.length,1);assert.equal(calls[0].url,OPENROUTER);assert.equal(calls[0].body.model,'openrouter/free');assert.equal(calls[0].auth,'Bearer fake-or');assert.equal(result.provider,'openrouter');assert.equal(result.titles[0].year,1993);
});
test('429, transport failure, invalid JSON, refusal and truncation fall back once',async()=>{
  for(const failure of [()=>new Response('',{status:429}),()=>{throw new Error('timeout')},()=>new Response('bad',{status:200}),()=>new Response(JSON.stringify({choices:[{message:{refusal:'no'},finish_reason:'stop'}]})),()=>new Response(JSON.stringify({choices:[{message:{content},finish_reason:'length'}]}))]){
    let urls=[];let result=await discover({query:'test',fallbackModel:'arbitrary'},{env,fetchFn:async(url,opts)=>{urls.push(url);if(url===OPENROUTER)return failure();assert.equal(JSON.parse(opts.body).model,'gpt-4.1-mini');return good('gpt-4.1-mini')}});
    assert.deepEqual(urls,[OPENROUTER,ONEMIN]);assert.equal(result.provider,'1min');assert.equal(result.fallback,true);assert.equal(result.usage.costUsd,undefined);
  }
});
test('free-only and cost guard prohibit paid fallback',async()=>{
  let n=0;await assert.rejects(discover({query:'test',freeOnly:true},{env,fetchFn:async()=>{n++;return new Response('',{status:503})}}),/FREE_UNAVAILABLE/);assert.equal(n,1);
  n=0;await assert.rejects(discover({query:'test'},{env,fetchFn:async()=>{n++;return good('unexpected',{cost:.01})}}),/FREE_COST_GUARD/);assert.equal(n,1);
});
test('bounds, schema, duplicate removal and input sanitization',()=>{
  const i=normalizeInput({query:'x'.repeat(2000),count:100,context:[{query:'a'},{query:'b'},{query:'c'}],preferences:Array(40).fill('title'),fallbackModel:'not-supported'});
  assert.equal(i.query.length,1000);assert.equal(i.count,12);assert.equal(i.context.length,2);assert.equal(i.preferences.length,20);assert.equal(i.fallbackModel,'gpt-4.1-mini');
  assert.throws(()=>parseSuggestions('bad',2),/INVALID_OUTPUT/);assert.throws(()=>parseSuggestions('{"message":"","titles":[{}]}',2),/INVALID_OUTPUT/);
  const rows=JSON.parse(content);rows.titles.push(rows.titles[0],{title:'x',year:99,type:'movie',reason:'bad',imdbId:'https://example.com'});
  assert.equal(parseSuggestions(JSON.stringify(rows),10).titles.length,1);
  assert.equal(authorized('Bearer '+env.AI_ACCESS_TOKEN,env.AI_ACCESS_TOKEN),true);assert.equal(authorized('Bearer wrong',env.AI_ACCESS_TOKEN),false);assert.equal(authorized('Bearer x','x'),false);
});
function mockRes(){return {statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.statusCode=n;return this},json(data){this.data=data;return this},end(){return this}};}
const req=(query='test',over={})=>({method:'POST',headers:{origin:'https://to-shreds.github.io',authorization:'Bearer '+env.AI_ACCESS_TOKEN,'content-type':'application/json'},body:{query},...over});
test('reject missing origin, invalid code, cross-origin, GET, bad content; preflight free',async()=>{
  let n=0;const h=createHandler({env,fetchFn:async()=>{n++;return good()}});
  for(const [request,status] of [[req('test',{headers:{}}),403],[req('test',{headers:{origin:'https://to-shreds.github.io',authorization:'Bearer wrong','content-type':'application/json'}}),401],[req('test',{headers:{origin:'https://evil.example'}}),403],[req('test',{method:'GET'}),405],[req('test',{method:'OPTIONS'}),204],[req('test',{headers:{authorization:'Bearer '+env.AI_ACCESS_TOKEN}}),415],[req('',{}),400]]){
    const res=mockRes();await h(request,res);assert.equal(res.statusCode,status);
  }
  assert.equal(n,0);
});
test('deduplicates and caches without attributing usage again; rate limits unique requests',async()=>{
  let n=0;const h=createHandler({env,fetchFn:async()=>{n++;return good()}});
  const a=mockRes(),b=mockRes();await Promise.all([h(req(),a),h(req(),b)]);assert.equal(n,1);assert.equal(a.statusCode,200);assert.equal(b.data.cached,true);assert.deepEqual(b.data.usage,{});
  const c=mockRes();await h(req(),c);assert.equal(c.data.cached,true);assert.equal(n,1);
  for(let i=0;i<11;i++){const r=mockRes();await h(req('query '+i),r);assert.equal(r.statusCode,200);}
  const blocked=mockRes();await h(req('last'),blocked);assert.equal(blocked.statusCode,429);assert.equal(n,12);
});

const publicReq=(query='test',body={})=>req(query,{headers:{origin:'https://to-shreds.github.io','content-type':'application/json'},body:{query,...body}});
test('anonymous free discovery works without a code and ignores requests for paid fallback',async()=>{
  let urls=[];const h=createHandler({env,fetchFn:async(url,opts)=>{urls.push(url);assert.equal(JSON.parse(opts.body).model,'openrouter/free');return good()}});
  const r=mockRes();await h(publicReq('public request',{freeOnly:false,fallbackModel:'gpt-4.1-mini'}),r);assert.equal(r.statusCode,200);assert.equal(r.data.provider,'openrouter');assert.deepEqual(urls,[OPENROUTER]);
  const h2=createHandler({env,fetchFn:async(url)=>{urls.push(url);return new Response('',{status:429})}});
  const b=mockRes();await h2(publicReq('free exhausted',{freeOnly:false}),b);assert.equal(b.statusCode,503);assert.equal(b.data.error,'FREE_UNAVAILABLE');assert.deepEqual(urls,[OPENROUTER,OPENROUTER]);
});
test('public requests cannot reuse paid cache or coalesce with an authorized paid fallback',async()=>{
  const urls=[];const h=createHandler({env,fetchFn:async(url)=>{urls.push(url);if(url===OPENROUTER)return new Response('',{status:429});return good('gpt-4.1-mini')}});
  const a=mockRes(),b=mockRes();await h(req('same'),a);assert.equal(a.data.provider,'1min');
  await h(publicReq('same',{freeOnly:false}),b);assert.equal(b.statusCode,503);assert.equal(b.data.error,'FREE_UNAVAILABLE');
  assert.deepEqual(urls,[OPENROUTER,ONEMIN,OPENROUTER]);
  const cached=mockRes();await h(req('same'),cached);assert.equal(cached.data.provider,'1min');assert.equal(cached.data.cached,true);
});
test('free request does not authorize paid fallback even if access token not configured',async()=>{
  const h=createHandler({env:{OPENROUTER_API_KEY:'fake-or',ONEMIN_API_KEY:'fake-one'},fetchFn:async(url)=>{assert.equal(url,OPENROUTER);return new Response('',{status:503})}});
  const r=mockRes();await h(publicReq('free'),r);assert.equal(r.statusCode,503);assert.equal(r.data.error,'FREE_UNAVAILABLE');
});
