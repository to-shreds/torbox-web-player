import test from 'node:test';
import assert from 'node:assert/strict';
import { createEpisodeSegmentHandler } from '../lib/episode-segments.mjs';
const origin='https://to-shreds.github.io',path='/api/episode-segments?imdb_id=tt0903747&season=1&episode=1';
const payload={imdb_id:'tt0903747',season:1,episode:1,media_type:'tv',is_movie:false,intro:{start_sec:2,end_sec:58,confidence:.93,submission_count:4,extra:'ignored'},recap:null,no_intro:false,no_recap:true};
async function call(handler,{url=path,method='GET',headers={origin}}={}){
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(data){this.data=data;return this;},end(){return this;}};
  await handler({url,method,headers},res);return res;
}
test('proxy reads exact episode from fixed upstream and supplies explicit Pages CORS',async()=>{
  let calls=0;const h=createEpisodeSegmentHandler({fetcher:async(url,opts)=>{calls++;assert.equal(url,'https://api.introdb.app/segments?imdb_id=tt0903747&season=1&episode=1');assert.deepEqual(opts.headers,{Accept:'application/json'});assert.equal(opts.redirect,'error');return Response.json(payload);}});
  const r=await call(h,{headers:{origin,authorization:'Bearer private',cookie:'private'}});assert.equal(r.code,200);assert.equal(r.headers['Access-Control-Allow-Origin'],origin);assert.equal(r.headers['Vary'],'Origin');assert.equal(r.data.intro.end_sec,58);assert.equal(r.data.intro.extra,undefined);assert.equal(r.data.recap,null);
  assert.equal((await call(h)).code,200);assert.equal(calls,1);
  const mirror=await call(h,{headers:{origin:'https://torbox-web-player-key.onrender.com'}});assert.equal(mirror.headers['Access-Control-Allow-Origin'],'https://torbox-web-player-key.onrender.com');
});
test('reject unrelated origins, methods, duplicate and injected query parameters without upstream fetch',async()=>{
  const h=createEpisodeSegmentHandler({fetcher:()=>assert.fail('must not call upstream')});
  const denied=await call(h,{headers:{origin:'https://evil.example'}});assert.equal(denied.code,403);assert.equal(denied.headers['Access-Control-Allow-Origin'],undefined);
  assert.equal((await call(h,{method:'POST'})).code,405);
  for(const url of [path+'&season=2',path+'&url=https://evil.example',path.replace('season=1','season=0'),path.replace('tt0903747','bad')])assert.equal((await call(h,{url})).code,400);
  const preflight=await call(h,{method:'OPTIONS'});assert.equal(preflight.code,204);assert.equal(preflight.headers['Access-Control-Allow-Methods'],'GET, OPTIONS');
});
test('bad upstream identity, non-success, oversized and network errors fail open and do not poison cache',async()=>{
  let n=0;const h=createEpisodeSegmentHandler({fetcher:async()=>{n++;if(n===1)return Response.json({...payload,episode:2});if(n===2)return new Response('Unavailable',{status:503});if(n===3)return new Response('x'.repeat(33000));if(n===4)throw Error('network');return Response.json(payload);}});
  for(let i=0;i<4;i++)assert.equal((await call(h)).code,502);
  assert.equal((await call(h)).code,200);assert.equal(n,5);
});
test('coalesces exact simultaneous requests, retains explicit no-intro flags',async()=>{
  let calls=0,release;const gate=new Promise(r=>{release=r;});
  const h=createEpisodeSegmentHandler({fetcher:async()=>{calls++;await gate;return Response.json({...payload,no_intro:true});}});
  const a=call(h),b=call(h);release();const rows=await Promise.all([a,b]);assert.equal(calls,1);assert.ok(rows.every(r=>r.code===200&&r.data.no_intro&&r.data.intro===null));
});
