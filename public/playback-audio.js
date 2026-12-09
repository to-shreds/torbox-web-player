import { normalizeSourceLanguages } from './source-client.js?v=release-1.2.31-playback.1';

const UNKNOWN_LANGUAGES = new Set(['und', 'mul', 'mis', 'zxx', 'unk']);
const CODECS = {
  AAC: 'mp4a.40.2', AC3: 'ac-3', EAC3: 'ec-3', AC4: 'ac-4', DTS: 'dtsc', TrueHD: 'mlpa',
  MP3: 'mp3', Opus: 'opus', FLAC: 'flac', Vorbis: 'vorbis', ALAC: 'alac', H264: 'avc1.640028',
  HEVC: 'hvc1.1.6.L120.90', AV1: 'av01.0.08M.08', VP8: 'vp8', VP9: 'vp9', Theora: 'theora', MPEG4: 'mp4v.20.8'
};
const MEDIA_TYPES = { mp4: 'mp4', mov: 'quicktime', webm: 'webm', mkv: 'x-matroska', ogv: 'ogg' };
const capabilityCache = new Map();
let languageNames;
try { languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }); } catch {}

export function audioLanguage(tag) {
  if (typeof tag !== 'string') return '';
  const code = tag.trim().toLowerCase().split(/[-_]/)[0];
  if (UNKNOWN_LANGUAGES.has(code)) return '';
  return normalizeSourceLanguages([code])[0] || (/^[a-z]{2,3}$/.test(code) && !/^q[a-t][a-z]$/.test(code) ? code : '');
}

export function audioLanguageName(tag) {
  const language = audioLanguage(tag);
  if (!language) return 'Unknown language';
  try { return languageNames?.of(language) || language.toUpperCase(); }
  catch { return language.toUpperCase(); }
}

export function trackLabel(track) {
  return [audioLanguageName(track.language), track.codec || 'Codec unknown', track.channels ? track.channels + ' ch' : '', track.default ? 'Default tag' : ''].filter(Boolean).join(' · ');
}

export function nativeAudioTracks(video) {
  try {
    const list = video?.audioTracks;
    if (!list || !Number.isSafeInteger(list.length) || list.length < 0 || list.length > 32) return null;
    return Array.from(list).filter(Boolean);
  } catch { return null; }
}

function canPlay(video, type) {
  try { return typeof video?.canPlayType === 'function' ? video.canPlayType(type) : null; }
  catch { return null; }
}

function capabilityConfig(track, contentType) {
  if (track.kind === 'audio') {
    return { contentType, channels: String(track.channels || 2), bitrate: 160000, samplerate: track.sampleRate || 48000 };
  }
  return { contentType, width: track.width || 1280, height: track.height || 720, bitrate: 5000000, framerate: 30 };
}

async function queryCapability(video, mediaCapabilities, track, container) {
  const knownCodec = Object.hasOwn(CODECS, track.codec) ? CODECS[track.codec] : '';
  const codec = /^[A-Za-z0-9.-]{1,60}$/.test(track.codecString || '') ? track.codecString : knownCodec;
  const subtype = MEDIA_TYPES[container];
  if (!subtype || !codec) return 'unknown';
  const base = track.kind + '/' + subtype;
  const typed = base + '; codecs="' + codec + '"';
  const direct = canPlay(video, typed);
  let support;
  const check = mediaCapabilities?.decodingInfo;
  if (typeof check === 'function') {
    let timer;
    try {
      const result = await Promise.race([
        check.call(mediaCapabilities, { type: 'file', [track.kind]: capabilityConfig(track, typed) }),
        new Promise(resolve => { timer = setTimeout(resolve, 450); })
      ]);
      support = result?.supported;
    } catch {} finally { clearTimeout(timer); }
  }
  if (support === true || direct === 'probably') return 'supported';
  // Chromium can decode some Matroska streams despite returning "" for its MIME
  // type. An alternate container is supporting evidence about a codec only.
  if (container === 'mkv' || container === 'mov') {
    const alternate = ['VP8', 'VP9', 'Opus', 'Vorbis'].includes(track.codec) ? 'webm' : 'mp4';
    const probe = canPlay(video, track.kind + '/' + alternate + '; codecs="' + codec + '"');
    if (direct === 'maybe' || probe === 'probably' || probe === 'maybe') return 'likely';
    if (track.kind === 'audio' && probe === '' && support === false && canPlay(video, 'audio/' + alternate)) return 'unsupported';
    return probe === '' ? 'uncertain-codec' : 'unknown';
  }
  if (direct === 'maybe') return 'likely';
  if (direct === '' && (support === false || (track.kind === 'audio' && canPlay(video, base)))) return 'unsupported';
  return 'unknown';
}

function supportFor(video, mediaCapabilities, track, container, useCache) {
  if (!useCache) return queryCapability(video, mediaCapabilities, track, container);
  const key = JSON.stringify([container, track.kind, track.codec, track.codecString, track.channels, track.sampleRate, track.width, track.height]);
  if (!capabilityCache.has(key)) {
    if (capabilityCache.size >= 120) capabilityCache.delete(capabilityCache.keys().next().value);
    capabilityCache.set(key, queryCapability(video, mediaCapabilities, track, container));
  }
  return capabilityCache.get(key);
}

const supportRank = { supported: 3, likely: 2, unknown: 1, 'uncertain-codec': 0, unsupported: -1 };
const viable = track => track.support !== 'unsupported';
const positive = track => supportRank[track?.support] >= 2;

export async function assessMediaAudio(metadata, {
  video = globalThis.document?.createElement('video'),
  mediaCapabilities = globalThis.navigator?.mediaCapabilities,
  useCache = true,
  feedback = () => ''
} = {}) {
  if (metadata?.state !== 'inspected' || !Array.isArray(metadata.tracks)) return null;
  const tracks = await Promise.all(metadata.tracks.slice(0, 32).map(async track => {
    const support = await supportFor(video, mediaCapabilities, track, metadata.container, useCache);
    const report = feedback(track.id);
    return { ...track, support, report, languageCode: report === 'english-confirmed' ? 'en' : audioLanguage(track.language) };
  }));
  const audio = tracks.filter(track => track.kind === 'audio' && track.enabled !== false);
  const videoTracks = tracks.filter(track => track.kind === 'video' && track.enabled !== false);
  const defaults = audio.filter(track => track.default === true);
  const defaultTrack = audio.length === 1 ? audio[0] : defaults.length === 1 ? defaults[0] : null;
  const canSelect = nativeAudioTracks(video) !== null;
  const acceptable = track => viable(track) && !['no-sound', 'wrong-language'].includes(track.report);
  const english = audio.filter(track => track.languageCode === 'en' && acceptable(track));
  const preferred = [...english].sort((a, b) => (
    Number(b.report === 'english-confirmed') - Number(a.report === 'english-confirmed') ||
    supportRank[b.support] - supportRank[a.support] || Number(b.default) - Number(a.default)
  ))[0];
  const selected = canSelect ? preferred || defaultTrack : defaultTrack;
  const allEnglish = audio.length > 0 && audio.every(track => track.languageCode === 'en' && acceptable(track));
  let decision = 'unknown';
  if (!audio.length) decision = 'no-audio';
  else if (videoTracks.length && videoTracks.every(track => track.support === 'unsupported')) decision = 'unsupported-video';
  else if (audio.every(track => !viable(track)) || (!canSelect && selected?.support === 'unsupported')) decision = 'unsupported-audio';
  else if (selected?.report === 'wrong-language' || (!canSelect && selected?.languageCode && selected.languageCode !== 'en') ||
      audio.every(track => track.languageCode && track.languageCode !== 'en')) decision = 'foreign';
  else if (selected?.report === 'no-sound' || audio.every(track => !acceptable(track))) decision = 'reported';
  else if ((selected?.languageCode === 'en' && positive(selected)) || (allEnglish && audio.every(positive))) decision = 'english';
  else if (selected && positive(selected) || audio.every(positive)) decision = 'compatible';
  return { container: metadata.container, asset: metadata.asset, audio, video: videoTracks, selected, preferred, defaultTrack, canSelect, decision };
}

export const blocksAutomaticAudio = assessment => ['no-audio', 'unsupported-audio', 'unsupported-video', 'foreign', 'reported'].includes(assessment?.decision);

export function matchNativeTrack(track, list) {
  if (!track || !list) return null;
  const desired = audioLanguage(track.language);
  const exact = track.id ? list.find(row => String(row.id) === String(track.id)) : null;
  const matches = desired ? list.filter(row => audioLanguage(row.language) === desired) : [];
  if (exact && (!desired || !audioLanguage(exact.language) || audioLanguage(exact.language) === desired)) return exact;
  return matches.length === 1 ? matches[0] : null;
}

export function selectNativeAudioTrack(list, selected) {
  if (!list || !selected || !list.includes(selected)) return false;
  const previous = list.filter(track => track.enabled);
  try {
    selected.enabled = true;
    for (const track of list) if (track !== selected) track.enabled = false;
    if (selected.enabled && !list.some(track => track !== selected && track.enabled)) return true;
  } catch {}
  for (const track of list) {
    try { track.enabled = previous.includes(track); } catch {}
  }
  return false;
}

export function currentAudioTrack(video, assessment) {
  const list = nativeAudioTracks(video), enabled = list?.filter(track => track.enabled);
  if (enabled?.length === 1) {
    const native = enabled[0], match = assessment?.audio.find(track => matchNativeTrack(track, list) === native);
    const language = audioLanguage(native.language) || match?.language || '';
    return { ...(match || {}), id: match?.id || 'native-' + list.indexOf(native), language };
  }
  return list?.length ? null : assessment?.defaultTrack || null;
}

export function playbackAudioDiagnostic({ context, platform, build, recovery = [] }) {
  const assessment = context?.playbackContext?.sourceInfo?.audioAssessment;
  const video = context?.video, current = context?.playbackContext?.current;
  const trackInfo = track => track && ({
    codec: Object.hasOwn(CODECS, track.codec) || track.codec === 'PCM' ? track.codec : 'unknown',
    language: audioLanguage(track.language) || 'unknown', channels: track.channels || null, default: track.default === true,
    support: Object.hasOwn(supportRank, track.support) ? track.support : 'unknown'
  });
  return {
    build, platform,
    episode: current?.type === 'series' ? { id: current.id, season: current.season, episode: current.episode } :
      current?.type === 'movie' ? { id: current.id } : null,
    container: assessment?.container || 'unknown',
    evidence: assessment ? 'container-header' : context?.playbackContext?.sourceInfo?.inspectionReason || 'unknown',
    tracks: assessment?.audio.slice(0, 10).map(trackInfo) || [],
    selected: trackInfo(currentAudioTrack(video, assessment)),
    decode: context?.audioCheck?.state || 'unknown',
    muted: Boolean(video?.muted), volume: Math.round((video?.volume || 0) * 100),
    output: typeof video?.sinkId === 'string' ? (video.sinkId ? 'selected' : 'default') : 'unavailable',
    trackSelection: nativeAudioTracks(video) !== null,
    mediaError: Number(video?.error?.code) || null,
    recovery: recovery.slice(-16)
  };
}
