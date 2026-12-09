// Native video can advance after the browser drops an unsupported audio track,
// without a media error. Decoder bytes are positive evidence even during a
// silent scene. Do not route CDN audio through Web Audio: absent CORS permission
// would itself silence otherwise working playback.
export function supportsAudioDecodeCounter(video) {
  try {
    const bytes = video?.webkitAudioDecodedByteCount;
    return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0;
  } catch { return false; }
}
export class PlaybackAudioCheck {
  constructor({ graceSeconds = 5, baseline = 0 } = {}) {
    this.graceSeconds = graceSeconds; this.baseline = baseline; this.elapsed = 0; this.previous = null; this.state = 'unknown';
    this.firstPosition = null;
  }
  sample(video, now, visible = true) {
    if (this.state === 'decoded') return this.state;
    let bytes;
    try { bytes = video.webkitAudioDecodedByteCount; } catch {}
    const supported = typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0;
    if (supported && bytes < this.baseline) this.baseline = 0;
    if (supported && bytes > this.baseline) { this.state = 'decoded'; return this.state; }
    const current = Number(video.currentTime), rate = Math.max(.25, Number(video.playbackRate) || 1);
    const advancing = supported && visible && !video.paused && !video.ended && !video.seeking && video.readyState >= 3 && !video.muted && video.volume > 0;
    const previous = this.previous;
    this.previous = { now, current, advancing };
    if (advancing && this.firstPosition === null && Number.isFinite(current)) this.firstPosition = current;
    if (!advancing || !previous?.advancing || !Number.isFinite(current)) return this.state;
    const wall = (now - previous.now) / 1000, media = (current - previous.current) / rate;
    // Visible playback and PiP can receive moderately throttled callbacks.
    // Count bounded, clock-consistent progress across them, but never treat a
    // seek jump or a long suspension as an entire completed audio check.
    if (wall > 0 && wall <= 5 && media > 0 && media <= wall + .5) this.elapsed += Math.min(1.5, wall, media);
    if (this.elapsed >= this.graceSeconds) this.state = 'missing';
    return this.state;
  }
}

// One foreground playback choice at a time. Slow work from an older choice may
// settle, but cannot reopen a player, replace a newer choice, or hide its status.
export class LatestPlaybackAction {
  constructor() { this.current = null; }
  cancel() { this.current?.controller.abort(); this.current = null; }
  begin() {
    this.cancel();
    const controller = new AbortController();
    const action = {
      controller, signal: controller.signal,
      current: () => this.current === action && !controller.signal.aborted,
      check: () => { if (!action.current()) throw new DOMException('Playback cancelled.', 'AbortError'); },
      finish: () => { if (this.current === action) this.current = null; }
    };
    this.current = action;
    return action;
  }
}

// Short-lived, session-local preparations. A canceled waiter never launches a
// late Play, and clearing the scope aborts its background API work as well.
export class PlaybackPreparationCache {
  constructor({ now = Date.now, ttlMs = 60000, maxEntries = 8 } = {}) {
    Object.assign(this, { now, ttlMs, maxEntries }); this.rows = new Map();
  }
  delete(key) { const row=this.rows.get(key);row?.controller.abort();this.rows.delete(key); }
  clear() { for(const key of this.rows.keys())this.delete(key); }
  cancelPending() { for(const [key,row] of this.rows)if(!row.finished)this.delete(key); }
  get(key, load, { signal } = {}) {
    if(signal?.aborted)return Promise.reject(signal.reason || new DOMException('Playback cancelled.', 'AbortError'));
    let row=this.rows.get(key);
    if(row && row.until<=this.now()){this.delete(key);row=null;}
    if(!row){
      while(this.rows.size>=this.maxEntries){
        let victim=null;for(const [candidate,entry] of this.rows)if(!entry.waiters){victim=candidate;break;}
        this.delete(victim??this.rows.keys().next().value);
      }
      const controller=new AbortController();row={controller,finished:false,background:false,waiters:0,until:this.now()+this.ttlMs};
      const current=row;
      row.promise=Promise.resolve().then(()=>load(controller.signal)).then(value=>{
        if(controller.signal.aborted)throw controller.signal.reason;
        current.finished=true;current.until=this.now()+this.ttlMs;return value;
      }).catch(error=>{if(this.rows.get(key)===current)this.rows.delete(key);throw error;});
      this.rows.set(key,row);
    }
    if(!signal){row.background=true;return row.promise;}
    return new Promise((resolve,reject)=>{
      let waiting=true;row.waiters++;
      const release=()=>{if(waiting){waiting=false;row.waiters--;signal.removeEventListener('abort',stop);}};
      const stop=()=>{release();if(!row.finished&&!row.background&&!row.waiters&&this.rows.get(key)===row)this.delete(key);reject(signal.reason || new DOMException('Playback cancelled.', 'AbortError'));};
      signal.addEventListener('abort',stop,{once:true});
      row.promise.then(value=>{release();if(signal.aborted)stop();else resolve(value);},error=>{release();reject(error);});
    });
  }
}

const episodeSegmentCache=new Map();
const SEGMENT_LIMITS={recap:480,intro:300};
export function episodeSegmentIdentity(current){
  if(current?.type!=='series'||typeof current.id!=='string'||!/^tt[0-9]{7,8}$/.test(current.id)||!Number.isInteger(current.season)||current.season<1||!Number.isInteger(current.episode)||current.episode<1)return null;
  return {id:current.id,season:current.season,episode:current.episode};
}
function exactEpisode(payload,identity){
  return !!identity&&payload?.imdb_id===identity.id&&payload?.season===identity.season&&payload?.episode===identity.episode&&payload?.media_type==='tv'&&payload?.is_movie===false;
}
export function normalizeEpisodeSegments(payload,identity){
  if(!exactEpisode(payload,identity))return [];
  return ['recap','intro'].flatMap(type=>{
    const row=payload[type],start=row?.start_sec,end=row?.end_sec;
    if(payload['no_'+type]===true||!Number.isFinite(start)||!Number.isFinite(end)||start<0||end-start<5||end-start>SEGMENT_LIMITS[type]||end>900)return [];
    const confident=Number.isFinite(row.confidence)&&row.confidence>=.85&&row.confidence<=1&&Number.isInteger(row.submission_count)&&row.submission_count>=2;
    return [{type,start,end,confident}];
  }).sort((a,b)=>a.start-b.start||a.end-b.end);
}
export async function fetchEpisodeSegments(current,{signal,fetcher=globalThis.fetch}={}){
  const identity=episodeSegmentIdentity(current);
  if(!identity||signal?.aborted)return [];
  const key=identity.id+':'+identity.season+':'+identity.episode;
  const cached=episodeSegmentCache.get(key);
  if(cached&&Date.now()-cached.at<30*60*1000)return cached.segments;
  try{
    const url=new URL('https://stremio-web-ai.vercel.app/api/episode-segments');
    url.search=new URLSearchParams({imdb_id:identity.id,season:String(identity.season),episode:String(identity.episode)}).toString();
    const timeout=AbortSignal.timeout(5500);
    const result=await fetcher(url.href,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if(!result.ok||signal?.aborted)return [];
    const payload=await result.json();
    if(signal?.aborted||!exactEpisode(payload,identity))return [];
    const segments=normalizeEpisodeSegments(payload,identity);
    if(episodeSegmentCache.size>=64)episodeSegmentCache.delete(episodeSegmentCache.keys().next().value);
    episodeSegmentCache.set(key,{at:Date.now(),segments});
    return segments;
  }catch{return [];}
}
export function pickEpisodeSegment(segments,settings,time,duration,{allowAuto=false,used=new Set(),resumePosition=0,seekPosition=null}={}){
  if(!Number.isFinite(time)||!Number.isFinite(duration)||duration<=0)return null;
  for(const segment of segments){
    const mode=settings[segment.type==='recap'?'skipRecap':'skipIntro'];
    if(!['button','auto'].includes(mode)||time<segment.start||time>=segment.end-.4||segment.end>duration-2)continue;
    // Resume, rewind, late metadata, manual seek and uncertain timing leave an
    // explicit button rather than taking control of the current episode.
    const resumeInside=resumePosition>0&&resumePosition>=segment.start-.3;
    const seekInside=Number.isFinite(seekPosition)&&seekPosition>=segment.start-.3&&seekPosition<segment.end;
    const auto=mode==='auto'&&segment.confident&&allowAuto&&!used.has(segment.type)&&!resumeInside&&!seekInside&&time<=segment.start+3;
    return {...segment,auto};
  }
  return null;
}
