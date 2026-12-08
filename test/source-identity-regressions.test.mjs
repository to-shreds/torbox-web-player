import test from 'node:test';
import assert from 'node:assert/strict';
import { Discovery, sourceEpisodeTitleFit, sourceIdentityFit, episodeIdentity } from '../lib/discovery.mjs';
import { Catalog } from '../lib/catalog.mjs';
import { TorBox, normalizeItem } from '../lib/torbox.mjs';
import { normalizeTorznabXml } from '../lib/source-lookup.mjs';

const dexter = { id: 'tt0773262', type: 'series', name: 'Dexter', year: '2006–2013', episodes: [
  { season: 1, episode: 1, name: 'Dexter' }, { season: 1, episode: 2, name: 'Crocodile' },
  { season: 1, episode: 3, name: 'Popping Cherry' }, { season: 1, episode: 10, name: 'Seeing Red' }
] };
const episode = (season, number) => ({ type: 'series', id: 'tt0773262', season, episode: number });
const hash = n => n.toString(16).padStart(40, '0');

test('an episode titled like the show does not reject the season\'s other releases', () => {
  assert.equal(sourceEpisodeTitleFit(dexter, episode(1, 2), { filename: 'Dexter.S01E02.720p.BluRay.x264.mkv' }), null);
  assert.equal(sourceEpisodeTitleFit(dexter, episode(1, 3), { title: 'Dexter Season 1 Complete 1080p BluRay' }), null);
  // The real signals still work: the wanted title confirms, another episode's title conflicts.
  assert.equal(sourceEpisodeTitleFit(dexter, episode(1, 2), { filename: 'Dexter.S01E02.Crocodile.720p.mkv' }), true);
  assert.equal(sourceEpisodeTitleFit(dexter, episode(1, 2), { filename: 'Dexter.S01E03.Popping.Cherry.720p.mkv' }), false);
  // The show-named episode cannot claim every release of the show.
  assert.equal(sourceEpisodeTitleFit(dexter, episode(1, 1), { filename: 'Dexter.S01E01.720p.mkv' }), null);
});

test('episode titles match whole words only', () => {
  const show = { name: 'Fixture Show', episodes: [{ season: 1, episode: 1, name: 'Episode 1' }, { season: 1, episode: 10, name: 'Episode 10' }] };
  assert.equal(sourceEpisodeTitleFit(show, { type: 'series', season: 1, episode: 1 }, { filename: 'Fixture.Show.S01E10.Episode.10.mkv' }), false);
  assert.equal(sourceEpisodeTitleFit(show, { type: 'series', season: 1, episode: 1 }, { filename: 'Fixture.Show.S01E01.Episode.1.mkv' }), true);
});

test('a year inside the movie title is not mistaken for the release year', () => {
  const movie = { type: 'movie', id: 'tt1856101' };
  for (const [name, year, filename] of [['Blade Runner 2049', '2017', 'Blade.Runner.2049.1080p.BluRay.mkv'], ['1917', '2019', '1917.1080p.WEB-DL.mkv'], ['Wonder Woman 1984', '2020', 'Wonder.Woman.1984.2160p.mkv']]) {
    assert.equal(sourceIdentityFit({ name, year }, movie, { filename }), null, filename);
  }
  assert.equal(sourceIdentityFit({ name: 'Blade Runner 2049', year: '2017' }, movie, { filename: 'Blade.Runner.2049.2017.1080p.mkv' }), true);
  assert.equal(sourceIdentityFit({ name: '1984', year: '1984' }, movie, { filename: '1984.1984.1080p.mkv' }), true);
  // A different film that shares the title prefix is still rejected.
  assert.equal(sourceIdentityFit({ name: 'Blade Runner', year: '1982' }, movie, { filename: 'Blade.Runner.2049.2017.1080p.mkv' }), false);
});

test('only adjacent episode continuations mark a multi-episode file', () => {
  for (const name of ['Show - S01E05 - 720p WEB.mkv', 'S02E03 - 11 Hours.mkv', 'Show.S01E05-1080p.mkv', 'Show.S01E05.Episode.Name.mkv']) assert.equal(episodeIdentity(name).multi, false, name);
  for (const name of ['Show.S01E05E06.mkv', 'Show.S01E05-06.720p.mkv', 'Show.S01E05-E06.mkv', 'Show S01E05 - E06.mkv']) assert.equal(episodeIdentity(name).multi, true, name);
});

test('registration keeps ordinary releases of a show whose pilot is named after it', async () => {
  const service = new Discovery({ now: () => 10000, catalog: { meta: async () => dexter }, gateway: { cached: async () => ({}) } });
  const result = await service.register({ target: episode(1, 2), sources: [
    { hash: hash(1), title: 'Dexter.S01E02.720p.BluRay.x264.mkv' },
    { hash: hash(2), title: 'Dexter Season 1 Complete 1080p BluRay' },
    { hash: hash(3), title: 'Dexter.S01E02.Crocodile.720p.mkv' }
  ] }, 'session');
  assert.deepEqual(new Set(result.sources.map(source => source.hash)), new Set([hash(1), hash(2), hash(3)]));
  assert.equal(result.warning, '');
});

test('Torznab results for a different episode are dropped, packs and multi-episode files kept', () => {
  const item = (n, title, extra = '') => `<item><title>${title}</title><torznab:attr name="infohash" value="${hash(n)}"/><torznab:attr name="imdb" value="0773262"/>${extra}</item>`;
  const xml = `<rss><channel>
    ${item(1, 'Dexter.S01E01.720p.BluRay')}
    ${item(2, 'Dexter.S01E07.720p.BluRay')}
    ${item(3, 'Dexter.S02E01.720p.BluRay')}
    ${item(4, 'Dexter.Season.1.Complete.1080p')}
    ${item(5, 'Dexter.S01E01E02.720p')}
    ${item(6, 'Dexter 720p', '<torznab:attr name="episode" value="4"/>')}
  </channel></rss>`;
  const rows = normalizeTorznabXml(xml, episode(1, 1));
  assert.deepEqual(new Set(rows.map(row => row.hash)), new Set([hash(1), hash(4), hash(5)]));
  // Movies are unaffected.
  assert.equal(normalizeTorznabXml(`<rss>${item(7, 'Movie.2010.S01E07')}</rss>`.replace('0773262', '1375666'), { type: 'movie', id: 'tt1375666' }).length, 1);
});

test('null rows from TorBox or Cinemeta are skipped instead of failing the request', async () => {
  const files = normalizeItem('torrents', { id: 5, name: 'Item', download_finished: true, download_present: true, files: [null, { id: 1, name: 'Movie.mp4', size: 10 }] });
  assert.deepEqual(files.map(file => file.id), ['torrents:5:1']);
  const catalog = new Catalog({ fetchFn: async () => new Response(JSON.stringify({ meta: { id: 'tt0773262', type: 'series', name: 'Dexter', videos: [null, 7, { id: 'tt0773262:1:1', season: 1, episode: 1, name: 'Dexter' }] } }), { headers: { 'content-type': 'application/json' } }) });
  const meta = await catalog.meta('series', 'tt0773262');
  assert.deepEqual(meta.episodes.map(row => row.id), ['tt0773262:1:1']);
});

test('a catalog outage during the suggestion fallback is an error, not a cached empty search', async () => {
  let cinemetaUp = false;
  const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  const fetchFn = async input => {
    const url = new URL(input);
    if (url.hostname === 'v3.sg.media-imdb.com') return json({ d: [{ id: 'tt0773262', l: 'Dexter', qid: 'tvSeries' }] });
    if (!cinemetaUp) return new Response('down', { status: 503 });
    if (url.pathname.startsWith('/meta/')) return json({ meta: { id: 'tt0773262', type: 'series', name: 'Dexter', videos: [] } });
    return json({ metas: [{ id: 'tt0773262', imdb_id: 'tt0773262', type: 'series', name: 'Dexter' }] });
  };
  const catalog = new Catalog({ fetchFn });
  await assert.rejects(catalog.search({ type: 'series', q: 'Dexter' }), error => error.code === 'CATALOG_UNAVAILABLE');
  cinemetaUp = true;
  const recovered = await catalog.search({ type: 'series', q: 'Dexter' });
  assert.deepEqual(recovered.metas.map(meta => meta.id), ['tt0773262']);
});

test('TorBox error responses are cancelled so their connections are released', async () => {
  for (const status of [401, 429, 500]) {
    let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; } });
    const provider = new TorBox({ key: 'fixture-key', fetchFn: async () => new Response(body, { status }) });
    await assert.rejects(provider.request('torrents/mylist'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cancelled, true, `status ${status}`);
  }
});
