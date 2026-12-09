import { createHash } from 'node:crypto';
import { validatedPlaybackUrl } from './torbox.mjs';

export const INSPECTION_LIMITS = Object.freeze({
  bytes: 384 * 1024, page: 24 * 1024, requests: 16, redirects: 2, timeoutMs: 8500, concurrency: 4
});

class InspectionError extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
const incomplete = () => { throw new InspectionError('incomplete-header'); };
const cleanTag = value => /^[a-z]{2,3}(?:-[a-z0-9]{1,8}){0,4}$/i.test(value) ? value.toLowerCase() : '';
const fourcc = (buffer, offset = 0) => buffer.toString('latin1', offset, offset + 4);
const hex = value => value.toString(16).toUpperCase().padStart(2, '0');
const channels = value => Number.isInteger(value) && value >= 1 && value <= 32 ? value : null;

export function mediaAssetKey(identity) {
  if (identity?.kind !== 'torrent' || !/^[a-f0-9]{40}$/.test(identity.hash) ||
      typeof identity.path !== 'string' || !Number.isSafeInteger(identity.size)) return null;
  return createHash('sha256').update(JSON.stringify([identity.hash, identity.path, identity.size])).digest('hex');
}

class RangeReader {
  constructor(url, { fetchFn, hosts, signal, limits }) {
    Object.assign(this, { url, fetchFn, hosts, signal, limits, total: null, bytes: 0, requests: 0 });
    this.pages = new Map();
  }
  async page(start) {
    if (this.pages.has(start)) return this.pages.get(start);
    let url = validatedPlaybackUrl(this.url, this.hosts);
    const size = Math.min(this.limits.page, this.total === null ? Infinity : this.total - start, this.limits.bytes - this.bytes);
    if (size < 1) throw new InspectionError('header-limit');
    const end = start + size - 1;
    for (let redirects = 0; redirects <= this.limits.redirects; redirects++) {
      this.signal.throwIfAborted();
      if (++this.requests > this.limits.requests) throw new InspectionError('header-limit');
      const response = await this.fetchFn(url, {
        method: 'GET', redirect: 'manual', signal: this.signal,
        headers: { Range: 'bytes=' + start + '-' + end, 'Accept-Encoding': 'identity' }
      });
      try {
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          if (redirects === this.limits.redirects || !response.headers.get('location')) throw new InspectionError('media-redirect');
          try { url = validatedPlaybackUrl(new URL(response.headers.get('location'), url).href, this.hosts); }
          catch { throw new InspectionError('media-redirect'); }
          continue;
        }
        if (response.status === 429) throw new InspectionError('media-rate-limited');
        if (response.status !== 206 || !response.body) throw new InspectionError(response.status === 200 ? 'range-ignored' : 'media-unavailable');
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
        const last = Number(match?.[2]), total = Number(match?.[3]), length = last - start + 1;
        const encoding = response.headers.get('content-encoding');
        const declared = response.headers.get('content-length');
        if (!match || Number(match[1]) !== start || !Number.isSafeInteger(total) ||
            (this.total !== null && total !== this.total) || last !== Math.min(total - 1, end) ||
            length < 1 || (declared !== null && Number(declared) !== length) ||
            (encoding && encoding.toLowerCase() !== 'identity')) throw new InspectionError('invalid-range');
        this.total = total;
        const reader = response.body.getReader(), buffer = Buffer.alloc(length);
        let offset = 0;
        try {
          while (offset < length) {
            const part = await reader.read();
            if (part.done || offset + part.value.length > length) throw new InspectionError('invalid-range');
            this.bytes += part.value.length;
            buffer.set(part.value, offset);
            offset += part.value.length;
          }
        } finally { void reader.cancel().catch(() => {}); }
        // A redirect target is accepted only after a validated partial response.
        this.url = url;
        this.pages.set(start, buffer);
        return buffer;
      } finally { if (!response.bodyUsed) void response.body?.cancel().catch(() => {}); }
    }
    throw new InspectionError('media-redirect');
  }
  async read(offset, length) {
    if (!Number.isSafeInteger(offset) || offset < 0 || length < 1 || length > this.limits.page) incomplete();
    const parts = [];
    let remaining = length;
    while (remaining > 0) {
      const start = Math.floor(offset / this.limits.page) * this.limits.page;
      const page = await this.page(start), portion = page.subarray(offset - start, offset - start + remaining);
      if (!portion.length) incomplete();
      parts.push(portion);
      remaining -= portion.length;
      offset += portion.length;
      if (remaining && this.total !== null && offset >= this.total) incomplete();
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
  }
}

const mp4Audio = new Map([
  ['mp4a', 'AAC'], ['ac-3', 'AC3'], ['ec-3', 'EAC3'], ['ac-4', 'AC4'], ['dtsc', 'DTS'], ['dtsh', 'DTS'],
  ['dtsl', 'DTS'], ['dtse', 'DTS'], ['Opus', 'Opus'], ['fLaC', 'FLAC'], ['alac', 'ALAC'],
  ['.mp3', 'MP3'], ['mlpa', 'TrueHD'], ['lpcm', 'PCM'], ['sowt', 'PCM'], ['twos', 'PCM']
]);
const mp4Video = new Map([
  ['avc1', 'H264'], ['avc3', 'H264'], ['hvc1', 'HEVC'], ['hev1', 'HEVC'], ['av01', 'AV1'],
  ['vp09', 'VP9'], ['vp08', 'VP8'], ['mp4v', 'MPEG4'], ['dvh1', 'Dolby Vision'], ['dvhe', 'Dolby Vision']
]);

async function* boxes(read, start, end, limit = 160) {
  for (let count = 0; start + 8 <= end; count++) {
    if (count >= limit) incomplete();
    const header = await read(start, 8), shortSize = header.readUInt32BE(0);
    const headerSize = shortSize === 1 ? 16 : 8;
    const length = shortSize === 1 ? Number((await read(start + 8, 8)).readBigUInt64BE()) : shortSize || end - start;
    if (!Number.isSafeInteger(length) || length < headerSize || length > end - start) incomplete();
    yield { name: fourcc(header, 4), start: start + headerSize, end: start + length };
    start += length;
  }
}
async function findBox(read, parent, name) {
  for await (const box of boxes(read, parent.start, parent.end)) if (box.name === name) return box;
  return null;
}
function descriptor(buffer, position, limit) {
  const tag = buffer[position++];
  let length = 0;
  for (let i = 0; i < 4 && position < limit; i++) {
    const value = buffer[position++];
    length = (length << 7) + (value & 127);
    if (!(value & 128)) return position + length <= limit ? { tag, position, end: position + length } : null;
  }
  return null;
}
function aacDescription(buffer) {
  const es = descriptor(buffer, 4, buffer.length);
  if (es?.tag !== 3 || es.position + 3 > es.end) return {};
  const flags = buffer[es.position + 2];
  let start = es.position + 3 + (flags & 128 ? 2 : 0);
  if (flags & 64) start += 1 + (buffer[start] ?? buffer.length);
  if (flags & 32) start += 2;
  const dc = descriptor(buffer, start, es.end);
  if (dc?.tag !== 4 || dc.position + 13 > dc.end) return {};
  const object = buffer[dc.position];
  if ([0x69, 0x6b].includes(object)) return { codec: 'MP3', codecString: 'mp4a.' + hex(object) };
  if (![0x40, 0x66, 0x67, 0x68].includes(object)) return { codec: 'mp4a', codecString: '' };
  const config = descriptor(buffer, dc.position + 13, dc.end);
  if (object !== 0x40) return { codecString: 'mp4a.' + hex(object) };
  if (config?.tag !== 5 || config.position + 2 > config.end) return {};
  const profile = buffer[config.position] >> 3, channelConfig = (buffer[config.position + 1] >> 3) & 15;
  const channelCount = channelConfig === 7 ? 8 : channelConfig <= 6 ? channelConfig : 0;
  return { codecString: profile && profile < 31 ? 'mp4a.40.' + profile : '', ...(channelCount && { channels: channelCount }) };
}

async function mp4Track(read, box) {
  const tkhd = await findBox(read, box, 'tkhd'), mdia = await findBox(read, box, 'mdia');
  if (!mdia || !tkhd) incomplete();
  const hdlr = await findBox(read, mdia, 'hdlr'), mdhd = await findBox(read, mdia, 'mdhd');
  if (!hdlr || hdlr.end - hdlr.start < 12 || !mdhd) incomplete();
  const handler = fourcc(await read(hdlr.start + 8, 4));
  if (handler !== 'soun' && handler !== 'vide') return null;
  const kind = handler === 'soun' ? 'audio' : 'video';
  const tk = await read(tkhd.start, Math.min(36, tkhd.end - tkhd.start));
  const md = await read(mdhd.start, Math.min(36, mdhd.end - mdhd.start));
  const idAt = tk[0] === 1 ? 20 : 12, languageAt = md[0] === 1 ? 32 : 20;
  if (tk.length < idAt + 4 || md.length < languageAt + 2) incomplete();
  const packed = md.readUInt16BE(languageAt);
  const language = cleanTag(String.fromCharCode(96 + ((packed >> 10) & 31), 96 + ((packed >> 5) & 31), 96 + (packed & 31)));
  const minf = await findBox(read, mdia, 'minf'), stbl = minf && await findBox(read, minf, 'stbl');
  const stsd = stbl && await findBox(read, stbl, 'stsd');
  if (!stsd || stsd.end - stsd.start < 8) incomplete();
  const count = (await read(stsd.start + 4, 4)).readUInt32BE(0);
  const track = { kind, id: String(tk.readUInt32BE(idAt)), codec: '', codecString: '',
    language, default: Boolean(tk[3] & 1), enabled: null, channels: null };
  // Alternate/variable sample descriptions are ambiguous. Preserve the track
  // and its language, but avoid claiming a single codec for all its samples.
  if (count !== 1) return track;
  for await (const entry of boxes(read, stsd.start + 8, stsd.end, 2)) {
    const catalog = kind === 'audio' ? mp4Audio : mp4Video;
    track.codec = catalog.get(entry.name) || '';
    if (kind === 'audio' && entry.end - entry.start >= 28) {
      const audio = await read(entry.start, 28), version = audio.readUInt16BE(8);
      if (version === 0 || version === 1) track.channels = channels(audio.readUInt16BE(16));
      track.sampleRate = audio.readUInt32BE(24) >>> 16 || null;
      if (entry.name === 'mp4a' && version <= 1) {
        const nested = { start: entry.start + 28 + (version ? 16 : 0), end: entry.end };
        const wave = await findBox(read, nested, 'wave');
        const esds = await findBox(read, wave || nested, 'esds');
        if (esds && esds.end - esds.start <= 1024) Object.assign(track, aacDescription(await read(esds.start, esds.end - esds.start)));
      }
    } else if (kind === 'video' && entry.end - entry.start >= 78) {
      const dimensions = await read(entry.start + 24, 4);
      track.width = dimensions.readUInt16BE(0);
      track.height = dimensions.readUInt16BE(2);
      if (track.codec === 'H264') {
        const config = await findBox(read, { start: entry.start + 78, end: entry.end }, 'avcC');
        if (config && config.end - config.start >= 4) {
          const avc = await read(config.start, 4);
          track.codecString = entry.name + '.' + [...avc.subarray(1)].map(hex).join('');
        }
      }
    }
    break;
  }
  return track;
}

async function mp4(read, total, first) {
  const container = fourcc(first, 8) === 'qt  ' ? 'mov' : 'mp4';
  const moov = await findBox(read, { start: 0, end: total }, 'moov');
  if (!moov) incomplete();
  const tracks = [];
  for await (const box of boxes(read, moov.start, moov.end)) {
    if (box.name !== 'trak') continue;
    if (tracks.length >= 32) incomplete();
    const track = await mp4Track(read, box);
    if (track) tracks.push(track);
  }
  return { container, tracks };
}

function vint(buffer, offset, id = false) {
  const first = buffer[offset];
  if (!first) incomplete();
  let width = 1, bit = 128;
  while (!(first & bit)) { bit >>= 1; width++; }
  if (offset + width > buffer.length || (id && width > 4)) incomplete();
  let value = id ? first : first & (bit - 1);
  let unknown = !id && value === bit - 1;
  for (let i = 1; i < width; i++) {
    value = value * 256 + buffer[offset + i];
    unknown &&= buffer[offset + i] === 255;
  }
  if (!unknown && !Number.isSafeInteger(value)) incomplete();
  return { width, value: unknown ? null : value };
}
async function* elements(read, start, end) {
  for (let count = 0; start < end; count++) {
    if (count >= 192 || end - start < 2) incomplete();
    const bytes = await read(start, Math.min(12, end - start)), id = vint(bytes, 0, true), size = vint(bytes, id.width);
    const data = start + id.width + size.width, next = size.value === null ? end : data + size.value;
    if (next > end || next <= start) incomplete();
    yield { id: id.value, start: data, end: next };
    start = next;
  }
}
async function ebmlValue(read, element, type) {
  const length = element.end - element.start;
  if (length < 1 || length > (type === 'text' ? 120 : 8)) return type === 'text' ? '' : null;
  const bytes = await read(element.start, length);
  if (type === 'text') return bytes.toString('utf8').trim();
  if (type === 'float') return length === 4 ? bytes.readFloatBE() : length === 8 ? bytes.readDoubleBE() : null;
  return length <= 6 ? bytes.readUIntBE(0, length) : null;
}
const ebmlCodecs = new Map([
  ['A_AAC', 'AAC'], ['A_AC3', 'AC3'], ['A_EAC3', 'EAC3'], ['A_DTS', 'DTS'], ['A_TRUEHD', 'TrueHD'],
  ['A_OPUS', 'Opus'], ['A_VORBIS', 'Vorbis'], ['A_FLAC', 'FLAC'], ['A_MPEG/L3', 'MP3'],
  ['V_MPEG4/ISO/AVC', 'H264'], ['V_MPEGH/ISO/HEVC', 'HEVC'], ['V_AV1', 'AV1'], ['V_VP8', 'VP8'], ['V_VP9', 'VP9'],
  ['V_MPEG4/ISO/ASP', 'MPEG4']
]);

async function ebmlTrack(read, box) {
  const track = { kind: '', id: '', language: '', default: true, enabled: true, codec: '', codecString: '', channels: null };
  let language = '', bcp47 = '', privateBox = null;
  for await (const field of elements(read, box.start, box.end)) {
    const value = type => ebmlValue(read, field, type);
    if (field.id === 0x83) {
      const type = await value();
      track.kind = type === 1 ? 'video' : type === 2 ? 'audio' : '';
    } else if (field.id === 0xd7) track.id = String(await value() || '');
    else if (field.id === 0x88) track.default = (await value()) === 1;
    else if (field.id === 0xb9) track.enabled = (await value()) === 1;
    else if (field.id === 0x22b59c) language = cleanTag(await value('text'));
    else if (field.id === 0x22b59d) bcp47 = cleanTag(await value('text'));
    else if (field.id === 0x86) {
      const id = await value('text');
      track.codec = ebmlCodecs.get(id) || (id.startsWith('A_AAC/') ? 'AAC' : id.startsWith('A_PCM/') ? 'PCM' : '');
    } else if (field.id === 0x63a2) privateBox = field;
    else if (field.id === 0xe1) {
      for await (const audio of elements(read, field.start, field.end)) {
        if (audio.id === 0x9f) track.channels = channels(await ebmlValue(read, audio));
        if (audio.id === 0xb5) {
          const rate = await ebmlValue(read, audio, 'float');
          track.sampleRate = Number.isFinite(rate) && rate > 0 ? Math.round(rate) : null;
        }
      }
    } else if (field.id === 0xe0) {
      for await (const video of elements(read, field.start, field.end)) {
        if (video.id === 0xb0) track.width = await ebmlValue(read, video);
        if (video.id === 0xba) track.height = await ebmlValue(read, video);
      }
    }
  }
  track.language = bcp47 || language;
  if (privateBox && track.codec === 'H264' && privateBox.end - privateBox.start >= 4) {
    const avc = await read(privateBox.start, 4);
    if (avc[0] === 1) track.codecString = 'avc1.' + [...avc.subarray(1)].map(hex).join('');
  }
  if (privateBox && track.codec === 'AAC' && privateBox.end - privateBox.start >= 2) {
    const aac = await read(privateBox.start, 2), profile = aac[0] >> 3;
    if (profile && profile < 31) track.codecString = 'mp4a.40.' + profile;
  }
  // Matroska's implicit eng default is often merely the muxer's default.
  // Only an explicit language element is evidence for language selection.
  return track.kind ? track : null;
}

async function matroska(read, total) {
  let container = 'mkv', segment;
  for await (const box of elements(read, 0, total)) {
    if (box.id === 0x18538067) { segment = box; break; }
    if (box.id === 0x1a45dfa3) {
      for await (const field of elements(read, box.start, box.end)) {
        if (field.id === 0x4282 && (await ebmlValue(read, field, 'text')).toLowerCase() === 'webm') container = 'webm';
      }
    }
  }
  if (!segment) incomplete();
  for await (const box of elements(read, segment.start, segment.end)) {
    if (box.id !== 0x1654ae6b) continue;
    const tracks = [];
    for await (const entry of elements(read, box.start, box.end)) {
      if (entry.id !== 0xae) continue;
      if (tracks.length >= 32) incomplete();
      const track = await ebmlTrack(read, entry);
      if (track) tracks.push(track);
    }
    return { container, tracks };
  }
  incomplete();
}

async function ogg(read, total) {
  const tracks = [];
  for (let start = 0; start + 27 < total && tracks.length < 16;) {
    const head = await read(start, 27);
    if (fourcc(head) !== 'OggS' || head[4] !== 0) incomplete();
    if (!(head[5] & 2)) return { container: 'ogv', tracks };
    const count = head[26], dataAt = start + 27 + count;
    if (!count || dataAt + 19 > total) incomplete();
    const sizes = await read(start + 27, count), data = await read(dataAt, 19);
    let codec = '', kind = 'audio', countChannels = null;
    if (data.toString('ascii', 0, 8) === 'OpusHead') { codec = 'Opus'; countChannels = channels(data[9]); }
    else if (data[0] === 1 && data.toString('ascii', 1, 7) === 'vorbis') { codec = 'Vorbis'; countChannels = channels(data[11]); }
    else if (data[0] === 128 && data.toString('ascii', 1, 7) === 'theora') { codec = 'Theora'; kind = 'video'; }
    else if (data[0] === 127 && fourcc(data, 1) === 'FLAC') codec = 'FLAC';
    else incomplete();
    tracks.push({ kind, id: String(head.readUInt32LE(14)), codec, codecString: '', language: '', default: null, enabled: null, channels: countChannels });
    start = dataAt + sizes.reduce((sum, size) => sum + size, 0);
  }
  incomplete();
}

export async function readMediaHeaders(reader) {
  const first = await reader.read(0, 12);
  const read = reader.read.bind(reader);
  if (first.readUInt32BE(0) === 0x1a45dfa3) return matroska(read, reader.total);
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(fourcc(first, 4))) return mp4(read, reader.total, first);
  if (fourcc(first) === 'OggS') return ogg(read, reader.total);
  throw new InspectionError('unrecognized-container');
}

export class MediaInspector {
  constructor({ fetchFn = fetch, hosts, now = Date.now, limits = INSPECTION_LIMITS } = {}) {
    Object.assign(this, { fetchFn, hosts, now, limits, active: 0, cache: new Map() });
  }
  async inspect({ resolve, link }, requestSignal) {
    if (this.active >= this.limits.concurrency) return { state: 'unknown', reason: 'inspection-busy' };
    this.active++;
    const timeout = AbortSignal.timeout(this.limits.timeoutMs);
    const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
    let asset = null;
    try {
      signal.throwIfAborted();
      const file = await resolve(signal);
      asset = mediaAssetKey(file.mediaIdentity);
      const cached = asset && this.cache.get(asset);
      if (cached && cached.until > this.now()) return cached.result;
      const media = await link(file, signal);
      const reader = new RangeReader(media, { fetchFn: this.fetchFn, hosts: this.hosts, signal, limits: this.limits });
      const details = await readMediaHeaders(reader);
      const result = { state: 'inspected', evidence: 'container-header', asset, ...details };
      if (asset) {
        this.cache.delete(asset);
        if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(asset, { until: this.now() + 6 * 3600000, result });
      }
      return result;
    } catch (error) {
      const reason = signal.aborted ? (timeout.aborted ? 'inspection-timeout' : 'cancelled') :
        error instanceof InspectionError ? error.reason : /RATE_LIMITED|SLOW_DOWN/.test(error?.code || '') ? 'media-rate-limited' : 'inspection-unavailable';
      return { state: 'unknown', reason, asset };
    } finally { this.active--; }
  }
}
