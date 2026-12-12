import { DUSUN, BULLETINS, initialState } from './public/domain.mjs';

const DEFAULT_SECTORS = {
  utara: 'Sektor utara (hulu lereng)',
  tengah: 'Sektor tengah (jalur utama posko)',
  selatan: 'Sektor selatan (permukiman hilir)',
};

const PRESET_IMPACTS = {
  utara: { population: 420, affected: 185, evacuated: 60 },
  tengah: { population: 680, affected: 110, evacuated: 25 },
  selatan: { population: 910, affected: 45, evacuated: 0 },
  kaliurang: { population: 1250, affected: 840, evacuated: 620 },
  babadan: { population: 780, affected: 520, evacuated: 310 },
  muntilan: { population: 2140, affected: 190, evacuated: 40 },
  supiturang: { population: 1620, affected: 1180, evacuated: 890 },
  sumberwuluh: { population: 1890, affected: 760, evacuated: 410 },
  pasirian: { population: 2450, affected: 210, evacuated: 30 },
};

export function sanitizeImpactCounts(raw, fallbackId = null) {
  const def = fallbackId && Object.hasOwn(PRESET_IMPACTS, fallbackId) ? PRESET_IMPACTS[fallbackId] : { population: 0, affected: 0, evacuated: 0 };
  const hasPop = Number.isSafeInteger(raw?.population) && raw.population >= 0 && raw.population <= 500_000;
  const hasAff = Number.isSafeInteger(raw?.affected) && raw.affected >= 0 && raw.affected <= 500_000;
  const hasEvac = Number.isSafeInteger(raw?.evacuated) && raw.evacuated >= 0 && raw.evacuated <= 500_000;
  if (!hasPop && !hasAff && !hasEvac) return { ...def };
  const population = hasPop ? raw.population : Math.max(def.population, raw?.affected ?? 0);
  const affected = Math.min(population, hasAff ? raw.affected : 0);
  const evacuated = Math.min(affected, hasEvac ? raw.evacuated : 0);
  return { population, affected, evacuated };
}

export function parseImpactInput(data) {
  const pop = Number(data?.population);
  const aff = Number(data?.affected);
  const evac = Number(data?.evacuated);
  if (
    !Number.isSafeInteger(pop) ||
    !Number.isSafeInteger(aff) ||
    !Number.isSafeInteger(evac) ||
    pop < 0 ||
    pop > 500_000 ||
    aff < 0 ||
    evac < 0 ||
    aff > pop ||
    evac > aff
  ) {
    return null;
  }
  const impactNote = typeof data?.impactNote === 'string' ? data.impactNote.trim().slice(0, 140) : '';
  return { population: pop, affected: aff, evacuated: evac, impactNote };
}

export const PRESET_CLUSTERS = Object.freeze({
  ranum: {
    id: 'ranum',
    label: 'Gunung Ranum (Simulasi)',
    dusun: DUSUN.map(d => ({
      id: d.id,
      name: d.name,
      sector: DEFAULT_SECTORS[d.id] ?? 'Wilayah dusun',
      lat: null,
      lng: null,
      priority: 'standard',
      hazardSummary: 'Skenario latihan fiktif Gunung Ranum (tanpa koordinat PVMBG).',
      ...PRESET_IMPACTS[d.id],
      impactUpdatedAt: null,
      impactNote: '',
    })),
  },
  merapi: {
    id: 'merapi',
    label: 'Lereng Merapi, Magelang (KRB)',
    dusun: [
      { id: 'kaliurang', name: 'Dusun Kaliurang Timur', sector: 'Sektor hulu selatan Merapi', lat: -7.542, lng: 110.446, priority: 'standard', hazardSummary: 'Belum diperiksa ke PVMBG.', ...PRESET_IMPACTS.kaliurang, impactUpdatedAt: null, impactNote: '' },
      { id: 'babadan', name: 'Dusun Babadan', sector: 'Sektor lereng barat daya', lat: -7.535, lng: 110.395, priority: 'standard', hazardSummary: 'Belum diperiksa ke PVMBG.', ...PRESET_IMPACTS.babadan, impactUpdatedAt: null, impactNote: '' },
      { id: 'muntilan', name: 'Dusun Muntilan Hilir', sector: 'Sektor hilir sungai lahar', lat: -7.581, lng: 110.292, priority: 'standard', hazardSummary: 'Belum diperiksa ke PVMBG.', ...PRESET_IMPACTS.muntilan, impactUpdatedAt: null, impactNote: '' },
    ],
  },
  semeru: {
    id: 'semeru',
    label: 'Lereng Semeru, Lumajang (KRB)',
    dusun: [
      { id: 'supiturang', name: 'Dusun Supiturang', sector: 'Sektor Besuk Kobokan hulu', lat: -8.175, lng: 112.965, priority: 'standard', hazardSummary: 'Belum diperiksa ke PVMBG.', ...PRESET_IMPACTS.supiturang, impactUpdatedAt: null, impactNote: '' },
      { id: 'sumberwuluh', name: 'Dusun Sumberwuluh', sector: 'Sektor jalur lahar tenggara', lat: -8.196, lng: 113.012, priority: 'standard', hazardSummary: 'Belum diperiksa ke PVMBG.', ...PRESET_IMPACTS.sumberwuluh, impactUpdatedAt: null, impactNote: '' },
      { id: 'pasirian', name: 'Dusun Pasirian', sector: 'Sektor hilir selatan', lat: -8.215, lng: 113.115, priority: 'standard', hazardSummary: 'Belum diperiksa ke PVMBG.', ...PRESET_IMPACTS.pasirian, impactUpdatedAt: null, impactNote: '' },
    ],
  },
});

export function slugifyDusunId(name, existingIds) {
  const base = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'dusun';
  if (!existingIds.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base.slice(0, 24)}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${base.slice(0, 20)}-${Date.now().toString(36).slice(-6)}`;
}

export function classifyHazardPriority(locationPayload) {
  if (!locationPayload || !locationPayload.hazards) {
    return { priority: 'standard', hazardSummary: 'Profil zona bahaya PVMBG belum tersedia.', areaLabel: null };
  }
  const h = locationPayload.hazards;
  const parts = [];
  let score = 0;

  if (h.volcano) {
    const lvl = Number(h.volcano.krbLevel ?? 0);
    parts.push(`KRB ${h.volcano.name ?? 'Gunung Api'} level ${lvl || '-'}`);
    if (lvl >= 3) score = Math.max(score, 3);
    else if (lvl >= 1) score = Math.max(score, 2);
  }
  if (h.volcanoAdvisory) {
    parts.push(`Pemodelan ${h.volcanoAdvisory.name ?? 'lahar/rombakan'}`);
    score = Math.max(score, 2);
  }
  if (h.groundMovement) {
    const gm = h.groundMovement.level ?? '';
    parts.push(`Gerakan Tanah ${gm}`);
    if (/tinggi/i.test(gm)) score = Math.max(score, 3);
    else if (/menengah|sedang/i.test(gm)) score = Math.max(score, 2);
    else score = Math.max(score, 1);
  }
  if (h.earthquake) {
    parts.push(h.earthquake.className ?? 'KRB Gempabumi');
    if (/tinggi/i.test(h.earthquake.className ?? '')) score = Math.max(score, 3);
    else if (/menengah/i.test(h.earthquake.className ?? '')) score = Math.max(score, 2);
    else score = Math.max(score, 1);
  }
  if (h.tsunami) {
    parts.push(`KRB Tsunami ${h.tsunami.level ?? ''}`.trim());
    if (/tinggi/i.test(h.tsunami.level ?? '')) score = Math.max(score, 3);
    else score = Math.max(score, 2);
  }

  const priority = score >= 3 ? 'high' : score === 2 ? 'medium' : 'low';
  const areaLabel = locationPayload.area
    ? [locationPayload.area.kabKota, locationPayload.area.provinsi].filter(Boolean).join(', ')
    : null;
  const hazardSummary = parts.length
    ? `${parts.join('; ')} (MAGMA Indonesia, PVMBG)`
    : 'Di luar zona bahaya terpetakan (MAGMA Indonesia, PVMBG).';
  return { priority, hazardSummary, areaLabel };
}

export function initialPoskoSession() {
  return {
    state: initialState(),
    dusun: PRESET_CLUSTERS.ranum.dusun.map(d => ({ ...d })),
    bulletins: BULLETINS.map(b => ({ ...b })),
    presetId: 'ranum',
    magmaReference: null,
  };
}

export function isIsoStamp(value) {
  const match =
    typeof value === 'string' &&
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  return Boolean(
    match &&
      Number.isFinite(Date.parse(value)) &&
      new Date(match[1] + 'T00:00:00Z').toISOString().slice(0, 10) === match[1],
  );
}

export function validateSession(raw) {
  const base = initialPoskoSession();
  if (!raw || typeof raw !== 'object') return base;

  let dusun = base.dusun;
  if (Array.isArray(raw.dusun) && raw.dusun.length >= 1 && raw.dusun.length <= 16) {
    const valid = [];
    const seen = new Set();
    for (const item of raw.dusun) {
      if (!item || typeof item.id !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(item.id) || seen.has(item.id)) continue;
      if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 80) continue;
      seen.add(item.id);
      const impact = sanitizeImpactCounts(item, item.id);
      valid.push({
        id: item.id,
        name: item.name.trim(),
        sector: typeof item.sector === 'string' && item.sector.trim() ? item.sector.trim().slice(0, 120) : 'Wilayah dusun',
        lat: typeof item.lat === 'number' && Number.isFinite(item.lat) ? item.lat : null,
        lng: typeof item.lng === 'number' && Number.isFinite(item.lng) ? item.lng : null,
        priority: ['high', 'medium', 'low', 'standard'].includes(item.priority) ? item.priority : 'standard',
        hazardSummary: typeof item.hazardSummary === 'string' ? item.hazardSummary.slice(0, 320) : '',
        areaLabel: typeof item.areaLabel === 'string' ? item.areaLabel.slice(0, 140) : null,
        population: impact.population,
        affected: impact.affected,
        evacuated: impact.evacuated,
        impactUpdatedAt: isIsoStamp(item.impactUpdatedAt) ? item.impactUpdatedAt : null,
        impactNote: typeof item.impactNote === 'string' ? item.impactNote.trim().slice(0, 140) : '',
      });
    }
    if (valid.length) dusun = valid;
  }

  let bulletins = base.bulletins;
  if (Array.isArray(raw.bulletins) && raw.bulletins.length === 2) {
    const mapped = raw.bulletins.map((b, idx) => {
      const def = base.bulletins[idx];
      if (!b || b.id !== def.id || typeof b.title !== 'string' || !b.title.trim()) return def;
      return {
        id: def.id,
        title: b.title.trim().slice(0, 140),
        issuedAt: isIsoStamp(b.issuedAt) ? b.issuedAt : def.issuedAt,
        summary: typeof b.summary === 'string' && b.summary.trim() ? b.summary.trim().slice(0, 600) : def.summary,
        sourceRef: typeof b.sourceRef === 'string' ? b.sourceRef.slice(0, 160) : undefined,
      };
    });
    bulletins = mapped;
  }

  const stateSrc = raw.state && typeof raw.state === 'object' ? raw.state : raw;
  const active = stateSrc?.active === 'B' ? 'B' : 'A';
  const acknowledgements = { A: {}, B: {} };
  const validIds = new Set(dusun.map(d => d.id));
  for (const version of ['A', 'B']) {
    const entries = stateSrc?.acknowledgements?.[version];
    if (!entries || typeof entries !== 'object') continue;
    for (const id of validIds) {
      if (isIsoStamp(entries[id])) acknowledgements[version][id] = entries[id];
    }
  }

  const magmaReference =
    raw.magmaReference && typeof raw.magmaReference === 'object' && typeof raw.magmaReference.refId === 'string'
      ? {
          refId: raw.magmaReference.refId.slice(0, 120),
          label: typeof raw.magmaReference.label === 'string' ? raw.magmaReference.label.slice(0, 180) : '',
          officialStatus: typeof raw.magmaReference.officialStatus === 'string' ? raw.magmaReference.officialStatus.slice(0, 100) : '',
          source: 'MAGMA Indonesia, PVMBG',
          linkedAt: isIsoStamp(raw.magmaReference.linkedAt) ? raw.magmaReference.linkedAt : null,
        }
      : null;

  const presetId = typeof raw.presetId === 'string' && Object.hasOwn(PRESET_CLUSTERS, raw.presetId) ? raw.presetId : 'custom';

  return { state: { active, acknowledgements }, dusun, bulletins, presetId, magmaReference };
}

const PRIORITY_WEIGHT = { high: 0, medium: 1, low: 2, standard: 3 };

export function buildDashboard(session) {
  const { state, dusun } = session;
  const counts = { current: 0, old: 0, none: 0 };
  const impactTotals = {
    population: 0,
    affected: 0,
    evacuated: 0,
    remainingAtRisk: 0,
    dusunWithAffected: 0,
  };
  const rows = dusun.map(d => {
    const currentAt = state.acknowledgements[state.active][d.id] ?? null;
    const previousAt = state.active === 'B' ? state.acknowledgements.A[d.id] ?? null : null;
    const status = currentAt !== null ? 'current' : previousAt !== null ? 'old' : 'none';
    counts[status]++;
    const impact = sanitizeImpactCounts(d, d.id);
    const remainingAtRisk = impact.affected - impact.evacuated;
    impactTotals.population += impact.population;
    impactTotals.affected += impact.affected;
    impactTotals.evacuated += impact.evacuated;
    impactTotals.remainingAtRisk += remainingAtRisk;
    if (impact.affected > 0) impactTotals.dusunWithAffected++;
    return {
      id: d.id,
      name: d.name,
      sector: d.sector,
      lat: d.lat,
      lng: d.lng,
      priority: d.priority ?? 'standard',
      hazardSummary: d.hazardSummary ?? '',
      areaLabel: d.areaLabel ?? null,
      population: impact.population,
      affected: impact.affected,
      evacuated: impact.evacuated,
      remainingAtRisk,
      impactUpdatedAt: d.impactUpdatedAt ?? null,
      impactNote: d.impactNote ?? '',
      status,
      currentAt,
      previousAt,
    };
  });
  return {
    active: state.active,
    rows,
    counts,
    impactTotals,
    priorityWeight: PRIORITY_WEIGHT,
  };
}
