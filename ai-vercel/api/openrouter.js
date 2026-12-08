import { authorized, FREE_MODEL, OPENROUTER } from '../lib/discover.mjs';

const roles = ['system', 'user'];
function requestBody(value){
  const { messages, maxTokens, childSafe, temperature, model } = value;
  if(model!==undefined&&!(typeof model==='string'&&/^[a-zA-Z0-9_.:/-]{1,160}$/.test(model)&&model.endsWith(':free')))return null;
  if(!Array.isArray(messages)||messages.length!==2||!messages.every((message,i)=>
    message?.role===roles[i]&&typeof message.content==='string')||
    !Number.isInteger(maxTokens)||maxTokens<1||maxTokens>3200||
    Buffer.byteLength(JSON.stringify(messages))>220000)return null;
  return {model:model??FREE_MODEL,messages:messages.map(({role,content})=>({role,content})),max_tokens:maxTokens,stream:false,
    temperature:Number.isFinite(temperature)&&temperature>=0&&temperature<=1?temperature:.1,
    provider:{max_price:{prompt:0,completion:0},...(childSafe===true?{allow_fallbacks:false,data_collection:'deny',zdr:true}:{})}};
}

export function createFreeHandler({env=process.env,fetcher=fetch}={}){
  return async function handler(req,res){
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    if(!authorized(req.headers.authorization,env.ROUTING_FREE_TOKEN))return res.status(401).json({error:'unauthorized'});
    if(!env.OPENROUTER_API_KEY)return res.status(503).json({error:'provider_not_configured'});
    const headers={Authorization:'Bearer '+env.OPENROUTER_API_KEY,'Content-Type':'application/json'};
    try{
      if(req.method==='GET'){
        const upstream=await fetcher('https://openrouter.ai/api/v1/key',{headers,redirect:'error',signal:AbortSignal.timeout(3500)});
        await upstream.body?.cancel();
        return res.status(200).json({status:upstream.status});
      }
      if(req.method!=='POST')return res.status(405).json({error:'method_not_allowed'});
      // Vercel's body parser throws its own error type for malformed JSON.
      let value;try{value=typeof req.body==='string'?JSON.parse(req.body):req.body;}catch{return res.status(400).json({error:'invalid_request'});}
      const body=value&&requestBody(value);
      if(!body)return res.status(400).json({error:'invalid_request'});
      const upstream=await fetcher(OPENROUTER,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(17500)});
      const length=Number(upstream.headers.get('content-length')||0);
      if(length>1_000_000){await upstream.body?.cancel();return res.status(502).json({error:'free_provider_unavailable'});}
      let data;try{data=await upstream.json();}catch{return res.status(502).json({error:'free_provider_unavailable'});}
      if(!upstream.ok)return res.status(upstream.status).json({error:{code:typeof data?.error?.code==='string'?data.error.code.slice(0,80):upstream.status}});
      if(Number(data?.usage?.cost)>0)return res.status(502).json({error:{code:'nonzero_free_cost'}});
      return res.status(200).json({model:data.model,choices:data.choices,usage:data.usage});
    }catch{return res.status(503).json({error:'free_provider_unavailable'});}
  };
}
export default createFreeHandler();
