import test from 'node:test';
import assert from 'node:assert/strict';
import { createFreeHandler } from '../api/openrouter.js';

test('free relay requires server auth and pins privacy rules and zero pricing for child-safe requests',async()=>{
 const key='fixture-relay-token-abcdefghijklmnopqrstuvwxyz';
 let calls=0,positiveCost=false,expectedModel='openrouter/free';
 const handler=createFreeHandler({env:{OPENROUTER_API_KEY:'fixture-provider-key',ROUTING_FREE_TOKEN:key},
  fetcher:async(url,options)=>{
   calls++;
   assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
   const b=JSON.parse(options.body);
   assert.equal(b.model,expectedModel);
   assert.deepEqual(b.provider,{max_price:{prompt:0,completion:0},allow_fallbacks:false,data_collection:'deny',zdr:true});
   assert.equal(b.stream,false);
   return Response.json({model:'fixture/free:free',choices:[],usage:{cost:positiveCost?.01:0}});
  }});
 const request=async(token,maxTokens=500,model)=>{
   const res={setHeader(){},status(code){this.code=code;return this},json(value){this.value=value;return this}};
   await handler({method:'POST',headers:{authorization:token},body:{maxTokens,childSafe:true,...(model?{model}:{}),
    messages:[{role:'system',content:'Generate a reviewed game.'},{role:'user',content:'Go.'}]}},res);
   return res;
 };
 assert.equal((await request('Bearer invalid')).code,401);
 assert.equal((await request('Bearer '+key,5000)).code,400);
 assert.equal((await request('Bearer '+key,500,'not-allowed')).code,400);
 assert.equal(calls,0);
 assert.equal((await request('Bearer '+key)).code,200);
 expectedModel='fixture/model:free';assert.equal((await request('Bearer '+key,500,expectedModel)).code,200);expectedModel='openrouter/free';
 positiveCost=true;
 assert.equal((await request('Bearer '+key)).value.error.code,'nonzero_free_cost');
});
