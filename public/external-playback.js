// External apps receive a short-lived, scoped HTTPS ticket. The ticket and
// TorBox redirect never enter local storage or the progress record.
const PENDING = 'tw-external-pending-v1';
const deviceStorage = () => { try { return localStorage; } catch { return null; } };
const nonnegative = value => Number.isFinite(value) && value >= 0 ? value : 0;
const clean = (value, limit) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, limit) : '';

export function externalPlaybackLinks(value, origin) {
  let url;
  try { url = new URL(value, origin); } catch { throw new Error('The external playback ticket is invalid.'); }
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password ||
      url.search || url.hash || !/^\/media\/[A-Za-z0-9_-]{43}$/.test(url.pathname)) throw new Error('The external playback ticket is invalid.');
  const base = 'intent://' + url.host + url.pathname + '#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;type=video/*;';
  return { vlc: base + 'package=org.videolan.vlc;end', chooser: base + 'end', ticket: url.href };
}

export function normalizeExternalPending(raw, now = Date.now()) {
  if (!raw || !['viewer-1','viewer-2'].includes(raw.viewer) || !Number.isFinite(raw.startedAt) ||
      raw.startedAt > now + 60000 || now - raw.startedAt > 24 * 3600000) return null;
  const c = raw.context || {}, target = c.current || {};
  if (!['movie','series'].includes(target.type) || !/^tt[0-9]{5,12}$/.test(target.id || '')) return null;
  if (target.type === 'series' && (!Number.isInteger(target.season) || target.season < 0 || target.season > 999 ||
      !Number.isInteger(target.episode) || target.episode < 1 || target.episode > 9999)) return null;
  const current = { type: target.type, id: target.id, ...(target.type==='series' && { season: target.season, episode: target.episode }) };
  const duration = nonnegative(raw.duration);
  return {
    viewer: raw.viewer, startedAt: raw.startedAt, hidden: raw.hidden === true,
    context: { current, title: clean(c.title,160), episodeName: clean(c.episodeName,160), resolution: clean(c.resolution,20) || 'auto' },
    position: Math.min(nonnegative(raw.position), duration || Number.MAX_SAFE_INTEGER), duration
  };
}

export function getExternalPending(store = deviceStorage(), now = Date.now()) {
  try { return normalizeExternalPending(JSON.parse(store?.getItem(PENDING) || 'null'), now); }
  catch { return null; }
}

export function saveExternalPending(raw, store = deviceStorage(), now = Date.now()) {
  const row = normalizeExternalPending(raw, now);
  try { if (row) store?.setItem(PENDING, JSON.stringify(row)); else store?.removeItem(PENDING); } catch {}
  return row;
}

export function parseExternalPosition(value) {
  const text = String(value || '').trim();
  if (!/^\d{1,6}(?::\d{1,2}){0,2}$/.test(text)) return null;
  const parts = text.split(':').map(Number);
  if (parts.slice(1).some(n => n >= 60)) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}
