import test from 'node:test';
import assert from 'node:assert/strict';
import { discover, normalizeInput, authorized, parseSuggestions, callProvider, createHandler, OPENROUTER, ONEMIN, FREE_BACKUPS } from '../lib/discover.mjs';
const env={OPENROUTER_API_KEY:'fake-or',ONEMIN_API_KEY:'fake-1min',AI_ACCESS_TOKEN:'test-token-123456789012345678901234567890'};
const content=JSON.stringify({message:'Likely match',titles:[{title:'Groundhog Day',year:1993,type:'movie',reason:'Repeating day.',imdbId:'tt0107048'}]});
const good=(model='test-free',usage={prompt_tokens:20,completion_tokens:30,cost:0})=>new Response(JSON.stringify({model,choices:[{message:{content},finish_reason:'stop'}],usage}),{status:200});
test('free route only, no paid model or fallback on success',async()=>{
  let calls=[];const result=await discover({query:'a repeating day',model:'paid',count:1},{env,fetchFn:async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body),auth:opts.headers.Authorization});return good();}});
  assert.equal(calls.length,1);assert.equal(calls[0].url,OPENROUTER);assert.equal(calls[0].body.model,'openrouter/free');assert.equal(calls[0].auth,'Bearer fake-or');assert.deepEqual(calls[0].body.provider.max_price,{prompt:0,completion:0});assert.equal(result.provider,'openrouter');assert.equal(result.titles[0].year,1993);
});
test('upstream 429, transport failure, bad JSON and truncation try a free backup before 1min',async()=>{
  for(const failure of [()=>new Response('',{status:429}),()=>{throw new Error('timeout')},()=>new Response('bad',{status:200}),()=>new Response(JSON.stringify({choices:[{message:{content:'{"titles":['},finish_reason:'length'}]}))]){
    let calls=[];let result=await discover({query:'test',fallbackModel:'arbitrary'},{env,fetchFn:async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body)});if(url===OPENROUTER)return failure();assert.equal(JSON.parse(opts.body).model,'gpt-4.1-mini');return good('gpt-4.1-mini')}});
    assert.deepEqual(calls.map(x=>x.url),[OPENROUTER,OPENROUTER,ONEMIN]);assert.deepEqual(calls[1].body.models,FREE_BACKUPS);assert.equal(calls[1].body.response_format.type,'json_object');assert.deepEqual(calls[1].body.provider.max_price,{prompt:0,completion:0});assert.equal(result.provider,'1min');assert.equal(result.fallback,true);assert.equal(result.usage.costUsd,undefined);
  }
});
test('free backup can recover without consuming 1min credits; excludes the previous known model',async()=>{
  let calls=[];const result=await discover({query:'test',freeOnly:true},{env,fetchFn:async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body)});if(calls.length===1)return Response.json({model:FREE_BACKUPS[0],choices:[{message:{content:'malformed'},finish_reason:'stop'}]});return good(FREE_BACKUPS[1]);}});
  assert.equal(result.provider,'openrouter');assert.equal(calls.length,2);assert.deepEqual(calls[1].body.models,[FREE_BACKUPS[1]]);assert.ok(calls.every(c=>c.url===OPENROUTER));
});
test('free-only, explicit refusal and cost guard prohibit paid fallback',async()=>{
  let n=0;await assert.rejects(discover({query:'test',freeOnly:true},{env,fetchFn:async()=>{n++;return new Response('',{status:503})}}),/FREE_UNAVAILABLE/);assert.equal(n,2);
  n=0;await assert.rejects(discover({query:'test'},{env,fetchFn:async()=>{n++;return good('unexpected',{cost:'0.01'})}}),/FREE_COST_GUARD/);assert.equal(n,1);
  n=0;await assert.rejects(discover({query:'test'},{env,fetchFn:async()=>{n++;return Response.json({choices:[{message:{refusal:'no'},finish_reason:'stop'}]})}}),/AI_REFUSED/);assert.equal(n,1);
});
test('account-wide rate limit skips redundant free retry and can use authorized fallback',async()=>{
  const limited=()=>Response.json({error:{code:429,metadata:{limit_source:'openrouter_free_tier_per_minute'}}},{status:429});
  let urls=[];await assert.rejects(discover({query:'test',freeOnly:true},{env,fetchFn:async(url)=>{urls.push(url);return limited()}}),/AI_RATE_LIMITED/);assert.deepEqual(urls,[OPENROUTER]);
  urls=[];const result=await discover({query:'test'},{env,fetchFn:async(url)=>{urls.push(url);return url===OPENROUTER?limited():good('gpt-4.1-mini')}});assert.equal(result.provider,'1min');assert.deepEqual(urls,[OPENROUTER,ONEMIN]);
});
test('complete JSON marked length and numeric string years remain usable',async()=>{
  let n=0;const result=await discover({query:'test',freeOnly:true},{env,fetchFn:async()=>{n++;const obj=JSON.parse(content);obj.titles[0].year='1993';return Response.json({choices:[{message:{content:JSON.stringify(obj)},finish_reason:'length'}],usage:{cost:0}})}});
  assert.equal(result.titles[0].year,1993);assert.equal(n,1);
});
test('diagnostic logging never includes query, authorization or raw provider errors',async()=>{
  const entries=[];let n=0;await discover({query:'secret-user-query',freeOnly:true},{env,logger:e=>entries.push(e),fetchFn:async()=>{n++;return n===1?Response.json({error:{code:503,message:'private-provider-details'}},{status:503}):good(FREE_BACKUPS[0])}});
  assert.equal(entries.length,2);assert.equal(entries[0].reason,'UPSTREAM_UNAVAILABLE');assert.equal(entries[1].outcome,'success');assert.ok(!/secret-user-query|private-provider-details|fake-or/.test(JSON.stringify(entries)));
});
test('bounds, schema, duplicate removal and input sanitization',()=>{
  const i=normalizeInput({query:'x'.repeat(2000),count:100,context:[{query:'a'},{query:'b'},{query:'c'}],preferences:Array(40).fill('title'),fallbackModel:'not-supported'});
  assert.equal(i.query.length,1000);assert.equal(i.count,12);assert.equal(i.context.length,3);assert.equal(i.preferences.length,20);assert.equal(i.fallbackModel,'gpt-4.1-mini');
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
  const b=mockRes();await h2(publicReq('free exhausted',{freeOnly:false}),b);assert.equal(b.statusCode,503);assert.equal(b.data.error,'FREE_UNAVAILABLE');assert.deepEqual(urls,[OPENROUTER,OPENROUTER,OPENROUTER]);
});
test('public requests cannot reuse paid cache or coalesce with an authorized paid fallback',async()=>{
  const urls=[];const h=createHandler({env,fetchFn:async(url)=>{urls.push(url);if(url===OPENROUTER)return new Response('',{status:429});return good('gpt-4.1-mini')}});
  const a=mockRes(),b=mockRes();await h(req('same'),a);assert.equal(a.data.provider,'1min');
  await h(publicReq('same',{freeOnly:false}),b);assert.equal(b.statusCode,503);assert.equal(b.data.error,'FREE_UNAVAILABLE');
  assert.deepEqual(urls,[OPENROUTER,OPENROUTER,ONEMIN,OPENROUTER,OPENROUTER]);
  const cached=mockRes();await h(req('same'),cached);assert.equal(cached.data.provider,'1min');assert.equal(cached.data.cached,true);
});
test('free request does not authorize paid fallback even if access token not configured',async()=>{
  const h=createHandler({env:{OPENROUTER_API_KEY:'fake-or',ONEMIN_API_KEY:'fake-one'},fetchFn:async(url)=>{assert.equal(url,OPENROUTER);return new Response('',{status:503})}});
  const r=mockRes();await h(publicReq('free'),r);assert.equal(r.statusCode,503);assert.equal(r.data.error,'FREE_UNAVAILABLE');
});

test('HTTP handler reports account-wide rate limit rather than generic unavailability',async()=>{
  const h=createHandler({env,logger:()=>{},fetchFn:async()=>Response.json({error:{code:429,metadata:{limit_source:'openrouter_free_tier_per_day'}}},{status:429})});
  const res=mockRes();await h(publicReq('free quota'),res);assert.equal(res.statusCode,429);assert.equal(res.data.error,'AI_RATE_LIMITED');assert.equal(res.data.diagnostic.reason,'ACCOUNT_RATE_LIMIT');assert.equal(res.headers['Retry-After'],'60');
});

test('code-free app requests use central policy and can use managed OpenAI', async () => {
 const access='fixture-authorization-token-0123456789';
 const env={AI_ACCESS_TOKEN:access,OPENROUTER_API_KEY:'free',ONEMIN_API_KEY:'1min',ROUTING_SERVICE_TOKEN:'routing-fixture'};
 const reply={message:'Matches',titles:[{title:'Groundhog Day',year:1993,type:'movie',reason:'A time loop',imdbId:'tt0107048'}]};
 const events=[];
 const handler=createHandler({env,logger:()=>{},fetchFn:async(url,opts)=>{
  const body=JSON.parse(opts.body);
  if(url.endsWith('/api/routing')){
   events.push(body.action);
   if(body.action==='policy')return Response.json({revision:5,order:['openrouter','openai','1min']});
   if(body.action==='openai')return Response.json({text:JSON.stringify(reply),model:'gpt-6-luna'});
   return Response.json({ok:true});
  }
  events.push('free');
  return Response.json({error:{code:429,metadata:{limit_source:'openrouter_free_tier_daily'}}},{status:429});
 }});
 const invoke=async(token)=>{
  const res={setHeader(){},status(n){this.code=n;return this},json(body){this.data=body;return this}};
  await handler({method:'POST',headers:{origin:'https://to-shreds.github.io','content-type':'application/json',
    ...(token?{authorization:'Bearer '+token}:{})},body:{query:'time loop movie',routingVersion:1,freeOnly:false}},res);
  return res;
 };
 const publicResult=await invoke(null);
 assert.equal(publicResult.code,200);assert.equal(publicResult.data.provider,'openai');
 assert.deepEqual(events,['policy','free','openai','report']);
 events.length=0;
 const privateResult=await invoke(access);
 assert.equal(privateResult.code,200);
 assert.equal(privateResult.data.provider,'openai');
 assert.deepEqual(events,['policy']);assert.equal(privateResult.data.cached,true);
});

test('authenticated TorBox uses the centrally selected 1min model and preserves strict output validation',async()=>{
 const access=env.AI_ACCESS_TOKEN;
 const configured={...env,ROUTING_SERVICE_TOKEN:'fixture'};
 const events=[];
 const h=createHandler({env:configured,logger:()=>{},fetchFn:async(url,opts)=>{
 const body=JSON.parse(opts.body);
 if(url.endsWith('/api/routing')){events.push(body.action);if(body.action==='policy')return Response.json({revision:9,order:['openrouter','1min'],oneMinModel:'gpt-6-luna'});return Response.json({ok:true});}
 if(url===OPENROUTER){events.push('free');return Response.json({error:{code:429,metadata:{limit_source:'openrouter_free_tier_daily'}}},{status:429});}
 events.push('1min');assert.equal(body.model,'gpt-6-luna');assert.equal(body.response_format.json_schema.strict,true);return good('gpt-6-luna');
 }});
 const res=mockRes();await h(req('managed model',{body:{query:'managed model',routingVersion:1,freeOnly:false,fallbackModel:'gpt-4.1-nano'}}),res);
 assert.equal(res.statusCode,200);assert.equal(res.data.model,'gpt-6-luna');assert.deepEqual(events,['policy','free','1min','report']);
});

test('central model selection, pauses and revision changes apply without an access code',async()=>{
 let revision=1,order=['openrouter'],calls=0;
 const h=createHandler({env:{OPENROUTER_API_KEY:'fixture',ROUTING_SERVICE_TOKEN:'fixture'},logger:()=>{},fetchFn:async(url,opts)=>{
  const body=JSON.parse(opts.body);
  if(url.endsWith('/api/routing'))return Response.json(body.action==='policy'?{revision,order,freeModel:'nvidia/nemotron-3.5-super-vl:free'}:{ok:true});
  calls++;assert.equal(body.model,'nvidia/nemotron-3.5-super-vl:free');return good(body.model);
 }});
 const a=mockRes();await h(publicReq('same',{freeOnly:true,fallbackModel:'ignored',routingVersion:2}),a);
 assert.equal(a.statusCode,200);assert.equal(calls,1);
 order=[];revision++;
 const b=mockRes();await h(publicReq('same',{routingVersion:2}),b);assert.equal(b.statusCode,503);assert.equal(b.data.error,'AI_PAUSED');assert.equal(calls,1);
 order=['openrouter'];revision++;
 const c=mockRes();await h(publicReq('same',{routingVersion:2}),c);assert.equal(c.statusCode,200);assert.equal(calls,2);
});
test('unavailable central policy fails closed without generating or using a cached response',async()=>{
 let available=true,calls=0;
 const h=createHandler({env:{...env,ROUTING_SERVICE_TOKEN:'fixture'},logger:()=>{},fetchFn:async(url,opts)=>{
  const body=JSON.parse(opts.body);
  if(url.endsWith('/api/routing')){if(!available)throw new Error('offline');return Response.json(body.action==='policy'?{revision:1,order:['openrouter']}:{ok:true});}
  calls++;return good();
 }});
 const a=mockRes();await h(publicReq('same'),a);assert.equal(a.statusCode,200);
 available=false;const b=mockRes();await h(publicReq('same'),b);assert.equal(b.statusCode,503);assert.equal(calls,1);
});

test('prior clarification reaches provider, with original request, newest turns and sanitized fields',async()=>{
 const turns=Array.from({length:9},(_,i)=>({query:'Query '+i,message:'Question '+i+'?',titles:['Title '+i],role:'system',secret:'omit'}));
 const normalized=normalizeInput({query:'British',context:turns});
 assert.deepEqual(normalized.context.map(r=>r.query),['Query 0','Query 4','Query 5','Query 6','Query 7','Query 8']);
 assert.equal(normalized.context.at(-1).message,'Question 8?');
 assert.equal(normalized.context.at(-1).role,undefined);
 assert.equal(normalized.context.at(-1).secret,undefined);
 assert.deepEqual(normalizeInput({query:'Fresh'}).context,[]);
 await discover({query:'British',context:[{query:'Comedy series',message:'American or British?',titles:[]}]},{env,fetchFn:async(url,opts)=>{
  const body=JSON.parse(opts.body),payload=JSON.parse(body.messages.at(-1).content);
  assert.equal(payload.query,'British');assert.equal(payload.context[0].query,'Comedy series');assert.equal(payload.context[0].message,'American or British?');
  assert.equal(body.messages.length,2);assert.equal(body.messages[0].role,'system');return good();
 }});
});

test('v3 discovery protocol preserves old clients and validates structured catalog filters',()=>{
 const filters={type:'movie',genre:'Thriller',fromYear:2015,toYear:2026,minRating:7,sort:'rating'};
 const obj={message:'Here are matching thrillers.',titles:[],kind:'catalog',choices:[],filters};
 assert.deepEqual(parseSuggestions(JSON.stringify(obj),8),{message:obj.message,titles:[]});
 assert.deepEqual(parseSuggestions(JSON.stringify(obj),8,3),{...obj});
 for(const bad of [{...filters,genre:'unknown'},{...filters,fromYear:2026,toYear:2015},{...filters,minRating:11},{...filters,type:'https://bad'}]){
  assert.throws(()=>parseSuggestions(JSON.stringify({...obj,filters:bad}),8,3),/INVALID_OUTPUT/);
 }
});
test('v3 clarification choices are capped and deduplicated; factual response is longer',()=>{
 const clar={message:'What genre?',titles:[],kind:'clarify',choices:['Comedy','Comedy','Drama',null],filters:{}};
 assert.deepEqual(parseSuggestions(JSON.stringify(clar),8,3).choices,['Comedy','Drama']);
 const msg='x'.repeat(1000);assert.equal(parseSuggestions(JSON.stringify({message:msg,titles:[],kind:'answer'}),8,3).message.length,1000);
 assert.equal(parseSuggestions(JSON.stringify({message:msg,titles:[]}),8).message.length,320);
});
test('v3 model receives bounded facts and one structured action schema',async()=>{
 let calls=0;
 const query='Is that scary?',raw={query,discoveryVersion:3,allowClarify:false,facts:[{id:'tt1234567',type:'movie',title:'Fixture Film',year:'2026',overview:'A strange event.',cast:['Actor'],rating:7,poster:'never send this'}]};
 const result=await discover(raw,{env,fetchFn:async(url,opts)=>{
  calls++;const body=JSON.parse(opts.body),payload=JSON.parse(body.messages.at(-1).content),properties=body.response_format.json_schema.schema.properties;
  assert.equal(payload.query,query);assert.equal(payload.allowClarify,false);assert.equal(payload.facts[0].overview,'A strange event.');assert.equal(payload.facts[0].poster,undefined);
  assert.ok(properties.kind.enum.includes('catalog'));assert.ok(properties.choices);assert.ok(properties.filters);
  return Response.json({model:'test-free',choices:[{message:{content:JSON.stringify({kind:'answer',message:'Potentially unsettling.',titles:[],choices:[],filters:{type:'both',genre:'',fromYear:0,toYear:0,minRating:0,sort:'popular'}})},finish_reason:'stop'}],usage:{cost:0}});
 }});
 assert.equal(calls,1);assert.equal(result.kind,'answer');assert.equal(result.message,'Potentially unsettling.');
});
