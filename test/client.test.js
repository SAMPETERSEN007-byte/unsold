import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createClient } from '../lib/client.js';
import { credentials } from './helpers.js';

const reply = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (n) => headers[n.toLowerCase()] ?? null },
  json: async () => body,
});

function scripted(responses) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchImpl, calls };
}

const make = (fetchImpl, extra = {}) => createClient({ credentials: credentials(), fetchImpl, sleep: async () => {}, ...extra });

test('all() follows links.next to the end', async () => {
  const { fetchImpl, calls } = scripted([
    reply(200, { data: [{ id: 1 }, { id: 2 }], links: { next: 'https://api.appstoreconnect.apple.com/v1/x?cursor=2' } }),
    reply(200, { data: [{ id: 3 }], links: {} }),
  ]);
  const rows = await make(fetchImpl).all('/v1/x');
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3]);
  assert.equal(calls[1], 'https://api.appstoreconnect.apple.com/v1/x?cursor=2');
});

test('the token is never sent to another host, even if links.next points there', async () => {
  for (const next of ['https://evil.example/v1/x', 'http://api.appstoreconnect.apple.com/v1/x', '//evil.example/v1/x']) {
    const { fetchImpl, calls } = scripted([reply(200, { data: [], links: { next } }), reply(200, { data: [] })]);
    await assert.rejects(make(fetchImpl).all('/v1/x'), (e) => e.code === 'FOREIGN_URL');
    assert.equal(calls.length, 1);
  }
});

test('429 waits for Retry-After, then succeeds', async () => {
  const waits = [];
  const { fetchImpl } = scripted([reply(429, { errors: [] }, { 'retry-after': '7' }), reply(200, { data: { id: 'a' } })]);
  const client = make(fetchImpl, { sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(await client.one('/v1/y'), { id: 'a' });
  assert.deepEqual(waits, [7000]);
  assert.equal(client.stats.retries, 1);
});

test('network errors and 5xx retry, then surface as ApiError', async () => {
  const { fetchImpl } = scripted([new TypeError('fetch failed'), reply(503, null), reply(200, { data: [] })]);
  assert.deepEqual(await make(fetchImpl).all('/v1/z'), []);

  const down = scripted(Array.from({ length: 5 }, () => reply(500, { errors: [{ code: 'UNEXPECTED_ERROR', detail: 'boom' }] })));
  await assert.rejects(make(down.fetchImpl).get('/v1/z'), (e) => e instanceof ApiError && e.status === 500 && e.code === 'UNEXPECTED_ERROR');
  assert.equal(down.calls.length, 5);
});

test('one() maps an unset to-one relationship (null or 404) to null, but 403 is an error', async () => {
  const { fetchImpl } = scripted([
    reply(200, { data: null }),
    reply(404, { errors: [{ code: 'NOT_FOUND' }] }),
    reply(403, { errors: [{ code: 'FORBIDDEN_ERROR', detail: 'no access' }] }),
  ]);
  const client = make(fetchImpl);
  assert.equal(await client.one('/a'), null);
  assert.equal(await client.one('/b'), null);
  await assert.rejects(client.one('/c'), (e) => e.status === 403 && /FORBIDDEN_ERROR: no access/.test(e.message));
});

test('never runs more requests at once than the concurrency limit', async () => {
  let active = 0;
  let peak = 0;
  const fetchImpl = async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return reply(200, { data: [] });
  };
  const client = make(fetchImpl, { concurrency: 3 });
  await Promise.all(Array.from({ length: 20 }, (_, i) => client.all(`/v1/n${i}`)));
  assert.equal(peak, 3);
});

test('every request carries a bearer token, refreshed before it expires', async () => {
  let clock = 1_800_000_000_000;
  const seen = [];
  const fetchImpl = async (_url, init) => {
    seen.push(init.headers.Authorization);
    return reply(200, { data: [] });
  };
  const client = make(fetchImpl, { now: () => clock });
  await client.all('/1');
  await client.all('/2');
  clock += 16 * 60 * 1000;
  await client.all('/3');
  assert.ok(seen.every((h) => /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(h)));
  assert.equal(seen[0], seen[1]);
  assert.notEqual(seen[1], seen[2]);
});
