import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  BUILTIN_VOLCANO_PROFILES,
  buildVolcanoProfile,
  formatDurationId,
  sampleFlowFrontAtTime,
  simulateFlowScenario,
  terrainHeightMeters,
} from '../public/volcano-sim.mjs';
import { PRESET_CLUSTERS } from '../posko-store.mjs';
import { createApp } from '../server.mjs';

test('terrainHeightMeters models crater depression and downhill flank decay', () => {
  const profile = buildVolcanoProfile({ presetId: 'merapi', dusunList: PRESET_CLUSTERS.merapi.dusun });
  const centerElev = terrainHeightMeters(0, 0, profile);
  const rimElev = terrainHeightMeters(profile.craterRadiusKm, 0, profile);
  const midFlankElev = terrainHeightMeters(5.0, 0, profile);
  const distalElev = terrainHeightMeters(14.0, 0, profile);

  assert.ok(rimElev > centerElev, `Expected crater rim (${rimElev}) higher than center (${centerElev})`);
  assert.ok(rimElev > midFlankElev, 'Mid-flank should be below summit rim');
  assert.ok(midFlankElev > distalElev, 'Distal basin should be lower than mid-flank');
  assert.ok(distalElev >= profile.baseM * 0.72, 'Elevation stays bounded above bedrock floor');
});

test('simulateFlowScenario keeps real Merapi hamlet distances and physical speed ordering', () => {
  const merapiDusun = PRESET_CLUSTERS.merapi.dusun;
  const lava = simulateFlowScenario({ presetId: 'merapi', volcano: BUILTIN_VOLCANO_PROFILES.MER, dusunList: merapiDusun, regimeId: 'lava', intensityId: 'medium' });
  const lahar = simulateFlowScenario({ presetId: 'merapi', volcano: BUILTIN_VOLCANO_PROFILES.MER, dusunList: merapiDusun, regimeId: 'lahar', intensityId: 'medium' });
  const apg = simulateFlowScenario({ presetId: 'merapi', volcano: BUILTIN_VOLCANO_PROFILES.MER, dusunList: merapiDusun, regimeId: 'apg', intensityId: 'medium' });
  const lavaHigh = simulateFlowScenario({ presetId: 'merapi', volcano: BUILTIN_VOLCANO_PROFILES.MER, dusunList: merapiDusun, regimeId: 'lava', intensityId: 'high' });

  assert.equal(lava.paths.length, 3);
  for (const path of lava.paths) {
    assert.equal(path.isRealCoordinate, true);
    assert.equal(path.farFromSelectedVolcano, false);
  }

  const babadanLava = lava.paths.find(p => p.targetId === 'babadan');
  const babadanLahar = lahar.paths.find(p => p.targetId === 'babadan');
  const babadanApg = apg.paths.find(p => p.targetId === 'babadan');
  const babadanLavaHigh = lavaHigh.paths.find(p => p.targetId === 'babadan');
  const muntilanLava = lava.paths.find(p => p.targetId === 'muntilan');

  assert.ok(babadanLava.etaHours > 1, 'Lava flow to mid-flank settlement takes multiple hours');
  assert.ok(muntilanLava.etaHours > babadanLava.etaHours, 'More distant lower valley arrives later');
  assert.ok(babadanApg.etaHours < babadanLahar.etaHours && babadanLahar.etaHours < babadanLava.etaHours, 'Regime ordering APG < Lahar < Lava holds');
  assert.ok(babadanLavaHigh.etaHours < babadanLava.etaHours, 'Higher effusion rate reduces arrival time');
  assert.match(formatDurationId(babadanLava.etaHours), /jam/);
});

test('sampleFlowFrontAtTime interpolates progress and marks arrival at ETA', () => {
  const sim = simulateFlowScenario({ presetId: 'semeru', volcano: BUILTIN_VOLCANO_PROFILES.SMR, dusunList: PRESET_CLUSTERS.semeru.dusun, regimeId: 'lava' });
  const path = sim.paths[0];

  const t0 = sampleFlowFrontAtTime(path, 0);
  assert.equal(t0.progress, 0);
  assert.equal(t0.reached, false);

  const mid = sampleFlowFrontAtTime(path, path.etaHours * 0.5);
  assert.ok(mid.progress > 0.1 && mid.progress < 0.99);
  assert.equal(mid.reached, false);
  assert.ok(mid.etaRemainingHours > 0);

  const end = sampleFlowFrontAtTime(path, path.etaHours + 0.1);
  assert.equal(end.progress, 1);
  assert.equal(end.reached, true);
  assert.equal(end.etaRemainingHours, 0);
});

test('distant cross-volcano inspection falls back cleanly without breaking path solver', () => {
  const sim = simulateFlowScenario({
    presetId: 'merapi',
    volcano: BUILTIN_VOLCANO_PROFILES.SMR,
    dusunList: PRESET_CLUSTERS.merapi.dusun,
    regimeId: 'lahar',
  });
  for (const path of sim.paths) {
    assert.equal(path.farFromSelectedVolcano, true);
    assert.equal(path.isRealCoordinate, false);
    assert.ok(path.farDistanceKm > 250);
    assert.ok(path.etaHours > 0);
  }
});

test('HTTP server serves 3D simulation modules and vendored Three.js assets cleanly', async () => {
  const server = createApp();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    for (const route of [
      '/volcano-sim.mjs',
      '/volcano-3d.mjs',
      '/vendor/three/three.module.js',
      '/vendor/three/three.core.js',
      '/vendor/three/OrbitControls.js',
    ]) {
      const res = await fetch(base + route);
      assert.equal(res.status, 200, `${route} did not return 200`);
      assert.match(res.headers.get('content-type') ?? '', /text\/javascript/);
    }
  } finally {
    server.close();
  }
});
