import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureMagma, createMagmaReader } from '../magma.mjs';
import { createMagmaStateStore, newMagmaState } from '../magma-state.mjs';
import { createApp } from '../server.mjs';

const minute = 60_000, gap = 5 * minute, hour = 60 * minute;
const T = Date.UTC(2026, 11, 10, 1);
const fakeApp = 'demo-test-application', fakeSecret = 'secret-test-not-real&+', fakeToken = 'test-token|fixture';
const asJson = (data, status = 200, headers) => new Response(JSON.stringify(data), { status, headers });
const loginOK = () => asJson({ token: fakeToken, type: 'Bearer', days_remaining: 28, expired_at: '2028-04-09 00:00:00' });
const testReport = (status, number, date, url = 'https://magma.esdm.go.id/') => ({
  gunung_api: { code: 'KRA', nama: 'Gunung Uji', status },
  laporan_terakhir: { noticenumber: number, tanggal: date },
  url,
});
const recordFixture = () => asJson({
  data: [
    testReport(3, '202612042400', '2026-12-04'),
    testReport(3, '202612042400', '2026-12-04'),
    testReport(2, 202612032400, '2026-12-03', 'https://example.invalid/not-an-official-link'),
    testReport(2, 202612022400, '2026-12-02'),
  ], links: {}, meta: {},
});
const testStore = () => {
  let state = newMagmaState();
  return {
    async run(action) {
      return action(structuredClone(state), async (next) => { state = structuredClone(next); });
    },
  };
};
function mockHarness(handle, store = testStore()) {
  let time = T;
  const calls = [];
  const transport = async (url, opts) => {
    calls.push({ url: new URL(url), opts });
    return handle(url, opts, time);
  };
  const make = () => createMagmaReader({
    appId: fakeApp, secret: fakeSecret, code: 'KRA', transport, now: () => time, store,
  });
  return { calls, make, advance: (ms) => { time += ms; } };
}

test('MAGMA is disabled by default and remains disabled with incomplete local config', async () => {
  const initial = await configureMagma({})();
  assert.equal(initial.status, 'disabled');
  assert.equal(initial.fetchedAt, null);
  assert.deepEqual(initial.reports, []);
  const invalid = await configureMagma({ MAGMA_ENABLED: 'true', MAGMA_APP_ID: fakeApp, MAGMA_SECRET_KEY: fakeSecret, MAGMA_VOLCANO_CODE: 'KRA?' })();
  assert.equal(invalid.reason, 'configuration_incomplete');
});

test('official auth only, one refresh for concurrent reads, verbatim status and dates', async () => {
  const h = mockHarness((_url, { method }) => method === 'POST' ? loginOK() : recordFixture());
  const get = h.make();
  const results = await Promise.all(Array.from({ length: 12 }, () => get()));
  assert.equal(h.calls.length, 2);
  assert.ok(results.every((snapshot) => snapshot.status === 'fresh'));
  const [login, data] = h.calls;
  assert.equal(login.url.origin, 'https://vsi.esdm.go.id');
  assert.equal(login.url.pathname, '/data/api/login/stakeholder');
  assert.deepEqual(Object.fromEntries(login.url.searchParams), { app_id: fakeApp, secret_key: fakeSecret });
  assert.equal(login.opts.body, undefined);
  assert.equal(login.opts.redirect, 'error');
  assert.equal(data.url.href, 'https://vsi.esdm.go.id/data/api/v2/volcano/var/KRA');
  assert.equal(data.opts.headers.Authorization, 'Bearer ' + fakeToken);
  assert.equal(data.opts.redirect, 'error');
  assert.deepEqual(results[0].reports.map(r => [r.id, r.officialStatus, r.reportDate, r.reportUrl]), [
    ['KRA:202612042400', 3, '2026-12-04', 'https://magma.esdm.go.id/'],
    ['KRA:202612032400', 2, '2026-12-03', null],
  ]);
  assert.equal(Date.parse(results[0].expiresAt) - Date.parse(results[0].fetchedAt), gap);
  for (const value of [fakeApp, fakeSecret, fakeToken]) assert.ok(!JSON.stringify(results[0]).includes(value));
  await get();
  assert.equal(h.calls.length, 2);
  h.advance(gap);
  assert.equal((await h.make()()).status, 'fresh');
  assert.equal(h.calls.filter(c => c.opts.method === 'POST').length, 1);
  assert.equal(h.calls.length, 3);
});

test('persistent one-login guard includes failed attempts and honors Retry-After', async () => {
  let tries = 0;
  const h = mockHarness((_url, { method }) => {
    if (method === 'GET') return recordFixture();
    if (++tries === 1) return asJson({ error: 'fixture' }, 429, { 'Retry-After': '7200' });
    return loginOK();
  });
  assert.equal((await h.make()()).status, 'unavailable');
  h.advance(hour - 1);
  assert.equal((await h.make()()).reason, 'login_cooldown');
  h.advance(hour);
  assert.equal((await h.make()()).reason, 'login_cooldown');
  assert.equal(h.calls.length, 1);
  h.advance(1);
  assert.equal((await h.make()()).status, 'fresh');
  assert.equal(tries, 2);
});

test('old cache remains explicitly stale after 429, rejection, and malformed upstream data', async () => {
  let reads = 0;
  const h = mockHarness((_url, { method }) => {
    if (method === 'POST') return loginOK();
    switch (++reads) {
      case 1: return recordFixture();
      case 2: return asJson({ error: 'fixture' }, 429, { 'Retry-After': '900' });
      case 3: return asJson({ data: [testReport('bukan-angka', '202612042400', '2026-12-04')] });
      default: return asJson({}, 401);
    }
  });
  const get = h.make();
  const first = await get();
  h.advance(gap);
  const after429 = await get();
  assert.equal(after429.status, 'stale');
  assert.equal(after429.fetchedAt, first.fetchedAt);
  h.advance(gap);
  assert.equal((await get()).reason, 'read_cooldown');
  assert.equal(reads, 2);
  h.advance(2 * gap);
  const bad = await get();
  assert.equal(bad.status, 'stale');
  assert.equal(bad.fetchedAt, first.fetchedAt);
  assert.deepEqual(bad.reports, first.reports);
  h.advance(gap);
  const rejected = await get();
  assert.equal(rejected.status, 'stale');
  assert.equal(rejected.reason, 'authentication_unavailable');
  h.advance(gap);
  assert.equal((await h.make()()).reason, 'login_cooldown');
  assert.equal(h.calls.filter(c => c.opts.method === 'POST').length, 1);
});

test('24 read attempts in rolling 24 hours, no upstream retry until wait ends', async () => {
  const h = mockHarness((_url, { method }) => method === 'POST' ? loginOK() : recordFixture());
  const get = h.make();
  for (let n = 0; n < 24; n++) {
    assert.equal((await get()).status, 'fresh');
    h.advance(gap);
  }
  assert.equal((await h.make()()).status, 'stale');
  assert.equal(h.calls.filter(c => c.opts.method === 'GET').length, 24);
  h.advance(24 * hour - 24 * gap);
  assert.equal((await get()).status, 'fresh');
  assert.equal(h.calls.filter(c => c.opts.method === 'GET').length, 25);
});

test('file ledger survives re-creation of reader and does not store plaintext credentials', async (t) => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'sambungdesa-magma-test-'));
  const teamHash = 'a'.repeat(64);
  const ledger = join(dir, teamHash + '.json');
  t.after(async () => {
    await unlink(ledger).catch((e) => { if (e.code !== 'ENOENT') throw e; });
    await rmdir(dir);
  });
  const h = mockHarness((_url, { method }) => method === 'POST' ? loginOK() : recordFixture(), createMagmaStateStore(dir, teamHash));
  assert.equal((await h.make()()).status, 'fresh');
  const file = await readFile(ledger, 'utf8');
  assert.equal(JSON.parse(file).loginAt, T);
  for (const value of [fakeApp, fakeSecret, fakeToken]) assert.ok(!file.includes(value));
  h.advance(gap);
  assert.equal((await h.make()()).status, 'fresh');
  assert.equal(h.calls.filter(c => c.opts.method === 'POST').length, 1);
});

test('HTTP keeps MAGMA status and simulation state separate', async (t) => {
  const h = mockHarness((_url, { method }) => method === 'POST' ? loginOK() : recordFixture());
  const server = createApp({ magma: h.make() });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const sim = await (await fetch(base + '/api/simulation')).json();
  const open = await fetch(base + '/api/magma/volcano');
  assert.equal(open.status, 200);
  const latest = await open.json();
  assert.equal(latest.mode, 'magma');
  assert.equal(latest.source, 'MAGMA Indonesia, PVMBG');
  assert.equal(latest.status, 'fresh');
  assert.deepEqual(await (await fetch(base + '/api/simulation')).json(), sim);
  assert.equal((await fetch(base + '/api/magma/volcano', { method: 'POST' })).status, 405);
  assert.equal(h.calls.length, 2);
});


test('Retry-After waits from the mock response, not the earlier request time', async () => {
  let reads = 0;
  const h = mockHarness((_url, { method }) => {
    if (method === 'POST') return loginOK();
    if (++reads === 1) {
      h.advance(5000);
      return asJson({}, 429, { 'Retry-After': '600' });
    }
    return recordFixture();
  });
  const get = h.make();
  assert.equal((await get()).reason, 'read_cooldown');
  h.advance(600_000 - 1);
  assert.equal((await get()).reason, 'read_cooldown');
  assert.equal(reads, 1);
  h.advance(1);
  assert.equal((await get()).status, 'fresh');
  assert.equal(reads, 2);
});
