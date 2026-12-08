const KEY='torbox-source-memory-v1';
// Learning is per title and only useful for titles still being watched. Keep the most
// recently updated titles so the stored blob (parsed on every source lookup) stays small.
const MAX_TITLES=400,MAX_SOURCES_PER_TITLE=40;
// A decoder observation is provisional and local to this tab. Only explicit
// user feedback is persisted, so a delayed track cannot create a permanent ban.
const audioDecodeFailures = new Set();
const QUALITY=new Set(['480p','720p','1080p','2160p']);
const clean=(value,max=240)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,max):'';
const storage=()=>{try{return localStorage}catch{return null}};
export function titleKey(target){
  return target&&['movie','series'].includes(target.type)&&/^tt[0-9]{5,12}$/.test(target.id||'')?`${target.type}:${target.id}`:'';
}
export function releaseGroup(source){
  const text=clean(source?.filename||source?.title||'',350).replace(/\.[a-z0-9]{2,5}$/i,'');
  const match=/-([A-Za-z0-9][A-Za-z0-9._]{1,24})$/.exec(text);
  return match?match[1].toLowerCase():'';
}
export function sourceIdentity(source){
  if(!source||typeof source!=='object')return null;
  const hash=/^[a-f0-9]{40}$/i.test(source.hash||'')?source.hash.toLowerCase():'';
  const id=clean(source.id,160),group=releaseGroup(source),provider=clean(source.provider,60).toLowerCase(),resolution=clean(source.resolution||source.quality,20).toLowerCase();
  if(!hash&&!id&&!group)return null;
  return {hash,id,group,provider,resolution,label:clean(source.filename||source.title||source.label,180)};
}
function sourceKey(source){const i=sourceIdentity(source);return i?(i.hash||i.id||[i.group,i.provider,i.resolution].join(':')):'';}
function load(store=storage()){if(!store)return{titles:{}};try{const d=JSON.parse(store.getItem(KEY)||'{}');return d&&typeof d==='object'&&d.titles&&typeof d.titles==='object'?d:{titles:{}};}catch{return{titles:{}};}}
const stamp=row=>Number(row?.updatedAt)||0;
// Rows saved before titles carried updatedAt fall back to their newest source.
const titleStamp=row=>Math.max(stamp(row),...Object.values(row?.sources&&typeof row.sources==='object'?row.sources:{}).map(stamp));
function newest(entries,limit,recency){return entries.sort((a,b)=>recency(b[1])-recency(a[1])).slice(0,limit);}
function bounded(data){
  const titles=Object.entries(data.titles);
  if(titles.length>MAX_TITLES)data.titles=Object.fromEntries(newest(titles,MAX_TITLES,titleStamp));
  for(const row of Object.values(data.titles)){
    const sources=row&&typeof row.sources==='object'&&row.sources?Object.entries(row.sources):[];
    if(sources.length>MAX_SOURCES_PER_TITLE)row.sources=Object.fromEntries(newest(sources,MAX_SOURCES_PER_TITLE,stamp));
  }
  return data;
}
function save(data,store=storage()){try{store?.setItem(KEY,JSON.stringify(bounded(data)));}catch{}}
function titleRow(data,target,create=false){const key=titleKey(target);if(!key)return null;if(!data.titles[key]&&create)data.titles[key]={quality:'',sources:{}};return data.titles[key]||null;}
export function getTitleQuality(target,store=storage()){const row=titleRow(load(store),target);return QUALITY.has(row?.quality)?row.quality:'';}
export function setTitleQuality(target,quality,store=storage()){
  if(!store)return false;const data=load(store),row=titleRow(data,target,true);if(!row)return false;row.quality=QUALITY.has(quality)?quality:'';row.updatedAt=Date.now();save(data,store);return true;
}
export function sourceMemory(target,source,store=storage()){return memoryFrom(load(store),target,source);}
function memoryFrom(data,target,source){
  const row=titleRow(data,target),key=sourceKey(source),identity=sourceIdentity(source);if(!identity)return{bad:false,audio:'unknown',successes:0,bonus:0};
  const exact=row?.sources?.[key]||null;let bonus=0;
  if(exact?.successes)bonus+=Math.min(260,100+exact.successes*35);
  if(exact?.audio==='good')bonus+=180;
  const peers=Object.values(row?.sources||{});
  if(identity.group&&peers.some(item=>item.group===identity.group&&item.successes>0))bonus+=90;
  if(identity.provider&&peers.some(item=>item.provider===identity.provider&&item.successes>1))bonus+=20;
  return {bad:exact?.bad===true,audio:exact?.audio||'unknown',successes:Number(exact?.successes)||0,bonus};
}
export function applySourceMemory(target,sources,store=storage()){
  const data=load(store);
  return (Array.isArray(sources)?sources:[]).map(source=>{const memory=memoryFrom(data,target,source),failed=audioDecodeFailures.has(`${titleKey(target)}:${sourceKey(source)}`);return{...source,memoryBad:memory.bad,memoryAudio:failed?'bad':memory.audio,memoryBonus:memory.bonus};});
}
export function noteAudioDecodeFailure(target,source){const key=sourceKey(source);if(titleKey(target)&&key){audioDecodeFailures.add(`${titleKey(target)}:${key}`);if(audioDecodeFailures.size>200)audioDecodeFailures.delete(audioDecodeFailures.values().next().value);}}
function updateSource(target,source,patch,store=storage()){
  if(!store)return false;const identity=sourceIdentity(source),key=sourceKey(source);if(!identity||!key)return false;
  const data=load(store),row=titleRow(data,target,true);if(!row)return false;const old=row.sources[key]||{};
  row.sources[key]={...old,...identity,...patch,updatedAt:Date.now()};row.updatedAt=Date.now();save(data,store);return true;
}
export function rememberSourceSuccess(target,source,store=storage()){
  const current=sourceMemory(target,source,store);return updateSource(target,source,{successes:current.successes+1,bad:false},store);
}
export function setAudioFeedback(target,source,status,store=storage()){
  audioDecodeFailures.delete(`${titleKey(target)}:${sourceKey(source)}`);
  const audio=status==='good'||status==='bad'?status:'unknown';return updateSource(target,source,{audio,bad:audio==='bad'},store);
}
// Retire the one-click No sound feedback. Older rows did not record which
// action last changed `bad`, so keep the original negative-audio rows locally
// while restoring their eligibility. Separate bad-source rows stay unchanged.
export function resetNegativeAudioFeedback(store=storage()){
  if(!store)return 0;
  try{
    const raw=store.getItem(KEY);if(!raw)return 0;
    const data=JSON.parse(raw),object=value=>value&&typeof value==='object'&&!Array.isArray(value);
    if(!object(data)||!object(data.titles)||data.negativeAudioReset===1)return 0;
    const retired=Object.assign(Object.create(null),object(data.retiredAudioFeedback)?data.retiredAudioFeedback:{});
    let restored=0;
    for(const [title,row] of Object.entries(data.titles)){
      if(!object(row)||!object(row.sources))continue;
      for(const [key,feedback] of Object.entries(row.sources)){
        if(!object(feedback)||feedback.audio!=='bad')continue;
        const backups=Object.assign(Object.create(null),object(retired[title])?retired[title]:{});
        backups[key]={...feedback};retired[title]=backups;
        feedback.audio='unknown';feedback.bad=false;restored++;
      }
    }
    if(restored)data.retiredAudioFeedback=retired;
    data.negativeAudioReset=1;
    store.setItem(KEY,JSON.stringify(data));
    return restored;
  }catch{return 0;}
}
export function setSourceBad(target,source,bad=true,store=storage()){return updateSource(target,source,{bad:bad===true},store);}
export function clearSourceMemory(store=storage()){audioDecodeFailures.clear();try{store?.removeItem(KEY);return true;}catch{return false;}}
