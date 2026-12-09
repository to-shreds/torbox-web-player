import { randomUUID } from 'node:crypto';
import { AppError, normalizeItem, mediaIdentityForFile, parseVideoId } from './torbox.mjs';
import { mediaAssetKey } from './media-inspection.mjs';
import { Catalog, jsonFromResponse } from './catalog.mjs';
import { MAX_SOURCES, MAX_MANUAL_SOURCES, normalizeSources, targetOf, cleanText, browserContainerHints, preparedSourceCompatibility } from '../public/source-client.js';
const validId = n => Number.isSafeInteger(n) && n >= 0;
const MAX_TICKETS = 2000, MAX_SESSION_TICKETS = 400;
const validHash = s => typeof s === 'string' && /^[a-f0-9]{40}$/i.test(s);
const missingHash = item => item?.hash == null || item.hash === '';
const unverifiedIdentity = () => new AppError('TORRENT_IDENTITY_UNVERIFIED', 'TorBox has not provided enough information to verify this torrent. Playback was stopped. Try another version.', 502);
const mismatchedIdentity = () => new AppError('TORRENT_IDENTITY_MISMATCH', 'TorBox returned a different torrent. Playback was stopped.', 502);
const transientCacheErrors = new Set(['TORBOX_UNAVAILABLE', 'TORBOX_TIMEOUT', 'TORBOX_HTTP_ERROR']);
const publicCacheErrors = new Set([...transientCacheErrors, 'TORBOX_ACCESS_DENIED', 'TORBOX_RATE_LIMITED', 'TORBOX_PLAN_RESTRICTED', 'TORBOX_NOT_CONFIGURED', 'TORBOX_OPERATION_FAILED', 'CACHE_SCHEMA', 'INVALID_PROVIDER_RESPONSE', 'PROVIDER_RESPONSE_TOO_LARGE']);
const fileName = name => cleanText(name, 700).replace(/\\/g, '/').split('/').pop().toLowerCase();
export function episodeIdentity(name) {
  const value = String(name || '');
  const m = /(?:^|[^a-z0-9])s(\d{1,3})[ ._-]*e(\d{1,4})(?!\d)/i.exec(value) || /(?:^|[^a-z0-9])(\d{1,3})x(\d{1,4})(?!\d)/i.exec(value);
  if (!m) return null;
  // Multi-episode files require an explicit selection, never an automatic guess.
  const tail = value.slice(m.index + m[0].length);
  return { season: +m[1], episode: +m[2], multi: /^(?:[ ._-]*e\d|-\d{1,3}(?![\dp]))/i.test(tail) };
}
function yearsIn(value) {
  return [...String(value || '').matchAll(/\b((?:19|20)\d{2})\b/g)].map(match => Number(match[1]));
}
export function sourceIdentityFit(meta, target, source = {}) {
  const metaYears = yearsIn(meta?.year);
  const allowedYears = new Set(metaYears);
  if (target?.type === 'series' && metaYears.length >= 2) {
    const start = Math.min(...metaYears), end = Math.max(...metaYears);
    if (end >= start && end - start <= 80) for (let year = start; year <= end; year++) allowedYears.add(year);
  }
  if (target?.type === 'series' && metaYears.length < 2) {
    const floor = metaYears.length ? metaYears[0] : 1900;
    const ceiling = new Date().getUTCFullYear() + 1;
    for (const episode of Array.isArray(meta?.episodes) ? meta.episodes : []) {
      if (episode?.season !== target.season || !episode?.released) continue;
      const year = new Date(episode.released).getUTCFullYear();
      if (Number.isSafeInteger(year) && year >= floor && year <= ceiling) allowedYears.add(year);
    }
  }
  if (!allowedYears.size) return null;
  const text = [source?.title, source?.filename].filter(Boolean).join(' ').replace(/[._-]+/g, ' ');
  if (!text) return null;
  const marker = /\b(?:s\d{1,3}(?:\s*e\d{1,4})?|season\s+\d+|\d{3,4}p|4k|web(?:\s*dl|rip)?|bluray|bdrip|hdtv|dvdrip|remux|x26[45]|h26[45]|hevc|av1)\b/i.exec(text);
  const prefix = text.slice(0, marker ? marker.index : Math.min(text.length, 180));
  const statedYears = yearsIn(prefix);
  // Titles such as "Blade Runner 2049" or "1917" contain a year-like number. Discount
  // each such occurrence once so it is not mistaken for the release year.
  for (const titleYear of yearsIn(meta?.name)) {
    const index = statedYears.indexOf(titleYear);
    if (index >= 0) statedYears.splice(index, 1);
  }
  if (!statedYears.length) return null;
  return statedYears.some(year => allowedYears.has(year));
}
function episodeTitleKey(value) {
  return cleanText(value, 250).toLowerCase()
    .replace(/\(\s*(?:part\s*)?\d+\s*\)\s*$/i, '')
    .replace(/\bpart\s*\d+\b/gi, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
// Keys are space-separated [a-z0-9] words, so padding gives whole-word matching:
// "episode 1" must not match inside "episode 10".
const containsWords = (text, words) => ` ${text} `.includes(` ${words} `);
export function sourceEpisodeTitleFit(meta, target, source = {}) {
  if (target?.type !== 'series' || !Array.isArray(meta?.episodes)) return null;
  const selected = meta.episodes.find(episode => episode?.season === target.season && episode?.episode === target.episode);
  const wanted = episodeTitleKey(selected?.name);
  if (wanted.length < 4) return null;
  const text = episodeTitleKey([source?.filename, source?.title].filter(Boolean).join(' '));
  if (!text) return null;
  // An episode titled like the show (Dexter S01E01 "Dexter") appears in every
  // release name of that show, so it cannot confirm or contradict an episode.
  const show = episodeTitleKey(meta?.name);
  const inShowName = words => !!show && containsWords(show, words);
  if (!inShowName(wanted) && containsWords(text, wanted)) return true;
  const seen = new Set([wanted]);
  for (const episode of meta.episodes) {
    if (episode?.season !== target.season) continue;
    const other = episodeTitleKey(episode?.name);
    if (other.length < 4 || seen.has(other) || inShowName(other)) continue;
    seen.add(other);
    if (containsWords(text, other)) return false;
  }
  return null;
}
function matchingVideos(files, target, source = {}) {
  const videoFiles = (Array.isArray(files) ? files : []).filter(f => !/(?:^|[ ._-])(sample|trailer|featurette)(?:[ ._-]|$)/i.test(fileName(f.title)));
  if (target.type !== 'series') return videoFiles;
  return videoFiles.filter(f => {
    const e = episodeIdentity(f.title);
    if (e) return e.season === target.season && e.episode === target.episode;
    return !!source.filename && fileName(f.title) === fileName(source.filename);
  });
}
export function cachedBrowserFit(cacheRow, target, source = {}) {
  if (!cacheRow || cacheRow === true || !Array.isArray(cacheRow.files) || !cacheRow.files.length) return null;
  const files = cacheRow.files.slice(0, 2000).map((file, index) => ({
    id: `cache:${index}`,
    title: cleanText(file?.name || file?.short_name, 700),
    mime: cleanText(file?.mime || file?.mimetype, 80)
  })).filter(file => file.title);
  const candidates = matchingVideos(files, target, source);
  if (!candidates.length) return null;
  let unknown = false;
  for (const file of candidates) {
    const hints = browserContainerHints({ filename: file.title, mime: file.mime });
    if (hints.browserContainer) return true;
    if (!hints.browserUnsupported) unknown = true;
  }
  return unknown ? null : false;
}
export function chooseVideo(files, target, source, explicitVideoId) {
  const candidates = matchingVideos(files, target, source);
  if (explicitVideoId) {
    const selected = candidates.find(f => f.id === explicitVideoId);
    if (!selected) throw new AppError('FILE_SELECTION_INVALID', 'That file does not match this source and episode. Reopen its source list.', 400);
    return { file: selected, candidates };
  }
  const named = source.filename ? candidates.filter(f => fileName(f.title) === fileName(source.filename)) : [];
  const confident = named.length === 1 ? named : candidates.length === 1 ? candidates : [];
  if (confident.length && !(target.type === 'series' && episodeIdentity(confident[0].title)?.multi)) return { file: confident[0], candidates };
  return { file: null, candidates };
}
function cachedExactFile(cacheRow, target, source) {
  if (!Array.isArray(cacheRow?.files)) return {};
  const files = cacheRow.files.filter(file => /^video\//.test(file.mime) || /\.(mp4|m4v|webm|mkv|mov|avi|ts|m2ts|mpg|mpeg|wmv|ogv)$/i.test(file.name))
    .map((file, i) => ({ id: String(i), title: file.name, size: file.size }));
  const { file } = chooseVideo(files, target, source);
  if (!file) return {};
  const asset = mediaAssetKey(mediaIdentityForFile('torrents', { hash: source.hash }, { name: file.title, size: file.size }));
  return { cachedFilename: file.title, cachedSize: file.size ?? null, ...(asset && { asset }) };
}
export class TorrentGateway {
  constructor({ provider, fetchFn = fetch, now = Date.now }) { this.provider = provider; this.fetchFn = fetchFn; this.now = now; this.creationProofs = new Map(); }
  verifiedCreation(id, hash) {
    for (const [key, proof] of this.creationProofs) if (proof.until <= this.now() || proof.accountKey !== this.provider.key) this.creationProofs.delete(key);
    const proof = this.creationProofs.get(id);
    return !!proof && proof.hash === hash;
  }
  async call(path, { params = [], form, creating = false, timeoutMs = 15000 } = {}) {
    const key = this.provider.key;
    if (!key) throw new AppError('TORBOX_NOT_CONFIGURED', 'The TorBox connection is not configured.', 503);
    const url = new URL(`https://api.torbox.app/v1/api/torrents/${path}`);
    for (const [name, value] of params) url.searchParams.append(name, String(value));
    let response;
    try {
      response = await this.fetchFn(url, { method: form ? 'POST' : 'GET', body: form, headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      let payload;
      try { payload = await jsonFromResponse(response, 8 * 1024 * 1024); }
      catch (error) {
        // An HTML error page still has a useful HTTP classification. A malformed
        // successful response is a schema error, not permission to retry a write.
        if (response.ok || !([401, 403, 408, 425, 429].includes(response.status) || response.status >= 500)) throw error;
      }
      if (!response.ok || payload?.success !== true) {
        const error = payload?.error;
        let code = 'TORBOX_OPERATION_FAILED', message = 'TorBox could not complete this request.';
        if (error === 'PLAN_RESTRICTED_FEATURE') { code = 'TORBOX_PLAN_RESTRICTED'; message = 'TorBox restricts this operation on the current account. No account upgrade was made.'; }
        else if (response.status === 429) { code = 'TORBOX_RATE_LIMITED'; message = 'TorBox is rate limiting requests. Please try again later.'; }
        else if ([401, 403].includes(response.status)) { code = 'TORBOX_ACCESS_DENIED'; message = 'TorBox rejected this operation. Check the account connection.'; }
        else if (/CACHE|CACHED/.test(typeof error === 'string' ? error : '')) message = 'This source is no longer cached. Use Prepare to request a download.';
        else if (response.status >= 500 || [408, 425].includes(response.status)) code = creating ? 'CREATE_UNCERTAIN' : 'TORBOX_HTTP_ERROR';
        if (creating && (response.status >= 500 || [408, 425].includes(response.status)) && !['TORBOX_PLAN_RESTRICTED', 'TORBOX_RATE_LIMITED', 'TORBOX_ACCESS_DENIED'].includes(code)) code = 'CREATE_UNCERTAIN';
        throw new AppError(code, message, response.status === 429 ? 429 : 502);
      }
      return payload.data;
    } catch (e) {
      if (e instanceof AppError && (!creating || ['TORBOX_OPERATION_FAILED', 'TORBOX_PLAN_RESTRICTED', 'TORBOX_RATE_LIMITED', 'TORBOX_ACCESS_DENIED', 'CREATE_UNCERTAIN', 'TORBOX_NOT_CONFIGURED'].includes(e.code))) throw e;
      const timeout = ['TimeoutError', 'AbortError'].includes(e?.name);
      throw new AppError(creating ? 'CREATE_UNCERTAIN' : timeout ? 'TORBOX_TIMEOUT' : 'TORBOX_UNAVAILABLE', creating ? 'The TorBox response was interrupted. Check status before trying to add this source again.' : 'TorBox could not be reached. Availability is unknown.', timeout && !creating ? 504 : 502);
    }
  }
  async cached(hashes, { listFiles = false, timeoutMs = 15000 } = {}) {
    if (!hashes.length) return {};
    const data = await this.call('checkcached', { params: [...hashes.map(hash => ['hash', hash]), ['format', 'object'], ['list_files', listFiles ? 'true' : 'false']], timeoutMs });
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('CACHE_SCHEMA', 'TorBox returned an unreadable cache response.');
    const result = {};
    for (const hash of hashes) {
      const row = data[hash];
      const present = row === true || (!!row && typeof row === 'object');
      if (!listFiles) {
        result[hash] = present;
        continue;
      }
      const files = present && row !== true && Array.isArray(row.files) ? row.files.slice(0, 2000).map(file => ({
        name: cleanText(file?.name || file?.short_name, 700),
        size: Number.isSafeInteger(file?.size) && file.size >= 0 ? file.size : null,
        mime: cleanText(file?.mimetype, 80)
      })).filter(file => file.name) : [];
      result[hash] = { cached: present, files };
    }
    return result;
  }
  async find(hash) {
    // Reconcile against TorBox before every addition, including after app restarts.
    for (let offset = 0; offset < 10000; offset += 100) {
      const data = await this.provider.request('torrents/mylist', { offset, limit: 100, bypass_cache: true });
      if (!Array.isArray(data)) throw new AppError('LIBRARY_SCHEMA', 'TorBox did not return its torrent list. Nothing was added.');
      if (data.some(t => !t || !validHash(t.hash) || !validId(t.id))) throw new AppError('LIBRARY_SCHEMA', 'TorBox returned incomplete torrent identities. Nothing was added.');
      const found = data.find(t => typeof t?.hash === 'string' && t.hash.toLowerCase() === hash);
      if (found) { if (!validId(found.id)) throw new AppError('LIBRARY_SCHEMA', 'The existing torrent has an unreadable identifier.'); return found; }
      if (data.length < 100) return null;
    }
    throw new AppError('LIBRARY_LIMIT', 'The account is too large to safely check for a duplicate. Nothing was added.', 409);
  }
  async create(hash, onlyCached) {
    const accountKey = this.provider.key;
    const form = new FormData();
    form.set('magnet', `magnet:?xt=urn:btih:${hash}`);
    form.set('allow_zip', 'false'); form.set('add_only_if_cached', String(onlyCached));
    const data = await this.call('createtorrent', { form, creating: true });
    if (!validId(data?.torrent_id)) throw new AppError('CREATE_UNCERTAIN', 'TorBox accepted the request but did not return a usable identifier. Check status before retrying.', 502);
    if (data.hash != null && data.hash !== '') {
      if (!validHash(data.hash) || data.hash.toLowerCase() !== hash) throw new AppError('CREATE_UNCERTAIN', 'TorBox acknowledged a torrent without confirming the requested identity. Check status before retrying; nothing will be added again automatically.', 502);
      this.verifiedCreation(data.torrent_id, hash);
      if (this.creationProofs.size >= 128 && !this.creationProofs.has(data.torrent_id)) this.creationProofs.delete(this.creationProofs.keys().next().value);
      this.creationProofs.set(data.torrent_id, { hash, accountKey, until: this.now() + 30000 });
    }
    return data.torrent_id;
  }
  async item(id) {
    const data = await this.provider.request('torrents/mylist', { id, bypass_cache: true });
    const row = Array.isArray(data) ? data.find(r => r?.id === id) : data;
    if (!row || row.id !== id) throw new AppError('PREPARED_ITEM_MISSING', 'The selected torrent is not currently in your account. Reopen the source list.', 404);
    return row;
  }
}
export class Discovery {
  constructor({ provider, fetchFn = fetch, catalog, gateway, now = Date.now } = {}) {
    this.catalog = catalog || new Catalog({ fetchFn, now });
    this.gateway = gateway || new TorrentGateway({ provider, fetchFn });
    this.now = now; this.tickets = new Map(); this.operations = new Map();
  }
  prune() {
    for (const [id, row] of this.tickets) if (row.until <= this.now()) this.tickets.delete(id);
    for (const [hash, op] of this.operations) if (!op.promise && !op.uncertain && this.now() - op.at > 86400000) this.operations.delete(hash);
  }
  revoke(sessionId) { for (const [id, row] of this.tickets) if (row.sessionId === sessionId) this.tickets.delete(id); }
  revokeAll() { this.tickets.clear(); }
  // Opening title details registers up to MAX_SOURCES selections, and every device in a
  // household shares this store. Rather than refusing everyone once it fills, make room
  // by dropping the oldest selections that are not being prepared: first beyond this
  // session's share, then overall. Map order is insertion order, so iteration is oldest-first.
  reserveTickets(sessionId, count) {
    this.prune();
    let own = 0;
    for (const row of this.tickets.values()) if (row.sessionId === sessionId) own++;
    for (const [id, row] of this.tickets) {
      if (own + count <= MAX_SESSION_TICKETS) break;
      if (row.sessionId === sessionId && !row.prepared) { this.tickets.delete(id); own--; }
    }
    for (const [id, row] of this.tickets) {
      if (this.tickets.size + count <= MAX_TICKETS) break;
      if (!row.prepared) this.tickets.delete(id);
    }
    if (this.tickets.size + count > MAX_TICKETS) throw new AppError('SOURCE_CAPACITY', 'Too many source selections are open. Try again later.', 429);
  }
  ticket(id, sessionId) {
    const row = this.tickets.get(id);
    if (!row || row.sessionId !== sessionId || row.until <= this.now()) throw new AppError('SOURCE_EXPIRED', 'This source selection expired. Reopen the title and choose a version again.', 404);
    return row;
  }
  async register(input, sessionId, { guest = false } = {}) {
    let target;
    try { target = targetOf(input.target); } catch { throw new AppError('INVALID_TARGET', 'Choose a valid title and episode.', 400); }
    const limit = !guest && input.manual === true ? MAX_MANUAL_SOURCES : MAX_SOURCES;
    if (!Array.isArray(input.sources) || input.sources.length > limit) throw new AppError('INVALID_SOURCES', 'The source list is too large or unreadable.', 400);
    const meta = await this.catalog.meta(target.type, target.id);
    if (target.type === 'series') {
      const ep = meta.episodes.find(e => e.season === target.season && e.episode === target.episode);
      if (!ep) throw new AppError('EPISODE_NOT_FOUND', 'The selected episode is not in this show.', 400);
      // Release dates may refer to a later broadcast rather than actual streaming availability.
      // Keep exact catalog episode and source/file identity validation, but do not reject on date.
    }
    const normalizedSources = normalizeSources(input.sources, limit);
    if (input.sources.length && !normalizedSources.length) throw new AppError('INVALID_SOURCES', 'No supported torrent hashes were supplied.', 400);
    const classified = normalizedSources.map(source => ({
      source,
      identityFit: sourceIdentityFit(meta, target, source),
      episodeTitleFit: sourceEpisodeTitleFit(meta, target, source)
    }));
    const accepted = classified.filter(row => row.identityFit !== false && row.episodeTitleFit !== false);
    const rejectedIdentityCount = classified.length - accepted.length;
    let cache = {}, cacheAvailability = 'checked', cacheErrorCode = '';
    const warnings = [];
    if (rejectedIdentityCount) warnings.push('Some source results were excluded because their title identity conflicts with the selected catalog title or episode.');
    const hashes = [...new Set(accepted.map(row => row.source.hash))];
    const batchSize = 60;
    for (let offset = 0; offset < hashes.length || offset === 0; offset += batchSize) {
      const batch = hashes.slice(offset, offset + batchSize);
      for (let attempt = 0; attempt < (hashes.length > batchSize ? 1 : 2); attempt++) {
        try { Object.assign(cache, await this.gateway.cached(batch, { listFiles: true, timeoutMs: 6000 })); break; }
        catch (error) {
          if (hashes.length <= batchSize && attempt === 0 && transientCacheErrors.has(error?.code)) {
            await new Promise(resolve => setTimeout(resolve, 200));
            continue;
          }
          cacheAvailability = 'unknown';
          cacheErrorCode = publicCacheErrors.has(error?.code) ? error.code : 'CACHE_CHECK_FAILED';
          break;
        }
      }
      if (cacheAvailability === 'unknown') break;
    }
    if (cacheAvailability === 'unknown') warnings.push('TorBox availability could not be checked for some versions. Their cached status is unknown.');
    // Availability is asynchronous; reserve capacity only after other registrations settle.
    this.reserveTickets(sessionId, accepted.length);
    const rows = accepted.map(({ source, identityFit, episodeTitleFit }) => {
      const cacheRow = cache[source.hash];
      const cached = typeof cacheRow === 'boolean' ? cacheRow : cacheRow?.cached === true ? true : cacheRow?.cached === false ? false : null;
      const cachedBrowserPlayable = cached === true ? cachedBrowserFit(cacheRow, target, source) : null;
      const id = randomUUID();
      this.tickets.set(id, { source, target, sessionId, until: this.now() + 1800000 });
      return { id, hash: source.hash, title: source.title, label: source.label, provider: source.provider, providers: source.providers, filename: source.filename, quality: source.quality, hint: source.hint, size: source.size, seeders: source.seeders, releaseQuality: source.releaseQuality, container: source.container, resolution: source.resolution, cached, cachedBrowserPlayable, browserFriendly: source.browserFriendly, browserContainer: source.browserContainer, browserUnsupported: source.browserUnsupported, containerStatus: source.containerStatus, audioRisk: source.audioRisk, videoRisk: source.videoRisk, videoCodec: source.videoCodec, audioCodecs: source.audioCodecs, languages: source.languages, languageEvidence: source.languageEvidence, ...cachedExactFile(cacheRow, target, source), score: source.score + (identityFit === true ? 60 : 0) + (episodeTitleFit === true ? 90 : 0) + (cached ? 8 : 0) + (cachedBrowserPlayable === true ? 80 : cachedBrowserPlayable === false ? -120 : 0) };
    }).sort((a, b) => b.score - a.score);
    return { sources: rows, warning: warnings.join(' '), cacheAvailability, cacheErrorCode, target, state: rows.length ? 'sources_found' : 'no_sources' };
  }
  async prepare(id, sessionId, onlyCached = false) {
    const row = this.ticket(id, sessionId), hash = row.source.hash;
    row.until = this.now() + 86400000; row.prepared = true;
    let operation = this.operations.get(hash);
    if (!operation) {
      this.prune();
      if (this.operations.size >= 500) throw new AppError('PREPARATION_CAPACITY', 'Too many preparation records are open. No torrent was added.', 429);
      operation = { at: this.now(), torrentId: null, uncertain: false, confirmed: false, revision: 0, promise: null }; this.operations.set(hash, operation);
    }
    const reconcile = cachedOnly => {
      operation.revision++;
      operation.at = this.now();
      operation.promise = (async () => {
        const existing = await this.gateway.find(hash);
        if (existing) { operation.torrentId = existing.id; operation.uncertain = false; operation.confirmed = true; return; }
        if (operation.uncertain) throw new AppError('CREATE_UNCERTAIN', 'The previous addition is still unconfirmed. Use Check status; this app will not send a duplicate request.', 409);
        try { operation.confirmed = false; operation.torrentId = await this.gateway.create(hash, cachedOnly); }
        catch (e) { if (!(e instanceof AppError) || e.code === 'CREATE_UNCERTAIN') operation.uncertain = true; throw e; }
      })().finally(() => { operation.promise = null; });
    };
    if (!operation.promise && operation.torrentId === null) reconcile(onlyCached);
    if (operation.promise) await operation.promise;
    const revision = operation.revision;
    try { return await this.status(id, sessionId); }
    catch (error) {
      if (error?.code !== 'PREPARED_ITEM_MISSING') throw error;
      // An ID confirmed earlier can disappear after expiry/removal. Reconcile the
      // hash once, sharing recovery with simultaneous callers. Any replacement
      // is cached-only, even when the original action explicitly downloaded it.
      if (operation.revision === revision && !operation.promise) {
        operation.torrentId = null;
        reconcile(true);
      }
      if (operation.promise) await operation.promise;
      return this.status(id, sessionId);
    }
  }
  async verifyItem(op, hash, item, torrentId, revision) {
    if (!item || item.id !== torrentId) throw unverifiedIdentity();
    if (validHash(item.hash) && item.hash.toLowerCase() === hash) return { item, torrentId };
    const mismatch = validHash(item.hash);
    if (!mismatch && !missingHash(item)) throw unverifiedIdentity();
    // A recent explicit creation acknowledgement is independent hash+ID proof.
    // It can fill an omitted optional field, never override a conflicting hash.
    if (!mismatch && this.gateway.verifiedCreation?.(torrentId, hash)) return { item: { ...item, hash }, torrentId };
    let check = op.identityCheck;
    if (!check || check.torrentId !== torrentId || check.revision !== revision) {
      check = { torrentId, revision, promise: null };
      check.promise = (async () => {
        let proof;
        try { proof = await this.gateway.find(hash); }
        catch (error) { if (error?.code === 'LIBRARY_SCHEMA') return { proof: null }; throw error; }
        if (!proof || !validId(proof.id) || !validHash(proof.hash) || proof.hash.toLowerCase() !== hash) return { proof: null };
        if (proof.id === torrentId) return { proof };
        let resolved;
        try { resolved = await this.gateway.item(proof.id); }
        catch (error) {
          // Identity conflict recovery is read-only. An absent replacement
          // must not enter prepare's stale-ID path and enqueue another item.
          if (error?.code === 'PREPARED_ITEM_MISSING') throw unverifiedIdentity();
          throw error;
        }
        if (!resolved || resolved.id !== proof.id) throw unverifiedIdentity();
        if (validHash(resolved.hash)) {
          if (resolved.hash.toLowerCase() !== hash) throw mismatchedIdentity();
        } else if (!missingHash(resolved)) throw unverifiedIdentity();
        return { proof, item: { ...resolved, hash } };
      })().finally(() => { if (op.identityCheck === check) op.identityCheck = null; });
      op.identityCheck = check;
    }
    const verified = await check.promise;
    if (!verified.proof) throw mismatch ? mismatchedIdentity() : unverifiedIdentity();
    if (verified.proof.id === torrentId) {
      // Concurrent detail reads can disagree. Sharing a list proof must never
      // let another caller's omitted hash hide this caller's explicit conflict.
      if (mismatch) throw mismatchedIdentity();
      return { item: { ...item, hash }, torrentId };
    }
    return { item: verified.item, torrentId: verified.proof.id };
  }
  async status(id, sessionId, explicitVideoId) {
    const row = this.ticket(id, sessionId), op = this.operations.get(row.source.hash);
    if (!op) return { state: 'not_started', message: 'Choose Play or Prepare to use this source.' };
    if (op.promise) return { state: 'preparing', message: 'TorBox is processing your request.', progress: null };
    if (op.uncertain && op.torrentId === null) {
      // Share even read-only reconciliation with prepare, so a late list result
      // cannot clear another caller's uncertain-write guard before it creates.
      op.revision++;
      op.promise = (async () => {
        const existing = await this.gateway.find(row.source.hash);
        if (existing) { op.torrentId = existing.id; op.uncertain = false; op.confirmed = true; }
      })().finally(() => { op.promise = null; });
      await op.promise;
      if (op.torrentId === null) return { state: 'uncertain', message: 'The addition has not been confirmed. Nothing will be added again automatically.' };
    }
    if (op.torrentId === null) return { state: 'not_started', message: 'No torrent was added. You can retry this explicit action.' };
    let torrentId = op.torrentId, revision = op.revision;
    const obsolete = () => this.operations.get(row.source.hash) !== op || op.torrentId !== torrentId || op.revision !== revision;
    const processing = () => ({ state: 'preparing', message: 'TorBox is processing your request.', progress: null });
    let item;
    try { item = await this.gateway.item(torrentId); }
    catch (error) {
      if (obsolete()) return processing();
      // TorBox can acknowledge creation before mylist exposes the new ID. It is
      // not evidence of removal and must never trigger a duplicate addition.
      if (error?.code === 'PREPARED_ITEM_MISSING' && !op.confirmed) return { state: 'preparing', message: 'TorBox accepted this source and is still making its files available.', progress: null };
      throw error;
    }
    // A prior account ID may finish responding after a replacement was created.
    // It cannot confirm the new ID or provide an obsolete file for playback.
    if (obsolete()) return processing();
    let verified;
    try { verified = await this.verifyItem(op, row.source.hash, item, torrentId, revision); }
    catch (error) { if (obsolete()) return processing(); this.ticket(id, sessionId); throw error; }
    if (obsolete()) return processing();
    this.ticket(id, sessionId);
    if (verified.torrentId !== torrentId) { op.torrentId = torrentId = verified.torrentId; op.revision++; revision = op.revision; }
    item = verified.item;
    op.confirmed = true;
    if (['error', 'failed'].includes(String(item.download_state).toLowerCase())) return { state: 'unavailable', message: 'TorBox reported that this source failed. Choose another version.' };
    if (item.download_finished !== true || item.download_present !== true) {
      if (item.download_finished === true && item.download_present === false) return { state: 'unavailable', message: 'This torrent is no longer available in TorBox. Choose another version.' };
      return { state: 'preparing', message: 'TorBox is preparing this source. You can leave and choose it again later.', progress: typeof item.progress === 'number' && item.progress >= 0 && item.progress <= 1 ? item.progress : null };
    }
    const files = normalizeItem('torrents', item);
    const { file, candidates } = chooseVideo(files, row.target, row.source, explicitVideoId);
    if (file) {
      const { fileId } = parseVideoId(file.id);
      const rawFile = item.files?.find(row => row?.id === fileId);
      const asset = mediaAssetKey(mediaIdentityForFile('torrents', item, rawFile));
      const exact = { ...file, ...(asset && { asset }) };
      const actual = browserContainerHints(file);
      const compatibility = preparedSourceCompatibility(row.source, file);
      if (actual.browserUnsupported) return { state: 'browser_unsupported', file: exact, target: row.target, compatibility, message: `The file is named as ${actual.container.toUpperCase()}. Playback support depends on the file and your browser.` };
      return { state: 'ready', file: exact, target: row.target, compatibility,
        message: compatibility.audioRisk ? 'The release lists audio that may play silently on some devices. Track compatibility is unverified.' : 'The selected file is ready.' };
    }
    if (!candidates.length) return { state: 'unavailable', message: 'No video could be confidently matched to the selected title or episode. Choose another source.' };
    return { state: 'choose_file', message: 'Choose the correct video from this version. No file has been played automatically.', files: candidates };
  }
}
export async function discoveryBody(request, limit = 65536) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new AppError('JSON_REQUIRED', 'Send a JSON request.', 415);
  const parts = []; let size = 0;
  for await (const b of request) { size += b.length; if (size > limit) throw new AppError('REQUEST_TOO_LARGE', 'This source request is too large.', 413); parts.push(b); }
  try { const d = JSON.parse(Buffer.concat(parts).toString('utf8')); if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error(); return d; }
  catch { throw new AppError('INVALID_JSON', 'This source request could not be read.', 400); }
}
