import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server.mjs';

const T = Date.UTC(2026, 11, 10, 1);
const gap = 5 * 60_000;
const report = (noticeNumber, reportDate) => ({
  id: 'KRA:' + noticeNumber, code: 'KRA', name: 'Gunung Uji', officialStatus: 2,
  noticeNumber, reportDate, reportUrl: null,
});
const A = report('202612042400', '2026-12-04');
const B = report('202612052400', '2026-12-05');
const ids = ['utara', 'tengah', 'selatan'];

async function localApp(t) {
  let time = T, observed = T, list = [A], sourceStatus = 'fresh', reads = 0;
  const server = createApp({
    now: () => new Date(time).toISOString(),
    magma: async () => {
      reads++;
      return {
        mode: 'magma', status: sourceStatus, source: 'MAGMA Indonesia, PVMBG',
        fetchedAt: new Date(observed).toISOString(), expiresAt: new Date(observed + gap).toISOString(),
        reports: list,
      };
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  return {
    nextNotice: () => { list = [B, A]; observed = time = T + gap; },
    advance: (ms) => { time += ms; },
    markStale: () => { sourceStatus = 'stale'; },
    calls: () => reads,
    async snapshot() {
      const res = await fetch(base + '/api/magma/volcano');
      assert.equal(res.status, 200);
      return (await res.json()).trainingReceipts;
    },
    async confirm(reportId, dusunId, expectedStatus = 200) {
      const res = await fetch(base + '/api/magma/confirm-training', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reportId, dusunId }),
      });
      assert.equal(res.status, expectedStatus);
      const body = await res.json();
      assert.equal(body.mode, 'magma-training');
      return body.trainingReceipts;
    },
    async simulation() { return (await fetch(base + '/api/simulation')).json(); },
  };
}

test('latihan mengikuti nomor notice resmi, B tidak mewarisi A dan daftar tindak lanjut menunjuk Selatan', async t => {
  const app = await localApp(t);
  const originalSimulation = await app.simulation();
  assert.equal((await app.confirm(A.id, 'utara', 409)).canConfirm, false);
  assert.equal(app.calls(), 0);
  assert.equal((await app.snapshot()).activeReportId, A.id);
  for (const id of ids) await app.confirm(A.id, id);
  const first = await app.confirm(A.id, 'selatan');
  assert.deepEqual(first.counts, { current: 3, old: 0, none: 0 });
  const when = first.rows.find(r => r.id === 'selatan').currentAt;
  app.advance(10_000);
  const duplicate = await app.confirm(A.id, 'selatan');
  assert.equal(duplicate.rows.find(r => r.id === 'selatan').currentAt, when);
  app.nextNotice();
  const next = await app.snapshot();
  assert.equal(next.activeReportId, B.id);
  assert.deepEqual(next.counts, { current: 0, old: 3, none: 0 });
  await app.confirm(B.id, 'utara');
  const latest = await app.confirm(B.id, 'tengah');
  assert.deepEqual(latest.counts, { current: 2, old: 1, none: 0 });
  const remaining = latest.rows.filter(r => r.status !== 'current');
  assert.deepEqual(remaining.map(r => [r.id, r.previousReportId, r.previousAt]), [['selatan', A.id, when]]);
  assert.equal(app.calls(), 2);
  assert.deepEqual(await app.simulation(), originalSimulation);
});

test('konfirmasi laporan lama tetap riwayat; expired menonaktifkan tanpa baca upstream', async t => {
  const app = await localApp(t);
  await app.snapshot();
  await app.confirm(A.id, 'utara');
  app.nextNotice();
  await app.snapshot();
  await app.confirm(B.id, 'utara');
  const late = await app.confirm(A.id, 'selatan');
  assert.equal(late.activeReportId, B.id);
  assert.deepEqual(late.counts, { current: 1, old: 1, none: 1 });
  await app.confirm('KRA:202612062400', 'selatan', 409);
  await app.confirm(B.id, 'tidak-ada', 400);
  app.advance(gap);
  const locked = await app.confirm(B.id, 'tengah', 409);
  assert.equal(locked.activeReportId, null);
  assert.equal(locked.canConfirm, false);
  assert.equal(locked.latestKnownReportId, B.id);
  assert.deepEqual(locked.counts, { current: 0, old: 2, none: 1 });
  assert.equal(locked.rows.find(r => r.id === 'utara').previousReportId, B.id);
  assert.equal(app.calls(), 2);
  app.markStale();
  assert.deepEqual(await app.snapshot(), locked);
  assert.equal(app.calls(), 3);
});
