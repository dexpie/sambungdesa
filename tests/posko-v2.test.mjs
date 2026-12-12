import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createMagmaV2Client } from '../magma.mjs';
import { createPublicMagmaService, parseCapAlertXml, parseCapDetailId } from '../magma-public.mjs';
import { classifyHazardPriority, parseImpactInput, validateSession } from '../posko-store.mjs';
import { createApp } from '../server.mjs';

const sampleVenXml = `<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <info>
    <headline>Ibu — Volcanic Eruption — Level II (Waspada)</headline>
    <description>Erupsi terekam di seismograf 28.0 mm.</description>
    <instruction>1. Radius 2 km dilarang.\n2. Pakai masker.</instruction>
    <web>https://magma.esdm.go.id/volcano/eruption-notice/abc/detail</web>
    <effective>2026-12-10T22:18:00+09:00</effective>
    <expires>2026-12-11T04:18:00+09:00</expires>
    <parameter><valueName>alert_level</valueName><value>Level II (Waspada)</value></parameter>
    <area>
      <areaDesc>Ibu (Halmahera Barat, Maluku Utara)</areaDesc>
      <polygon>1.47,127.63 1.50,127.61 1.51,127.64 1.47,127.63</polygon>
    </area>
  </info>
</alert>`;

test('parseCapAlertXml extracts polygons, instruction, and web url', () => {
  const detail = parseCapAlertXml(sampleVenXml);
  assert.equal(detail.areaDesc, 'Ibu (Halmahera Barat, Maluku Utara)');
  assert.equal(detail.polygons.length, 1);
  assert.equal(detail.polygons[0].length, 4);
  assert.equal(detail.parameters.alert_level, 'Level II (Waspada)');
  assert.match(detail.instruction, /Radius 2 km/);
  assert.equal(detail.webUrl, 'https://magma.esdm.go.id/volcano/eruption-notice/abc/detail');
  assert.ok(parseCapDetailId('ven', '15bb41f0-a32e-4b0b-b246-3b611fcea446'));
  assert.equal(parseCapDetailId('ven', 'bad-id'), null);
});

test('classifyHazardPriority ranks KRB 3 as high priority', () => {
  const high = classifyHazardPriority({
    area: { kabKota: 'MAGELANG', provinsi: 'JAWA TENGAH' },
    hazards: { volcano: { name: 'MERAPI', krbLevel: 3 }, groundMovement: null, earthquake: null, tsunami: null },
  });
  assert.equal(high.priority, 'high');
  assert.match(high.hazardSummary, /KRB MERAPI level 3/);
});

test('Posko dynamic dusun, preset KRB lookup, and MAGMA bridge work end-to-end', async t => {
  const publicMagma = createPublicMagmaService({
    transport: async (url) => {
      const target = new URL(url);
      if (target.pathname === '/data/api/public/geohazard/my-location') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              provinsi: 'JAWA TENGAH',
              kab_kota: 'MAGELANG',
              volcano: { namobj: 'MERAPI', indga: 3, remark: 'awan panas' },
              ground_movement: { unsur: 'Tinggi', keterangan: 'rawan longsor' },
              earthquake: null,
              tsunami: null,
            },
          }),
          { status: 200 },
        );
      }
      if (target.pathname.startsWith('/data/api/public/cap/ven/')) {
        return new Response(sampleVenXml, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const server = createApp({ now: () => '2026-12-10T10:00:00+07:00', publicMagma });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (p, body) =>
    fetch(base + '/api/simulation/' + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  // Add custom dusun with coordinates -> KRB high
  const added = await (await post('dusun', { name: 'Dusun Kaliurang', sector: 'Lereng Merapi', lat: '-7.542', lng: '110.446' })).json();
  assert.equal(added.dusun.length, 4);
  const kaliurang = added.dusun.find(d => d.id === 'dusun-kaliurang');
  assert.equal(kaliurang.priority, 'high');

  // Acknowledge A for Utara & Kaliurang
  await post('ack', { dusunId: 'utara', version: 'A' });
  await post('ack', { dusunId: 'dusun-kaliurang', version: 'A' });

  // Bridge MAGMA CAP notice to Buletin B -> keeps A acknowledgements, resets B to 0/4
  const bridged = await (
    await post('reference', {
      refId: '15bb41f0-a32e-4b0b-b246-3b611fcea446',
      title: 'Ibu (Volcanic Eruption)',
      summary: 'Erupsi terekam seismograf 28 mm.',
      officialStatus: 'Level II (Waspada)',
    })
  ).json();
  assert.equal(bridged.state.active, 'B');
  assert.equal(bridged.summary.counts.current, 0);
  assert.equal(bridged.summary.counts.old, 2);
  assert.equal(bridged.magmaReference.officialStatus, 'Level II (Waspada)');

  // CAP detail endpoint works
  const capRes = await fetch(base + '/api/magma/cap-detail?kind=ven&id=15bb41f0-a32e-4b0b-b246-3b611fcea446');
  assert.equal(capRes.status, 200);
  assert.equal((await capRes.json()).detail.areaDesc, 'Ibu (Halmahera Barat, Maluku Utara)');

  // Switch preset to Merapi -> classifies all 3 hamlets via publicMagma
  const presetRes = await (await post('preset', { presetId: 'merapi' })).json();
  assert.equal(presetRes.presetId, 'merapi');
  assert.equal(presetRes.dusun.length, 3);
  assert.ok(presetRes.dusun.every(d => d.priority === 'high'));
});

test('MAGMA V2 multi-endpoint client serves volcano list, var by code, and cross hazards', async t => {
  let state = { version: 1, token: null, loginAt: null, loginBlockedUntil: 0, dataAttempts: [], dataBlockedUntil: 0, cache: null };
  const store = { async run(fn) { return fn(structuredClone(state), async (n) => { state = structuredClone(n); }); } };
  let logins = 0;
  const magmaV2 = createMagmaV2Client({
    appId: 'app-id',
    secret: 'secret-key',
    defaultCode: 'KRA',
    store,
    transport: async (url, { method }) => {
      const p = new URL(url).pathname;
      if (method === 'POST') {
        logins++;
        return new Response(JSON.stringify({ token: 'tok', type: 'Bearer' }), { status: 200 });
      }
      if (p === '/data/api/v2/volcano/list') {
        return new Response(JSON.stringify([{ ga_code: 'MER', ga_nama_gapi: 'Merapi', ga_status: 3, ga_kab_gapi: 'Sleman', ga_prov_gapi: 'DIY' }]), { status: 200 });
      }
      if (p === '/data/api/v2/volcano/var/MER') {
        return new Response(JSON.stringify({ data: [{ gunung_api: { code: 'MER', nama: 'Merapi', status: 3 }, laporan_terakhir: { noticenumber: '202612100600', tanggal: '2026-12-10' } }] }), { status: 200 });
      }
      if (p === '/data/api/v2/geohazard-dashboard/gunung-api') {
        return new Response(JSON.stringify({ latest: [{ level: 3, status: 'Level III (Siaga)', jumlah: 4, daftar_gunungapi: ['Merapi', 'Semeru'] }] }), { status: 200 });
      }
      if (p === '/data/api/v2/ground-movement/latest') {
        return new Response(JSON.stringify({ data: { laporan: { id: 'gm1', judul: 'Longsor Sukabumi', local_datetime: '2026-12-10 10:00:00' } } }), { status: 200 });
      }
      if (p === '/data/api/v2/earthquake-tsunami/latest') {
        return new Response(JSON.stringify({ data: { id: 'eq1', judul: 'Gempa Tanimbar', magnitude: 5.5 } }), { status: 200 });
      }
      if (p === '/data/api/v2/volcano/visual') {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              data: [
                {
                  id: 'KRA:LV93:CCTV:0',
                  volcano_code: 'KRA',
                  volcano_name: 'Anak Krakatau',
                  station: 'LV93',
                  sensor: 'CCTV',
                  captured_at: '2026-12-10T10:00:00Z',
                  urls: ['https://vsi.esdm.go.id/outpost-hub/visual-images/render/test.jpg'],
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (p === '/outpost-hub/visual-images/render/test.jpg') {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });

  const server = createApp({ magmaV2 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;

  const caps = await (await fetch(base + '/api/magma/capabilities')).json();
  assert.equal(caps.magmaV2Enabled, true);
  const [list, varRes, haz, vis] = await Promise.all([
    fetch(base + '/api/magma/volcanoes').then(r => r.json()),
    fetch(base + '/api/magma/var?code=MER').then(r => r.json()),
    fetch(base + '/api/magma/hazards').then(r => r.json()),
    fetch(base + '/api/magma/visual?code=KRA').then(r => r.json()),
  ]);
  assert.equal(logins, 1);
  assert.equal(list.volcanoes[0].code, 'MER');
  assert.equal(varRes.reports[0].code, 'MER');
  assert.equal(haz.volcanoLevels[0].count, 4);
  assert.equal(haz.earthquake.magnitude, 5.5);
  assert.equal(vis.cameras.length, 1);
  assert.equal(vis.cameras[0].station, 'LV93');

  const imgRes = await fetch(base + '/api/magma/visual-image?' + new URLSearchParams({ url: vis.cameras[0].imageUrl }));
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/jpeg');
  const badImgRes = await fetch(base + '/api/magma/visual-image?' + new URLSearchParams({ url: 'https://evil.example/a.jpg' }));
  assert.equal(badImgRes.status, 400);
});

test('WMS proxy validates layer names and SSE broadcasts live simulation state', async t => {
  const publicMagma = createPublicMagmaService({
    transport: async url => {
      const target = new URL(url);
      if (target.pathname === '/data/api/public/geohazard/map-layer/wms') {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });

  const server = createApp({ now: () => '2026-12-10T10:00:00+07:00', publicMagma });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;

  // Rejects disallowed workspace / SSRF WMS query
  const badWms = await fetch(base + '/api/magma/wms?layers=evil:hack&bbox=1,2,3,4&width=256&height=256&srs=EPSG:3857');
  assert.equal(badWms.status, 400);
  const goodWms = await fetch(base + '/api/magma/wms?layers=stakeholder_pvmbg:Jabar_Zonasi&bbox=11892990,-724011,11893601,-723400&width=256&height=256&srs=EPSG:3857');
  assert.equal(goodWms.status, 200);
  assert.equal(goodWms.headers.get('content-type'), 'image/png');

  // SSE stream receives initial state + push on Publish B
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const sseRes = await fetch(base + '/api/simulation/events', { signal: ctrl.signal });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (!buf.includes('"active":"A"')) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
  }
  assert.match(buf, /event: state/);

  await fetch(base + '/api/simulation/publish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 'B' }),
  });

  while (!buf.includes('"active":"B"')) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
  }
  assert.match(buf, /"active":"B"/);
});

test('Public out-of-area impact monitor and Posko resident counts update safely', async t => {
  assert.equal(parseImpactInput({ population: 500, affected: 600, evacuated: 100 }), null);
  assert.equal(parseImpactInput({ population: 500, affected: 200, evacuated: 250 }), null);
  assert.deepEqual(parseImpactInput({ population: 500, affected: 200, evacuated: 120 }), {
    population: 500,
    affected: 200,
    evacuated: 120,
    impactNote: '',
  });

  // Legacy saved state without impact numbers falls back cleanly via validateSession
  const migrated = validateSession({
    presetId: 'ranum',
    dusun: [{ id: 'utara', name: 'Dusun Utara', sector: 'Sektor utara' }],
    state: { active: 'A', acknowledgements: { A: {}, B: {} } },
  });
  assert.ok(migrated.dusun[0].population > 0);

  const server = createApp({ now: () => '2026-12-12T01:00:00Z' });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  // Read-only public endpoint rejects POST and returns active preset totals on GET
  const badMethod = await fetch(base + '/api/public/impact', { method: 'POST' });
  assert.equal(badMethod.status, 405);

  const badPreset = await fetch(base + '/api/public/impact?preset=unknown');
  assert.equal(badPreset.status, 400);

  const initialPub = await (await fetch(base + '/api/public/impact')).json();
  assert.equal(initialPub.mode, 'public-impact');
  assert.equal(initialPub.presetId, 'ranum');
  assert.ok(initialPub.impactTotals.affected > 0);
  assert.match(initialPub.disclaimer, /Bukan data resmi/i);

  // Peeking another region (Merapi) does not overwrite live session
  const peekMerapi = await (await fetch(base + '/api/public/impact?preset=merapi')).json();
  assert.equal(peekMerapi.presetId, 'merapi');
  assert.equal(peekMerapi.isLiveSession, false);
  assert.equal(peekMerapi.rows[0].name, 'Dusun Kaliurang Timur');

  // Posko rejects invalid impact numbers and persists valid update
  const badUpdate = await fetch(base + '/api/simulation/dusun/impact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dusunId: 'utara', population: 300, affected: 400, evacuated: 50 }),
  });
  assert.equal(badUpdate.status, 400);

  const goodUpdate = await fetch(base + '/api/simulation/dusun/impact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dusunId: 'utara', population: 500, affected: 275, evacuated: 190 }),
  });
  assert.equal(goodUpdate.status, 200);
  const simAfter = await goodUpdate.json();
  const utaraRow = simAfter.summary.rows.find(r => r.id === 'utara');
  assert.equal(utaraRow.affected, 275);
  assert.equal(utaraRow.evacuated, 190);
  assert.equal(utaraRow.remainingAtRisk, 85);

  const afterPub = await (await fetch(base + '/api/public/impact')).json();
  assert.equal(afterPub.rows.find(r => r.id === 'utara').affected, 275);
});
