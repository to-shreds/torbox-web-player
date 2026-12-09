import { MAX_SOURCES, MAX_MANUAL_SOURCES, targetOf, normalizeSources, normalizeSourceLanguages, sourceHints, audioCodecHints, cleanText, parseSizeBytes } from '../public/source-client.js';

// Public torrent metadata only. These adapters never receive the TorBox key or browser credentials.
export const INDEX_ORIGIN = 'https://zileanfortheweebs.midnightignite.me';
export const STREMTHRU_MAIN_TORZ_ORIGIN = 'https://stremthru.13377001.xyz/stremio/torz/eyJzdG9yZXMiOlt7ImMiOiJwMnAiLCJ0IjoiIn1dfQ==';
export const STREMTHRU_ELFHOSTED_TORZ_ORIGIN = 'https://stremthru.elfhosted.com/stremio/torz/eyJzdG9yZXMiOlt7ImMiOiJwMnAiLCJ0IjoiIn1dfQ==';
export const PUBLIC_STREMIO_PROVIDERS = Object.freeze([
  Object.freeze({ id: 'stremthru-main', name: 'StremThru Torz Main', origin: STREMTHRU_MAIN_TORZ_ORIGIN }),
  Object.freeze({ id: 'stremthru-elfhosted', name: 'StremThru Torz ElfHosted', origin: STREMTHRU_ELFHOSTED_TORZ_ORIGIN }),
  Object.freeze({ id: 'mediafusion', name: 'MediaFusion', origin: 'https://mediafusion.elfhosted.com' }),
  Object.freeze({ id: 'comet', name: 'Comet', origin: 'https://comet.elfhosted.com' })
]);
export const ACTIVE_STREMIO_PROVIDERS = Object.freeze(PUBLIC_STREMIO_PROVIDERS.filter(row => row.id.startsWith('stremthru-')));
export const MEDIAFUSION_TORZNAB_ORIGIN = 'https://mediafusion.elfhosted.com/torznab';
export const TORRENTIO_ORIGIN = 'https://torrentio.strem.fun';

const MAX_PROVIDER_RESPONSE = 8 * 1024 * 1024;
const TARGET_SOURCE_COUNT = 20;
const INCOMPLETE_RESULT = Symbol('incomplete source result');
export const SOURCE_REFRESH_INTERVAL_MS = 15000;
function rememberRefresh(refreshes, key, now) {
  if (refreshes.size >= 128 && !refreshes.has(key)) refreshes.delete(refreshes.keys().next().value);
  refreshes.set(key, now);
}
export const browserSourceCount = sources => (Array.isArray(sources) ? sources : []).filter(source => source?.browserContainer === true || source?.browserFriendly === true).length;

export class SourceLookupError extends Error {
  constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}

function target(input) {
  try { return targetOf(input); }
  catch { throw new SourceLookupError('INVALID_TARGET', 'Choose a valid movie or episode.', 400); }
}

function retryDelay(response, now, fallback = 60000) {
  const retry = response.headers.get('retry-after');
  const seconds = Number(retry);
  const value = retry && Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retry || '') - now();
  return Math.min(86400000, Math.max(fallback, Number.isFinite(value) ? value : fallback));
}

async function readText(response, maxBytes = MAX_PROVIDER_RESPONSE) {
  const reader = response.body?.getReader();
  if (!reader) throw new SourceLookupError('SOURCE_RESPONSE_INVALID', 'The source index returned an empty response.');
  const chunks = []; let bytes = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > maxBytes) throw new SourceLookupError('SOURCE_RESPONSE_TOO_LARGE', 'The source index returned too much data. Try another title.');
      chunks.push(Buffer.from(result.value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
async function readJson(response, maxBytes = MAX_PROVIDER_RESPONSE) {
  const text = await readText(response, maxBytes);
  try { return JSON.parse(text); }
  catch { throw new SourceLookupError('SOURCE_RESPONSE_INVALID', 'The source index returned an unreadable response. No torrent has been added.'); }
}

function explicitSeeders(stream) {
  for (const value of [stream?.seeders, stream?.seeds, stream?.seedersCount, stream?.behaviorHints?.seeders]) {
    if (Number.isSafeInteger(value) && value >= 0) return value;
  }
  const text = [stream?.description, stream?.title, stream?.name].filter(v => typeof v === 'string').join(' ');
  const match = /(?:👤|\bseed(?:er)?s?\b\s*[:=]?)\s*([0-9][0-9,]*)/i.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ''));
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function inferredResolution(text) {
  const match = /\b(2160p|1440p|1080p|720p|576p|480p|360p|4k)\b/i.exec(text || '');
  if (!match) return '';
  return match[1].toUpperCase() === '4K' ? '4K' : match[1].toLowerCase();
}

function inferredQuality(text) {
  const match = /\b(WEB[ ._-]?DL|WEBRip|BluRay|BDRip|BRRip|HDRip|HDTV|DVDRip|REMUX|CAM|TS)\b/i.exec(text || '');
  return match ? cleanText(match[1].replace(/[ ._-]+/g, '-'), 40) : '';
}

function inferredContainer(filename) {
  const match = /\.([a-z0-9]{2,6})$/i.exec(filename || '');
  return match ? match[1].toLowerCase() : '';
}

const AUDIO_LANGUAGE_FLAGS = Object.freeze({
  '🇬🇧':'en', '🇺🇸':'en', '🇫🇷':'fr', '🇪🇸':'es', '🇲🇽':'es', '🇩🇪':'de', '🇷🇺':'ru',
  '🇮🇹':'it', '🇵🇹':'pt', '🇧🇷':'pt', '🇵🇱':'pl', '🇯🇵':'ja', '🇰🇷':'ko', '🇨🇳':'zh',
  '🇹🇷':'tr', '🇺🇦':'uk', '🇳🇱':'nl', '🇸🇪':'sv', '🇳🇴':'no', '🇫🇮':'fi', '🇩🇰':'da',
  '🇨🇿':'cs', '🇷🇴':'ro', '🇭🇺':'hu', '🇬🇷':'el', '🇹🇭':'th', '🇮🇩':'id', '🇻🇳':'vi', '🇱🇹':'lt'
});
function explicitLanguageValues(value) {
  const values = Array.isArray(value) ? value.slice(0, 20) : [value];
  const tokens = values.filter(row => typeof row === 'string').flatMap(row => {
    const text = row.slice(0, 500);
    const flags = Object.entries(AUDIO_LANGUAGE_FLAGS).filter(([flag]) => text.includes(flag)).map(([, language]) => language);
    const words = text.split(/[\s,;|/]+/).map(word => word.replace(/^([a-z]{2})-[a-z]{2}$/i, '$1'));
    return [...flags, ...words];
  });
  return normalizeSourceLanguages(tokens);
}
export function providerAudioLanguageHints(row, { description = false } = {}) {
  const languages = [], languageEvidence = [];
  for (const field of ['languages', 'language']) {
    const found = explicitLanguageValues(row?.[field]);
    if (found.length) { languages.push(...found); languageEvidence.push('structured:' + field); }
  }
  if (description) {
    // StremThru attests audio with a microphone line. Its separate speech-bubble
    // subtitle flags do not establish the audio language. Release groups and
    // DUB/MULTI labels likewise never establish a specific language here.
    const text = [row?.description, row?.title].filter(value => typeof value === 'string').join('\n').slice(0, 10000);
    for (const line of text.split(/[\r\n]+/)) {
      const match = /^\s*(?:🎙\uFE0F?|audio(?:\s+languages?)?\s*[:=])\s*(.*)$/iu.exec(line);
      if (!match) continue;
      const audio = match[1].split(/(?:💬|📄|🎧|💾|📦|\bsubtitles?\s*[:=])/iu)[0];
      const found = explicitLanguageValues(audio);
      if (found.length) { languages.push(...found); languageEvidence.push('description:audio'); }
    }
  }
  return { languages: normalizeSourceLanguages(languages), languageEvidence: [...new Set(languageEvidence)] };
}

function providerCodecHints(stream, filename) {
  const description = [stream.description, stream.title].filter(value => typeof value === 'string').join('\n').slice(0, 10000);
  const markerValues = marker => [...description.matchAll(new RegExp(marker + '\\uFE0F?[ \\t]*([^\\r\\n]+)', 'gu'))]
    .map(match => match[1].split(/(?:🎞|🎧|🎙|💬|📄|💾|📦|📺|💿|〽|👤)/u)[0]).join(' ');
  // Read only explicit codec markers and release filename tags. Subtitle or
  // synopsis text cannot establish codecs. Keep contradictory attestations so
  // an H.264 label cannot hide an explicit HEVC or difficult-audio warning.
  const structuredVideo = cleanText(stream.videoCodec, 40);
  const structuredAudio = (Array.isArray(stream.audioCodecs) ? stream.audioCodecs : []).filter(value => typeof value === 'string').slice(0, 6).map(value => cleanText(value, 40));
  const videoText = [structuredVideo, markerValues('🎞'), filename].join(' ');
  const audioText = [...structuredAudio, markerValues('🎧'), filename].join(' ');
  const videoRules = [
    ['H264', /\b(?:h[ ._-]?264|x264|avc)\b/i], ['HEVC', /\b(?:hevc|h[ ._-]?265|x265)\b/i],
    ['AV1', /\bav1\b/i], ['XviD', /\bxvid\b/i], ['MPEG4', /\bmpeg[ ._-]?4\b/i]
  ];
  const video = [...new Set([...videoRules.filter(([, pattern]) => pattern.test(videoText)).map(([codec]) => codec), structuredVideo].filter(Boolean))];
  const audio = [...new Set([...audioCodecHints(audioText), ...structuredAudio])];
  return { videoCodec: video.join(' ').slice(0, 40), audioCodecs: audio.slice(0, 6) };
}


function xmlDecode(value) {
  return String(value || '').replace(/^<!\[CDATA\[|\]\]>$/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}
function xmlTagText(block, tag) {
  const match = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i').exec(block || '');
  return match ? cleanText(xmlDecode(match[1].trim()), 700) : '';
}
function torznabAttributes(block) {
  const attrs = {};
  const tags = String(block || '').match(/<torznab:attr\b[^>]*\/?\s*>/gi) || [];
  for (const tag of tags) {
    const name = /\bname=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const value = /\bvalue=["']([^"']*)["']/i.exec(tag)?.[1];
    if (name && value !== undefined && !Object.hasOwn(attrs, name)) attrs[name] = xmlDecode(value);
  }
  return attrs;
}
// Torznab can answer an episode query with neighbouring episodes of the same show.
// Only explicit conflicts are rejected; season packs and unlabeled releases are kept.
function torznabEpisodeConflict(title, attrs, selected) {
  if (selected.type !== 'series') return false;
  for (const [name, wanted] of [['season', selected.season], ['episode', selected.episode]]) {
    const value = attrs[name];
    if (typeof value === 'string' && /^\d{1,4}$/.test(value.trim()) && Number(value) !== wanted) return true;
  }
  const named = /(?:^|[^a-z0-9])s(\d{1,3})[ ._-]*e(\d{1,4})(?!\d)/i.exec(title);
  if (!named) return false;
  if (Number(named[1]) !== selected.season) return true;
  // A multi-episode release (S01E01E02, S01E01-02) may still contain the wanted episode.
  const multi = /^(?:[ ._-]*e\d|-\d{1,3}(?![\dp]))/i.test(title.slice(named.index + named[0].length));
  return !multi && Number(named[2]) !== selected.episode;
}
export function normalizeTorznabXml(xml, input, providerName = 'MediaFusion Torznab', limit = MAX_SOURCES) {
  const selected = target(input);
  if (typeof xml !== 'string') throw new SourceLookupError('SOURCE_RESPONSE_INVALID', 'The torrent index returned an unreadable response.');
  const rows = [];
  const items = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  for (const item of items.slice(0, 500)) {
    const attrs = torznabAttributes(item);
    const hash = attrs.infohash;
    if (!/^[a-f0-9]{40}$/i.test(hash || '')) continue;
    const rawImdb = String(attrs.imdb || '').trim().toLowerCase();
    const imdb = /^tt[0-9]{5,12}$/.test(rawImdb) ? rawImdb : /^[0-9]{5,12}$/.test(rawImdb) ? 'tt' + rawImdb : '';
    // Torznab is a broad search surface. Require the result itself to attest the requested IMDb identity.
    if (imdb !== selected.id) continue;
    const title = xmlTagText(item, 'title');
    if (!title) continue;
    if (torznabEpisodeConflict(title, attrs, selected)) continue;
    const seedersValue = Number(attrs.seeders);
    const seeders = Number.isSafeInteger(seedersValue) && seedersValue >= 0 ? seedersValue : null;
    const size = parseSizeBytes(xmlTagText(item, 'size') || attrs.size);
    rows.push({
      hash,
      title,
      filename: '',
      label: cleanText(providerName, 80),
      provider: cleanText(providerName, 60),
      fileIdx: null,
      size,
      seeders,
      resolution: inferredResolution(title),
      releaseQuality: inferredQuality(title),
      container: inferredContainer(title),
      videoCodec: '',
      audioCodecs: []
    });
  }
  return normalizeSources(rows, limit);
}

export function normalizeIndexRows(data, input, limit = MAX_SOURCES) {
  const selected = target(input);
  if (!Array.isArray(data)) throw new SourceLookupError('SOURCE_RESPONSE_INVALID', 'The source index returned an unreadable result. No torrent has been added.');
  const rows = [];
  for (const row of data.slice(0, 2000)) {
    if (!row || row.imdb_id !== selected.id || !/^[a-f0-9]{40}$/i.test(row.info_hash || '') || typeof row.raw_title !== 'string') continue;
    if (selected.type === 'series') {
      if (Array.isArray(row.seasons) && row.seasons.length && !row.seasons.includes(selected.season)) continue;
      if (Array.isArray(row.episodes) && row.episodes.length && !row.episodes.includes(selected.episode)) continue;
    }
    const hint = [row.resolution, row.codec, ...(Array.isArray(row.audio) ? row.audio.slice(0, 5) : [])]
      .filter(v => typeof v === 'string').map(v => cleanText(v, 30)).join(' ');
    rows.push({
      hash: row.info_hash,
      title: cleanText(row.raw_title, 450),
      label: 'Zilean ' + hint,
      provider: 'Zilean',
      ...providerAudioLanguageHints(row),
      videoCodec: cleanText(row.codec, 40),
      audioCodecs: (Array.isArray(row.audio) ? row.audio : []).filter(v => typeof v === 'string').slice(0, 6).map(v => cleanText(v, 40)),
      resolution: cleanText(row.resolution, 20),
      releaseQuality: cleanText(row.quality, 40),
      container: cleanText(row.container || row.extension, 24),
      seeders: Number.isSafeInteger(row.seeders) && row.seeders >= 0 ? row.seeders : null,
      filename: '',
      fileIdx: null,
      size: parseSizeBytes(row.size)
    });
  }
  const sources = normalizeSources(rows, limit);
  if (data.length && !sources.length) throw new SourceLookupError('SOURCE_IDENTITY_MISMATCH', 'The index returned results, but none could be matched safely to this title or episode. No torrent has been added.');
  return sources;
}

export function normalizeStremioStreams(data, input, providerName, limit = MAX_SOURCES) {
  target(input);
  if (!data || !Array.isArray(data.streams)) throw new SourceLookupError('SOURCE_RESPONSE_INVALID', 'The source add-on returned an unreadable stream response. No torrent has been added.');
  const name = cleanText(providerName, 60) || 'Source index';
  const rows = [];
  for (const stream of data.streams.slice(0, 1500)) {
    const hash = stream?.infoHash || stream?.hash;
    if (!/^[a-f0-9]{40}$/i.test(hash || '')) continue;
    const filename = cleanText(stream.behaviorHints?.filename || stream.filename, 350);
    const text = [filename, stream.description, stream.title, stream.name].filter(v => typeof v === 'string').join(' ');
    const display = filename || cleanText(stream.description || stream.title || stream.name, 450) || 'Torrent source';
    rows.push({
      hash,
      filename,
      title: display,
      label: name,
      provider: name,
      ...providerAudioLanguageHints(stream, { description: true }),
      fileIdx: Number.isSafeInteger(stream.fileIdx) && stream.fileIdx >= 0 ? stream.fileIdx : null,
      size: parseSizeBytes(stream.behaviorHints?.videoSize ?? stream.size),
      seeders: explicitSeeders(stream),
      resolution: inferredResolution(text),
      releaseQuality: inferredQuality(text),
      container: inferredContainer(filename),
      ...providerCodecHints(stream, filename)
    });
  }
  return normalizeSources(rows, limit);
}

class CachedProvider {
  constructor({ fetchFn = fetch, now = Date.now, timeoutMs = 35000, name, cooldownCode = 'SOURCE_PROVIDER_COOLDOWN' }) {
    Object.assign(this, { fetchFn, now, timeoutMs, name, cooldownCode });
    this.cache = new Map();
    this.inflight = new Map();
    this.refreshes = new Map();
    this.cooldownUntil = 0;
    this.lastOutcome = 'unused';
    this.lastStatus = null;
  }

  remember(key, row) {
    if (this.cache.size >= 128 && !this.cache.has(key)) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, row);
  }

  diagnostics() {
    return {
      name: this.name,
      outcome: this.lastOutcome,
      status: this.lastStatus,
      cooldownMs: Math.max(0, this.cooldownUntil - this.now())
    };
  }

  cachedLookup(input, requestFn, { refresh = false } = {}) {
    const selected = target(input);
    const key = JSON.stringify(selected);
    // An explicit refresh may replace stale metadata, never an in-flight query
    // or the provider's own cooldown. Repeated clicks share the existing work.
    if (refresh && this.inflight.has(key)) return this.inflight.get(key);
    const forceRefresh = refresh === true && (!this.refreshes.has(key) || this.now() - this.refreshes.get(key) >= SOURCE_REFRESH_INTERVAL_MS);
    const old = this.cache.get(key);
    if (!forceRefresh && old && old.until > this.now()) {
      if (old.error) return Promise.reject(old.error);
      return Promise.resolve(old.value);
    }
    if (this.inflight.has(key)) return this.inflight.get(key);
    if (this.now() < this.cooldownUntil) return Promise.reject(new SourceLookupError(this.cooldownCode, this.name + ' is temporarily cooling down.', this.cooldownCode === 'SOURCE_RATE_LIMITED' ? 429 : 503));
    if (this.inflight.size >= 4) return Promise.reject(new SourceLookupError('SOURCE_BUSY', 'Other source searches are still running. Try again shortly.', 429));
    if (forceRefresh) { rememberRefresh(this.refreshes, key, this.now()); this.cache.delete(key); }

    const operation = requestFn(selected).then(sources => {
      this.lastOutcome = sources.length ? 'ok' : 'empty';
      const value = { sources, provider: this.name, providers: [this.name] };
      this.remember(key, { value, until: this.now() + (sources.length ? 15 * 60000 : 60000) });
      return value;
    }).catch(error => {
      this.lastOutcome = error?.code || 'error';
      this.remember(key, { error, until: this.now() + 15000 });
      throw error;
    }).finally(() => this.inflight.delete(key));

    this.inflight.set(key, operation);
    return operation;
  }
}

export class SourceLookup extends CachedProvider {
  constructor({ fetchFn = fetch, now = Date.now, timeoutMs = 35000, provider = 'zilean' } = {}) {
    super({ fetchFn, now, timeoutMs, name: 'Zilean', cooldownCode: 'SOURCE_RATE_LIMITED' });
    this.provider = provider;
  }

  async lookup(input, options = {}) {
    if (this.provider !== 'zilean') throw new SourceLookupError('SOURCE_NOT_CONFIGURED', 'The server source provider is not configured.', 503);
    return this.cachedLookup(input, selected => this.request(selected), options);
  }

  async request(selected) {
    const url = new URL('/dmm/filtered', INDEX_ORIGIN);
    url.searchParams.set('ImdbId', selected.id);
    if (selected.type === 'series') {
      url.searchParams.set('Season', selected.season);
      url.searchParams.set('Episode', selected.episode);
    }
    let response;
    try {
      response = await this.fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      this.lastStatus = response.status;
      if (response.status === 429) {
        this.cooldownUntil = this.now() + retryDelay(response, this.now, 60000);
        throw new SourceLookupError('SOURCE_RATE_LIMITED', 'Zilean is rate limiting this player. A backup source index will be tried.', 429);
      }
      if ([401, 403].includes(response.status)) {
        this.cooldownUntil = this.now() + 6 * 3600000;
        throw new SourceLookupError('SOURCE_ACCESS_DENIED', 'Zilean declined this server request. A backup source index will be tried.');
      }
      if (!response.ok) {
        if (response.status >= 500) this.cooldownUntil = this.now() + 5 * 60000;
        throw new SourceLookupError('SOURCE_UNAVAILABLE', 'Zilean is unavailable (HTTP ' + response.status + ').');
      }
      return normalizeIndexRows(await readJson(response, 4 * 1024 * 1024), selected, MAX_MANUAL_SOURCES + 1);
    } catch (e) {
      if (e instanceof SourceLookupError) throw e;
      if (['TimeoutError', 'AbortError'].includes(e?.name)) {
        this.cooldownUntil = this.now() + 5 * 60000;
        throw new SourceLookupError('SOURCE_TIMEOUT', 'Zilean timed out. A backup source index will be tried.', 504);
      }
      this.cooldownUntil = this.now() + 5 * 60000;
      throw new SourceLookupError('SOURCE_UNAVAILABLE', 'Zilean could not be reached. A backup source index will be tried.');
    } finally {
      try { if (!response?.bodyUsed) await response?.body?.cancel(); } catch {}
    }
  }
}

export class StremioSourceLookup extends CachedProvider {
  constructor({ id, name, origin, fetchFn = fetch, now = Date.now, timeoutMs = 30000 } = {}) {
    if (!PUBLIC_STREMIO_PROVIDERS.some(row => row.id === id && row.name === name && row.origin === origin)) throw new Error('Unapproved Stremio source provider');
    super({ fetchFn, now, timeoutMs, name });
    this.id = id;
    this.origin = origin;
  }

  async lookup(input, options = {}) { return this.cachedLookup(input, selected => this.request(selected), options); }

  async request(selected) {
    const resourceId = selected.type === 'series' ? selected.id + ':' + selected.season + ':' + selected.episode : selected.id;
    // Configured add-ons include their resource prefix and public configuration
    // in the base path. A leading slash silently discards that entire prefix.
    const url = new URL('stream/' + selected.type + '/' + resourceId + '.json', this.origin.replace(/\/?$/, '/'));
    let response;
    try {
      response = await this.fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      this.lastStatus = response.status;
      if (response.status === 429) {
        this.cooldownUntil = this.now() + retryDelay(response, this.now, 60000);
        throw new SourceLookupError('SOURCE_RATE_LIMITED', this.name + ' is rate limiting this server.', 429);
      }
      if ([401, 403].includes(response.status)) {
        this.cooldownUntil = this.now() + 6 * 3600000;
        throw new SourceLookupError('SOURCE_ACCESS_DENIED', this.name + ' declined this server request.');
      }
      if (response.status >= 300 && response.status < 400) {
        this.cooldownUntil = this.now() + 6 * 3600000;
        throw new SourceLookupError('SOURCE_REQUIRES_CONFIGURATION', this.name + ' redirected instead of returning anonymous streams.');
      }
      if (!response.ok) {
        this.cooldownUntil = this.now() + (response.status >= 500 ? 5 * 60000 : 60 * 60000);
        throw new SourceLookupError('SOURCE_UNAVAILABLE', this.name + ' is unavailable (HTTP ' + response.status + ').');
      }
      return normalizeStremioStreams(await readJson(response), selected, this.name, MAX_MANUAL_SOURCES + 1);
    } catch (e) {
      if (e instanceof SourceLookupError) throw e;
      if (['TimeoutError', 'AbortError'].includes(e?.name)) {
        this.cooldownUntil = this.now() + 5 * 60000;
        throw new SourceLookupError('SOURCE_TIMEOUT', this.name + ' timed out.', 504);
      }
      this.cooldownUntil = this.now() + 5 * 60000;
      throw new SourceLookupError('SOURCE_UNAVAILABLE', this.name + ' could not be reached.');
    } finally {
      try { if (!response?.bodyUsed) await response?.body?.cancel(); } catch {}
    }
  }
}

export class TorrentioSourceLookup extends CachedProvider {
  constructor({ fetchFn = fetch, now = Date.now, timeoutMs = 12000 } = {}) {
    super({ fetchFn, now, timeoutMs, name: 'Torrentio' });
    this.origin = TORRENTIO_ORIGIN;
  }

  async lookup(input, options = {}) { return this.cachedLookup(input, selected => this.request(selected), options); }

  async request(selected) {
    const resourceId = selected.type === 'series' ? selected.id + ':' + selected.season + ':' + selected.episode : selected.id;
    const url = new URL('/sort=qualityseed/stream/' + selected.type + '/' + resourceId + '.json', this.origin);
    let response;
    try {
      response = await this.fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      this.lastStatus = response.status;
      if (response.status === 429) {
        this.cooldownUntil = this.now() + retryDelay(response, this.now, 60000);
        throw new SourceLookupError('SOURCE_RATE_LIMITED', 'Torrentio is rate limiting source queries.', 429);
      }
      if ([401, 403].includes(response.status)) {
        this.cooldownUntil = this.now() + 30 * 60000;
        throw new SourceLookupError('SOURCE_ACCESS_DENIED', 'Torrentio declined this anonymous source query.');
      }
      if (response.status >= 300 && response.status < 400) {
        this.cooldownUntil = this.now() + 30 * 60000;
        throw new SourceLookupError('SOURCE_REQUIRES_CONFIGURATION', 'Torrentio redirected instead of returning anonymous stream metadata.');
      }
      if (!response.ok) {
        this.cooldownUntil = this.now() + (response.status >= 500 ? 5 * 60000 : 30 * 60000);
        throw new SourceLookupError('SOURCE_UNAVAILABLE', 'Torrentio is unavailable (HTTP ' + response.status + ').');
      }
      return normalizeStremioStreams(await readJson(response, 4 * 1024 * 1024), selected, this.name, MAX_MANUAL_SOURCES + 1);
    } catch (e) {
      if (e instanceof SourceLookupError) throw e;
      if (['TimeoutError', 'AbortError'].includes(e?.name)) {
        this.cooldownUntil = this.now() + 5 * 60000;
        throw new SourceLookupError('SOURCE_TIMEOUT', 'Torrentio timed out.', 504);
      }
      this.cooldownUntil = this.now() + 5 * 60000;
      throw new SourceLookupError('SOURCE_UNAVAILABLE', 'Torrentio could not be reached.');
    } finally {
      try { if (!response?.bodyUsed) await response?.body?.cancel(); } catch {}
    }
  }
}

export class TorznabSourceLookup extends CachedProvider {
  constructor({ fetchFn = fetch, now = Date.now, timeoutMs = 30000 } = {}) {
    super({ fetchFn, now, timeoutMs, name: 'MediaFusion Torznab' });
    this.origin = MEDIAFUSION_TORZNAB_ORIGIN;
  }

  async lookup(input, options = {}) { return this.cachedLookup(input, selected => this.request(selected), options); }

  async request(selected) {
    const url = new URL(this.origin);
    url.searchParams.set('t', selected.type === 'series' ? 'tvsearch' : 'movie');
    url.searchParams.set('imdbid', selected.id);
    url.searchParams.set('limit', '100');
    if (selected.type === 'series') {
      url.searchParams.set('season', String(selected.season));
      url.searchParams.set('ep', String(selected.episode));
    }
    let response;
    try {
      response = await this.fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/rss+xml, application/xml, text/xml' },
        credentials: 'omit',
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      this.lastStatus = response.status;
      if (response.status === 429) {
        this.cooldownUntil = this.now() + retryDelay(response, this.now, 60000);
        throw new SourceLookupError('SOURCE_RATE_LIMITED', 'MediaFusion Torznab is rate limiting source queries.', 429);
      }
      if ([401, 403].includes(response.status)) {
        this.cooldownUntil = this.now() + 6 * 3600000;
        throw new SourceLookupError('SOURCE_ACCESS_DENIED', 'MediaFusion Torznab declined this anonymous source query.');
      }
      if (response.status >= 300 && response.status < 400) {
        this.cooldownUntil = this.now() + 6 * 3600000;
        throw new SourceLookupError('SOURCE_REQUIRES_CONFIGURATION', 'MediaFusion Torznab redirected instead of returning anonymous search results.');
      }
      if (!response.ok) {
        this.cooldownUntil = this.now() + (response.status >= 500 ? 5 * 60000 : 60 * 60000);
        throw new SourceLookupError('SOURCE_UNAVAILABLE', 'MediaFusion Torznab is unavailable (HTTP ' + response.status + ').');
      }
      return normalizeTorznabXml(await readText(response, 4 * 1024 * 1024), selected, this.name, MAX_MANUAL_SOURCES + 1);
    } catch (e) {
      if (e instanceof SourceLookupError) throw e;
      if (['TimeoutError', 'AbortError'].includes(e?.name)) {
        this.cooldownUntil = this.now() + 5 * 60000;
        throw new SourceLookupError('SOURCE_TIMEOUT', 'MediaFusion Torznab timed out.', 504);
      }
      this.cooldownUntil = this.now() + 5 * 60000;
      throw new SourceLookupError('SOURCE_UNAVAILABLE', 'MediaFusion Torznab could not be reached.');
    } finally {
      try { if (!response?.bodyUsed) await response?.body?.cancel(); } catch {}
    }
  }
}


function richness(source) {
  return (source.filename ? 5 : 0) + (source.size ? 4 : 0) + (source.seeders != null ? 3 : 0) +
    (source.resolution ? 3 : 0) + (source.videoCodec ? 2 : 0) + (source.audioCodecs?.length ? 2 : 0) +
    (source.releaseQuality ? 1 : 0);
}

export function mergeProviderSources(groups, limit = MAX_SOURCES) {
  const byHash = new Map();
  for (const source of groups.flat()) {
    if (!source?.hash) continue;
    const old = byHash.get(source.hash);
    if (!old) {
      byHash.set(source.hash, {
        ...source,
        providers: [...new Set([...(source.providers || []), source.provider].filter(Boolean))]
      });
      continue;
    }
    const preferred = richness(source) > richness(old) ? source : old;
    const other = preferred === source ? old : source;
    const providers = [...new Set([...(old.providers || []), old.provider, ...(source.providers || []), source.provider].filter(Boolean))].slice(0, 6);
    const sameFile = !!preferred.filename && preferred.filename === other.filename;
    const selectedFile = preferred.filename ? preferred : other.filename ? other : preferred;
    const codecHints = sameFile ? providerCodecHints({
      videoCodec: preferred.videoCodec,
      audioCodecs: preferred.audioCodecs,
      description: `🎞️ ${preferred.videoCodec || ''} ${other.videoCodec || ''}\n🎧 ${[...(preferred.audioCodecs || []), ...(other.audioCodecs || [])].join(' ')}`
    }, preferred.filename) : { videoCodec: selectedFile.videoCodec || '', audioCodecs: selectedFile.audioCodecs || [] };
    const merged = {
      ...preferred,
      filename: preferred.filename || other.filename,
      title: preferred.title || other.title,
      size: preferred.size || other.size,
      seeders: preferred.seeders ?? other.seeders,
      resolution: preferred.resolution || other.resolution,
      releaseQuality: preferred.releaseQuality || other.releaseQuality,
      container: preferred.container || other.container,
      ...codecHints,
      languages: sameFile ? normalizeSourceLanguages([...(preferred.languages || []), ...(other.languages || [])]) : selectedFile.languages || [],
      languageEvidence: sameFile ? [...new Set([...(preferred.languageEvidence || []), ...(other.languageEvidence || [])])] : selectedFile.languageEvidence || [],
      provider: providers.join(' + '),
      providers
    };
    // Combining exact-file codec/language evidence can change eligibility and
    // priority. Re-score before the combined result limit, not after it.
    byHash.set(source.hash, { ...merged, ...sourceHints(merged) });
  }
  return [...byHash.values()].sort((a, b) => b.score - a.score || (a.size || Infinity) - (b.size || Infinity)).slice(0, limit);
}

export class MultiSourceLookup {
  constructor({ fetchFn = fetch, now = Date.now, timeoutMs = 10000, providers, primaryCount } = {}) {
    this.now = now;
    this.timeoutMs = Math.max(1, Number(timeoutMs) || 10000);
    this.cache = new Map();
    this.inflight = new Map();
    this.refreshes = new Map();
    const supplied = Array.isArray(providers);
    this.providers = supplied ? providers : [
      new SourceLookup({ fetchFn, now, timeoutMs: this.timeoutMs }),
      new TorrentioSourceLookup({ fetchFn, now, timeoutMs: this.timeoutMs }),
      new TorznabSourceLookup({ fetchFn, now, timeoutMs: this.timeoutMs }),
      ...ACTIVE_STREMIO_PROVIDERS.map(row => new StremioSourceLookup({ ...row, fetchFn, now, timeoutMs: this.timeoutMs }))
    ];
    this.primaryCount = Math.max(1, Math.min(primaryCount ?? (supplied ? 1 : 3), this.providers.length));
  }

  diagnostics() {
    return this.providers.map(provider => provider.diagnostics?.() || { name: provider.name || 'Source provider' });
  }

  remember(key, row) {
    if (this.cache.size >= 128 && !this.cache.has(key)) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, row);
  }

  async lookup(input, { fast = false, complete = false, refresh = false } = {}) {
    const selected = target(input);
    const key = JSON.stringify(selected);
    // A retry during a partial search waits for the same complete result instead
    // of returning its already-delivered early batch or launching duplicate work.
    if (refresh && this.inflight.has(key)) return this.inflight.get(key).complete;
    const forceRefresh = refresh === true && (!this.refreshes.has(key) || this.now() - this.refreshes.get(key) >= SOURCE_REFRESH_INTERVAL_MS);
    const old = this.cache.get(key);
    const mode = complete ? 'complete' : fast ? 'fast' : 'default';
    if (!forceRefresh && old && old.until > this.now() && (!complete || old.value?.complete === true || old.error)) {
      if (old.error) throw old.error;
      // A normal lookup already collecting providers keeps its existing grace period.
      if (!fast && old.value.complete === false && this.inflight.has(key)) return this.inflight.get(key)[mode];
      return old.value;
    }
    if (this.inflight.has(key)) return this.inflight.get(key)[mode];
    if (this.inflight.size >= 4) throw new SourceLookupError('SOURCE_BUSY', 'Other source searches are still running. Try again shortly.', 429);
    if (forceRefresh) { rememberRefresh(this.refreshes, key, this.now()); this.cache.delete(key); }

    const remember = value => {
      const ttl = value[INCOMPLETE_RESULT] ? 15000 : value.sources.length ? 15 * 60000 : 60000;
      this.remember(key, { value, until: this.now() + ttl });
    };
    const operation = this.run(selected, remember, { refresh: forceRefresh });
    operation.complete.catch(error => {
      this.remember(key, { error, until: this.now() + 15000 });
    }).finally(() => {
      if (this.inflight.get(key) === operation) this.inflight.delete(key);
    });

    this.inflight.set(key, operation);
    return operation[mode];
  }

  run(selected, remember = () => {}, { refresh = false } = {}) {
    const groups = [];
    const providersTried = this.providers.map(provider => provider.name || 'Source provider');
    const providersUsed = [];
    const failures = [];
    let successfulProviders = 0, providersWithSources = 0, settled = 0, fallbackUsed = false, done = false, graceTimer, fastTimer, hardTimer;
    const deferred = () => {
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      // Each mode shares the same job; an unused mode must never reject unhandled.
      promise.catch(() => {});
      return { promise, resolve, reject, done: false };
    };
    const waiting = { fast: deferred(), default: deferred(), complete: deferred() };
    const snapshot = () => {
      const expanded = mergeProviderSources(groups, MAX_MANUAL_SOURCES + 1);
      const merged = expanded.slice(0, MAX_SOURCES), incomplete = settled < this.providers.length;
      if (!merged.length) {
        if (successfulProviders && !incomplete) return { sources: [], provider: 'Anonymous source indexes', providers: [], providersTried, fallbackUsed: false, complete: true, warning: failures.length ? 'Some anonymous source indexes were unavailable.' : '' };
        const timedOut = incomplete || failures.some(row => row.code === 'SOURCE_TIMEOUT');
        throw new SourceLookupError(timedOut ? 'SOURCE_TIMEOUT' : 'SOURCE_ALL_UNAVAILABLE', timedOut ? 'Source lookup took too long. Try again shortly.' : 'All configured anonymous source indexes are temporarily unavailable. No torrent has been added.', timedOut ? 504 : 503);
      }
      const result = {
        sources: merged,
        provider: providersUsed.join(' + ') || 'Anonymous source indexes',
        providers: [...providersUsed],
        providersTried,
        fallbackUsed,
        complete: !incomplete,
        warning: failures.length || incomplete ? 'Some anonymous source indexes were unavailable, but the search completed with the remaining providers.' : ''
      };
      Object.defineProperties(result, {
        allSources: { value: expanded.slice(0, MAX_MANUAL_SOURCES) },
        limited: { value: expanded.length > MAX_MANUAL_SOURCES || groups.some(rows => rows.length > MAX_MANUAL_SOURCES) }
      });
      if (incomplete) result[INCOMPLETE_RESULT] = true;
      return result;
    };
    const deliver = modes => {
      try {
        const result = snapshot();
        remember(result);
        for (const mode of modes) {
          if (!waiting[mode].done) { waiting[mode].done = true; waiting[mode].resolve(result); }
        }
      } catch (error) {
        for (const mode of modes) {
          if (!waiting[mode].done) { waiting[mode].done = true; waiting[mode].reject(error); }
        }
      }
    };
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(graceTimer); clearTimeout(fastTimer); clearTimeout(hardTimer);
      deliver(['fast', 'default', 'complete']);
    };
    const schedule = ms => {
      if (!graceTimer && !waiting.default.done) graceTimer = setTimeout(() => deliver(['default']), ms);
    };
    const maybeFinish = () => {
      const merged = mergeProviderSources(groups), browserCandidates = browserSourceCount(merged), plausibleCandidates = merged.some(source => source?.browserUnsupported !== true);
      if (settled === this.providers.length) return finish();
      // Return useful metadata promptly. Remaining providers continue to enrich the
      // cache and complete=1 waits for them when this first batch is not cached.
      if (plausibleCandidates && !fastTimer && !waiting.fast.done) fastTimer = setTimeout(() => deliver(['fast']), 200);
      if (merged.length >= TARGET_SOURCE_COUNT && browserCandidates) return schedule(150);
      if ((browserCandidates && successfulProviders >= 2) || (providersWithSources >= 2 && plausibleCandidates)) return schedule(600);
    };
    hardTimer = setTimeout(finish, this.timeoutMs);
    this.providers.forEach((provider, index) => {
      const name = provider.name || 'Source provider';
      Promise.resolve().then(() => provider.lookup(selected, { refresh })).then(value => {
        if (done) return;
        settled++; successfulProviders++;
        const sources = value?.sources || [];
        if (sources.length) {
          groups.push(sources); providersUsed.push(name); providersWithSources++;
          if (index >= this.primaryCount) fallbackUsed = true;
        }
        maybeFinish();
      }, error => {
        if (done) return;
        settled++; failures.push({ name, code: error?.code || 'SOURCE_UNAVAILABLE' }); maybeFinish();
      });
    });
    return {
      fast: waiting.fast.promise,
      default: waiting.default.promise,
      complete: waiting.complete.promise
    };
  }
}
