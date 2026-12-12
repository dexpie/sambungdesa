import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMagmaReader } from '../magma.mjs';
import { createPublicMagmaService, parseCapFeed, parseCoordinate, parseLocationPayload } from '../magma-public.mjs';
import { createApp } from '../server.mjs';

const sampleCapXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>urn:magma:cap:feed</id>
  <title>MAGMA Indonesia — Volcano Alerts (CAP)</title>
  <updated>2026-12-10T20:47:43+07:00</updated>
  <entry>
    <id>urn:magma:ven:15bb41f0-a32e-4b0b-b246-3b611fcea446</id>
    <title>Ibu — Volcanic Eruption — Level II (Waspada)</title>
    <updated>2026-12-10T22:18:00+09:00</updated>
    <link rel="alternate" type="application/xml" href="https://vsi.esdm.go.id/data/api/public/cap/ven/15bb41f0-a32e-4b0b-b246-3b611fcea446"/>
    <summary>Erupsi terekam di seismograf dengan amplitudo maksimum 28.0 mm.</summary>
  </entry>
  <entry>
    <id>urn:magma:vona:2026SMR2320</id>
    <title>Semeru — Volcanic Ash — ORANGE</title>
    <updated>2026-12-10T18:40:00+07:00</updated>
    <link rel="alternate" type="application/xml" href="https://evil.example/phish"/>
    <summary>Ash-cloud is not observed.</summary>
  </entry>
</feed>`;

const sampleLocationJson = {
  success: true,
  data: {
    provinsi: 'JAWA TENGAH',
    kab_kota: 'MAGELANG',
    volcano: { id: 254, namobj: 'MERAPI', indga: 3, remark: 'sering terlanda awan panas' },
    volcano_advisory: { namobj: 'Pemodelan Lahar', remark: 'survei deliniasi akurat masih berlangsung' },
    ground_movement: { unsur: 'Tinggi', keterangan: 'Zona kerentanan tinggi', wilayah: 'Jawa Tengah', zona: '004' },
    earthquake: { kelas: 'Kawasan Rawan Bencana Gempabumi Rendah', namobj: 'Skala V-VI MMI' },
    tsunami: null,
  },
};

test('parseCapFeed parses entries and drops untrusted links', () => {
  const parsed = parseCapFeed(sampleCapXml);
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(parsed.entries[0], {
    id: 'urn:magma:ven:15bb41f0-a32e-4b0b-b246-3b611fcea446',
    kind: 'VEN',
    volcano: 'Ibu',
    eventLabel: 'Volcanic Eruption',
    officialStatusText: 'Level II (Waspada)',
    updatedAt: '2026-12-10T13:18:00.000Z',
    summary: 'Erupsi terekam di seismograf dengan amplitudo maksimum 28.0 mm.',
    link: 'https://vsi.esdm.go.id/data/api/public/cap/ven/15bb41f0-a32e-4b0b-b246-3b611fcea446',
  });
  assert.equal(parsed.entries[1].kind, 'VONA');
  assert.equal(parsed.entries[1].link, null);
});

test('parseCoordinate validates Indonesia bounding box strictly', () => {
  assert.deepEqual(parseCoordinate('-7.542', '110.446'), { lat: -7.542, lng: 110.446 });
  assert.equal(parseCoordinate('-12.0', '110.446'), null);
  assert.equal(parseCoordinate('-7.542', '142.0'), null);
  assert.equal(parseCoordinate('abc', '110.446'), null);
  assert.equal(parseCoordinate(null, '110.446'), null);
});

test('parseLocationPayload preserves provisional advisory and maps hazards', () => {
  const out = parseLocationPayload(sampleLocationJson);
  assert.deepEqual(out.area, { provinsi: 'JAWA TENGAH', kabKota: 'MAGELANG' });
  assert.equal(out.hazards.volcano.krbLevel, 3);
  assert.match(out.hazards.volcanoAdvisory.remark, /survei deliniasi/);
  assert.equal(out.hazards.tsunami, null);
});

test('HTTP public MAGMA routes cache responses, handle stale fallback, and reject bad coords', async t => {
  let time = Date.UTC(2026, 11, 10, 12, 0);
  let feedCalls = 0;
  let locCalls = 0;
  let failNextFeed = false;

  const publicMagma = createPublicMagmaService({
    now: () => time,
    transport: async (url) => {
      const target = new URL(url);
      if (target.pathname === '/data/api/public/cap/feed') {
        feedCalls++;
        if (failNextFeed) return new Response('err', { status: 503 });
        return new Response(sampleCapXml, { status: 200 });
      }
      if (target.pathname === '/data/api/public/geohazard/my-location') {
        locCalls++;
        return new Response(JSON.stringify(sampleLocationJson), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const server = createApp({ publicMagma });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;

  const [f1, f2] = await Promise.all([
    fetch(base + '/api/magma/feed'),
    fetch(base + '/api/magma/feed'),
  ]);
  assert.equal(f1.status, 200);
  assert.equal(f2.status, 200);
  assert.equal(feedCalls, 1);
  const feedBody = await f1.json();
  assert.equal(feedBody.status, 'fresh');
  assert.equal(feedBody.entries.length, 2);

  assert.equal((await fetch(base + '/api/magma/feed?bad=1')).status, 400);
  assert.equal((await fetch(base + '/api/magma/feed', { method: 'POST' })).status, 405);

  time += 5 * 60_000;
  failNextFeed = true;
  const f3 = await fetch(base + '/api/magma/feed');
  assert.equal(f3.status, 200);
  assert.equal((await f3.json()).status, 'stale');

  assert.equal((await fetch(base + '/api/magma/location?lat=99&lng=110')).status, 400);
  const locRes = await fetch(base + '/api/magma/location?lat=-7.542&lng=110.446');
  assert.equal(locRes.status, 200);
  const locBody = await locRes.json();
  assert.equal(locBody.area.kabKota, 'MAGELANG');
  assert.equal(locBody.hazards.volcano.name, 'MERAPI');
  assert.equal(locCalls, 1);
});

test('enriched VAR prefers share.url and safely reads visual/rekomendasi', async () => {
  let state = { version: 1, token: null, loginAt: null, loginBlockedUntil: 0, dataAttempts: [], dataBlockedUntil: 0, cache: null };
  const store = { async run(fn) { return fn(structuredClone(state), async (n) => { state = structuredClone(n); }); } };
  const get = createMagmaReader({
    appId: 'app-id',
    secret: 'secret-key',
    code: 'KRA',
    store,
    transport: async (_url, { method }) => {
      if (method === 'POST') return new Response(JSON.stringify({ token: 'tok', type: 'Bearer' }), { status: 200 });
      return new Response(JSON.stringify({
        data: [{
          gunung_api: { code: 'KRA', nama: 'Anak Krakatau', deskripsi: 'Lampung Selatan', status: 2, elevation: 157 },
          laporan_terakhir: {
            noticenumber: '202612042400',
            tanggal: '2026-12-04',
            dibuat_oleh: 'Amri#Bilal',
            visual: { deskripsi: 'Asap kawah nihil.' },
            rekomendasi: '1. Radius 2 km dilarang.',
          },
          url: 'https://vsi.esdm.go.id/data/api/v2/volcano/var/KRA/KRA/202612042400',
          share: {
            url: 'https://magma.esdm.go.id/volcano/activity-report/abc/detail',
            description: 'Laporan 24 Jam. https://magma.esdm.go.id/volcano/activity-report/abc/detail',
          },
        }],
      }), { status: 200 });
    },
  });
  const out = await get();
  assert.equal(out.status, 'fresh');
  assert.equal(out.reports[0].reportUrl, 'https://magma.esdm.go.id/volcano/activity-report/abc/detail');
  assert.equal(out.reports[0].author, 'Amri, Bilal');
  assert.equal(out.reports[0].visualText, 'Asap kawah nihil.');
  assert.equal(out.reports[0].recommendation, '1. Radius 2 km dilarang.');
});

test('server persists simulation state across restarts when stateFile is configured', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sambungdesa-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'sim-state.json');

  const app1 = createApp({ now: () => '2026-12-10T10:00:00+07:00', stateFile });
  app1.listen(0, '127.0.0.1');
  await once(app1, 'listening');
  const base1 = 'http://127.0.0.1:' + app1.address().port;
  await fetch(base1 + '/api/simulation/ack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dusunId: 'utara', version: 'A' }),
  });
  app1.close();

  const { readFile } = await import('node:fs/promises');
  const saved = JSON.parse(await readFile(stateFile, 'utf8'));
  const app2 = createApp({ stateFile, initialSavedState: saved });
  app2.listen(0, '127.0.0.1');
  await once(app2, 'listening');
  t.after(() => app2.close());
  const res = await (await fetch('http://127.0.0.1:' + app2.address().port + '/api/simulation')).json();
  assert.equal(res.persistent, true);
  assert.equal(res.summary.counts.current, 1);
  assert.equal(res.state.acknowledgements.A.utara, '2026-12-10T10:00:00+07:00');
});
