// Device-local external-player settings and sanitized handoff records.
// Only the server's expiring HTTPS media ticket is sent to another app.
// Never persist media URLs, credentials, torrent hashes or magnet links.
const PREF='tw-external-preferences-v1', PENDING='tw-external-pending-v1';
const players=new Set(['browser','default','vlc','mpv','ask']);
const viewers=new Set(['viewer-1','viewer-2']);
const storage=()=>{try{return localStorage;}catch{return null;}};
const read=(key,store)=>{try{return JSON.parse(store?.getItem(key)||'null');}catch{return null;}};
const write=(key,value,store)=>{try{if(value===null)store?.removeItem(key);else store?.setItem(key,JSON.stringify(value));}catch{}};
const nonnegative=v=>Number.isFinite(v)&&v>=0?v:0;
const clean=(s,n=160)=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,n):'';
export function normalizeExternalPreferences(raw={}){
  const s=raw||{};
  return {player:players.has(s.player)?s.player:'browser',returnPrompt:s.returnPrompt!==false,showButton:s.showButton!==false,offerOnFailure:s.offerOnFailure!==false};
}
export function getExternalPreferences(store=storage()){return normalizeExternalPreferences(read(PREF,store));}
export function saveExternalPreferences(value,store=storage()){const next=normalizeExternalPreferences(value);write(PREF,next,store);return next;}
export function resetExternalPreferences(store=storage()){write(PREF,null,store);return normalizeExternalPreferences();}
export function trustedExternalTicket(value,origin){
  try{
    const url=new URL(value),api=new URL(origin);
    if(url.protocol!=='https:'||url.origin!==api.origin||url.username||url.password||url.search||url.hash||!/^\/media\/[A-Za-z0-9_-]{43}$/.test(url.pathname))return null;
    return url;
  }catch{return null;}
}
export function externalPlaybackLinks(value,origin,position=0,player='default'){
  const url=trustedExternalTicket(value,origin);if(!url)throw new Error('Only a validated private HTTPS TorBox playback ticket can be opened externally.');
  const seconds=Math.floor(nonnegative(position)),ms=Math.min(2147483647,seconds*1000);
  const copy=new URL(url.href);if(seconds)copy.hash='t='+seconds;
  const packages={vlc:'org.videolan.vlc',mpv:'is.xyz.mpv'};
  const pkg=packages[player];
  const extra=player==='mpv'?'i.position='+ms+';':player==='vlc'?'l.position='+ms+';':'';
  const mime=player==='mpv'?'video/any':'video/*';
  const intent='intent://'+url.host+url.pathname+'#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;type='+mime+';'+(pkg?'package='+pkg+';':'')+extra+'end;';
  return {intent,copy:copy.href};
}
export function normalizeExternalPending(raw,now=Date.now()){
  if(!raw||!viewers.has(raw.viewer)||!Number.isFinite(raw.startedAt)||raw.startedAt>now+60000||now-raw.startedAt>24*3600000)return null;
  const c=raw.context||{},t=c.current||{};
  if(!['movie','series'].includes(t.type)||!/^tt[0-9]{5,12}$/.test(t.id||''))return null;
  if(t.type==='series'&&(!Number.isSafeInteger(t.season)||t.season<0||t.season>999||!Number.isSafeInteger(t.episode)||t.episode<1||t.episode>9999))return null;
  const current={type:t.type,id:t.id,...(t.type==='series'?{season:t.season,episode:t.episode}:{})};
  const duration=nonnegative(raw.duration),position=Math.min(nonnegative(raw.position),duration||Number.MAX_SAFE_INTEGER);
  return {viewer:raw.viewer,context:{current,title:clean(c.title)||'Video',episodeName:clean(c.episodeName),resolution:clean(c.resolution,20)||'auto',poster:/^https:\/\//.test(c.poster||'')?clean(c.poster,500):''},position,duration,startedAt:raw.startedAt,hidden:raw.hidden===true};
}
export function getExternalPending(store=storage(),now=Date.now()){const row=normalizeExternalPending(read(PENDING,store),now);if(!row)write(PENDING,null,store);return row;}
export function saveExternalPending(raw,store=storage(),now=Date.now()){const next=normalizeExternalPending(raw,now);write(PENDING,next,store);return next;}
export function clearExternalPending(store=storage()){write(PENDING,null,store);}
export function parseExternalPosition(value){
  const text=String(value||'').trim();if(!/^\d{1,5}(?::\d{1,2}){0,2}$/.test(text))return null;
  const parts=text.split(':').map(Number);
  if(parts.slice(1).some(n=>n>=60))return null;
  const seconds=parts.reduce((total,n)=>total*60+n,0);
  return Number.isSafeInteger(seconds)&&seconds>=0?seconds:null;
}
