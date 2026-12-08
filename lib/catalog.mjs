import { AppError } from './torbox.mjs';
import { cleanText } from '../public/source-client.js';
export const CATALOG_ORIGIN = 'https://v3-cinemeta.strem.io';
export const CATALOG_SECONDARY = 'https://cinemeta-catalogs.strem.io';
export const CATALOG_LIVE = 'https://cinemeta-live.strem.io';
export const IMDB_SUGGEST_ORIGIN = 'https://v3.sg.media-imdb.com';
export const POSTER_HOSTS = Object.freeze(['images.metahub.space', 'image.tmdb.org', 'm.media-amazon.com']);
export const BROWSE_FEEDS = Object.freeze({ popular: 'top', featured: 'imdbRating', new: 'year' });
export function catalogIdentity(type, id) {
  if (!['movie', 'series'].includes(type) || (id !== undefined && !/^tt[0-9]{5,12}$/.test(id))) throw new AppError('INVALID_TITLE', 'Choose a valid movie or show.', 400);
}
export async function jsonFromResponse(response, limit = 4 * 1024 * 1024) {
  const reader = response.body?.getReader();
  if (!reader) throw new AppError('INVALID_PROVIDER_RESPONSE', 'The provider returned an empty response.');
  const parts = []; let size = 0;
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > limit) throw new AppError('PROVIDER_RESPONSE_TOO_LARGE', 'The provider response was too large.'); parts.push(Buffer.from(value)); }
  } finally { await reader.cancel().catch(() => {}); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new AppError('INVALID_PROVIDER_RESPONSE', 'The provider response could not be read.'); }
}
export function posterUrl(value) {
  try { const u = new URL(value); if (u.protocol === 'https:' && !u.username && !u.password && !u.port && POSTER_HOSTS.includes(u.hostname)) return u.href; } catch {}
  return '';
}
function searchText(value){return String(value||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
const SEARCH_STOPWORDS=new Set(['a','an','and','at','by','for','from','in','of','on','or','the','to','with']);
function searchTokens(value){return searchText(value).split(' ').filter(token=>token.length>=2&&!SEARCH_STOPWORDS.has(token));}
function searchTitleRelevant(name,query){
  const title=searchText(name),needle=searchText(query);if(!title||!needle)return false;
  if(title===needle||title.includes(needle)||needle.includes(title))return true;
  const wanted=searchTokens(needle),have=searchTokens(title);if(!wanted.length)return title.includes(needle);
  let matched=0;
  for(const token of wanted)if(have.some(candidate=>candidate===token||(token.length>=3&&candidate.startsWith(token))||(candidate.length>=3&&token.startsWith(candidate))))matched++;
  return matched>=Math.max(1,Math.ceil(wanted.length*.5));
}
function suggestionKind(row){
  const qid=String(row?.qid||'').toLowerCase(),label=String(row?.q||'').toLowerCase();
  if(['tvseries','tvminiseries'].includes(qid)||label.includes('tv series')||label.includes('tv mini'))return'series';
  if(['movie','tvmovie','video'].includes(qid)||label.includes('movie')||label.includes('feature'))return'movie';
  return'';
}
function suggestionMetas(data,type,query){
  if(!Array.isArray(data?.d))return[];
  const out=[],seen=new Set();
  for(const row of data.d.slice(0,40)){
    const id=String(row?.id||'');
    if(!/^tt[0-9]{5,12}$/.test(id)||seen.has(id)||suggestionKind(row)!==type)continue;
    const name=cleanText(row?.l,250);
    if(!name||!searchTitleRelevant(name,query))continue;
    seen.add(id);
    out.push({id,type,name,description:'',poster:posterUrl(row?.i?.imageUrl),year:Number.isSafeInteger(row?.y)?String(row.y):'',genres:[],runtime:'',episodes:[]});
  }
  return out;
}
function catalogCardScore(meta){return(meta?.poster?8:0)+(meta?.year?2:0)+(meta?.runtime?1:0)+(meta?.description?2:0)+Math.min(meta?.genres?.length||0,4);}
function exactDuplicateScore(meta){return catalogCardScore(meta)+(meta?.poster&&meta?.year?4:0);}
function names(value, limit) {
  const rows = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const seen = new Set(), result = [];
  for (const raw of rows.slice(0, 40)) {
    const name = cleanText(raw, 120).trim(), key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key); result.push(name);
    if (result.length === limit) break;
  }
  return result;
}
function trailers(raw) {
  const result = [], seen = new Set();
  const rows = [
    ...(Array.isArray(raw.trailers) ? raw.trailers.slice(0, 20) : []),
    ...(Array.isArray(raw.trailerStreams) ? raw.trailerStreams.slice(0, 20) : [])
  ];
  for (const row of rows) {
    // A YouTube identifier is data, never an arbitrary external URL or stream.
    // Explicit clips/teasers do not displace a listed trailer.
    if (!row || (row.type != null && row.type !== '' && (typeof row.type !== 'string' || row.type.toLowerCase() !== 'trailer'))) continue;
    const ytId = row.ytId || row.source;
    if (typeof ytId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(ytId) || seen.has(ytId)) continue;
    seen.add(ytId);
    result.push({ ytId, title: cleanText(row.title || row.name, 120).trim() || 'Trailer' });
    if (result.length === 4) break;
  }
  return result;
}
function imdbRating(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d{1,2}(?:\.\d{1,2})?$/.test(value.trim()))) return null;
  const rating = Number(value);
  return Number.isFinite(rating) && rating >= 0 && rating <= 10 ? rating : null;
}
export function normalizeMeta(raw, type, id) {
  const rawId = raw?.id || raw?.imdb_id;
  if (!raw || rawId !== id || (raw.type && raw.type !== type) || typeof raw.name !== 'string') throw new AppError('INVALID_METADATA', 'The catalog returned metadata for a different or unrecognized title.');
  const meta = { id, type, name: cleanText(raw.name, 250), description: cleanText(raw.description, 4000), poster: posterUrl(raw.poster), year: cleanText(String(raw.releaseInfo || raw.year || ''), 30), genres: (Array.isArray(raw.genres) ? raw.genres : []).filter(x => typeof x === 'string').slice(0, 8).map(x => cleanText(x, 50)), runtime: cleanText(raw.runtime, 40), episodes: [] };
  meta.trailers = trailers(raw);
  meta.imdbRating = imdbRating(raw.imdbRating);
  meta.cast = names(raw.cast, 12);
  meta.directors = names(raw.director || raw.directors, 4);
  if (type === 'series') {
    const seen = new Set();
    for (const e of Array.isArray(raw.videos) ? raw.videos.slice(0, 20000) : []) {
      if (!e || typeof e !== 'object') continue;
      const season = e.season, episode = e.episode ?? e.number;
      if (!Number.isSafeInteger(season) || season < 0 || season > 999 || !Number.isSafeInteger(episode) || episode < 1 || episode > 9999) continue;
      const key = `${id}:${season}:${episode}`;
      if (e.id && e.id !== key) continue;
      if (seen.has(key)) continue; seen.add(key);
      const released = Number.isFinite(Date.parse(e.released || e.firstAired)) ? new Date(e.released || e.firstAired).toISOString() : null;
      meta.episodes.push({ id: key, season, episode, name: cleanText(e.name || e.title, 250) || `Episode ${episode}`, description: cleanText(e.description || e.overview, 800), released });
    }
    meta.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  }
  return meta;
}
function normalizeCatalog(data, type, localGenre = '') {
  if (!Array.isArray(data?.metas)) throw new AppError('INVALID_CATALOG', 'The catalog did not return a title list.');
  const metas = [], seen = new Set();
  for (const row of data.metas.slice(0, 200)) {
    const rowId = row?.id || row?.imdb_id;
    if (!row || !/^tt[0-9]{5,12}$/.test(rowId || '') || seen.has(rowId)) continue;
    try {
      const meta = normalizeMeta(row, type, rowId); meta.episodes = [];
      if (localGenre && !meta.genres.some(genre => genre.toLowerCase() === localGenre.toLowerCase())) continue;
      metas.push(meta); seen.add(rowId);
    } catch {}
  }
  if (data.metas.length && !metas.length && !localGenre) throw new AppError('INVALID_CATALOG', 'The catalog returned titles this app could not read.');
  return { metas, rawCount: data.metas.length };
}
function sharedNames(left, right) {
  const wanted = new Set(left.map(name => name.trim().toLowerCase()));
  return new Set(right.map(name => name.trim().toLowerCase()).filter(name => name && wanted.has(name))).size;
}
function similarityScore(meta, candidate) {
  const sharedGenres = sharedNames(meta.genres, candidate.genres);
  // A provider may ignore its genre parameter. Such rows are not similar.
  if (!sharedGenres) return 0;
  const genreCount = new Set([...meta.genres, ...candidate.genres].map(genre => genre.trim().toLowerCase())).size;
  return sharedGenres * 8 + sharedGenres / Math.max(1, genreCount) * 4
    + Math.min(1, sharedNames(meta.directors, candidate.directors)) * 12
    + Math.min(3, sharedNames(meta.cast, candidate.cast)) * 2;
}
export class Catalog {
  constructor({ fetchFn = fetch, now = Date.now } = {}) { this.fetchFn = fetchFn; this.now = now; this.cache = new Map(); this.inflight = new Map(); }
  async requestUrl(input, timeoutMs = 12000) {
    let response;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      let url = new URL(input);
      for (let hop = 0; hop < 2; hop++) {
        const allowed = url.protocol === 'https:' && [new URL(CATALOG_ORIGIN).hostname,new URL(CATALOG_SECONDARY).hostname,new URL(CATALOG_LIVE).hostname].includes(url.hostname) && !url.username && !url.password && !url.port;
        if (!allowed) throw new AppError('CATALOG_UNAVAILABLE', 'The catalog target was not trusted.', 502);
        response = await this.fetchFn(url.href, { headers: { Accept: 'application/json' }, redirect: 'manual', signal });
        if ([301,302,303,307,308].includes(response.status)) {
          const location = response.headers.get('location');
          await response.body?.cancel().catch(() => {});
          if (!location) throw new AppError('CATALOG_UNAVAILABLE', 'The catalog redirect was incomplete.', 502);
          url = new URL(location, url);
          continue;
        }
        if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new AppError('CATALOG_UNAVAILABLE', 'The catalog is unavailable right now.', [404,429].includes(response.status) ? response.status : 502); }
        return await jsonFromResponse(response);
      }
      throw new AppError('CATALOG_UNAVAILABLE', 'The catalog redirected too many times.', 502);
    } catch (e) { if (e instanceof AppError) throw e; throw new AppError('CATALOG_UNAVAILABLE', 'The catalog could not be reached.', 502); }
  }
  async request(path) { return this.requestUrl(new URL(path, CATALOG_ORIGIN).href); }
  async remember(key, read) {
    const old = this.cache.get(key);
    if (old && old.until > this.now()) return old.value;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const task = read().then(value => {
      if (this.cache.size >= 200) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(key, { value, until: this.now() + 300000 }); return value;
    }).finally(() => this.inflight.delete(key));
    this.inflight.set(key, task); return task;
  }
  async suggestion(type, query) {
    const key = 'imdb-suggest:' + searchText(query);
    const data = await this.remember(key, async () => {
      const url = new URL('/suggestion/x/' + encodeURIComponent(query) + '.json', IMDB_SUGGEST_ORIGIN);
      let response;
      try { response = await this.fetchFn(url.href, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(3500) }); }
      catch { throw new AppError('SUGGEST_UNAVAILABLE', 'Title suggestions are temporarily unavailable.', 502); }
      if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new AppError('SUGGEST_UNAVAILABLE', 'Title suggestions are temporarily unavailable.', response.status === 429 ? 429 : 502); }
      return jsonFromResponse(response, 1024 * 1024);
    });
    const candidates = suggestionMetas(data, type, query).slice(0, 12);
    if (!candidates.length) { const error = new AppError('SEARCH_EMPTY', 'No relevant title suggestions.', 404); error.searchEmpty = true; throw error; }
    const checked = await Promise.allSettled(candidates.map(meta => this.meta(type, meta.id)));
    const metas = checked.filter(row => row.status === 'fulfilled').map(row => ({ ...row.value, episodes: [] }));
    // Missing or mismatched titles mean "no results"; anything else (catalog unreachable,
    // rate limited) must surface as an error so an outage is not cached as an empty search.
    const outage = metas.length ? null : checked.find(row => row.reason?.status !== 404 && row.reason?.code !== 'INVALID_METADATA');
    if (outage) throw outage.reason;
    if (!metas.length) { const error = new AppError('SEARCH_EMPTY', 'No catalog-backed title suggestions.', 404); error.searchEmpty = true; throw error; }
    return { metas, rawCount: metas.length };
  }
  async metaFlexible(type,id){
    try{return await this.meta(type,id);}
    catch(error){
      if(!['movie','series'].includes(type)||(error?.status!==404&&error?.code!=='INVALID_METADATA'))throw error;
      return this.meta(type==='movie'?'series':'movie',id);
    }
  }
  async mergeCatalogTypes(results,query){
    const grouped=new Map();
    for(const result of results)for(const meta of result.metas||[]){if(!grouped.has(meta.id))grouped.set(meta.id,[]);grouped.get(meta.id).push(meta);}
    const needle=searchText(query);
    let groups=[...grouped].map(([id,candidates])=>({id,candidates,selected:[...candidates].sort((a,b)=>catalogCardScore(b)-catalogCardScore(a)||String(a.id).localeCompare(String(b.id)))[0]}));
    const exactGroups=groups.filter(group=>searchText(group.selected.name)===needle);
    if(exactGroups.length>1){
      const best=[...exactGroups].sort((a,b)=>exactDuplicateScore(b.selected)-exactDuplicateScore(a.selected)||String(a.id).localeCompare(String(b.id)))[0],bestScore=exactDuplicateScore(best.selected),bestComplete=!!best.selected.poster&&!!best.selected.year;
      groups=groups.filter(group=>{
        if(group===best||searchText(group.selected.name)!==needle)return true;
        // A missing poster alone does not make a distinct IMDb title a ghost.
        const incomplete=!group.selected.poster&&!group.selected.year;
        return !bestComplete||!incomplete||bestScore-exactDuplicateScore(group.selected)<4;
      });
    }
    const checks=new Map();
    for(const {id,candidates} of groups){
      const types=[...new Set(candidates.map(meta=>meta.type))];
      if(types.length<=1)continue;
      for(const type of types){const key=type+':'+id;if(!checks.has(key))checks.set(key,this.metaFlexible(type,id));}
    }
    const settled=new Map();
    await Promise.all([...checks].map(async([key,promise])=>{try{settled.set(key,{status:'fulfilled',value:await promise});}catch(reason){settled.set(key,{status:'rejected',reason});}}));
    const metas=[];
    for(const {id,candidates,selected:initial} of groups){
      let selected=initial;
      const types=[...new Set(candidates.map(meta=>meta.type))];
      if(types.length>1){
        const valid=[],seen=new Set();
        for(const type of types){const row=settled.get(type+':'+id);if(row?.status!=='fulfilled')continue;const key=row.value.type+':'+row.value.id;if(seen.has(key))continue;seen.add(key);valid.push({...row.value,episodes:[]});}
        if(valid.length)selected=valid.sort((a,b)=>catalogCardScore(b)-catalogCardScore(a))[0];
        else continue;
      }
      metas.push(selected);
    }
    metas.sort((a,b)=>Number(searchText(b.name)===needle)-Number(searchText(a.name)===needle)||catalogCardScore(b)-catalogCardScore(a)||Number(searchText(b.name).startsWith(needle))-Number(searchText(a.name).startsWith(needle))||String(a.id).localeCompare(String(b.id)));
    return metas;
  }
  async search({ type = 'movie', q = '', skip = 0, genre = '', feed = 'popular' } = {}) {
    if (!['movie','series','all'].includes(type) || (type === 'all' && !String(q || '').trim())) throw new AppError('INVALID_SEARCH', 'Choose Movies or Shows.', 400);
    if (typeof q !== 'string' || q.length > 150 || !Number.isSafeInteger(skip) || skip < 0 || skip > 10000 || typeof genre !== 'string' || genre.length > 40 || !Object.hasOwn(BROWSE_FEEDS, feed) || /[\u0000-\u001f]/.test(q + genre)) throw new AppError('INVALID_SEARCH', 'That catalog search is not valid.', 400);
    q = q.trim();
    if (type === 'all') {
      const kinds = ['movie','series'];
      if (/^tt[0-9]{5,12}$/.test(q)) {
        if (skip) return { metas: [], nextSkip: null, provider: 'Cinemeta', feed: 'search' };
        const checked = await Promise.allSettled(kinds.map(kind => this.meta(kind, q)));
        const metas = checked.filter(row => row.status === 'fulfilled').map(row => row.value);
        if (!metas.length) throw checked.find(row => row.status === 'rejected')?.reason || new AppError('CATALOG_UNAVAILABLE', 'The catalog could not find that IMDb title.', 502);
        return { metas: await this.mergeCatalogTypes([{metas}],q), nextSkip: null, provider: 'Cinemeta', feed: 'search' };
      }
      const checked = await Promise.allSettled(kinds.map(kind => this.search({ type: kind, q, skip, genre: '', feed: 'popular' })));
      const results = checked.filter(row => row.status === 'fulfilled').map(row => row.value);
      if (!results.length) throw checked.find(row => row.status === 'rejected')?.reason || new AppError('CATALOG_UNAVAILABLE', 'The catalog search is unavailable.', 502);
      const metas = await this.mergeCatalogTypes(results,q);
      const next = results.map(row => row.nextSkip).filter(Number.isFinite);
      return { metas, nextSkip: next.length ? Math.min(...next) : null, provider: 'Cinemeta', feed: 'search' };
    }
    catalogIdentity(type);
    if (/^tt[0-9]{5,12}$/.test(q)) return { metas: skip === 0 ? [await this.meta(type, q)] : [], nextSkip: null, provider: 'Cinemeta', feed: 'search' };
    const normalize = (data, localGenre = '') => normalizeCatalog(data, type, localGenre);
    const readFeed = async selected => {
      const catalogId = BROWSE_FEEDS[selected];
      const params = [];
      let localGenre = '';
      if (q) params.push(`search=${encodeURIComponent(q)}`);
      if (catalogId === 'year') {
        params.push(`genre=${new Date().getUTCFullYear()}`);
        localGenre = genre;
      } else if (genre) params.push(`genre=${encodeURIComponent(genre)}`);
      if (skip) params.push(`skip=${skip}`);
      const path = `/catalog/${type}/${catalogId}${params.length ? '/' + params.join('&') : ''}.json`;
      return this.remember(path, async () => {
        let normalized;
        if (q) {
          const primary = new URL(path, CATALOG_ORIGIN).href;
          const attempt = async url => {
            const value = normalize(await this.requestUrl(url, 8000), localGenre);
            const metas = value.metas.filter(meta => searchTitleRelevant(meta.name, q));
            if (!metas.length) { const error = new AppError('SEARCH_EMPTY', 'No relevant titles from this search source.', 404); error.searchEmpty = true; throw error; }
            return { metas, rawCount: value.rawCount };
          };
          // The secondary /top feed ignores search and can return one incidental
          // match from its popular list before the real search finishes. It is
          // trusted for browse redirects, not as a competing search provider.
          try { normalized = await attempt(primary); }
          catch (error) {
            try{normalized=await this.suggestion(type,q);}
            catch(suggestionError){
              if([error,suggestionError].some(reason=>reason?.searchEmpty))normalized={metas:[],rawCount:0};
              else throw suggestionError||error;
            }
          }
        } else normalized = normalize(await this.request(path), localGenre);
        return { metas: normalized.metas, nextSkip: normalized.rawCount >= 100 ? skip + Math.min(normalized.rawCount, 200) : null, provider: 'Cinemeta', feed: q ? 'search' : selected };
      });
    };
    if (q) return readFeed('popular');
    const order = [feed, ...['popular', 'featured', 'new'].filter(x => x !== feed)];
    let lastError;
    for (const candidate of order) {
      try {
        const result = await readFeed(candidate);
        return { ...result, requestedFeed: feed, fallback: candidate !== feed };
      } catch (e) { lastError = e; }
    }
    throw lastError || new AppError('CATALOG_UNAVAILABLE', 'Browse is temporarily unavailable. Search still works.', 502);
  }
  async similar(type, id) {
    catalogIdentity(type, id);
    return this.remember(`similar:${type}:${id}`, async () => {
      const meta = await this.meta(type, id);
      const genres = [...new Map(meta.genres.map(genre => [genre.trim().toLowerCase(), genre.trim()])).values()].filter(Boolean).slice(0, 2);
      const empty = { metas: [], provider: 'Cinemeta', basedOn: 'genres' };
      if (!genres.length) return empty;
      // Share the ordinary browse cache; never fetch every candidate's detail.
      // Unlike browse, these two optional reads do not fan out to backup feeds.
      const results = await Promise.allSettled(genres.map(genre => {
        const path = `/catalog/${type}/top/genre=${encodeURIComponent(genre)}.json`;
        return this.remember(path, async () => {
          const data = normalizeCatalog(await this.requestUrl(new URL(path, CATALOG_ORIGIN).href, 6000), type);
          return { metas: data.metas, nextSkip: data.rawCount >= 100 ? Math.min(data.rawCount, 200) : null, provider: 'Cinemeta', feed: 'popular' };
        });
      }));
      const available = results.filter(result => result.status === 'fulfilled');
      if (!available.length) throw new AppError('SIMILAR_UNAVAILABLE', 'Similar titles are temporarily unavailable.', 502);
      const candidates = new Map();
      for (const result of available) for (const candidate of result.value.metas) {
        if (candidate.id === id || candidate.type !== type) continue;
        const score = similarityScore(meta, candidate);
        if (!score) continue;
        const old = candidates.get(candidate.id);
        if (!old || score > old.score) candidates.set(candidate.id, { meta: candidate, score });
      }
      const metas = [...candidates.values()].sort((a, b) => b.score - a.score || (b.meta.imdbRating || 0) - (a.meta.imdbRating || 0) || a.meta.id.localeCompare(b.meta.id)).slice(0, 12).map(candidate => candidate.meta);
      return { ...empty, metas };
    });
  }
  async meta(type, id) {
    catalogIdentity(type, id);
    return this.remember(`meta:${type}:${id}`, async () => {
      let data;
      try { data = await this.request(`/meta/${type}/${id}.json`); }
      catch (error) {
        if (error instanceof AppError && error.status === 404) throw new AppError('CATALOG_NOT_FOUND', 'This title is not available in the catalog.', 404);
        throw error;
      }
      return normalizeMeta(data?.meta, type, id);
    });
  }
}
