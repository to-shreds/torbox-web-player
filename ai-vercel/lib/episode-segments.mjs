// Read-only, fixed-destination metadata proxy. Never forward browser credentials.
const ORIGINS=new Set(['https://to-shreds.github.io','https://torbox-web-player-key.onrender.com']);
const UPSTREAM='https://api.introdb.app/segments';
const MAX_BODY=32768,TTL=30*60*1000,MAX_CACHE=256;
function parseIdentity(raw){
  const url=new URL(raw||'/','https://stremio-web-ai.vercel.app');
  if(url.search.length>128)return null;
  const params=url.searchParams,keys=[...params.keys()];
  if(keys.length!==3||!['imdb_id','season','episode'].every(k=>params.getAll(k).length===1))return null;
  const id=params.get('imdb_id'),season=params.get('season'),episode=params.get('episode');
  if(!/^tt[0-9]{7,8}$/.test(id)||!(/^[1-9][0-9]{0,3}$/.test(season))||!(/^[1-9][0-9]{0,3}$/.test(episode)))return null;
  return {imdb_id:id,season:Number(season),episode:Number(episode)};
}
function segment(value){
  if(!value||!Number.isFinite(value.start_sec)||!Number.isFinite(value.end_sec)||value.start_sec<0||value.end_sec<=value.start_sec||value.end_sec>900)return null;
  return {start_sec:value.start_sec,end_sec:value.end_sec,confidence:Number.isFinite(value.confidence)&&value.confidence>=0&&value.confidence<=1?value.confidence:0,submission_count:Number.isSafeInteger(value.submission_count)&&value.submission_count>=0?value.submission_count:0};
}
function sanitize(payload,id){
  if(payload?.imdb_id!==id.imdb_id||payload?.season!==id.season||payload?.episode!==id.episode||payload?.media_type!=='tv'||payload?.is_movie!==false)throw Error('INVALID_UPSTREAM_IDENTITY');
  return {...id,media_type:'tv',is_movie:false,no_intro:payload.no_intro===true,no_recap:payload.no_recap===true,intro:payload.no_intro===true?null:segment(payload.intro),recap:payload.no_recap===true?null:segment(payload.recap)};
}
async function readBounded(response){
  if(Number(response.headers.get('content-length'))>MAX_BODY||!response.body)throw Error('INVALID_UPSTREAM_BODY');
  const reader=response.body.getReader();let size=0;const parts=[];
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BODY){await reader.cancel();throw Error('INVALID_UPSTREAM_BODY');}parts.push(value);}
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
  return JSON.parse(new TextDecoder().decode(bytes));
}
export function createEpisodeSegmentHandler({fetcher=globalThis.fetch,now=Date.now}={}){
  const cache=new Map(),inflight=new Map();let recent=[];
  return async function handler(req,res){
    res.setHeader('Cache-Control','no-store');res.setHeader('Vary','Origin');res.setHeader('X-Content-Type-Options','nosniff');
    const origin=req.headers?.origin;
    if(origin&&!ORIGINS.has(origin))return res.status(403).json({error:'ORIGIN_DENIED'});
    if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');res.setHeader('Access-Control-Max-Age','600');}
    if(req.method==='OPTIONS')return res.status(204).end();
    if(req.method!=='GET')return res.status(405).json({error:'METHOD_NOT_ALLOWED'});
    let id;try{id=parseIdentity(req.url);}catch{}
    if(!id)return res.status(400).json({error:'INVALID_EPISODE'});
    const key=id.imdb_id+':'+id.season+':'+id.episode,at=now(),cached=cache.get(key);
    if(cached&&at-cached.at<TTL)return res.status(200).json(cached.payload);
    let task=inflight.get(key);
    if(!task){
      recent=recent.filter(t=>at-t<60000);
      if(recent.length>=120||inflight.size>=8){res.setHeader('Retry-After','15');return res.status(429).json({error:'RATE_LIMITED'});}
      recent.push(at);
      task=(async()=>{
        const url=new URL(UPSTREAM);url.search=new URLSearchParams({imdb_id:id.imdb_id,season:String(id.season),episode:String(id.episode)}).toString();
        const upstream=await fetcher(url.href,{method:'GET',headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(3500)});
        if(!upstream.ok)throw Error('UPSTREAM_UNAVAILABLE');
        const payload=sanitize(await readBounded(upstream),id);
        if(cache.size>=MAX_CACHE)cache.delete(cache.keys().next().value);
        cache.set(key,{at:now(),payload});return payload;
      })();
      inflight.set(key,task);
    }
    try{return res.status(200).json(await task);}
    catch{return res.status(502).json({error:'TIMESTAMPS_UNAVAILABLE'});}
    finally{if(inflight.get(key)===task)inflight.delete(key);}
  };
}
