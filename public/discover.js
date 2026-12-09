import { createAiDiscovery } from './ai-discovery.js?v=release-1.2.31-playback.1';
import { getKidProfile } from './parental-controls.js?v=release-1.2.8-party.1';
import { LatestPlaybackAction, PlaybackPreparationCache, supportsAudioDecodeCounter } from './playback-lifecycle.js?v=release-1.2.31-playback.1';
import { createTrailerLink, addPosterRating, mountTitleExtras, refreshPosterRatings } from './title-details.js?v=release-1.2.16-details.1';
import { loadPublicSources, browserContainerHints, sourceHints, preparedSourceCompatibility } from './source-client.js?v=release-1.2.31-playback.1';
import { assessMediaAudio, audioLanguageName, blocksAutomaticAudio, trackLabel } from './playback-audio.js?v=release-1.2.31-playback.1';
import { getSettings, updateSettings } from './settings.js?v=release-1.2.31-playback.1';
import { listRecent, formatResumeTime } from './history.js?v=release-1.2.31-playback.1';
import { listWatchlist, isWatchlisted, toggleWatchlist } from './watchlist.js?v=release-1.2.8-party.1';
import { listSearchHistory, recordSearch, removeSearch } from './search-history.js?v=release-1.2.8-party.1';
import { applySourceMemory, getTitleQuality, setTitleQuality, setSourceBad, setAudioFeedback, applyTrackMemory, exactTrackFeedback, recordTrackFeedback } from './source-memory.js?v=release-1.2.31-playback.1';
const $ = id => document.getElementById(id);
const GB = 1024 ** 3;
const element = (tag, text = '', className = '') => { const el = document.createElement(tag); if (text) el.textContent = text; if (className) el.className = className; return el; };
const button = (label, fn, primary = false) => { const b = element('button', label, primary ? 'primary' : ''); b.type = 'button'; b.addEventListener('click', fn); return b; };
export const ARTWORK_HOSTS = Object.freeze(['images.metahub.space','live.metahub.space','image.tmdb.org','m.media-amazon.com']);
export function artworkCandidates(value, id) {
  const urls=[];
  try { const u=new URL(value); if(String(value).length<=2048&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&ARTWORK_HOSTS.includes(u.hostname)) urls.push(u.href); } catch {}
  if(/^tt[0-9]{5,12}$/.test(id||''))urls.push(`https://images.metahub.space/poster/medium/${id}/img`);
  return [...new Set(urls)].slice(0,2);
}
export function bindArtworkImage(img, value, id, timers=globalThis) {
  const candidates=artworkCandidates(value,id),attempts=[...candidates];
  if(candidates.length){const retry=new URL(candidates[0]);retry.searchParams.set('_artwork_retry','1');attempts.push(retry.href);}
  let index=0,timer=null;
  const cleanup=()=>{if(timer!==null)timers.clearTimeout(timer);timer=null;img.removeEventListener('error',failed);img.removeEventListener('load',loaded);};
  const loaded=()=>{img.hidden=false;cleanup();};
  const failed=()=>{
    if(timer!==null)timers.clearTimeout(timer);timer=null;
    if(!img.isConnected){cleanup();return;}
    if(index>=attempts.length){img.hidden=true;cleanup();return;}
    if(index===attempts.length-1){timer=timers.setTimeout(()=>{timer=null;if(img.isConnected)next();else cleanup();},350);}
    else next();
  };
  const next=()=>{img.hidden=false;img.src=attempts[index++];};
  img.loading='lazy';img.referrerPolicy='no-referrer';
  if(!attempts.length){img.hidden=true;return;}
  img.addEventListener('error',failed);img.addEventListener('load',loaded);next();
}
const image = (url, label, className, id) => { const i = element('img', '', className); i.alt = label; bindArtworkImage(i,url,id); return i; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const resolutionOf = s => String(s?.resolution || s?.quality || '').toLowerCase();
export function sourceMatchesResolution(source, resolution = 'auto') {
  if (!resolution || resolution === 'auto') return true;
  const value = resolutionOf(source);
  if (resolution === '2160p') return value.includes('2160') || value.includes('4k');
  return value.includes(resolution.replace('p', ''));
}
export const filterSourcesByResolution = (list, resolution = 'auto') => list.filter(s => sourceMatchesResolution(s, resolution));
// Release tags follow the episode or year marker, so title words such as
// "The Italian Job" are never read as a language tag. Episode titles also
// follow the marker ("German Guy"), so a full language word only counts when a
// release tag directly follows it ("german.dl", "russian.dub", "french.1080p").
const RELEASE_LANGUAGE_CODE=/(?:^|[^a-z])(?:rus|ukr|ger|fre|truefrench|vff|vfq|vf2|ita|latino|castellano|dublado|baibako|lostfilm|newstudio|jaskier)(?:[^a-z]|$)/i;
const RELEASE_LANGUAGE_WORD=/(?:^|[^a-z])(?:german|french|italian|spanish|russian|portuguese|hindi|polish|turkish|ukrainian|czech|hungarian|arabic)[ ._-]+(?:dl|dub(?:bed)?|audio|ac3|dd|aac|web|webrip|web-dl|hdtv|bluray|\d{3,4}p)(?:[^a-z0-9]|$)/i;
const RELEASE_ENGLISH_TAG=/(?:^|[^a-z])(?:eng|english)(?:[^a-z]|$)/i;
export function releaseLanguageTags(name){
  const text=String(name||''),marker=/s\d{1,2}[ ._-]?e\d{1,4}|(?:^|[^0-9])(?:19|20)\d{2}(?:[^0-9]|$)/i.exec(text);
  const tail=marker?text.slice(marker.index+marker[0].length):'';
  return{foreign:RELEASE_LANGUAGE_CODE.test(tail)||RELEASE_LANGUAGE_WORD.test(tail),english:RELEASE_ENGLISH_TAG.test(tail)};
}
export function sourceLanguagePreference(source){
  const languages=Array.isArray(source?.languages)?source.languages:[];
  if(languages.includes('en'))return languages.length===1?4:3;
  if(languages.length)return 0;
  const name=[source?.filename,source?.title].filter(Boolean).join(' '),tags=releaseLanguageTags(name);
  if(tags.foreign&&!tags.english)return 0;
  if(tags.english)return 3;
  // Cyrillic or CJK release names are usually dubs or fansubs with burned-in
  // subtitles. Keep them as a last resort rather than a first choice.
  if(/[\u0400-\u04ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(name)&&!tags.english)return 1;
  return /(?:^|[^a-z])dub(?:bed)?(?:[^a-z]|$)/i.test(name)?1:2;
}
export function sourceLanguageLabel(source){
  const inspected = source?.audioAssessment;
  if (inspected) return inspected.audio.length ? [...new Set(inspected.audio.map(track => audioLanguageName(track.language)))].join(' / ') + ' (track tags)' : 'No audio track';
  const languages=Array.isArray(source?.languages)?source.languages:[];
  const names={en:'English',ru:'Russian',fr:'French',es:'Spanish',de:'German',it:'Italian',pt:'Portuguese',pl:'Polish',ja:'Japanese',ko:'Korean',zh:'Chinese',hi:'Hindi',uk:'Ukrainian'};
  return languages.length?languages.map(code=>names[code]||code.toUpperCase()).join(' / '):sourceLanguagePreference(source)===1?'Dubbed · language unconfirmed':'Language unconfirmed';
}
function versionAudioCategory(source) {
  if (blocksAutomaticAudio(source.audioAssessment) || ['no-sound','wrong-language'].includes(source.exactFeedback)) return 'risk';
  if (['english','compatible'].includes(source.audioAssessment?.decision)) return 'supported';
  if (source.audioAssessment) return 'unknown';
  if (source.audioRisk || source.videoRisk || source.browserUnsupported || source.memoryBad || source.memoryAudio === 'bad') return 'risk';
  return sourceAudioConfidence(source) >= 2 ? 'supported' : 'unknown';
}
function versionLanguages(source) {
  if (source.audioAssessment) return source.audioAssessment.audio.map(track => track.languageCode);
  if (source.languages?.length) return source.languages;
  const tags = releaseLanguageTags([source.filename,source.title].join(' '));
  return [...(tags.english ? ['en'] : []), ...(tags.foreign ? ['other'] : [])];
}
export function filterVersionSources(list, { resolution, language, audio, cache, container, query, maxMB, sort } = {}) {
  const matches = (filter, value) => !filter || filter === 'any' || filter === value;
  const key = String(query || '').trim().toLowerCase();
  const result = list.filter(source => {
    const languages = versionLanguages(source);
    const languageMatch = !language || language==='any' || (language==='english' && languages.includes('en')) ||
      (language==='other' && languages.some(code=>code&&code!=='en')) || (language==='unknown' && (!languages.length || languages.includes('')));
    const cacheState = source.cached === true ? 'cached' : source.cached === false ? 'uncached' : 'unknown';
    const size = source.cachedSize ?? source.size;
    return (!resolution || resolution==='any' || sourceMatchesResolution(source,resolution)) && languageMatch &&
      matches(audio,versionAudioCategory(source)) && matches(cache,cacheState) &&
      matches(container,source.audioAssessment?.container||browserContainerHints(source).container||'unknown') &&
      (!key || [source.title,source.filename,source.cachedFilename,source.playbackFilename].some(value=>String(value||'').toLowerCase().includes(key))) &&
      (!(Number(maxMB)>0) || (Number.isFinite(size) && size<=Number(maxMB)*1024**2));
  });
  if (sort==='size') result.sort((a,b)=>(a.cachedSize??a.size??Infinity)-(b.cachedSize??b.size??Infinity));
  if (sort==='name') result.sort((a,b)=>String(a.title||'').localeCompare(String(b.title||'')));
  return result;
}
function versionAudioLabel(source) {
  const assessment = source.audioAssessment;
  const caption = { 'english':'English tagged · browser support indicated', 'compatible':'Browser support indicated',
    'no-audio':'No audio tracks', 'foreign':'No selectable English track', 'unsupported-audio':'Audio unsupported on this browser',
    'unsupported-video':'Video unsupported on this browser', 'reported':'Reported on this device', 'unknown':'Compatibility unknown' };
  if (assessment) return [assessment.selected?.report === 'english-confirmed' ? 'English confirmed on this device' : caption[assessment.decision],sourceLanguageLabel(source),'File headers'].filter(Boolean).join(' · ');
  if (source.exactFeedback==='wrong-language') return 'Wrong language reported on this device';
  if (source.exactFeedback==='no-sound') return 'No sound reported on this device';
  const languages = versionLanguages(source);
  const inferred = languages.length ? languages.map(code=>code==='other'?'Other language indicated':audioLanguageName(code)).join(' / ') : 'Language unknown';
  return [inferred,source.audioCodecs?.slice(0,4).join(' / ')||'Codec unknown','Index or filename · unverified'].join(' · ');
}
export function sourceAudioConfidence(source){
  if(source?.audioAssessment?.decision === 'english')return 3;
  if(source?.audioAssessment?.decision === 'compatible')return 2;
  if(source?.memoryAudio==='bad'||source?.audioRisk===true||sourceHints(source||{}).audioRisk)return 0;
  if(source?.memoryAudio==='good')return 3;
  return sourceHints(source||{}).audioCompatible?2:1;
}
// Most real releases never name their audio codec. Among those, MP4 files are
// nearly always AAC re-encodes, while untouched streaming-service WEB-DLs in
// MKV (".web.h264-GROUP.mkv") keep Dolby Digital Plus, which Chrome decodes as
// silence. This only orders unknown audio; the live decoder check still decides.
export function unknownAudioLikelihood(source){
  const name=[source?.filename,source?.playbackFilename,source?.title].filter(Boolean).join(' ');
  const container=browserContainerHints(source||{}).container;
  if(container==='mp4'||container==='m4v')return 2;
  const untouchedWeb=/(?:^|[^a-z0-9])web(?:[ ._-]?dl)?(?:[^a-z0-9]|$)/i.test(name)&&/(?:^|[^a-z0-9])h[ ._-]?264(?:[^a-z0-9]|$)/i.test(name)&&!/x[ ._-]?264/i.test(name);
  return untouchedWeb?0:1;
}
export function sourceAudioRank(source){
  const confidence=sourceAudioConfidence(source);
  return confidence===1?10+unknownAudioLikelihood(source):confidence*10;
}
export const AUDIO_RANKS=Object.freeze([30,20,12,11,10]);
// Many AAC releases are HEVC. Chrome plays HEVC through the phone's hardware
// decoder when one exists, so ask this browser instead of excluding them all.
// MKV, HDR and Dolby Vision HEVC stay excluded; failures still use recovery.
export function deviceHevcSupport(video=globalThis.document?.createElement?.('video')){
  const can=type=>{try{return video?.canPlayType?.(type)==='probably'||globalThis.MediaSource?.isTypeSupported?.(type)===true;}catch{return false;}};
  return Object.freeze({main:can('video/mp4; codecs="hvc1.1.6.L120.90"')||can('video/mp4; codecs="hev1.1.6.L120.90"'),main10:can('video/mp4; codecs="hvc1.2.4.L120.90"')||can('video/mp4; codecs="hev1.2.4.L120.90"')});
}
export function hevcPlayableOnDevice(source,support){
  if(!support?.main)return false;
  const name=[source?.filename,source?.playbackFilename,source?.title,source?.videoCodec].filter(Boolean).join(' ');
  const token=pattern=>new RegExp('(?:^|[^a-z0-9])(?:'+pattern+')(?:[^a-z0-9]|$)','i').test(name);
  if(!token('hevc|h[ ._-]?265|x265')||token('av1|xvid|divx'))return false;
  if(token('hdr(?:10)?(?:\\+|plus)?|dv|dovi|dolby[ ._-]?vision'))return false;
  const container=browserContainerHints(source||{}).container;
  if(container!=='mp4'&&container!=='m4v')return false;
  return !token('10[ ._-]?bit|main[ ._-]?10|hi10p?')||support.main10===true;
}
export function applyDeviceVideoSupport(list,support){
  const rows=Array.isArray(list)?list:[];
  if(!support?.main)return rows;
  return rows.map(source=>source?.videoRisk===true&&hevcPlayableOnDevice(source,support)?{...source,videoRisk:false,deviceVideoSupport:support}:source);
}
export function recommendSource(list, type = 'movie', resolution = 'auto', sizeProfile = getSettings().sourceSizeProfile, allowBrowserUnsupported = false) {
  let visible = filterSourcesByResolution(list, resolution).filter(source=>source.memoryBad!==true&&source.memoryAudio!=='bad'&&(allowBrowserUnsupported||source.browserUnsupported!==true)); if (!visible.length) return null;
  const safe=visible.filter(source=>!source.audioRisk&&!source.videoRisk),audioPool=safe.length?safe:visible;
  const preferredAudio=Math.max(...audioPool.map(sourceAudioConfidence));
  const languagePool=audioPool.filter(source=>sourceAudioConfidence(source)===preferredAudio);
  const preferredLanguage=Math.max(...languagePool.map(sourceLanguagePreference));
  visible=languagePool.filter(source=>sourceLanguagePreference(source)===preferredLanguage);
  const cachedVerified = visible.filter(s => s.cached === true && s.cachedBrowserPlayable === true && !s.audioRisk && !s.videoRisk);
  const cachedFriendly = visible.filter(s => s.cached === true && s.cachedBrowserPlayable !== false && s.browserFriendly && !s.audioRisk && !s.videoRisk);
  const cachedContainer = visible.filter(s => s.cached === true && s.cachedBrowserPlayable !== false && s.browserContainer && !s.audioRisk && !s.videoRisk);
  const cachedUnknown = visible.filter(s => s.cached === true && s.cachedBrowserPlayable !== false && s.containerStatus !== 'supported' && !s.audioRisk && !s.videoRisk);
  const browserSafe = visible.filter(s => s.browserFriendly && !s.audioRisk);
  const browserContainer = visible.filter(s => s.browserContainer && !s.audioRisk && !s.videoRisk);
  const pool = cachedVerified.length ? cachedVerified : cachedFriendly.length ? cachedFriendly : cachedContainer.length ? cachedContainer : cachedUnknown.length ? cachedUnknown : browserSafe.length ? browserSafe : browserContainer.length ? browserContainer : visible;
  const preferredContainer=pool.some(source=>source.browserContainer&&source.containerStatus!=='conditional')?pool.filter(source=>source.containerStatus!=='conditional'):pool;
  const profile = ['data','balanced','quality'].includes(sizeProfile) ? sizeProfile : 'balanced';
  const limits = profile === 'data' ? { movie:1.5 * GB, series:.6 * GB } : profile === 'quality' ? { movie:6 * GB, series:2 * GB } : { movie:3 * GB, series:1 * GB };
  const limit = limits[type === 'series' ? 'series' : 'movie'];
  const rank = s => {
    const r = resolutionOf(s), sizeScore = s.size == null ? 15 : s.size <= limit ? 110 : -Math.min(140, (s.size / limit - 1) * 90);
    const seedScore = Number.isSafeInteger(s.seeders) ? Math.min(35, Math.log2(s.seeders + 1) * 5) : 0;
    const cacheFileScore = s.cachedBrowserPlayable === true ? 220 : s.cachedBrowserPlayable === false ? -500 : 0;
    return (s.score || 0) + (s.memoryBonus || 0) + (s.cached === true ? 260 : 0) + cacheFileScore + (s.browserFriendly ? 100 : 0) - (s.audioRisk ? 180 : 0) - (s.videoRisk ? 100 : 0)
      + (r.includes('720') ? 135 : r.includes('1080') ? 55 : 0) + sizeScore + seedScore;
  };
  return [...preferredContainer].sort((a,b)=>rank(b)-rank(a)||(a.size??Infinity)-(b.size??Infinity))[0];
}
export const preferredSource = list => recommendSource(list, 'movie', 'auto');
export function automaticSourceOrder(list, type = 'movie', resolution = 'auto', sizeProfile = 'balanced') {
  let remaining=(Array.isArray(list)?list:[]).filter(source=>source.memoryBad!==true&&source.memoryAudio!=='bad'&&source.browserUnsupported!==true&&source.cachedBrowserPlayable!==false&&source.audioRisk!==true&&source.videoRisk!==true&&sourceAudioConfidence(source)>0&&sourceLanguagePreference(source)>0),ordered=[];
  const passes=resolution&&resolution!=='auto'?[resolution,'auto']:['auto'];
  // A quality preference must not fill the bounded candidate list with unknown
  // audio while compatible or confirmed sound is available at another quality.
  for(const audioRank of AUDIO_RANKS)for(const pass of passes){
    while(true){
      const pool=remaining.filter(source=>sourceAudioRank(source)===audioRank);
      const best=recommendSource(pool,type,pass,sizeProfile);if(!best)break;
      ordered.push(best);const key=sourceRecoveryKey(best);remaining=remaining.filter(source=>source!==best&&sourceRecoveryKey(source)!==key);
    }
  }
  return ordered;
}
export const NO_CACHED_BROWSER_SOURCE_MESSAGE = 'Sources were found, but no cached Chrome-compatible version could be opened automatically.';
export const AUTOMATIC_SOURCE_PREPARE_TIMEOUT_MS = 5000;
export const AUTOMATIC_SOURCE_TOTAL_TIMEOUT_MS = 18000;
export const AUTOMATIC_SOURCE_CANDIDATES = 8;
export const WARM_PREPARE_CEILING = 3;
// Counts requests made in the last windowMs; used to keep warm-ups inside the server's per-minute limit.
export function createRequestWindow({ now = Date.now, windowMs = 60000, maxRemembered = 32 } = {}) {
  const times = [];
  return {
    note() { times.push(now()); if (times.length > maxRemembered) times.shift(); },
    count() { const since = now() - windowMs; while (times.length && times[0] <= since) times.shift(); return times.length; }
  };
}
export function isAutomaticCandidateFailure(error) {
  if (['BROWSER_CONTAINER_UNSUPPORTED','BROWSER_AUDIO_UNSUPPORTED','BROWSER_VIDEO_UNSUPPORTED','AUDIO_COMPATIBILITY_UNCONFIRMED','CACHED_SOURCE_NOT_READY','PREPARED_ITEM_MISSING'].includes(error?.code)) return true;
  return error?.code === 'TORBOX_OPERATION_FAILED' && /\bcach(?:e|ed)\b/i.test(error?.message || '');
}
export function validatePreparedSource(source,result,{unattended=false,requireCompatibleAudio=false,allowBrowserUnsupported=false}={}){
  const compatibility=preparedSourceCompatibility(source,result?.file,result?.compatibility);
  if(compatibility.videoRisk&&source?.deviceVideoSupport&&hevcPlayableOnDevice({...source,...compatibility,filename:result?.file?.filename||result?.file?.title||source.filename},source.deviceVideoSupport))compatibility.videoRisk=false;
  let code='',message='';
  if(unattended&&compatibility.browserUnsupported&&!allowBrowserUnsupported){code='BROWSER_CONTAINER_UNSUPPORTED';message='This file uses a format that cannot play in this browser. Trying another version.';}
  else if(unattended&&compatibility.audioRisk){code='BROWSER_AUDIO_UNSUPPORTED';message='This file has Dolby/DTS audio that may be silent in this browser. Trying another version.';}
  else if(unattended&&compatibility.videoRisk){code='BROWSER_VIDEO_UNSUPPORTED';message='This file uses a video codec that may not play in this browser. Trying another version.';}
  // Saved sound feedback can cover a whole season torrent. It cannot certify
  // the actual selected file when native audio verification is unavailable.
  else if(requireCompatibleAudio&&!compatibility.audioCompatible){code='AUDIO_COMPATIBILITY_UNCONFIRMED';message='This alternative has no compatible audio information. Trying another version.';}
  if(code){const error=new Error(message);error.code=code;throw error;}
  return compatibility;
}
export function sourcesForAudioRequirement(list, requireCompatibleAudio=false) {
  const sources=Array.isArray(list)?list:[];
  if(!requireCompatibleAudio)return sources;
  // A strict check cannot accept memory alone. Do not let those rows consume
  // the candidate budget ahead of compatible audio; leave saved feedback intact.
  return sources.map(source=>source.memoryAudio==='good'&&!sourceHints(source).audioCompatible
    ?{...source,memoryAudio:'unknown'}:source);
}
// Each candidate costs one server preparation (8 per minute per session). A
// strict audio check rejects untagged releases after preparing them, so most
// real release names (which rarely state the audio codec) would spend the whole
// budget and leave the next request rate-limited. Keep every candidate whose
// listing already shows compatible audio, and at most one unknown probe whose
// actual prepared file may still establish it (e.g. a season pack).
export const STRICT_AUDIO_UNKNOWN_PROBES = 1;
export function strictAudioCandidates(ordered, requireCompatibleAudio=false, maxUnknown=STRICT_AUDIO_UNKNOWN_PROBES) {
  const rows=Array.isArray(ordered)?ordered:[];
  if(!requireCompatibleAudio)return rows;
  let unknown=0;
  return rows.filter(source=>sourceAudioConfidence(source)>=2||(sourceAudioConfidence(source)===1&&unknown++<maxUnknown));
}
export function automaticCachedSourceOrder(list, type = 'movie', resolution = 'auto', sizeProfile = 'balanced') {
  // An unavailable cache lookup is not proof that a source is uncached. The
  // preparation request independently enforces cached-only behavior.
  return automaticSourceOrder((Array.isArray(list)?list:[]).filter(source=>source.cached!==false),type,resolution,sizeProfile);
}
export function browserPreparationOptions(list, type = 'movie', resolution = 'auto', sizeProfile = 'balanced', limit = 3) {
  const eligible=(Array.isArray(list)?list:[]).filter(source=>
    (source.browserContainer===true||source.browserFriendly===true||source.cachedBrowserPlayable===true)&&
    source.cachedBrowserPlayable!==false&&source.browserUnsupported!==true&&
    source.audioRisk!==true&&source.videoRisk!==true&&source.memoryBad!==true&&source.memoryAudio!=='bad'
  );
  const regular=eligible.filter(source=>!/\b(?:superfan|extended(?:[ ._-]+cut)?)\b/i.test([source.filename,source.title].filter(Boolean).join(' ')));
  let remaining=regular.length?regular:eligible,ordered=[];
  const passes=resolution&&resolution!=='auto'?[resolution,'auto']:['auto'];
  for(const audioRank of AUDIO_RANKS)for(const pass of passes){
    while(ordered.length<Math.max(0,limit)){
      const pool=remaining.filter(source=>sourceAudioRank(source)===audioRank);
      const best=recommendSource(pool,type,pass,sizeProfile);if(!best)break;
      ordered.push(best);const key=sourceRecoveryKey(best);
      remaining=remaining.filter(source=>source!==best&&sourceRecoveryKey(source)!==key);
    }
  }
  return ordered;
}
export function browserPreparationCandidate(list, type = 'movie', resolution = 'auto', sizeProfile = 'balanced') {
  return browserPreparationOptions(list,type,resolution,sizeProfile,1)[0]||null;
}
export function selectAutomaticVideoFile(files = [], videoSupport = null) {
  let rows=(Array.isArray(files)?files:[]).filter(file=>{if(!file?.id)return false;const named={...file,filename:file.filename||file.title},hints=sourceHints(named);return !hints.browserUnsupported&&!hints.audioRisk&&(!hints.videoRisk||hevcPlayableOnDevice(named,videoSupport));});
  const compatible=rows.filter(file=>sourceHints({...file,filename:file.filename||file.title}).audioCompatible);
  if(compatible.length)rows=compatible;
  const supported=rows.find(file=>{const hints=browserContainerHints(file);return hints.browserContainer&&hints.containerStatus!=='conditional';});
  if(supported)return supported;
  const conditional=rows.find(file=>browserContainerHints(file).browserContainer);
  if(conditional)return conditional;
  return rows.find(file=>!browserContainerHints(file).browserUnsupported)||null;
}
function automaticBudgetError(){const error=new Error('Cached source checks took too long.');error.code='CACHED_SOURCE_NOT_READY';return error;}
export function isRecoverableSourceFailure(error) {
  return error?.name==='TimeoutError'||['NO_CACHED_BROWSER_SOURCE','CACHED_SOURCE_NOT_READY','PREPARED_ITEM_MISSING','SOURCE_EXPIRED','SOURCE_TIMEOUT','SOURCE_ALL_UNAVAILABLE','TORBOX_UNAVAILABLE','TORBOX_TIMEOUT','TORBOX_CONNECTION_ERROR','TORBOX_HTTP_ERROR','TORBOX_RATE_LIMITED','TORBOX_PLAN_RESTRICTED','TORBOX_ACCESS_DENIED','TORBOX_NOT_CONFIGURED','CACHE_SCHEMA','INVALID_PROVIDER_RESPONSE','PROVIDER_RESPONSE_TOO_LARGE'].includes(error?.code)||isAutomaticCandidateFailure(error);
}
const blockedCacheChecks=new Set(['TORBOX_RATE_LIMITED','TORBOX_PLAN_RESTRICTED','TORBOX_ACCESS_DENIED','TORBOX_NOT_CONFIGURED','CACHE_SCHEMA','INVALID_PROVIDER_RESPONSE','PROVIDER_RESPONSE_TOO_LARGE']);
const diagnosticCodes=new Set([...blockedCacheChecks,'NO_CACHED_BROWSER_SOURCE','CACHED_SOURCE_NOT_READY','PREPARED_ITEM_MISSING','SOURCE_EXPIRED','SOURCE_TIMEOUT','SOURCE_ALL_UNAVAILABLE','SOURCE_RESPONSE_INVALID','SOURCE_RESPONSE_TOO_LARGE','SOURCE_IDENTITY_MISMATCH','TORBOX_UNAVAILABLE','TORBOX_TIMEOUT','TORBOX_HTTP_ERROR','TORBOX_OPERATION_FAILED','CACHE_CHECK_FAILED','BROWSER_CONTAINER_UNSUPPORTED','BROWSER_AUDIO_UNSUPPORTED','BROWSER_VIDEO_UNSUPPORTED','AUDIO_COMPATIBILITY_UNCONFIRMED','CREATE_UNCERTAIN','SLOW_DOWN']);
export function playbackFailureDetails(target,sources,failure={},eligibleCount=0,build=new URL(import.meta.url).searchParams.get('v')||'unversioned'){
  const rows=Array.isArray(sources)?sources:[],containers={},languages={english:0,foreignOnly:0,unconfirmed:0};
  const knownContainers=new Set(['mp4','m4v','webm','mkv','avi','wmv','ts','m2ts','mts','mpg','mpeg','mov','ogv','ogg','iso','dmg']);
  for(const source of rows){const value=browserContainerHints(source).container,container=knownContainers.has(value)?value:value?'other':'unknown';containers[container]=(containers[container]||0)+1;const preference=sourceLanguagePreference(source);languages[preference>=3?'english':preference===0?'foreignOnly':'unconfirmed']++;}
  const cleanTarget={type:['movie','series'].includes(target?.type)?target.type:'unknown',id:/^tt[0-9]{5,12}$/.test(target?.id||'')?target.id:''};
  if(cleanTarget.type==='series'){if(Number.isSafeInteger(target.season)&&target.season>=0&&target.season<=999)cleanTarget.season=target.season;if(Number.isSafeInteger(target.episode)&&target.episode>=1&&target.episode<=9999)cleanTarget.episode=target.episode;}
  const cache=failure?.registered||{};
  return{target:cleanTarget,appBuild:/^[a-zA-Z0-9._-]{1,80}$/.test(build)?build:'unknown',failureCode:diagnosticCodes.has(failure?.code)?failure.code:failure?.name==='TimeoutError'?'TIMEOUT':'UNKNOWN',sourceCount:rows.length,containerCounts:containers,eligibleCount:Number.isSafeInteger(eligibleCount)&&eligibleCount>=0?eligibleCount:0,cacheAvailability:['checked','unknown'].includes(cache.cacheAvailability)?cache.cacheAvailability:'not_checked',cacheErrorCode:diagnosticCodes.has(cache.cacheErrorCode)?cache.cacheErrorCode:'',languageCounts:languages};
}
function abortableDelay(ms,signal){
  if(signal?.aborted)return Promise.reject(signal.reason||new DOMException('Playback cancelled.','AbortError'));
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);const stop=()=>{clearTimeout(timer);reject(signal.reason||new DOMException('Playback cancelled.','AbortError'));};signal?.addEventListener('abort',stop,{once:true});});
}
async function withinAutomaticBudget(action,signal){
  if(!signal)return action();if(signal.aborted)throw automaticBudgetError();
  return new Promise((resolve,reject)=>{let settled=false;const stop=()=>{if(settled)return;settled=true;reject(automaticBudgetError());};signal.addEventListener('abort',stop,{once:true});
    Promise.resolve().then(action).then(value=>{if(settled)return;settled=true;signal.removeEventListener('abort',stop);resolve(value);},error=>{if(settled)return;settled=true;signal.removeEventListener('abort',stop);reject(error);});
  });
}
// Give a confirmed working season pack first refusal for the next episode,
// without treating one episode's decoded audio as proof about another file.
// Only apply the preference to safe, cached candidates for that exact target.
export function preferSameTorrent(ordered,preferredTorrentHash,requireCompatibleAudio=false){
  const rows=Array.isArray(ordered)?ordered:[];
  const hash=typeof preferredTorrentHash==='string'?preferredTorrentHash.toLowerCase():'';
  if(!/^[a-f0-9]{40}$/.test(hash))return rows;
  const index=rows.findIndex(source=>source?.hash?.toLowerCase()===hash&&source.cached!==false&&
    source.cachedBrowserPlayable!==false&&source.browserUnsupported!==true&&source.audioRisk!==true&&
    source.videoRisk!==true&&source.memoryBad!==true&&source.memoryAudio!=='bad'&&
    sourceLanguagePreference(source)>0&&(!requireCompatibleAudio||sourceAudioConfidence(source)>=2));
  return index>0?[rows[index],...rows.slice(0,index),...rows.slice(index+1)]:rows;
}
export async function resolveAutomaticCachedSource(list,target,resolution,{prepare,onCandidate,onRejected,maxCandidates=AUTOMATIC_SOURCE_CANDIDATES,sizeProfile='balanced',totalTimeoutMs=AUTOMATIC_SOURCE_TOTAL_TIMEOUT_MS,requireCompatibleAudio=false,unknownProbes=STRICT_AUDIO_UNKNOWN_PROBES,preferredTorrentHash=''}={}){
  if(typeof prepare!=='function')throw new TypeError('Automatic source preparation is not configured.');
  const ordered=automaticCachedSourceOrder(list,target?.type||'movie',resolution,sizeProfile);
  const candidates=strictAudioCandidates(preferSameTorrent(ordered,target?.type==='series'?preferredTorrentHash:'',requireCompatibleAudio),requireCompatibleAudio,unknownProbes).slice(0,Math.max(0,maxCandidates));
  if(!candidates.length){const error=new Error(NO_CACHED_BROWSER_SOURCE_MESSAGE);error.code='NO_CACHED_BROWSER_SOURCE';throw error;}
  const budgetSignal=Number.isFinite(totalTimeoutMs)&&totalTimeoutMs>0?AbortSignal.timeout(totalTimeoutMs):null;
  for(const source of candidates){
    if(onCandidate)onCandidate(source);
    try{return{source,result:await withinAutomaticBudget(()=>prepare(source,{signal:budgetSignal}),budgetSignal)};}
    catch(error){
      if(!isAutomaticCandidateFailure(error))throw error;
      if(onRejected)onRejected(source,error);
    }
  }
  const error=new Error(NO_CACHED_BROWSER_SOURCE_MESSAGE);error.code='NO_CACHED_BROWSER_SOURCE';throw error;
}
// Catalog dates are advisory for manual selection; auto-next still respects them.
export function upcomingEpisodeLabel(released, now = Date.now()) {
  const timestamp = Date.parse(released);
  if (!Number.isFinite(timestamp) || timestamp <= now) return '';
  return 'Expected ' + new Intl.DateTimeFormat('en-US', {month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).format(timestamp);
}
export function episodeQueue(meta, target, now = Date.now()) {
  if (!meta || target?.type !== 'series' || !Array.isArray(meta.episodes)) return [];
  const ordered = [...meta.episodes].sort((a,b)=>a.season-b.season||a.episode-b.episode);
  const index = ordered.findIndex(e => e.season === target.season && e.episode === target.episode);
  if (index < 0) return [];
  return ordered.slice(index + 1).filter(e => !e.released || Date.parse(e.released) <= now).map(e => ({ type:'series', id:meta.id, season:e.season, episode:e.episode, name:e.name || `Episode ${e.episode}` }));
}
export function lowerResolutionOrder(current, selected = 'auto') {
  const value = String(current || selected || '').toLowerCase();
  const tier = value.includes('2160') || value.includes('4k') ? '2160p' : value.includes('1080') ? '1080p' : value.includes('720') ? '720p' : value.includes('480') ? '480p' : selected !== 'auto' ? selected : '720p';
  const order = ['2160p','1080p','720p','480p']; const index = order.indexOf(tier);
  return index >= 0 ? order.slice(index + 1) : ['720p','480p'];
}
export function sourceRecoveryKey(source) {
  const hash=String(source?.hash||'').trim().toLowerCase();if(hash)return `hash:${hash}`;
  const id=String(source?.id||'').trim();if(id)return `id:${id}`;
  const fallback=[source?.provider,source?.filename||source?.title,source?.resolution||source?.quality].map(value=>String(value||'').trim().toLowerCase()).filter(Boolean).join('|');
  return fallback?`source:${fallback}`:'';
}
// Never recommend the copy already playing as a replacement. A refreshed
// search may issue a new selection token, but hash + exact filename survive.
export function isCurrentPlaybackSource(source, current) {
  if(!source||!current)return false;
  if(source.asset&&current.asset)return source.asset===current.asset;
  if(source.id&&current.id&&source.id===current.id)return true;
  const hash=String(source.hash||'').trim().toLowerCase();
  const playingHash=String(current.hash||'').trim().toLowerCase();
  const filename=String(source.filename||source.title||'').trim().toLowerCase();
  // The actual episode file can differ from a containing season-pack title.
  // Compare the original indexed source descriptor, not the prepared file.
  const playingFilename=String(current.sourceFilename||current.filename||current.title||'').trim().toLowerCase();
  return !!hash&&hash===playingHash&&!!filename&&filename===playingFilename;
}
export const MAX_AUTOMATIC_SOURCE_ATTEMPTS = 3;
// When this browser can observe decoded audio, each switched version is
// verified by sound, not by its name. Allow enough versions to get past the
// common silent Dolby WEB-DLs while staying inside the server's eight
// preparations per minute; the viewer can ask for more after that.
export const MAX_AUDIO_RECOVERY_ATTEMPTS = 5;
export const MORE_AUDIO_RECOVERY_ATTEMPTS = 4;
export function recoverySourceOrder(list, context = {}, type = context?.current?.type || 'movie', sizeProfile = 'balanced') {
  const attempted=new Set([...(Array.isArray(context?.recoveryTried)?context.recoveryTried:[]),...(Array.isArray(context?.recoverySkipped)?context.recoverySkipped:[])]),currentKey=sourceRecoveryKey(context?.sourceInfo);if(currentKey)attempted.add(currentKey);
  let remaining=(Array.isArray(list)?list:[]).filter(source=>{const key=sourceRecoveryKey(source);return key&&!attempted.has(key)&&source.audioRisk!==true&&source.videoRisk!==true&&source.browserUnsupported!==true&&sourceAudioConfidence(source)>0&&sourceLanguagePreference(source)>0;});
  const current=String(context?.sourceResolution||context?.sourceInfo?.resolution||'').toLowerCase();
  const currentTier=current.includes('2160')||current.includes('4k')?'2160p':current.includes('1080')?'1080p':current.includes('720')?'720p':current.includes('480')?'480p':'';
  const requested=context?.resolution&&context.resolution!=='auto'?context.resolution:currentTier||'auto';
  const tiers=[...new Set([requested,...lowerResolutionOrder(currentTier||context?.sourceResolution,context?.resolution||'auto'),'auto'])];
  const ordered=[];
  // On every automatic retry, known sound outranks resolution. Unknown metadata
  // may still be checked after those options, but readyFile must obtain
  // positive audio evidence from the actual prepared file before playing it.
  for(const audioRank of AUDIO_RANKS)for(const resolution of tiers){
    while(true){
      const pool=remaining.filter(source=>sourceAudioRank(source)===audioRank);
      const best=recommendSource(pool,type,resolution,sizeProfile);if(!best)break;
      ordered.push(best);const key=sourceRecoveryKey(best);remaining=remaining.filter(source=>source!==best&&sourceRecoveryKey(source)!==key);
    }
  }
  return ordered;
}
export function boundedRecoverySourceOrder(list, context = {}, type = context?.current?.type || 'movie', sizeProfile = 'balanced', maxAttempts = MAX_AUTOMATIC_SOURCE_ATTEMPTS) {
  const attempted=new Set(Array.isArray(context?.recoveryTried)?context.recoveryTried:[]),currentKey=sourceRecoveryKey(context?.sourceInfo);if(currentKey)attempted.add(currentKey);
  if(attempted.size>=maxAttempts)return [];
  return recoverySourceOrder(list,context,type,sizeProfile).slice(0,maxAttempts-attempted.size);
}
export function recoveryAttemptLimit(context = {}, audioObservable = true) {
  if(context?.audioRecovery!==true||!audioObservable)return MAX_AUTOMATIC_SOURCE_ATTEMPTS;
  return Math.max(MAX_AUDIO_RECOVERY_ATTEMPTS,Number.isSafeInteger(context?.recoveryAllowance)?context.recoveryAllowance:0);
}
const formatBytes = value => Number.isFinite(value) && value > 0 ? (value >= GB ? `${(value / GB).toFixed(value >= 10*GB ? 1 : 2)} GB` : `${Math.max(1,Math.round(value/1024**2))} MB`) : '—';
const qualityText = s => [s.resolution || s.quality, s.releaseQuality, s.videoCodec, ...(s.audioCodecs || []).slice(0,2), s.container].filter(Boolean).join(' · ') || 'Unknown';
const feedNames = { popular:'Popular', featured:'Featured', new:'New' };
const getResolution = target => getTitleQuality(target) || getSettings().resolution;
export function createDiscoveryUI({ api, play, driveTest, guard, resumeActivity }) {
  const playbackActions=new LatestPlaybackAction();
  const preparations=new PlaybackPreparationCache();
  // Recent explicit and auto-next preparation requests against the per-session limit.
  const prepareRequests=createRequestWindow();
  const warmRequests=createRequestWindow();
  const audioDecodeObservable=supportsAudioDecodeCounter(document.createElement('video'));
  const hevcSupport=deviceHevcSupport(document.createElement('video'));
  let closingTitleForPlayback=false;
  const cancelPlayback=()=>{playbackActions.cancel();resumeActivity?.hide?.();};
  let active=false, guestMode=false, catalogGeneration=0, titleGeneration=0, sourceGeneration=0, preparationGeneration=0, nextUpGeneration=0;
  let catalogAbort,titleAbort,sourceAbort,searchTimer,pollTimer,metas=[],nextSkip=null,currentMeta,titleExtrasCleanup;

  function cancelSource(){++preparationGeneration;++sourceGeneration;sourceAbort?.abort();clearTimeout(pollTimer);}
  function cancelTitle(){++titleGeneration;titleAbort?.abort();titleExtrasCleanup?.();titleExtrasCleanup=null;preparations.cancelPending();cancelSource();}
  function message(id,text,error=false){$(id).textContent=text;$(id).classList.toggle('error',error);}
  function savedResumeForTarget(target){
    if(!target)return null;
    const row=listRecent().find(item=>item.type===target.type&&item.id===target.id&&(target.type!=='series'||(item.season===target.season&&item.episode===target.episode)));
    if(!row||row.completed||!(row.position>0))return null;
    if(row.duration>0&&row.duration-row.position<20)return null;
    return row;
  }
  function resumeTitle(meta,target,episodeName=''){
    const title=meta?.name||'your video';
    if(target?.type==='series'&&episodeName)return title+' · '+episodeName;
    return title;
  }
  function showResumeActivity(meta,target,episodeName='',startOver=false){
    const row=startOver?null:savedResumeForTarget(target);
    if(!startOver&&!row)return null;
    const label=resumeTitle(meta,target,episodeName);
    resumeActivity?.show?.(startOver?'Starting '+label+' over…':'Resuming '+label+'…',startOver?'Getting the video ready from the beginning.':'Finding your saved video and a playable source.');
    return row||{startOver:true};
  }
  function applyBrowsePreferences(){
    const settings=getSettings();if(!settings.rememberBrowse)return;
    $('catalog-type').value=settings.catalogType;$('catalog-feed').value=settings.catalogFeed;$('catalog-genre').value=settings.catalogGenre;
  }
  function persistBrowsePreferences(){
    if(!getSettings().rememberBrowse)return;
    updateSettings({catalogType:$('catalog-type').value,catalogFeed:$('catalog-feed').value,catalogGenre:$('catalog-genre').value});
  }
  function applySearchMode(){
    const query=$('search').value.trim(),searching=!!query&&!guestMode;
    document.body.classList.toggle('search-mode',searching);
    const heading=$('search-results-heading');
    if(heading){heading.hidden=!searching;heading.textContent=searching?`Search results for “${query}”`:'Search results';}
  }
  function renderSearchHistory(){
    const section=$('search-history-section'),list=$('search-history-list'),settings=getSettings(),query=$('search').value.trim();
    if(!section||!list||guestMode||!settings.showSearchHistory||query){if(section)section.hidden=true;return;}
    const rows=listSearchHistory($('viewer').value).slice(0,settings.searchHistoryLimit);section.hidden=!rows.length;
    const fragment=document.createDocumentFragment();
    for(const row of rows){
      const chip=element('span','','search-history-chip'),open=button(row.query,()=>{$('search').value=row.query;applySearchMode();section.hidden=true;browse();}),remove=button('×',event=>{event.stopPropagation();removeSearch($('viewer').value,row.query);renderSearchHistory();});
      remove.className='search-history-remove';remove.setAttribute('aria-label',`Remove search ${row.query}`);chip.append(open,remove);fragment.append(chip);
    }
    list.replaceChildren(fragment);
  }
  async function renderNextUp(){
    const generation=++nextUpGeneration,section=$('next-up-section'),list=$('next-up-list'),settings=getSettings();
    if(!section||!list||guestMode||!settings.showNextUp){if(section)section.hidden=true;return;}
    const latest=new Map();
    for(const item of listRecent())if(item.type==='series'&&!latest.has(item.id))latest.set(item.id,item);
    const candidates=[...latest.values()].filter(item=>item.completed).slice(0,Math.max(settings.nextUpLimit,3));
    if(!candidates.length){section.hidden=true;list.replaceChildren();return;}
    section.hidden=false;list.replaceChildren(element('span','Finding next episodes…','muted'));
    const cards=[];
    for(const item of candidates){
      if(generation!==nextUpGeneration||!active||guestMode)return;
      try{
        const data=await api(`/api/discover/meta?type=series&id=${item.id}`,{signal:AbortSignal.timeout(12000)}),meta=data.meta;
        const next=episodeQueue(meta,{type:'series',id:item.id,season:item.season,episode:item.episode})[0];if(!next)continue;
        const episode=meta.episodes.find(e=>e.season===next.season&&e.episode===next.episode),card=element('article','','next-up-card');
        card.append(image(meta.poster,'','next-up-thumb',meta.id));
        const copy=element('div','','next-up-copy');copy.append(element('strong',meta.name),element('span',`S${next.season}E${next.episode} · ${episode?.name||next.name||'Next episode'}`,'muted'));
        const playButton=button('Play',()=>quickPlay(meta,next,episode?.name||next.name||'',playButton),true);card.append(copy,playButton);cards.push(card);
        if(cards.length>=settings.nextUpLimit)break;
      }catch{}
    }
    if(generation!==nextUpGeneration)return;
    if(!cards.length){section.hidden=true;list.replaceChildren();return;}section.hidden=false;list.replaceChildren(...cards);
  }
  async function resolveQuickTarget(meta){
    const data=(meta?.type==='movie'||meta?.episodes?.length)?{meta}:await api(`/api/discover/meta?type=${meta.type}&id=${meta.id}`,{signal:AbortSignal.timeout(15000)}),full=data.meta;
    if(full.type==='movie')return{meta:full,target:{type:'movie',id:full.id},episodeName:''};
    const history=listRecent().filter(item=>item.type==='series'&&item.id===full.id),latest=history[0];
    if(latest&&!latest.completed)return{meta:full,target:{type:'series',id:full.id,season:latest.season,episode:latest.episode},episodeName:full.episodes.find(e=>e.season===latest.season&&e.episode===latest.episode)?.name||latest.episodeName||''};
    if(latest?.completed){
      const next=episodeQueue(full,{type:'series',id:full.id,season:latest.season,episode:latest.episode})[0];
      if(next)return{meta:full,target:next,episodeName:full.episodes.find(e=>e.season===next.season&&e.episode===next.episode)?.name||next.name||''};
    }
    const released=full.episodes.filter(e=>!e.released||Date.parse(e.released)<=Date.now()).sort((a,b)=>(a.season===0)-(b.season===0)||a.season-b.season||a.episode-b.episode),first=released[0];
    if(!first)throw new Error('No released episode is available.');
    return{meta:full,target:{type:'series',id:full.id,season:first.season,episode:first.episode},episodeName:first.name||''};
  }
  function openQuickActions(meta){
    if(!meta||guestMode)return;const dialog=$('quick-actions-dialog'),area=$('quick-actions-content');$('quick-actions-title').textContent=meta.name||'Title';area.replaceChildren();
    const favorite=button(isWatchlisted($('viewer').value,meta)?'Remove from My list':'Add to My list',()=>{toggleWatchlist($('viewer').value,meta);renderWatchlist();favorite.textContent=isWatchlisted($('viewer').value,meta)?'Remove from My list':'Add to My list';});
    const playButton=button('Play',async()=>{try{const resolved=await resolveQuickTarget(meta);dialog.close();await quickPlay(resolved.meta,resolved.target,resolved.episodeName,playButton);}catch(e){message('catalog-message',e.message,true);}},true);
    const shareButton=button('Share',async()=>{try{const resolved=await resolveQuickTarget(meta);dialog.close();await quickDriveShare(resolved.meta,resolved.target,resolved.episodeName,shareButton);}catch(e){message('catalog-message',e.message,true);}});shareButton.hidden=typeof driveTest!=='function';shareButton.classList.add('advanced-only');
    const details=button('Details',()=>{dialog.close();showTitle(meta);});
    area.append(playButton,favorite,shareButton,details);if(!dialog.open)dialog.showModal();
  }
  function posterCard(meta,onOpen=()=>showTitle(meta),allowQuickActions=true){
    let longPressed=false,timer=null;
    const card=button('',()=>{if(longPressed){longPressed=false;return;}onOpen()});card.className='poster-card';card.setAttribute('aria-label',`Open ${meta.name}`);
    const art=element('div','','poster-art');art.append(image(meta.poster,'','poster-image',meta.id));art.append(element('span',meta.name,'poster-fallback'));
    card.append(art,element('strong',meta.name),element('span',meta.year||(meta.type==='series'?'Show':'Movie'),'muted'));
    addPosterRating(card,meta);
    if(!allowQuickActions)return card;
    const cancel=()=>{if(timer)clearTimeout(timer);timer=null;};
    card.addEventListener('pointerdown',event=>{longPressed=false;if(!getSettings().longPressShortcuts||event.button>0)return;cancel();timer=setTimeout(()=>{longPressed=true;openQuickActions(meta);},550);});
    for(const name of ['pointerup','pointercancel','pointerleave'])card.addEventListener(name,cancel);
    card.addEventListener('contextmenu',event=>{if(!getSettings().longPressShortcuts)return;event.preventDefault();cancel();longPressed=true;openQuickActions(meta);});
    return card;
  }
  const ai=createAiDiscovery({api,canUse:()=>active&&!guestMode&&!document.body.classList.contains('kid-mode')&&getKidProfile($('viewer').value).enabled!==true,viewer:()=>$('viewer').value,posterCard,openTitle:meta=>showTitle(meta),history:listRecent,watchlist:listWatchlist});
  function updateWatchlistButton(){
    const control=$('toggle-watchlist');if(!control)return;
    control.hidden=guestMode||!currentMeta;if(control.hidden)return;
    control.textContent=isWatchlisted($('viewer').value,currentMeta)?'Remove from My list':'Add to My list';
  }
  function renderWatchlist(){
    const section=$('watchlist-section'),list=$('watchlist-list'),settings=getSettings();
    if(!section||!list||guestMode||!settings.showWatchlist){if(section)section.hidden=true;return;}
    const rows=listWatchlist($('viewer').value).slice(0,settings.watchlistLimit);
    section.hidden=!rows.length;$('watchlist-count').textContent=rows.length?String(rows.length):'';
    const fragment=document.createDocumentFragment();
    for(const meta of rows){
      fragment.append(posterCard(meta));
    }
    list.replaceChildren(fragment);
  }
  async function openDiscover(){guestMode=false;ai.refresh();$('page-title').textContent='Discover';$('search').placeholder='Search movies and shows';applyBrowsePreferences();applySearchMode();renderWatchlist();renderSearchHistory();renderNextUp();await browse();}

  async function browse(more=false){
    if(!active||guestMode)return;const offset=more?nextSkip:0;if(offset===null)return;
    const generation=++catalogGeneration;catalogAbort?.abort();catalogAbort=new AbortController();$('catalog-more').disabled=true;$('catalog-retry').hidden=true;
    if(!more){metas=[];nextSkip=null;$('catalog-grid').replaceChildren();$('catalog-more').hidden=true;}
    const query=$('search').value.trim();applySearchMode();message('catalog-message',query?'Searching…':'Loading browse…');
    try{
      const params=new URLSearchParams({type:query?'all':$('catalog-type').value,q:query,skip:String(offset),genre:query?'':$('catalog-genre').value,feed:query?'popular':$('catalog-feed').value});
      const data=await api('/api/discover/catalog?'+params,{signal:AbortSignal.any([catalogAbort.signal,AbortSignal.timeout(20000)])});
      if(generation!==catalogGeneration||!active||guestMode)return;
      metas=more?[...new Map([...metas,...data.metas].map(m=>[m.id,m])).values()]:data.metas;nextSkip=data.nextSkip;
      const fragment=document.createDocumentFragment();
      for(const meta of metas){
        fragment.append(posterCard(meta));
      }
      $('catalog-grid').replaceChildren(fragment);$('catalog-more').hidden=nextSkip===null;
      if(query){if(!more)recordSearch($('viewer').value,query);message('catalog-message',metas.length?`${metas.length} results`:'No matches. Try a shorter title or IMDb ID.');}
      else {const shown=feedNames[data.feed]||'Browse';message('catalog-message',data.fallback?`${feedNames[data.requestedFeed]||'Browse'} unavailable · showing ${shown}`:metas.length?shown:'No titles in this browse view.');}
    }catch(e){
      if(generation===catalogGeneration&&active&&!guestMode){message('catalog-message',query?(e.name==='TimeoutError'?'Search timed out.':e.message):'Browse is temporarily unavailable. Search still works.',true);$('catalog-retry').hidden=false;}
    }finally{if(generation===catalogGeneration)$('catalog-more').disabled=false;}
  }

  function buildContext(meta,target,episodeName,resolution,source){
    const sourceInfo = source ? { ...source, filename: source.playbackFilename || source.cachedFilename || source.filename,
      sourceFilename: source.filename || source.title || '' } : null;
    return { title: meta?.name || '', poster: meta?.poster || '', episodeName: episodeName || '',
      resolution, current: { ...target, name: episodeName || '' }, sourceResolution: source?.resolution || source?.quality || '',
      sourceInfo, queue: target.type === 'series' ? episodeQueue(meta, target) : [] };
  }
  const closeTitleForPlayback = () => { if (!guestMode && $('title-dialog').open) {closingTitleForPlayback=true;$('title-dialog').close();} };

  async function ensureService(){ if(typeof guard==='function') await guard(); }
  const inspections = new Map();
  const inspectionReasons = new Set(['inspection-busy', 'inspection-timeout', 'header-limit', 'range-ignored', 'invalid-range',
    'media-rate-limited', 'media-unavailable', 'media-redirect', 'inspection-unavailable', 'incomplete-header', 'unrecognized-container']);
  async function enrich(source, metadata) {
    source.asset = metadata?.asset || source.asset;
    source.audioAssessment = await assessMediaAudio(metadata, { feedback: exactTrackFeedback(source) });
    source.inspectionReason = inspectionReasons.has(metadata?.reason) ? metadata.reason : 'unknown';
  }
  async function inspectFile(source, file, signal) {
    const known = file.asset && inspections.get(file.asset);
    let metadata = known?.until > Date.now() ? known.metadata : null;
    if (!metadata && !guestMode) {
      const timeout = AbortSignal.timeout(9500);
      try {
        metadata = await api('/api/playback/inspect', { method: 'POST', data: { videoId: file.id }, background: true,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      } catch (error) {
        if (signal?.aborted) throw error;
        metadata = { state: 'unknown', reason: error?.status === 429 ? 'media-rate-limited' : 'inspection-unavailable' };
      }
    }
    if (file.asset && metadata?.asset && file.asset !== metadata.asset) {
      const error = new Error('TorBox changed the exact episode file. Refresh the source list.');error.code = 'PLAYBACK_FILE_CHANGED';throw error;
    }
    if (metadata?.state === 'inspected' && metadata.asset) {
      if (inspections.size >= 128 && !inspections.has(metadata.asset)) inspections.delete(inspections.keys().next().value);
      inspections.set(metadata.asset, { metadata, until: Date.now() + 30 * 60000 });
    }
    source.asset = file.asset || metadata?.asset || null;
    await enrich(source, metadata);
  }

  async function registeredSources(target, signal, {fast=false,complete=false,refresh=false,all=false}={}){
    all &&= !guestMode;
    const lookup=await loadPublicSources(target,{signal,api,fast,complete,refresh,all,withMetadata:true}),sources=lookup.sources;
    if(!sources.length){
      const error=new Error(lookup.complete&&!lookup.warning?'The source indexes returned no versions for this episode.':'The source search is incomplete. Check again.');
      error.code='NO_CACHED_BROWSER_SOURCE';error.complete=lookup.complete;error.registered={sources:[],complete:lookup.complete,warning:lookup.warning};throw error;
    }
    const result=await api('/api/discover/sources'+(all?'?all=1':''),{method:'POST',data:{target,sources,...(all&&{manual:true})},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
    if(!result.sources?.length){
      const error=new Error(result.warning||'No version could be verified for this episode. Check again.');
      error.code='NO_CACHED_BROWSER_SOURCE';error.complete=lookup.complete;throw error;
    }
    const registered=applyTrackMemory(target,applyDeviceVideoSupport(applySourceMemory(target,result.sources),hevcSupport));
    await Promise.all(registered.map(source => {
      const row=source.asset&&inspections.get(source.asset);
      return row?.until>Date.now()?enrich(source,row.metadata):null;
    }));
    return { ...result, complete: lookup.complete, limited: lookup.limited, warning: [lookup.warning, result.warning].filter(Boolean).join(' '), sources: registered };
  }

  async function readyFile(source, { signal, unattended=false, allowBrowserUnsupported=false, requireCompatibleAudio=unattended&&!audioDecodeObservable, waitForPreparation=true, onlyCached=source.cached===true, preparationTimeoutMs=300000, initialTimeoutMs=waitForPreparation?30000:AUTOMATIC_SOURCE_PREPARE_TIMEOUT_MS, onProgress, chooseFile, inspect=true } = {}){
    const deadline=Date.now()+(waitForPreparation?preparationTimeoutMs:initialTimeoutMs);
    const preparationSignal=AbortSignal.timeout(waitForPreparation?preparationTimeoutMs:initialTimeoutMs);
    const boundedSignal=signal?AbortSignal.any([signal,preparationSignal]):preparationSignal;
    const request=async(path,options,timeoutMs)=>{const timeout=AbortSignal.timeout(Math.max(1,Math.min(timeoutMs,deadline-Date.now())));try{return await api(path,{...options,signal:AbortSignal.any([boundedSignal,timeout])});}catch(error){if((!waitForPreparation||onlyCached)&&(timeout.aborted||preparationSignal.aborted)&&!signal?.aborted)throw automaticBudgetError();throw error;}};
    onProgress?.(onlyCached?'Checking the cached copy in TorBox…':'Sending your selected torrent to TorBox…');
    prepareRequests.note();
    let result=await request('/api/discover/prepare',{method:'POST',data:{source:source.id,onlyCached}},initialTimeoutMs);
    let pollMs = onlyCached ? 450 : 1800;
    while(Date.now()<deadline){
      if(boundedSignal.aborted){if(preparationSignal.aborted&&!signal?.aborted)throw automaticBudgetError();throw boundedSignal.reason;}
      if(result.state==='ready'||result.state==='browser_unsupported'){
        onProgress?.('Checking the selected file’s audio tracks…');
        const compatibility=preparedSourceCompatibility(source,result.file,result.compatibility);
        Object.assign(source,compatibility,{playbackFilename:result.file?.filename||result.file?.title||source.filename});
        if (inspect && !allowBrowserUnsupported) await inspectFile(source, result.file, signal);
        if (unattended && !allowBrowserUnsupported && blocksAutomaticAudio(source.audioAssessment)) {
          const error = new Error('The exact file’s tracks do not qualify for automatic playback.');
          error.code = source.audioAssessment.decision; throw error;
        }
        // Release labels are only a fallback when the header could not be read.
        // A verified track overrides conflicting filename and provider hints.
        if (!source.audioAssessment && unattended) validatePreparedSource(source,result,{unattended,requireCompatibleAudio,allowBrowserUnsupported});
        return {...result,compatibility};
      }
      if(result.state==='choose_file'){
        if (!chooseFile) {
          const error = new Error('Choose the exact episode file in this version.');error.code='FILE_CHOICE_REQUIRED';throw error;
        }
        const selected = await chooseFile(result.files, boundedSignal);
        boundedSignal.throwIfAborted();
        result=await request('/api/discover/status?'+new URLSearchParams({source:source.id,file:selected.id}),{},waitForPreparation?12000:AUTOMATIC_SOURCE_PREPARE_TIMEOUT_MS);
        continue;
      }
      if(result.state!=='preparing'){
        const error = new Error(result.message || 'This source is unavailable.');
        error.code = result.state === 'uncertain' ? 'CREATE_UNCERTAIN' : 'CACHED_SOURCE_NOT_READY';
        throw error;
      }
      source.preparing = true;
      const percent = Number.isFinite(result.progress) ? ' · ' + Math.round(result.progress * 100) + '%' : '';
      onProgress?.(onlyCached?'Waiting for the cached file to become ready…':(result.message || 'TorBox is preparing this version.') + percent);
      try{await abortableDelay(Math.min(pollMs,Math.max(1,deadline-Date.now())),boundedSignal);}
      catch(error){if(preparationSignal.aborted&&!signal?.aborted)throw automaticBudgetError();throw error;}
      pollMs = Math.min(onlyCached ? 850 : 6500, pollMs * 1.45);
      result=await request('/api/discover/status?'+new URLSearchParams({source:source.id}),{},waitForPreparation?12000:AUTOMATIC_SOURCE_PREPARE_TIMEOUT_MS);
    }
    if(!waitForPreparation||onlyCached)throw automaticBudgetError();
    const error = new Error('TorBox is still preparing this version. Check this version again later.');error.code='PREPARING';throw error;
  }

  const terminalTrackDecisions = new Set(['no-audio','unsupported-audio','unsupported-video','foreign','reported','FILE_CHOICE_REQUIRED','PLAYBACK_FILE_CHANGED']);
  const rateLimitCodes = new Set(['SLOW_DOWN', 'TORBOX_RATE_LIMITED', 'SOURCE_RATE_LIMITED']);
  function cacheFailure(registered) {
    const messages = {
      TORBOX_RATE_LIMITED: 'TorBox is temporarily limiting requests. Wait a minute, then check again.',
      TORBOX_ACCESS_DENIED: 'TorBox could not authorize this check. Check your account connection.',
      TORBOX_PLAN_RESTRICTED: 'TorBox reported an account restriction while checking availability.',
      TORBOX_NOT_CONFIGURED: 'Connect your TorBox account to check availability.'
    };
    const code = registered.cacheErrorCode;
    return Object.assign(new Error(messages[code] || registered.warning || 'TorBox availability could not be checked.'), { code });
  }
  function playableEvidence(source) {
    if (blocksAutomaticAudio(source.audioAssessment) || ['wrong-language','no-sound'].includes(source.exactFeedback)) return -1;
    if (source.audioAssessment?.decision === 'english') return 7 + Number(source.exactAudio);
    if (source.audioAssessment?.decision === 'compatible') return 5;
    if (source.audioAssessment) return source.audioAssessment.selected?.support === 'uncertain-codec' ? 0 : 2;
    if (sourceLanguagePreference(source) === 0 || source.browserUnsupported || source.cachedBrowserPlayable === false || source.audioRisk || source.videoRisk) return 0;
    if (source.exactAudio || source.familyAudio) return 5;
    if (sourceAudioConfidence(source) >= 2) return sourceLanguagePreference(source) >= 3 ? 5 : 4;
    return sourceLanguagePreference(source) === 1 ? 1 : 3;
  }

  function trackOrder(sources, resolution, preferHash='') {
    return [...sources].sort((a,b) =>
      playableEvidence(b)-playableEvidence(a) ||
      Number(b.cached===true)-Number(a.cached===true) ||
      Number(Boolean(preferHash)&&b.hash===preferHash)-Number(Boolean(preferHash)&&a.hash===preferHash) ||
      Number(sourceMatchesResolution(b,resolution))-Number(sourceMatchesResolution(a,resolution)) ||
      sourceAudioRank(b)-sourceAudioRank(a) ||
      (Number(b.score)||0)+(Number(b.memoryBonus)||0)-(Number(a.score)||0)-(Number(a.memoryBonus)||0) ||
      (a.size??Infinity)-(b.size??Infinity)
    );
  }

  async function findReady(sourceList, resolution, {
    signal, maxCandidates = 4, requireCompatibleAudio = !audioDecodeObservable,
    preferredTorrentHash = '', onCandidate, onRejected, alreadyPrepared = new Set()
  } = {}) {
    const remainingRequests = Math.max(0, 8-prepareRequests.count());
    const budget = () => Math.min(typeof maxCandidates === 'function' ? maxCandidates() : maxCandidates, remainingRequests);
    const ordered = trackOrder(sourceList.filter(source => source.cached !== false &&
      !source.memoryBad && playableEvidence(source) >= 0 && !alreadyPrepared.has(sourceRecoveryKey(source))),resolution,preferredTorrentHash);
    let best = null, inspected = 0;
    if (ordered.length && budget() === 0) {
      const error = new Error('TorBox is limiting preparation. Try again shortly.');error.code='SLOW_DOWN';throw error;
    }
    for (const [index, source] of ordered.entries()) {
      if(index>=budget())break;
      if (signal?.aborted) throw signal.reason;
      onCandidate?.(source);
      const key = sourceRecoveryKey(source);
      alreadyPrepared.add(key);
      try {
        const result = await readyFile(source,{signal,unattended:true,onlyCached:true,waitForPreparation:false,requireCompatibleAudio});
        const rank = playableEvidence(source);
        if (source.audioAssessment) inspected++;
        if (rank <= 0 || (requireCompatibleAudio && rank < 4)) continue;
        if (!best || rank > best.rank) best = {source,result,rank};
        // Confirmed English wins immediately. If the provider did not allow
        // inspection, preserve the strongest available evidence and avoid
        // turning every Play into a series of redundant TorBox preparations.
        if (rank >= 7 || (!source.audioAssessment && !inspected && rank >= 3)) break;
      } catch(error) {
        onRejected?.(source,error);
        if (signal?.aborted) throw signal.reason;
        if (rateLimitCodes.has(error.code) || blockedCacheChecks.has(error.code)) { if (best) break; throw error; }
        if (!terminalTrackDecisions.has(error.code) && !isAutomaticCandidateFailure(error) && !isRecoverableSourceFailure(error)) throw error;
      }
    }
    return best;
  }

  async function preparedPlayback(target,resolution,{signal,onCandidate,refresh=false,preferredTorrentHash='',warm=false}={}){
    const key=JSON.stringify([target.type,target.id,target.season??null,target.episode??null,resolution,getSettings().sourceSizeProfile,$('viewer').value,preferredTorrentHash]);
    if(refresh)preparations.delete(key);
    const notify = source => { if(!signal?.aborted)onCandidate?.(source); };
    const interactive = () => !!onCandidate || (warm && (preparations.rows.get(key)?.waiters || 0)>0);
    const prepared = await preparations.get(key,async backgroundSignal=>{
      const bounded=AbortSignal.any([backgroundSignal,AbortSignal.timeout(45000)]);
      const checked = new Set();
      let registered, fallback, firstFailure;
      try {
        registered=await registeredSources(target,bounded,{fast:true,refresh});
        // A short initial index can omit the previous release family or season pack.
        if(preferredTorrentHash&&!registered.complete&&!registered.sources.some(source=>source.hash===preferredTorrentHash&&
          source.cached===true&&playableEvidence(source)>=4)){
          registered=await registeredSources(target,bounded,{complete:true});
        }
        if(blockedCacheChecks.has(registered.cacheErrorCode)) throw cacheFailure(registered);
        const fastBudget = () => registered.complete&&interactive()?4:1;
        const firstBatch=registered.complete?registered.sources:registered.sources.filter(source=>playableEvidence(source)>=4);
        const initial = await findReady(firstBatch, resolution, {signal:bounded,onCandidate:notify,
          maxCandidates:fastBudget, preferredTorrentHash, alreadyPrepared:checked,
          requireCompatibleAudio:!audioDecodeObservable || !registered.complete});
        if (initial && (registered.complete || initial.rank >= 7)) return { ...initial, registered, warmed:warm };
        if (initial) fallback = initial;
      } catch (error) {
        firstFailure = error;
        if (bounded.aborted || rateLimitCodes.has(error.code) || blockedCacheChecks.has(error.code) || (!registered && error.complete !== false)) {
          error.registered = registered || error.registered;throw error;
        }
      }
      if (!registered?.complete) {
        try {
          registered = await registeredSources(target,bounded,{complete:true});
          if(blockedCacheChecks.has(registered.cacheErrorCode)) throw cacheFailure(registered);
          const ready = await findReady(registered.sources, resolution, {signal:bounded,onCandidate:notify,
            maxCandidates:()=>interactive()?4:1, preferredTorrentHash, alreadyPrepared:checked});
          if (ready && (!fallback || ready.rank > fallback.rank)) fallback = ready;
        } catch (error) {
          if (!fallback) { error.registered = registered || error.registered;throw error; }
        }
      }
      if (fallback) return { ...fallback, registered, warmed:warm };
      const error=firstFailure || new Error(NO_CACHED_BROWSER_SOURCE_MESSAGE);
      error.code ||= 'NO_CACHED_BROWSER_SOURCE';error.registered=registered || error.registered;throw error;
    },{signal});
    const remembered = applyTrackMemory(target, applySourceMemory(target, [prepared.source]))[0];
    if(remembered.memoryBad || ['no-sound','wrong-language'].includes(remembered.exactFeedback)){
      preparations.delete(key);
      const error = new Error('The saved version was reported on this device. Choose another version.');
      error.code = 'NO_CACHED_BROWSER_SOURCE';error.registered=prepared.registered;throw error;
    }
    if(onCandidate && prepared.warmed && prepared.source.audioAssessment && prepared.rank<7 && prepared.registered.sources.length>1){
      try{
        const alternative=await findReady(prepared.registered.sources,resolution,{signal,onCandidate:notify,
          maxCandidates:3,alreadyPrepared:new Set([sourceRecoveryKey(prepared.source)])});
        if(alternative&&alternative.rank>prepared.rank)return {...alternative,registered:prepared.registered};
      }catch(error){if(signal?.aborted)throw error;}
    }
    return prepared;
  }
  // Prewarm one cached candidate while there is room under the provider limit.
  // A viewer pressing Play can continue the same search with a foreground budget.
  function warmPlayback(target){
    if(!active||prepareRequests.count()>=WARM_PREPARE_CEILING||warmRequests.count()>=WARM_PREPARE_CEILING)return;
    warmRequests.note();
    void preparedPlayback(target,getResolution(target),{warm:true}).catch(()=>{});
  }

  function clearPlaybackFallback(){const area=$('play-fallback');if(area)area.replaceChildren();}
  async function ensureFallbackTitle(meta,target){
    if($('title-dialog').open&&currentMeta?.id===meta.id)return true;
    const opening=showTitle(meta,target?.season),generation=titleGeneration;
    await opening;
    return active&&generation===titleGeneration&&$('title-dialog').open&&!playbackActions.current;
  }
  async function prepareAndPlayFallback(meta,target,episodeName,resolution,source,button,buttons,overrides={}){
    const action=playbackActions.begin();
    const bounded=ms=>AbortSignal.any([action.signal,AbortSignal.timeout(ms)]);
    const cachedRetry=source.cached===true,label=cachedRetry?'Retry & Play':'Prepare & Play';
    const resumeRow=overrides.forceStartOver?null:savedResumeForTarget(target);
    if(resumeRow)resumeActivity?.show?.('Resuming '+resumeTitle(meta,target,episodeName)+'…','Preparing the version you selected in TorBox.');
    try{
      for(const item of buttons)item.disabled=true;
      button.textContent='Preparing…';
      message('detail-message','Preparing this version in TorBox…');
      if(resumeRow)resumeActivity?.update?.('Resuming '+resumeTitle(meta,target,episodeName)+'…','TorBox is preparing the selected version.');
      const result=await readyFile(source,{signal:bounded(cachedRetry?25000:330000),unattended:true,waitForPreparation:true,onlyCached:cachedRetry,
        preparationTimeoutMs:cachedRetry?15000:300000,onProgress:stage=>message('detail-message',stage)});
      action.check();
      const context=buildContext(meta,target,episodeName,resolution,source);
      if(resumeRow)context.resumeIntent=true;
      Object.assign(context,overrides);
      clearPlaybackFallback();
      if($('source-dialog').open)$('source-dialog').close();closeTitleForPlayback();
      action.check();action.finish();
      return await play(result.file,context);
    }catch(error){if(!action.current())return false;action.finish();
      resumeActivity?.hide?.();
      message('detail-message',error.message,true);
      for(const item of buttons)item.disabled=false;
      button.textContent=label;
      return false;
    }
  }
  function renderPlaybackFallback(meta,target,episodeName,resolution,sources,overrides={},failure={}){
    const area=$('play-fallback');if(!area)return false;
    const blocked=blockedCacheChecks.has(failure?.code)||blockedCacheChecks.has(failure?.registered?.cacheErrorCode);
    const options=blocked?[]:trackOrder(sources.filter(source => !source.memoryBad && playableEvidence(source) >= 1),resolution).slice(0,3);
    area.replaceChildren();
    const panel=element('section','','play-fallback-panel');
    const cacheUnknown=failure?.registered?.cacheAvailability==='unknown';
    const retry=button('Check again',()=>quickPlay(meta,target,episodeName,retry,overrides,{refresh:true}));retry.dataset.action='retry-sources';
    const lookupFailed=['SOURCE_TIMEOUT','SOURCE_ALL_UNAVAILABLE','SOURCE_RESPONSE_INVALID','SOURCE_RESPONSE_TOO_LARGE','SOURCE_IDENTITY_MISMATCH'].includes(failure?.code);
    panel.append(
      element('strong','This version could not be opened yet.','play-fallback-title'),
      element('p',blocked||lookupFailed?failure.message:cacheUnknown?'TorBox availability could not be confirmed. Check again, or select a version below.':options.length?'Check again for a ready copy, or select a version below. Playback stays here in the app.':'No compatible version was confirmed. Browse all versions or check again.','play-fallback-copy')
    );
    const choices=element('div','','play-fallback-choices'),buttons=[];
    for(const [index,source] of options.entries()){
      const row=element('div','','play-fallback-row'),copy=element('div','','play-fallback-source');
      const shownSize=formatBytes(source.size);
      copy.append(
        element('strong',index===0?'Recommended':'Alternative'),
        element('span',[source.resolution||source.quality||'Auto',shownSize!=='—'?shownSize:'',sourceLanguageLabel(source)].filter(Boolean).join(' · ')),
        element('small',source.filename||source.title||'Browser-compatible source')
      );
      const action=button(source.cached===true?'Retry & Play':'Prepare & Play',()=>prepareAndPlayFallback(meta,target,episodeName,resolution,source,action,buttons,overrides),index===0);action.dataset.action='prepare-source';
      buttons.push(action);row.append(copy,action);choices.append(row);
    }
    buttons.push(retry);
    const browse = button('Browse all versions', () => openOptions(meta,target,episodeName,{complete:true}));
    panel.append(choices,retry,browse);
    if(options.length)panel.append(element('p','Check again and Retry & Play use cached copies only. Prepare & Play can start a TorBox download, including a containing torrent larger than the episode shown here.','play-fallback-note'));
    const diagnostic=playbackFailureDetails(target,sources,failure,blocked?0:browserPreparationOptions(applySourceMemory(target,sources),target.type,resolution,getSettings().sourceSizeProfile,sources.length).length);
    const details=element('details'),pre=element('pre',JSON.stringify(diagnostic,null,2)),copied=element('span','','play-fallback-note');details.hidden=true;pre.style.whiteSpace='pre-wrap';pre.style.overflowWrap='anywhere';details.append(element('summary','Playback details'),pre);
    const copy=button('Copy playback details',async()=>{try{await navigator.clipboard.writeText(pre.textContent);copied.textContent='Playback details copied.';}catch{details.hidden=false;details.open=true;copied.textContent='Copy the playback details below.';}});copy.dataset.action='copy-playback-details';copy.classList.add('text-button');panel.append(copy,copied,details);
    area.append(panel);
    return true;
  }

  async function quickPlay(meta,target,episodeName='',trigger,overrides={},{refresh=false}={}){
    const action=playbackActions.begin();
    const bounded=ms=>AbortSignal.any([action.signal,AbortSignal.timeout(ms)]);
    const original=trigger?.textContent;if(trigger){trigger.disabled=true;trigger.textContent='Opening…';}
    const resumeRow=showResumeActivity(meta,target,episodeName,overrides.forceStartOver===true);
    clearPlaybackFallback();message('detail-message','Finding the recommended source…');
    let resolution,registered;
    try{
      if(resumeRow)resumeActivity?.update?.('Resuming '+resumeTitle(meta,target,episodeName)+'…','Checking the player connection.');
      await ensureService();action.check();
      if(resumeRow)resumeActivity?.update?.('Resuming '+resumeTitle(meta,target,episodeName)+'…','Finding a playable source.');
      resolution=getResolution(target);
      const {source:best,result,registered:readySources}=await preparedPlayback(target,resolution,{signal:bounded(45000),refresh,onCandidate:()=>{
        action.check();message('detail-message','Checking cached browser-compatible source…');
        if(resumeRow)resumeActivity?.update?.('Resuming '+resumeTitle(meta,target,episodeName)+'…','Checking a ready browser-compatible version.');
      }});
      registered=readySources;
      action.check();
      const context=buildContext(meta,target,episodeName,resolution,best);
      if(resumeRow)context.resumeIntent=true;
      Object.assign(context,overrides);
      if(resumeRow)resumeActivity?.update?.('Resuming '+resumeTitle(meta,target,episodeName)+'…','Opening the video and loading your saved position.');
      if($('source-dialog').open)$('source-dialog').close();closeTitleForPlayback();
      action.check();action.finish();
      const moved=await play(result.file,context);if(!moved)resumeActivity?.hide?.();return moved;
    }catch(e){if(!action.current())return false;action.finish();registered=e.registered||registered;
      resumeActivity?.hide?.();
      if(isRecoverableSourceFailure(e)&&await ensureFallbackTitle(meta,target)&&renderPlaybackFallback(meta,target,episodeName,resolution,registered?.sources||[],overrides,e)){
        message('detail-message','Playback needs another check. See the options below.');
        return false;
      }
      message('detail-message',e.message,true);
      return false;
    }
    finally{if(trigger&&trigger.isConnected){trigger.disabled=false;trigger.textContent=original;}}
  }

  async function quickDriveShare(meta,target,episodeName='',trigger){
    if(typeof driveTest!=='function')return false;
    const original=trigger?.textContent;if(trigger){trigger.disabled=true;trigger.textContent='Preparing…';}
    message('detail-message','Finding the recommended source for Drive…');
    try{
      await ensureService();
      const resolution=getResolution(target),registered=await registeredSources(target,AbortSignal.timeout(45000));
      const best=recommendSource(registered.sources,target.type,resolution,getSettings().sourceSizeProfile,true)||recommendSource(registered.sources,target.type,'auto',getSettings().sourceSizeProfile,true);
      if(!best)throw new Error('No source matches this resolution.');
      message('detail-message',best.cached?'Preparing Drive export…':'Preparing the recommended source in TorBox…');
      const result=await readyFile(best,{signal:AbortSignal.timeout(330000),unattended:true,allowBrowserUnsupported:true});
      const context=buildContext(meta,target,episodeName,resolution,best);
      if($('source-dialog').open)$('source-dialog').close();
      if($('title-dialog').open)$('title-dialog').close();
      await driveTest(result.file,context);return true;
    }catch(e){message('detail-message',e.message,true);return false;}
    finally{if(trigger&&trigger.isConnected){trigger.disabled=false;trigger.textContent=original;}}
  }

  function titleResolutionControl(meta){
    const target={type:meta.type,id:meta.id},label=element('label','This title quality','compact-select advanced-only'),select=element('select');
    for(const [value,text] of [['','Use default'],['480p','480p'],['720p','720p'],['1080p','1080p'],['2160p','4K']]){const option=element('option',text);option.value=value;select.append(option);}
    select.value=getTitleQuality(target);select.addEventListener('change',()=>setTitleQuality(target,select.value));label.append(select);return label;
  }

  async function showTitle(meta,preferredSeason=null){
    cancelPlayback();cancelTitle();currentMeta=null;const generation=titleGeneration;titleAbort=new AbortController();$('title-content').replaceChildren();$('episode-area').replaceChildren();$('title-similar').replaceChildren();$('title-similar').hidden=true;clearPlaybackFallback();
    $('detail-title').textContent=meta.name;$('toggle-watchlist').hidden=true;message('detail-message','Loading…');if(!$('title-dialog').open)$('title-dialog').showModal();
    $('title-dialog').scrollTop=0;
    try{
      const data=await api(`/api/discover/meta?type=${meta.type}&id=${meta.id}`,{signal:AbortSignal.any([titleAbort.signal,AbortSignal.timeout(20000)])});
      if(generation!==titleGeneration||!$('title-dialog').open||!active)return;currentMeta=data.meta;updateWatchlistButton();
      const summary=element('div','','title-summary');summary.append(image(currentMeta.poster,currentMeta.name,'detail-poster',currentMeta.id));
      const copy=element('div','','title-copy');copy.append(element('p',[currentMeta.year,currentMeta.runtime,...currentMeta.genres].filter(Boolean).join(' · '),'muted'),element('p',currentMeta.description||'','title-description'));summary.append(copy);
      const ratings=element('div','','title-ratings');ratings.id='title-ratings';ratings.setAttribute('aria-live','polite');copy.append(ratings);
      $('title-content').replaceChildren(summary);message('detail-message','');
      if(currentMeta.type==='movie')renderMovieActions(currentMeta);else renderEpisodes(currentMeta,preferredSeason);
      renderTitleExtras();
    }catch(e){if(generation===titleGeneration&&active)message('detail-message',e.name==='AbortError'?'Cancelled.':e.message,true);}
  }

  function renderTitleExtras(){
    titleExtrasCleanup?.();titleExtrasCleanup=null;
    const ratings=$('title-ratings'),similar=$('title-similar'),meta=currentMeta,generation=titleGeneration;
    if(!ratings||!similar||!meta)return;
    if(guestMode){$('ai-similar')?.remove();ratings.replaceChildren();similar.replaceChildren();similar.hidden=true;return;}
    const restricted=document.body.classList.contains('kid-mode');
    $('ai-similar')?.remove();
    if(ai.available()){const control=button('More like this (AI)',()=>{if(!ai.available())return;$('title-dialog').close();ai.open('Recommend titles like '+meta.name+' ('+meta.year+'). Explain the similarities without spoilers.');});control.id='ai-similar';ratings.parentElement?.append(control);}
    titleExtrasCleanup=mountTitleExtras(meta,{ratings,similar,api,posterCard,signal:titleAbort?.signal,
      isCurrent:()=>active&&generation===titleGeneration&&currentMeta===meta&&$('title-dialog').open,
      allowExternal:!restricted,showSimilar:!restricted});
  }

  function renderMovieActions(meta){
    const bar=element('div','','movie-action-bar');bar.append(titleResolutionControl(meta));
    const target={type:'movie',id:meta.id},actions=element('div','','row-actions');
    const playButton=button('Play',()=>quickPlay(meta,target,'',playButton),true);
    const shareButton=button('Share',()=>quickDriveShare(meta,target,'',shareButton));shareButton.hidden=guestMode||typeof driveTest!=='function';shareButton.classList.add('advanced-only');
    const options=button('Options',()=>openOptions(meta,target));options.classList.add('advanced-only');actions.append(playButton);
    if(!guestMode&&!document.body.classList.contains('kid-mode'))actions.append(createTrailerLink(meta));
    actions.append(shareButton,options);bar.append(actions);$('episode-area').replaceChildren(bar);
    warmPlayback(target);
  }

  function renderEpisodes(meta,preferredSeason=null){
    const settings=getSettings(),progressRows=settings.showEpisodeProgress?listRecent().filter(item=>item.type==='series'&&item.id===meta.id):[];
    const controls=element('div','','episode-controls');const seasonLabel=element('label','Season','compact-select');const seasonSelect=element('select');
    const seasons=[...new Set(meta.episodes.map(e=>e.season))];for(const n of seasons){const o=element('option',n===0?'Specials':`Season ${n}`);o.value=String(n);seasonSelect.append(o);}
    if(Number.isSafeInteger(preferredSeason)&&seasons.includes(preferredSeason))seasonSelect.value=String(preferredSeason);else if(seasons.some(n=>n>0))seasonSelect.value=String(seasons.find(n=>n>0));seasonLabel.append(seasonSelect);controls.append(seasonLabel,titleResolutionControl(meta));
    const list=element('div','','episode-list');
    const render=()=>{
      list.replaceChildren();
      for(const episode of meta.episodes.filter(e=>e.season===+seasonSelect.value)){
        const row=element('article','','episode-row');const number=element('strong',String(episode.episode).padStart(2,'0'),'episode-number');
        const info=element('div','','episode-info');info.append(element('strong',episode.name));if(episode.description)info.append(element('span',episode.description,'episode-overview'));
        const progress=progressRows.find(item=>item.season===episode.season&&item.episode===episode.episode);
        if(progress){const label=progress.completed?'Watched':progress.position>0?`Resume ${formatResumeTime(progress.position)}`:'';if(label)info.append(element('span',label,'episode-progress-text'));}
        const actions=element('div','','episode-actions');const target={type:'series',id:meta.id,season:episode.season,episode:episode.episode};
        const playButton=button('Play',()=>quickPlay(meta,target,episode.name,playButton),true);
        const warm=()=>{if(active&&$('title-dialog').open)warmPlayback(target);};playButton.addEventListener('focus',warm);playButton.addEventListener('pointerenter',warm);
        const shareButton=button('Share',()=>quickDriveShare(meta,target,episode.name,shareButton));shareButton.hidden=guestMode||typeof driveTest!=='function';shareButton.classList.add('advanced-only');
        const more=button('Options',()=>openOptions(meta,target,episode.name));more.setAttribute('aria-label',`More options for ${episode.name}`);more.classList.add('advanced-only');
        actions.append(playButton,shareButton,more);row.append(number,info,actions);
        const upcoming=upcomingEpisodeLabel(episode.released);
        if(upcoming){
          row.classList.add('future');
          const date=element('time',upcoming,'episode-release-date');
          date.dateTime=new Date(episode.released).toISOString();
          date.title='Expected release date from the catalog; actual availability may differ.';
          info.append(date);
        }
        list.append(row);
      }
    };
    seasonSelect.addEventListener('change',render);$('episode-area').replaceChildren(controls,list);
    if(!seasons.length){$('episode-area').append(element('p','No episode list is available.'));return;}render();
    void resolveQuickTarget(meta).then(resolved=>{if(active&&currentMeta===meta&&$('title-dialog').open)warmPlayback(resolved.target);}).catch(()=>{});
  }

  async function openOptions(meta,target,episodeName='',options={}) {
    currentMeta=meta;if(!$('source-dialog').open)$('source-dialog').showModal();$('source-title').textContent=episodeName?`${meta.name} · S${target.season}E${target.episode}`:meta.name;
    await findSources(meta,target,episodeName,options);
  }

  async function openPlaybackAlternatives(context){
    if(!active||guestMode||!context?.current||!['movie','series'].includes(context.current.type))return false;
    const current=context.current,target={type:current.type,id:current.id};
    if(current.type==='series'){target.season=current.season;target.episode=current.episode;}
    const meta={id:target.id,type:target.type,name:context.title||'Current title',poster:context.poster||'',episodes:[]};
    await openOptions(meta,target,context.episodeName||'',{recoveryContext:context,complete:true,refresh:true});
    return true;
  }

  function selectedPlaybackContext(meta,target,episodeName,resolution,source,recoveryContext){
    const next=buildContext(meta,target,episodeName,resolution,source);
    if(!recoveryContext)return next;
    const attempted=new Set(Array.isArray(recoveryContext.recoveryTried)?recoveryContext.recoveryTried:[]);
    const position=Number.isFinite(recoveryContext.recoveryPosition)?Math.max(0,recoveryContext.recoveryPosition):0;
    return {...next,recoveryPosition:position,audioRecoveryOrigin:recoveryContext.audioRecoveryOrigin,recoveryTried:[...attempted],
      recoverySkipped:[...(recoveryContext.recoverySkipped||[])],recoveryAllowance:attempted.size+MAX_AUDIO_RECOVERY_ATTEMPTS,
      queue:recoveryContext.queue||next.queue,forceStartOver:false,rewindOnResumeSeconds:0,resumeIntent:true};
  }


  const currentPlaybackSource=(source, recoveryContext)=>isCurrentPlaybackSource(source,recoveryContext?.sourceInfo);

  function renderSourceTable(meta,list,target,episodeName,generation,area,status,filters,page=0,recoveryContext=null){
    area.replaceChildren(status);
    const controls=element('div','','source-controls source-filter-grid');
    const redraw = next => renderSourceTable(meta,list,target,episodeName,generation,area,status,next,0,recoveryContext);
    const field = (key, label, options) => {
      const select = element('select');
      for (const [value, caption] of options) {
        const option = element('option', caption);option.value = value;select.append(option);
      }
      select.value = filters[key] || 'any';
      select.addEventListener('change', () => redraw({ ...filters, [key]: select.value }));
      const wrapper = element('label', label);wrapper.append(select);controls.append(wrapper);
    };
    field('resolution','Resolution',[['any','Any'],['480p','480p'],['720p','720p'],['1080p','1080p'],['2160p','4K']]);
    field('language','Audio language',[['any','Any'],['english','English indicated'],['other','Other indicated'],['unknown','Unknown']]);
    field('audio','Browser audio',[['any','Any'],['supported','Supported or likely'],['risk','Playback issue'],['unknown','Unknown']]);
    field('cache','TorBox availability',[['any','Any'],['cached','Cached'],['uncached','Needs preparation'],['unknown','Unknown']]);
    const containers = [...new Set(list.map(source=>source.audioAssessment?.container||browserContainerHints(source).container||'unknown'))].sort();
    field('container','Container',[['any','Any'],...containers.map(value=>[value,value==='unknown'?'Unknown':value.toUpperCase()])]);
    field('sort','Sort by',[['any','Recommended order'],['size','Smallest first'],['name','Release name']]);
    const maxSize=element('input');maxSize.type='number';maxSize.min='1';maxSize.value=filters.maxMB||'';
    const sizeLabel=element('label','Max size (MB)');sizeLabel.append(maxSize);controls.append(sizeLabel);
    maxSize.addEventListener('change',()=>redraw({...filters,maxMB:maxSize.value}));
    const search = element('input');search.type='search';search.placeholder='Release or file name';search.value=filters.query||'';
    const searchLabel = element('label','Search versions');searchLabel.append(search);controls.append(searchLabel);
    search.addEventListener('change',()=>redraw({...filters,query:search.value}));
    search.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();redraw({...filters,query:search.value});}});
    controls.append(button('Refresh results',()=>findSources(meta,target,episodeName,{recoveryContext,complete:true,refresh:true,filters})));
    area.append(controls);
    const visible=filterVersionSources(list,filters);
    if(!visible.length){
      area.append(element('p','No loaded versions match these filters.','source-feedback'),button('Clear filters',()=>redraw({})));
      return;
    }
    const choices=visible.filter(source=>!currentPlaybackSource(source,recoveryContext)&&!source.memoryBad&&playableEvidence(source)>0);
    const best=trackOrder(choices,filters.resolution==='any'?'auto':filters.resolution)[0];
    let selecting=false;

    const chooseFile = (files, signal) => new Promise((resolve,reject) => {
      const panel=element('section','','preparation');panel.append(element('strong','Choose the exact file'));
      const abort=()=>{panel.remove();reject(signal.reason);};
      signal.addEventListener('abort',abort,{once:true});
      for(const file of (files||[])){
        const row=button(file.title+' · '+formatBytes(file.size),()=>{
          signal.removeEventListener('abort',abort);panel.remove();resolve(file);
        });
        panel.append(row);
      }
      if(!files?.length){signal.removeEventListener('abort',abort);reject(new Error('TorBox returned no matching video files.'));return;}
      area.prepend(panel);panel.querySelector('button')?.focus();
      if(signal.aborted)abort();
    });

    async function selectSource(source, inspectOnly=false){
      if(selecting||!active||generation!==sourceGeneration||!$('source-dialog').open)return;
      if(currentPlaybackSource(source,recoveryContext)&&!inspectOnly)return;
      selecting=true;
      const started=Date.now(),originalControls=[...area.querySelectorAll('button,select,input')].map(node=>[node,node.disabled]);
      originalControls.forEach(([node])=>{node.disabled=true;});
      let stage='Checking TorBox connection…',timer;
      const alive=()=>active&&generation===sourceGeneration&&$('source-dialog').open;
      const report=()=>{
        if(!alive())return;
        status.classList.remove('error');
        status.classList.add('source-working');
        status.textContent=stage+' · '+Math.floor((Date.now()-started)/1000)+'s';
      };
      report();timer=setInterval(report,1000);
      try{
        await ensureService();
        if(!alive())return;
        const selectedSignal=AbortSignal.any([sourceAbort.signal,AbortSignal.timeout(330000)]);
        const result=await readyFile(source,{
          signal:selectedSignal,unattended:false,onlyCached:inspectOnly||source.cached===true,chooseFile,
          onProgress:message=>{stage=message;report();}
        });
        if(!alive())return;
        source.preparing = false; source.cached = true;
        source.cachedFilename = result.file.title;
        source.cachedSize = result.file.size ?? source.cachedSize;
        if(inspectOnly){
          status.classList.remove('source-working');
          status.textContent=source.audioAssessment?'Read the selected file’s track headers.':'Track metadata could not be confirmed. You can still choose this version.';
          renderSourceTable(meta,list,target,episodeName,generation,area,status,filters,page,recoveryContext);
          return;
        }
        stage='Opening your selected copy…';report();
        const next = selectedPlaybackContext(meta,target,episodeName,getResolution(target),source,recoveryContext);
        next.explicitVersion = true;
        const switched=await play(result.file,next,{retainOnFailure:!!recoveryContext,signal:selectedSignal});
        if(!alive())return;
        if(!switched)throw new Error('The selected copy could not start. Choose a different version or try again.');
        $('source-dialog').close();closeTitleForPlayback();
      }catch(error){
        if(!alive())return;
        status.classList.remove('source-working');
        status.textContent='Could not open that version. '+(rateLimitCodes.has(error.code)?'TorBox is limiting requests. Try again shortly.':error?.name==='TimeoutError'?'TorBox took too long to respond. Try again.':error?.message||'Try another version.');
        status.classList.add('error');
      }finally{
        clearInterval(timer);
        if(alive()){
          status.classList.remove('source-working');
          selecting=false;
          originalControls.forEach(([node,disabled])=>{node.disabled=disabled;});
        }
      }
    }

    const compact=typeof matchMedia==='function'&&(matchMedia('(max-width: 620px)').matches||matchMedia('(max-height: 700px)').matches);
    const pageSize=compact?4:8,pages=Math.max(1,Math.ceil(visible.length/pageSize)),safePage=Math.min(Math.max(0,page),pages-1);
    const rows=visible.slice(safePage*pageSize,(safePage+1)*pageSize);
    const wrap=element('div','','source-table-wrap'),table=element('table','','source-table'),head=document.createElement('thead'),hr=document.createElement('tr');
    for(const title of ['Release and file','Size','Resolution','TorBox',''])hr.append(element('th',title));head.append(hr);table.append(head);const body=document.createElement('tbody');
    for(const source of rows){
      const row=document.createElement('tr'),nameCell=element('td','','filename');
      if(source===best)row.classList.add('recommended-row');
      const fileName=source.playbackFilename||source.cachedFilename||source.filename;
      const state=source.preparing?'Preparing':source.cached===true?'Cached':source.cached===false?'Needs preparation':'Unknown';
      const evidence=versionAudioLabel(source);
      const size=formatBytes(source.cachedSize || source.size);
      nameCell.append(element('span',source.title,'source-title-cell'));
      if(fileName && fileName!==source.title)nameCell.append(element('small',fileName,'source-file-name'));
      nameCell.append(element('small',evidence,'source-evidence'),element('small',[size,qualityText(source),state].join(' · '),'source-mobile-meta'));
      if(source.audioAssessment?.audio.length){
        const details=element('details','','source-tracks');details.append(element('summary','Audio tracks'));
        for(const track of source.audioAssessment.audio)details.append(element('small',trackLabel(track)+' · '+track.support));
        nameCell.append(details);
      }
      row.append(nameCell,element('td',size),element('td',qualityText(source)),element('td',state,source.cached?'cache-yes':'cache-no'));
      const action=element('td','','source-row-actions');
      if(currentPlaybackSource(source,recoveryContext)){
        row.classList.add('source-current');const current=button('Playing now',()=>{});current.disabled=true;action.append(current);
      }else{
        const label=source.cached?(blocksAutomaticAudio(source.audioAssessment)?'Try anyway':'Play'):'Prepare & Play';
        action.append(button(label,()=>void selectSource(source),source===best));
        if(!guestMode&&source.cached===true&&!source.audioAssessment)action.append(button('Check tracks',()=>void selectSource(source,true)));
        if(source.memoryBad||source.memoryAudio==='bad'||source.exactFeedback||source.audioAssessment?.audio.some(track=>['no-sound','wrong-language'].includes(track.report))){
          action.append(button('Clear report',()=>{
            if(source.memoryBad||source.memoryAudio==='bad'){setSourceBad(target,source,false);setAudioFeedback(target,source,'unknown');}
            recordTrackFeedback(target,source,'','clear');preparations.clear();
            void findSources(meta,target,episodeName,{recoveryContext,complete:true,filters});
          }));
        }
      }
      row.append(action);body.append(row);
    }
    table.append(body);wrap.append(table);area.append(wrap);
    if(pages>1){
      const pager=element('nav','','source-pager');
      const move=index=>renderSourceTable(meta,list,target,episodeName,generation,area,status,filters,index,recoveryContext);
      const prev=button('Previous',()=>move(safePage-1)),next=button('Next',()=>move(safePage+1));
      prev.disabled=safePage===0;next.disabled=safePage===pages-1;
      pager.append(prev,element('span',(safePage+1)+' / '+pages+' · '+visible.length+' versions'),next);area.append(pager);
    }
  }

  async function findSources(meta,target,episodeName='',{recoveryContext=null,complete=false,refresh=false,filters={}}={}){
    cancelSource();const generation=sourceGeneration;sourceAbort=new AbortController();const area=$('source-options'),status=element('p','Searching for versions…','status subtle-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.classList.add('source-working');area.replaceChildren(status);
    const alive=()=>active&&generation===sourceGeneration&&$('source-dialog').open;
    try{
      const result=await registeredSources(target,sourceAbort.signal,{complete:true,refresh,all:true});if(!alive())return;
      status.classList.remove('source-working');
      status.textContent=[result.sources.length+' versions loaded.',result.limited?'The provider result limit was reached.':'',!result.complete?'Some indexes are still unavailable.':'',result.warning].filter(Boolean).join(' ');
      const initial = { resolution: 'any', ...filters };
      renderSourceTable(meta,result.sources,target,episodeName,generation,area,status,initial,0,recoveryContext);
    }catch(e){if(alive()){status.classList.remove('source-working');status.textContent=e.message;status.classList.add('error');area.append(button('Retry',()=>findSources(meta,target,episodeName,{recoveryContext,complete,refresh:true,filters})));}}
  }

  async function prepareNext(context,{signal,preferredTorrentHash=''}={}){
    if(!active||!context?.queue?.length)return null;const next=context.queue[0],rest=context.queue.slice(1);
    const bounded=signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000);
    try{
      const meta=await api(`/api/discover/meta?type=series&id=${next.id}`,{signal:bounded});
      const {source:best,result}=await preparedPlayback(next,context.resolution||'auto',{signal:bounded,preferredTorrentHash});if(best.audioRisk)return null;
      return{file:result.file,context:{...buildContext(meta.meta,next,next.name||'',context.resolution||getResolution(next),best),poster:meta.meta.poster||context.poster,queue:rest}};
    }catch(error){
      if(error?.name==='AbortError'||error?.name==='TimeoutError')throw error;
      return null;
    }
  }
  async function playPreparedNext(prepared){
    if(!active||!prepared?.file||!prepared?.context)return false;
    return await play(prepared.file,prepared.context);
  }
  async function playNext(context,{signal}={}){
    const prepared=await prepareNext(context,{signal});if(!prepared)return false;
    return playPreparedNext(prepared);
  }

  async function recoverPlayback(context,{signal,manual=false,onProgress}={}){
    if(!active||!context?.current||signal?.aborted)return false;
    preparations.cancelPending();
    const target = context.current, resolution = context.resolution || 'auto';
    const attempted = new Set(context.recoveryTried || []);
    const skipped = new Set(context.recoverySkipped || []);
    const currentKey = sourceRecoveryKey(context.sourceInfo);
    if (currentKey) attempted.add(currentKey);
    context.recoveryTried = [...attempted];
    context.recoveryState = 'checking';
    context.recoveryRemaining = 0;
    context.recoveryUncached = 0;
    const trace = context.recoveryTrace ||= [];
    const log = (stage, value) => {
      trace.push([stage,value]);if (trace.length>16) trace.shift();
    };
    const readySignal=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(35000)]);
    const switchTo=async(source,result) => {
      const key=sourceRecoveryKey(source);
      attempted.add(key);context.recoveryTried=[...attempted];
      log('opened', source.audioAssessment?.decision || 'unknown');
      const next={...context,...buildContext({name:context.title,poster:context.poster,episodes:[]},target,context.episodeName||'',resolution,source),
        forceStartOver:false,rewindOnResumeSeconds:0,queue:context.queue||[],recoveryTried:[...attempted],recoverySkipped:[...skipped],explicitVersion:false};
      return play(result.file,next,{retainOnFailure:true,verifyReplacement:manual,signal});
    };
    try{
      const registered=await registeredSources(target,readySignal,{complete:true});
      if(blockedCacheChecks.has(registered.cacheErrorCode)){
        context.recoveryState=rateLimitCodes.has(registered.cacheErrorCode)?'rate-limited':'unknown';
        context.recoveryError=registered.cacheErrorCode;
        return false;
      }
      const available=registered.sources.filter(source=>!attempted.has(sourceRecoveryKey(source))&&!skipped.has(sourceRecoveryKey(source))&&
        !source.memoryBad&&playableEvidence(source)>=0);
      const ready=available.filter(source=>source.cached!==false);
      const uncached=trackOrder(available.filter(source=>source.cached===false),resolution);
      context.recoveryRemaining=ready.length;
      context.recoveryUncached=uncached.length;
      const limit=manual?attempted.size+MAX_AUTOMATIC_SOURCE_ATTEMPTS:recoveryAttemptLimit(context,audioDecodeObservable);
      if (attempted.size >= limit) { context.recoveryState='paused'; return false; }
      const checked=new Set();
      const onRejected=(source,error)=>{
        if(terminalTrackDecisions.has(error.code))skipped.add(sourceRecoveryKey(source));
        context.recoverySkipped=[...skipped];context.recoveryError=rateLimitCodes.has(error.code)?error.code:'';
        log('checked',terminalTrackDecisions.has(error.code)?error.code:rateLimitCodes.has(error.code)?'rate-limited':'unknown');
      };
      const candidate = await findReady(ready,resolution,{signal:readySignal,maxCandidates:3,alreadyPrepared:checked,onRejected,
        onCandidate:()=>onProgress?.('Checking ready versions for English audio…')});
      context.recoveryRemaining=ready.filter(source=>!attempted.has(sourceRecoveryKey(source))&&!skipped.has(sourceRecoveryKey(source))).length;
      if(signal?.aborted)return false;
      if(candidate){
        if(await switchTo(candidate.source,candidate.result))return true;
        context.recoveryState='unknown';
        return false;
      }
      const allowance=manual?2:1;
      const canPrepare=!guestMode&&prepareRequests.count()<8&&(context.uncachedPreparations||0)<allowance;
      if(canPrepare&&uncached.length){
        // At most one provider write in flight. The TorBox operation remains
        // visible in its own account if the viewer cancels these local checks.
        const source=uncached.find(row=>playableEvidence(row)>0);
        if(source){
          context.uncachedPreparations=(context.uncachedPreparations||0)+1;
          context.recoveryState='preparing';
          const bounded=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(95000)]);
          const result=await readyFile(source,{signal:bounded,onlyCached:false,unattended:true,preparationTimeoutMs:85000,
            onProgress:stage=>onProgress?.(stage)});
          if(signal?.aborted)return false;
          if(await switchTo(source,result))return true;
          context.recoveryState='unknown';
          return false;
        }
      }
      const pending=context.recoveryRemaining || context.recoveryUncached;
      context.recoveryState=!registered.complete||registered.cacheAvailability==='unknown'?'unknown':pending?'paused':'exhausted';
    }catch(error){
      const code=String(error?.code||'');
      context.recoveryState=signal?.aborted?'cancelled':rateLimitCodes.has(code)?'rate-limited':
        ['PREPARING','CREATE_UNCERTAIN'].includes(code)?'preparing':error?.registered?.complete===true&&!error?.registered?.warning?'exhausted':'unknown';
      context.recoveryError=rateLimitCodes.has(code)?code:'';
      log('stopped',context.recoveryState);
    }
    return false;
  }

  async function openHistoryTitle(entry){
    if(!active||guestMode||!entry||!['movie','series'].includes(entry.type))return false;
    await showTitle({type:entry.type,id:entry.id,name:entry.title||'Title',poster:entry.poster||''},entry.type==='series'?entry.season:null);
    return true;
  }

  async function resumeRecent(entry,startOver=false){
    const action=playbackActions.begin();
    const bounded=ms=>AbortSignal.any([action.signal,AbortSignal.timeout(ms)]);
    if(!entry||!['movie','series'].includes(entry.type))return false;
    const initialName=entry.type==='series'?entry.episodeName:'';
    resumeActivity?.show?.(startOver?'Starting '+entry.title+' over…':'Resuming '+entry.title+'…',entry.type==='series'&&initialName?initialName+' · Getting your video ready.':'Getting your video ready.');
    message('catalog-message',startOver?'Starting over…':'Resuming…');
    let meta=null,target=null,name='',registered=null,resolution='auto';
    try{
      resumeActivity?.update?.(startOver?'Starting '+entry.title+' over…':'Resuming '+entry.title+'…','Checking the player connection.');
      await ensureService();action.check();
      resumeActivity?.update?.(startOver?'Starting '+entry.title+' over…':'Resuming '+entry.title+'…','Loading title and episode details.');
      const data=await api(`/api/discover/meta?type=${entry.type}&id=${entry.id}`,{signal:bounded(20000)});action.check();meta=data.meta;
      target=entry.type==='series'?{type:'series',id:entry.id,season:entry.season,episode:entry.episode}:{type:'movie',id:entry.id};
      name=entry.type==='series'?(meta.episodes.find(e=>e.season===entry.season&&e.episode===entry.episode)?.name||entry.episodeName):'';
      resumeActivity?.update?.(startOver?'Starting '+resumeTitle(meta,target,name)+' over…':'Resuming '+resumeTitle(meta,target,name)+'…','Finding a playable source.');
      resolution=entry.resolution||getResolution(target);
      const {source:best,result,registered:readySources}=await preparedPlayback(target,resolution,{signal:bounded(45000),onCandidate:()=>resumeActivity?.update?.(startOver?'Starting '+resumeTitle(meta,target,name)+' over…':'Resuming '+resumeTitle(meta,target,name)+'…','Checking a ready browser-compatible version.')});registered=readySources;
      action.check();
      const context=buildContext(meta,target,name,resolution,best);context.forceStartOver=startOver;context.rewindOnResumeSeconds=startOver?0:getSettings().resumeRewindSeconds;context.resumeIntent=!startOver;context.startOverIntent=startOver;
      resumeActivity?.update?.(startOver?'Starting '+resumeTitle(meta,target,name)+' over…':'Resuming '+resumeTitle(meta,target,name)+'…','Opening the video.');
      action.check();action.finish();
      const moved=await play(result.file,context);if(!moved)resumeActivity?.hide?.();message('catalog-message','');return moved;
    }catch(e){if(!action.current())return false;action.finish();resumeActivity?.hide?.();registered=e.registered||registered;
      if(isRecoverableSourceFailure(e)&&meta){
        if(!await ensureFallbackTitle(meta,target))return false;
        if(renderPlaybackFallback(meta,target,name,resolution,registered?.sources||[],{forceStartOver:startOver,startOverIntent:startOver,resumeIntent:!startOver,rewindOnResumeSeconds:startOver?0:getSettings().resumeRewindSeconds},e)){message('detail-message','Playback needs another check. See the options below.');return false;}
      }
      message('catalog-message',e.message,true);return false;
    }
  }

  for(const id of ['catalog-type','catalog-feed','catalog-genre'])$(id).addEventListener('change',()=>{persistBrowsePreferences();browse();});
  $('catalog-more').addEventListener('click',()=>browse(true));$('catalog-retry').addEventListener('click',()=>browse());
  $('search').addEventListener('input',()=>{
    clearTimeout(searchTimer);applySearchMode();renderSearchHistory();if(guestMode)return;++catalogGeneration;catalogAbort?.abort();
    // The caption already reflects the new query. Retire the previous cards
    // and pagination immediately, including during the debounce interval.
    metas=[];nextSkip=null;$('catalog-grid').replaceChildren();$('catalog-more').hidden=true;$('catalog-more').disabled=true;$('catalog-retry').hidden=true;
    if(!$('search').value.trim()){browse();return;}
    message('catalog-message','Searching…');
    searchTimer=setTimeout(()=>browse(),350);
  });
  $('search').addEventListener('keydown',event=>{
    if(event.key!=='Enter')return;
    event.preventDefault();clearTimeout(searchTimer);applySearchMode();$('search').blur();
    if(guestMode)return;++catalogGeneration;catalogAbort?.abort();browse();
  });
  $('search').addEventListener('focus',renderSearchHistory);
  $('close-title').addEventListener('click',()=>$('title-dialog').close());$('title-dialog').addEventListener('close',()=>{++titleGeneration;titleAbort?.abort();titleExtrasCleanup?.();titleExtrasCleanup=null;preparations.cancelPending();if(closingTitleForPlayback)closingTitleForPlayback=false;else cancelPlayback();});
  $('close-source').addEventListener('click',()=>$('source-dialog').close());$('source-dialog').addEventListener('close',cancelSource);
  $('close-quick-actions').addEventListener('click',()=>$('quick-actions-dialog').close());
  $('toggle-watchlist').addEventListener('click',()=>{if(guestMode||!currentMeta)return;toggleWatchlist($('viewer').value,currentMeta);updateWatchlistButton();renderWatchlist();});
  $('viewer').addEventListener('change',()=>{ai.reset();ai.refresh();preparations.clear();cancelTitle();if($('title-dialog').open)$('title-dialog').close();if($('source-dialog').open)$('source-dialog').close();renderWatchlist();renderSearchHistory();renderNextUp();});
  return {
    async activate(){guestMode=false;active=true;await openDiscover();},
    async activateGuest(scope){
      guestMode=true;active=true;ai.reset();ai.refresh();
      await showTitle({type:scope.type,id:scope.id,name:scope.name||'Shared title',poster:scope.poster||''});
    },
    cancelPlayback, invalidatePrepared:()=>preparations.clear(), prepareNext,playPreparedNext,playNext,recoverPlayback,openPlaybackAlternatives,openHistoryTitle,resumeRecent,startOverRecent:entry=>resumeRecent(entry,true),historyChanged(){renderNextUp();},settingsChanged(){ai.refresh();preparations.clear();refreshPosterRatings();renderWatchlist();renderSearchHistory();renderNextUp();if(currentMeta&&$('title-dialog').open){updateWatchlistButton();if(currentMeta.type==='series')renderEpisodes(currentMeta);else renderMovieActions(currentMeta);renderTitleExtras();}},
    suspend(){preparations.clear();cancelPlayback();active=false;ai.reset();ai.refresh();guestMode=false;document.body.classList.remove('search-mode');++catalogGeneration;catalogAbort?.abort();cancelTitle();clearTimeout(searchTimer);metas=[];nextSkip=null;currentMeta=null;$('catalog-grid').replaceChildren();$('title-content').replaceChildren();$('episode-area').replaceChildren();$('source-options').replaceChildren();if($('title-dialog').open)$('title-dialog').close();if($('source-dialog').open)$('source-dialog').close();}
  };
}
