import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, LIMITS, OPENROUTER, ONEMIN } from '../lib/discover.mjs';
import { createDiagnostic } from '../api/diagnostic.js';
import { createFreeHandler } from '../api/openrouter.js';

const ORIGIN = 'https://to-shreds.github.io';
const TOKEN = 'fixture-access-token-0123456789abcdef';
const reply = JSON.stringify({ message: 'Matches', titles: [{ title: 'Groundhog Day', year: 1993, type: 'movie', reason: 'A time loop', imdbId: 'tt0107048' }] });
const good = (model = 'gpt-4.1-mini') => Response.json({ model, choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: { cost: 0 } });
const res = () => ({ statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; }, json(d) { this.data = d; return this; }, end() { return this; } });
// A spoofed browser request: the allowed Origin header, no token, sent from `ip`.
const spoofed = (query, ip = '203.0.113.7', extra = {}) => ({ method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': ip, ...extra }, body: { query, routingVersion: 2 } });
const withToken = query => spoofed(query, '198.51.100.1', { authorization: 'Bearer ' + TOKEN });

function routed({ order = ['openai', '1min'], openai = () => Response.json({ text: reply, model: 'gpt-fixture' }), oneMin = () => good() } = {}) {
  const log = [];
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (String(url).endsWith('/api/routing')) {
      log.push(body.action);
      if (body.action === 'policy') return Response.json({ revision: 1, order });
      if (body.action === 'openai') return openai();
      return Response.json({ ok: true });
    }
    log.push(url === ONEMIN ? '1min' : url === OPENROUTER ? 'free' : String(url));
    return url === ONEMIN ? oneMin() : Response.json({ error: { code: 503 } }, { status: 503 });
  };
  const env = { AI_ACCESS_TOKEN: TOKEN, OPENROUTER_API_KEY: 'free', ONEMIN_API_KEY: '1min', ROUTING_SERVICE_TOKEN: 'routing-fixture' };
  return { log, env, fetchFn };
}

test('one address faking the website origin is limited without locking out others', async () => {
  const { log, env, fetchFn } = routed();
  const handler = createHandler({ env, fetchFn, logger: () => {} });
  let served = 0;
  for (let n = 0; n < 15; n++) { const r = res(); await handler(spoofed('flood ' + n), r); if (r.statusCode === 200) served++; }
  assert.equal(served, LIMITS.clientAiPerMinute);
  const other = res(); await handler(spoofed('a real visitor', '192.0.2.44'), other);
  assert.equal(other.statusCode, 200);
  const owner = res(); await handler(withToken('the owner'), owner);
  assert.equal(owner.statusCode, 200);
  assert.ok(log.filter(action => action === 'openai').length <= LIMITS.clientAiPerMinute + 2);
});

test('a flood from one address is refused before it reaches the routing service', async () => {
  const { log, env, fetchFn } = routed();
  const handler = createHandler({ env, fetchFn, logger: () => {} });
  for (let n = 0; n < 80; n++) await handler(spoofed('same question'), res());
  assert.equal(log.filter(action => action === 'policy').length, LIMITS.clientRequestsPerMinute);
});

test('an anonymous request makes at most one paid call that may be billed', async () => {
  // OpenAI answered but its output failed validation: it was billed, so 1min is not tried.
  let run = routed({ openai: () => Response.json({ text: 'not json', model: 'gpt-fixture' }) });
  let r = res(); await createHandler({ env: run.env, fetchFn: run.fetchFn, logger: () => {} })(spoofed('bad output'), r);
  assert.equal(r.statusCode, 503);
  assert.deepEqual(run.log.filter(a => a === 'openai' || a === '1min'), ['openai']);
  // OpenAI was unavailable, so nothing was billed and 1min may still answer.
  run = routed({ openai: () => Response.json({ error: 'openai_unavailable' }, { status: 503 }) });
  r = res(); await createHandler({ env: run.env, fetchFn: run.fetchFn, logger: () => {} })(spoofed('outage'), r);
  assert.equal(r.statusCode, 200);
  assert.deepEqual(run.log.filter(a => a === 'openai' || a === '1min'), ['openai', '1min']);
  // The owner's token keeps the full fallback chain.
  run = routed({ openai: () => Response.json({ text: 'not json', model: 'gpt-fixture' }) });
  r = res(); await createHandler({ env: run.env, fetchFn: run.fetchFn, logger: () => {} })(withToken('owner'), r);
  assert.equal(r.statusCode, 200);
  assert.deepEqual(run.log.filter(a => a === 'openai' || a === '1min'), ['openai', '1min']);
});

test('past the daily paid budget, anonymous requests use free models only', async () => {
  const { log, env, fetchFn } = routed({ order: ['openai', '1min'] });
  let now = Date.UTC(2026, 11, 8, 12);
  const limits = { ...LIMITS, anonymousPaidPerDay: 2, clientAiPerMinute: 100, anonymousAiPerMinute: 100, clientRequestsPerMinute: 100 };
  const handler = createHandler({ env, fetchFn, logger: () => {}, now: () => now, limits });
  for (const query of ['one', 'two']) { const r = res(); await handler(spoofed(query), r); assert.equal(r.statusCode, 200); }
  const over = res(); await handler(spoofed('three'), over);
  assert.equal(over.statusCode, 429);
  assert.equal(log.filter(a => a === 'openai').length, 2);
  const owner = res(); await handler(withToken('owner'), owner);
  assert.equal(owner.statusCode, 200, 'the budget only applies to anonymous requests');
  now += 24 * 3600 * 1000;
  const nextDay = res(); await handler(spoofed('four'), nextDay);
  assert.equal(nextDay.statusCode, 200);
});

test('routing-service failures reach the browser only as fixed codes', async () => {
  const { env, fetchFn } = routed({ order: ['openai'], openai: () => new Response('<!DOCTYPE html><title>Bad gateway</title>', { status: 502 }) });
  const r = res(); await createHandler({ env, fetchFn, logger: () => {} })(spoofed('html error'), r);
  assert.equal(r.statusCode, 503);
  assert.match(r.data.diagnostic.reason, /^[a-z0-9_]+$/i);
  assert.ok(!/DOCTYPE|token|JSON/.test(JSON.stringify(r.data)));
});

test('repeated diagnostic tests call the provider every time', async () => {
  const token = 'fixture-routing-token-0123456789abcdef';
  let provider = 0;
  const fetcher = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (String(url).endsWith('/api/routing')) {
      if (body.action === 'policy') return Response.json({ revision: 3, order: ['1min'] });
      return Response.json({ ok: true });
    }
    provider++;
    return provider === 1 ? good() : Response.json({ error: { code: 503 } }, { status: 503 });
  };
  const diagnostic = createDiagnostic({ env: { ROUTING_SERVICE_TOKEN: token, ONEMIN_API_KEY: '1min' }, fetcher });
  const call = async () => { const r = res(); await diagnostic({ method: 'POST', headers: { authorization: 'Bearer ' + token }, body: { action: 'test', feature: 'torbox', revision: 3 } }, r); return r.data; };
  assert.equal((await call()).ok, true);
  const second = await call();
  assert.equal(second.ok, false, 'a provider that went down is reported, not a cached success');
  assert.equal(provider, 2);
});

test('the free relay reports upstream garbage as a provider failure, not a client error', async () => {
  const key = 'fixture-relay-token-abcdefghijklmnopqrstuvwxyz';
  const relay = createFreeHandler({ env: { OPENROUTER_API_KEY: 'k', ROUTING_FREE_TOKEN: key }, fetcher: async () => new Response('<html>502</html>', { status: 502 }) });
  const body = { messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], maxTokens: 10 };
  const r = res(); await relay({ method: 'POST', headers: { authorization: 'Bearer ' + key }, body }, r);
  assert.equal(r.statusCode, 502);
  const broken = res(); await relay({ method: 'POST', headers: { authorization: 'Bearer ' + key }, body: '{not json' }, broken);
  assert.equal(broken.statusCode, 400);
});
