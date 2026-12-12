// Pure volcanic geomorphology and travel-time estimation engine (scenario simulation only).

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371;

export const BUILTIN_VOLCANO_PROFILES = Object.freeze({
  MER: Object.freeze({
    code: 'MER',
    name: 'Merapi',
    lat: -7.5407,
    lng: 110.4457,
    summitM: 2968,
    baseM: 320,
    craterRadiusKm: 0.48,
    extentKm: 20,
    regency: 'Magelang / Sleman / Boyolali / Klaten',
    province: 'Jawa Tengah & DI Yogyakarta',
  }),
  SMR: Object.freeze({
    code: 'SMR',
    name: 'Semeru',
    lat: -8.108,
    lng: 112.922,
    summitM: 3676,
    baseM: 240,
    craterRadiusKm: 0.52,
    extentKm: 28,
    regency: 'Lumajang / Malang',
    province: 'Jawa Timur',
  }),
  RANUM: Object.freeze({
    code: 'RANUM',
    name: 'Gunung Ranum (Simulasi)',
    lat: -7.85,
    lng: 111.5,
    summitM: 2400,
    baseM: 280,
    craterRadiusKm: 0.5,
    extentKm: 15,
    regency: 'Wilayah latihan posko',
    province: 'Simulasi lokal',
  }),
});

export const FLOW_REGIMES = Object.freeze({
  lava: Object.freeze({
    id: 'lava',
    label: 'Leleran lava (jam)',
    shortLabel: 'Lava',
    baseSpeedKmh: 0.65,
    minSpeedKmh: 0.14,
    slopeWeight: 1.9,
    meanderFactor: 0.14,
    colorHex: '#f97316',
    tipColorHex: '#fbbf24',
    summary: 'Aliran leleran lava kental menuruni lembah hulu dalam skala jam (bergantung debit efusi & kemiringan).',
  }),
  lahar: Object.freeze({
    id: 'lahar',
    label: 'Lahar hujan (menit-jam)',
    shortLabel: 'Lahar',
    baseSpeedKmh: 18.0,
    minSpeedKmh: 4.5,
    slopeWeight: 2.2,
    meanderFactor: 0.18,
    colorHex: '#fb923c',
    tipColorHex: '#fde047',
    summary: 'Aliran lumpur-rombakan berkecepatan sedang yang menyusuri alur sungai dari lereng puncak.',
  }),
  apg: Object.freeze({
    id: 'apg',
    label: 'Awan panas / APG (menit)',
    shortLabel: 'APG',
    baseSpeedKmh: 62.0,
    minSpeedKmh: 18.0,
    slopeWeight: 2.4,
    meanderFactor: 0.08,
    colorHex: '#ef4444',
    tipColorHex: '#fef08a',
    summary: 'Arus piroklastik berkecepatan tinggi yang meluncur deras melalui bukaan kawah dan lembah curam.',
  }),
});

export const INTENSITY_SCALES = Object.freeze({
  low: Object.freeze({ id: 'low', label: 'Rendah (0.65x)', factor: 0.65 }),
  medium: Object.freeze({ id: 'medium', label: 'Sedang (1.0x)', factor: 1.0 }),
  high: Object.freeze({ id: 'high', label: 'Tinggi (1.6x)', factor: 1.6 }),
});

export const SIM_DISCLAIMER =
  'Simulasi skenario edukasi dan estimasi lintasan aliran. Bukan prakiraan resmi PVMBG; rujuk MAGMA Indonesia untuk status gunung api.';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function hashSeed(str) {
  let h = 2166136261;
  const s = String(str ?? 'MER');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

/**
 * Computes east (+X, km) and south (+Z, km) local horizontal offset from summit (lat0, lng0).
 * Using standard screen/Three.js map convention: +X = East, -Z = North, +Z = South.
 */
export function latLngToLocalKm(lat, lng, summitLat, summitLng) {
  const meanLatRad = ((lat + summitLat) * 0.5) * DEG_TO_RAD;
  const kmPerDegLat = 110.574;
  const kmPerDegLng = 111.32 * Math.max(0.2, Math.cos(meanLatRad));
  const xKm = (lng - summitLng) * kmPerDegLng;
  const zKm = (summitLat - lat) * kmPerDegLat;
  return { xKm, zKm };
}

export function buildVolcanoProfile({ presetId = 'ranum', volcano = null, dusunList = [] } = {}) {
  let base;
  if (volcano && Number.isFinite(volcano.lat) && Number.isFinite(volcano.lng)) {
    const presetMatch = BUILTIN_VOLCANO_PROFILES[volcano.code] ?? null;
    const summitM = Number.isFinite(volcano.elevation) && volcano.elevation > 200
      ? Number(volcano.elevation)
      : (presetMatch?.summitM ?? 2450);
    base = {
      code: volcano.code ?? 'VOLC',
      name: volcano.name ?? volcano.code ?? 'Gunung Api',
      lat: Number(volcano.lat),
      lng: Number(volcano.lng),
      summitM,
      baseM: presetMatch?.baseM ?? clamp(Math.round(summitM * 0.13), 80, 480),
      craterRadiusKm: presetMatch?.craterRadiusKm ?? 0.48,
      extentKm: presetMatch?.extentKm ?? 18,
      regency: volcano.regency ?? presetMatch?.regency ?? null,
      province: volcano.province ?? presetMatch?.province ?? null,
      officialStatus: Number.isSafeInteger(volcano.status) ? volcano.status : null,
      sinceDate: volcano.sinceDate ?? null,
    };
  } else if (presetId === 'merapi') {
    base = { ...BUILTIN_VOLCANO_PROFILES.MER, officialStatus: null, sinceDate: null };
  } else if (presetId === 'semeru') {
    base = { ...BUILTIN_VOLCANO_PROFILES.SMR, officialStatus: null, sinceDate: null };
  } else {
    base = { ...BUILTIN_VOLCANO_PROFILES.RANUM, officialStatus: null, sinceDate: null };
  }

  const sectorAngles = [-Math.PI * 0.62, Math.PI * 0.16, Math.PI * 0.58, -Math.PI * 0.25, Math.PI * 0.85, -Math.PI * 0.88];
  const fallbackDistancesKm = [3.6, 7.2, 11.4, 5.1, 8.9, 13.0];

  const targets = dusunList.map((d, idx) => {
    const hasCoords = Number.isFinite(d.lat) && Number.isFinite(d.lng);
    let rawDistKm = null;
    let xKm;
    let zKm;
    let isRealCoordinate = false;

    if (hasCoords) {
      rawDistKm = haversineKm(base.lat, base.lng, d.lat, d.lng);
      if (rawDistKm <= 48) {
        const local = latLngToLocalKm(d.lat, d.lng, base.lat, base.lng);
        xKm = local.xKm;
        zKm = local.zKm;
        isRealCoordinate = true;
      }
    }

    if (!isRealCoordinate) {
      const ang = sectorAngles[idx % sectorAngles.length];
      const dist = fallbackDistancesKm[idx % fallbackDistancesKm.length];
      xKm = Math.cos(ang) * dist;
      zKm = Math.sin(ang) * dist;
    }

    const rHorizKm = Math.hypot(xKm, zKm);
    const angleRad = Math.atan2(zKm, xKm);

    return {
      id: d.id,
      name: d.name,
      sector: d.sector ?? 'Wilayah dusun',
      priority: d.priority ?? 'standard',
      hazardSummary: d.hazardSummary ?? '',
      lat: d.lat ?? null,
      lng: d.lng ?? null,
      xKm,
      zKm,
      rHorizKm: Number((rawDistKm !== null && isRealCoordinate ? rawDistKm : rHorizKm).toFixed(2)),
      angleRad,
      isRealCoordinate,
      farFromSelectedVolcano: hasCoords && rawDistKm !== null && rawDistKm > 48,
      farDistanceKm: hasCoords && rawDistKm !== null ? Number(rawDistKm.toFixed(1)) : null,
      gullySeed: ((idx + 1) * 0.37) % 1,
    };
  });

  const maxTargetKm = targets.reduce((m, t) => Math.max(m, Math.hypot(t.xKm, t.zKm)), 8);
  const extentKm = clamp(Math.ceil(Math.max(base.extentKm, maxTargetKm * 1.18)), 12, 54);
  const seed = hashSeed(base.code);

  return {
    ...base,
    extentKm,
    seed,
    targets,
  };
}

/**
 * Computes terrain elevation in meters at horizontal coordinates (xKm, zKm) relative to summit.
 * Models a concave stratovolcano with summit crater pit, radial ribs, and incised valleys toward targets.
 */
export function terrainHeightMeters(xKm, zKm, profile) {
  const r = Math.hypot(xKm, zKm);
  const extent = Math.max(8, profile.extentKm || 18);
  const craterR = profile.craterRadiusKm || 0.48;
  const baseM = profile.baseM ?? 280;
  const summitM = profile.summitM ?? 2500;
  const relief = Math.max(400, summitM - baseM);

  const angle = Math.atan2(zKm, xKm);
  const phase = (profile.seed || 0.25) * Math.PI * 2;

  // Stratovolcano radial concave curve
  const normR = Math.max(0, r - craterR) / (extent * 0.44);
  let edifice = baseM + relief * Math.exp(-Math.pow(normR, 1.18));

  // Crater rim depression near r < craterR
  if (r < craterR) {
    const inside = 1 - (r / craterR) ** 2;
    edifice -= relief * 0.16 * inside;
  }

  // Volcanic ridge & flank undulations (peaking on upper/mid flank, zero at peak center and outer boundary)
  const flankBand = Math.exp(-((normR - 0.85) ** 2) / 0.72) * clamp(r / craterR, 0, 1);
  const ridgeNoise =
    Math.sin(angle * 3 + phase) * 0.45 +
    Math.sin(angle * 5 - phase * 1.4 + normR * 1.6) * 0.3 +
    Math.cos(angle * 8 + normR * 2.4 + phase) * 0.18 +
    Math.sin((xKm * 0.42 + zKm * 0.37) + phase) * 0.14;
  edifice += relief * 0.085 * flankBand * ridgeNoise;

  // Carve radial lahar/lava valley gullies along target azimuths outside immediate crater rim
  if (r > craterR * 0.85 && Array.isArray(profile.targets)) {
    const valleyReach = clamp((r - craterR * 0.85) / (craterR * 1.2), 0, 1) * Math.exp(-normR * 0.32);
    let maxCarve = 0;
    for (const target of profile.targets) {
      let diff = angle - target.angleRad;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const sigma = 0.22 + normR * 0.05;
      const groove = Math.exp(-(diff * diff) / (2 * sigma * sigma));
      if (groove > maxCarve) maxCarve = groove;
    }
    edifice -= relief * 0.11 * valleyReach * maxCarve;
  }

  return Math.max(baseM * 0.72, edifice);
}

/**
 * Generates curved valley path waypoints from summit rim (r0) to target hamlet (or minimum crater edge)
 * and integrates flow front propagation step-by-step using terrain slope & regime velocity.
 */
export function simulateFlowPath(profile, target, { regimeId = 'lava', intensityId = 'medium', steps = 40 } = {}) {
  const regime = FLOW_REGIMES[regimeId] ?? FLOW_REGIMES.lava;
  const intensity = INTENSITY_SCALES[intensityId] ?? INTENSITY_SCALES.medium;

  const rTargetRaw = Math.hypot(target.xKm, target.zKm);
  const craterR = profile.craterRadiusKm || 0.48;
  // Flow begins cleanly at crater rim spillway; summit-proximate points spill directly to upper flank
  const rStart = craterR;
  const rEnd = Math.max(craterR * 1.45, rTargetRaw);
  const ux = rTargetRaw > 1e-4 ? target.xKm / rTargetRaw : Math.cos(target.angleRad || 0);
  const uz = rTargetRaw > 1e-4 ? target.zKm / rTargetRaw : Math.sin(target.angleRad || 0);
  // Orthogonal lateral vector for realistic winding stream bed
  const px = -uz;
  const pz = ux;

  const dirSign = target.gullySeed >= 0.5 ? 1 : -1;
  const lateralAmp = Math.min(0.95, Math.max(0.06, (rEnd - rStart) * regime.meanderFactor));

  const waypoints = [];
  for (let i = 0; i <= steps; i++) {
    const s = i / steps;
    const r = rStart + (rEnd - rStart) * s;
    const bend = Math.sin(s * Math.PI) * Math.sin(s * Math.PI * 1.35 + target.gullySeed * 3.1) * lateralAmp * dirSign;
    const xKm = ux * r + px * bend;
    const zKm = uz * r + pz * bend;
    const rawElev = terrainHeightMeters(xKm, zKm, profile);
    const prevElev = waypoints.length ? waypoints[waypoints.length - 1].elevM : rawElev;
    const elevM = waypoints.length ? Math.min(prevElev - 1.5, rawElev) : rawElev;
    waypoints.push({ s, r, xKm, zKm, elevM, distKm: 0, timeHours: 0, speedKmh: 0 });
  }

  let totalDistKm = 0;
  let totalHours = 0;

  for (let i = 0; i < waypoints.length; i++) {
    if (i === 0) {
      const slopeFirst = waypoints.length > 1
        ? Math.atan2(Math.max(4, waypoints[0].elevM - waypoints[1].elevM), Math.hypot(waypoints[1].xKm - waypoints[0].xKm, waypoints[1].zKm - waypoints[0].zKm) * 1000)
        : 0.25;
      waypoints[0].speedKmh = Number(
        Math.max(regime.minSpeedKmh, regime.baseSpeedKmh * intensity.factor * (0.42 + regime.slopeWeight * Math.sin(slopeFirst))).toFixed(2),
      );
      continue;
    }

    const prev = waypoints[i - 1];
    const curr = waypoints[i];
    const dx = curr.xKm - prev.xKm;
    const dz = curr.zKm - prev.zKm;
    const dsKm = Math.max(0.015, Math.hypot(dx, dz));
    const dhM = Math.max(2, prev.elevM - curr.elevM);
    const slopeRad = Math.atan2(dhM, dsKm * 1000);

    // Viscosity / frictional deceleration toward distal lower plains
    const coolingDecay = regime.id === 'lava' ? 1 - curr.s * 0.38 : 1 - curr.s * 0.16;
    const rawSpeed =
      regime.baseSpeedKmh * intensity.factor * (0.4 + regime.slopeWeight * Math.sin(slopeRad)) * coolingDecay;
    const speedKmh = Math.max(regime.minSpeedKmh, rawSpeed);

    totalDistKm += dsKm;
    totalHours += dsKm / speedKmh;

    curr.distKm = Number(totalDistKm.toFixed(3));
    curr.timeHours = Number(totalHours.toFixed(4));
    curr.speedKmh = Number(speedKmh.toFixed(2));
  }

  return {
    targetId: target.id,
    name: target.name,
    sector: target.sector,
    priority: target.priority,
    isRealCoordinate: target.isRealCoordinate,
    farFromSelectedVolcano: target.farFromSelectedVolcano,
    farDistanceKm: target.farDistanceKm,
    straightDistKm: target.rHorizKm,
    pathLengthKm: Number(totalDistKm.toFixed(2)),
    startElevM: Math.round(waypoints[0].elevM),
    endElevM: Math.round(waypoints[waypoints.length - 1].elevM),
    etaHours: Number(totalHours.toFixed(3)),
    avgSpeedKmh: Number((totalDistKm / Math.max(0.001, totalHours)).toFixed(2)),
    waypoints,
  };
}

export function sampleFlowFrontAtTime(pathResult, simHours) {
  const pts = pathResult.waypoints;
  if (!pts.length) return { progress: 0, distKm: 0, point: null, reached: false, etaRemainingHours: pathResult.etaHours };
  if (simHours <= 0) {
    return { progress: 0, distKm: 0, point: pts[0], reached: false, etaRemainingHours: pathResult.etaHours };
  }
  const last = pts[pts.length - 1];
  if (simHours >= last.timeHours) {
    return { progress: 1, distKm: pathResult.pathLengthKm, point: last, reached: true, etaRemainingHours: 0 };
  }

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (simHours <= b.timeHours) {
      const span = Math.max(1e-6, b.timeHours - a.timeHours);
      const t = clamp((simHours - a.timeHours) / span, 0, 1);
      return {
        progress: (i - 1 + t) / (pts.length - 1),
        distKm: Number((a.distKm + (b.distKm - a.distKm) * t).toFixed(2)),
        point: {
          xKm: a.xKm + (b.xKm - a.xKm) * t,
          zKm: a.zKm + (b.zKm - a.zKm) * t,
          elevM: a.elevM + (b.elevM - a.elevM) * t,
        },
        reached: false,
        etaRemainingHours: Number(Math.max(0, last.timeHours - simHours).toFixed(3)),
      };
    }
  }
  return { progress: 1, distKm: pathResult.pathLengthKm, point: last, reached: true, etaRemainingHours: 0 };
}

export function formatDurationId(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return '0 menit';
  const totalMinutes = Math.round(hours * 60);
  if (totalMinutes < 1) return '< 1 menit';
  if (totalMinutes < 60) return `${totalMinutes} menit`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m > 0 ? `${h} jam ${m} mnt` : `${h} jam`;
}

export function simulateFlowScenario({ presetId = 'ranum', volcano = null, dusunList = [], regimeId = 'lava', intensityId = 'medium' } = {}) {
  const profile = buildVolcanoProfile({ presetId, volcano, dusunList });
  const paths = profile.targets.map(target => simulateFlowPath(profile, target, { regimeId, intensityId }));
  paths.sort((a, b) => a.etaHours - b.etaHours);
  const maxHours = Math.max(0.25, paths.reduce((m, p) => Math.max(m, p.etaHours), 0));
  return {
    profile,
    regime: FLOW_REGIMES[regimeId] ?? FLOW_REGIMES.lava,
    intensity: INTENSITY_SCALES[intensityId] ?? INTENSITY_SCALES.medium,
    maxHours: Number((maxHours * 1.08).toFixed(3)),
    paths,
    disclaimer: SIM_DISCLAIMER,
  };
}
