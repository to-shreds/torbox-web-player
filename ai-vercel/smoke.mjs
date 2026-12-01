import { callProvider, normalizeInput } from './lib/discover.mjs';
const input=normalizeInput({query:'Identify the 1993 comedy about a TV weatherman reliving February 2. Give only one title.',count:1});
if(!process.env.AI_ACCESS_TOKEN||!process.env.OPENROUTER_API_KEY||!process.env.ONEMIN_API_KEY)throw new Error('Required AI configuration missing');
for(const provider of ['openrouter','1min']){
  try{
    const r=await callProvider(provider,input,{timeoutMs:45000});
    if(!r.titles.some(t=>t.title.toLowerCase()==='groundhog day'&&t.year===1993&&t.type==='movie'))throw new Error('Smoke title did not match');
    console.log('LIVE PROVIDER CHECK PASSED: '+provider+' ('+r.model+')');
  }catch(error){console.error('LIVE PROVIDER CHECK FAILED: '+provider+' ('+String(error?.message||'unknown').replace(/[^a-zA-Z0-9_ -]/g,'').slice(0,100)+')');process.exitCode=1;}
}
