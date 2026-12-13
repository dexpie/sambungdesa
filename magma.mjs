import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createMagmaStateStore } from './magma-state.mjs';

export const MAGMA_SOURCE = 'MAGMA Indonesia, PVMBG';
const origin = 'https://vsi.esdm.go.id';
const portal = 'https://magma.esdm.go.id/';
const disclaimer = 'Sambung Desa bukan kanal peringatan resmi.';
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const refresh = 5 * minute;
const localDailyBudget = 24;

function response(status, cached = null, reason = null) {
  return {
    mode: 'magma',
    status,
    source: MAGMA_SOURCE,
    sourceUrl: portal,
    disclaimer,
    fetchedAt: cached ? new Date(cached.fetchedAt).toISOString() : null,
    expiresAt: cached ? new Date(cached.fetchedAt + refresh).toISOString() : null,
    reports: cached?.reports ?? [],
    reason,
  };
}

export const disabledMagma = (reason = 'not_enabled') => response('disabled', null, reason);
export const unavailableMagma = () => response('unavailable', null, 'local_unavailable');

const plainCredential = (v) => typeof v === 'string' && /^[\x21-\x7e]{1,512}$/.test(v);
const tokenText = (v) => typeof v === 'string' && /^[\x21-\x7e]{1,4096}$/.test(v);
const volcanoCode = (v) => typeof v === 'string' && /^[A-Z0-9]{2,10}$/.test(v);
const canonicalVolcanoCode = (v) => v === 'MERAPI' ? 'MER' : v;
const noticeText = (v) => typeof v === 'string' && /^\d{1,24}$/.test(v);
const plainName = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 160;
const officialHosts = new Set(['vsi.esdm.go.id', 'magma.esdm.go.id', 'magma.vsi.esdm.go.id']);

export function officialVisualImageLink(value) {
  if (typeof value !== 'string' || value.length > 1024) return null;
  try {
    const link = new URL(value);
    if (link.protocol === 'https:' && officialHosts.has(link.hostname) &&
        !link.username && !link.password && !link.port &&
        (link.pathname.startsWith('/outpost-hub/visual-images/') || link.pathname.startsWith('/img/ga/'))) {
      return link.href;
    }
  } catch { /* Ignore invalid image URLs. */ }
  return null;
}

function dateOnly(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function officialLink(value) {
  try {
    const link = new URL(value);
    if (link.protocol === 'https:' && officialHosts.has(link.hostname) &&
        !link.username && !link.password && !link.port && link.href.length <= 1024) return link.href;
  } catch { /* Don't forward malformed or non-official links. */ }
  return null;
}
function cleanPlain(value, max = 900) {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/&deg;/g, '°')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.length > max ? cleaned.slice(0, max - 1).trimEnd() + '…' : cleaned;
}
function cleanRecommendation(value) {
  if (typeof value !== 'string') return null;
  const lines = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 8);
  if (!lines.length) return null;
  const joined = lines.join('\n');
  return joined.length > 1800 ? joined.slice(0, 1799).trimEnd() + '…' : joined;
}
function stripShareUrl(value) {
  const text = cleanPlain(value, 320);
  if (!text) return null;
  return text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim() || null;
}
function reportPayload(payload, code) {
  if (!Array.isArray(payload?.data) || !payload.data.length) throw new Error('MAGMA: data tidak tersedia.');
  const ids = new Set();
  const reports = [];
  for (const item of payload.data) {
    const volcano = item?.gunung_api;
    const report = item?.laporan_terakhir;
    const notice = Number.isSafeInteger(report?.noticenumber) ? String(report.noticenumber) : report?.noticenumber;
    if (volcano?.code !== code || !plainName(volcano?.nama) || !Number.isSafeInteger(volcano?.status) ||
        !noticeText(notice) || !dateOnly(report?.tanggal)) throw new Error('MAGMA: skema data tidak cocok.');
    const id = code + ':' + notice;
    if (ids.has(id)) continue;
    ids.add(id);
    const entry = {
      id, code, name: volcano.nama, officialStatus: volcano.status,
      noticeNumber: notice, reportDate: report.tanggal,
      reportUrl: officialLink(item.share?.url) ?? officialLink(item.url),
    };
    const locationDesc = cleanPlain(volcano.deskripsi, 320);
    const periodText = stripShareUrl(item.share?.description);
    const author = cleanPlain(typeof report.dibuat_oleh === 'string' ? report.dibuat_oleh.replace(/#/g, ', ') : null, 160);
    const visualText = cleanPlain(report.visual?.deskripsi, 400);
    const seismicSummary = Array.isArray(report.gempa?.deskripsi)
      ? report.gempa.deskripsi.map(s => cleanPlain(s, 220)).filter(Boolean).slice(0, 4)
      : null;
    const recommendation = cleanRecommendation(report.rekomendasi);
    if (locationDesc) entry.locationDesc = locationDesc;
    if (Number.isFinite(volcano.elevation)) entry.elevation = volcano.elevation;
    if (periodText) entry.periodText = periodText;
    if (author) entry.author = author;
    if (visualText) entry.visualText = visualText;
    if (seismicSummary?.length) entry.seismicSummary = seismicSummary;
    if (recommendation) entry.recommendation = recommendation;
    reports.push(entry);
    if (reports.length === 2) break;
  }
  return reports;
}
function safeOptionalText(value, max) {
  return value === undefined || (typeof value === 'string' && value.length <= max);
}
function safeCache(cache, code) {
  if (!cache || !Number.isSafeInteger(cache.fetchedAt) ||
      cache.fetchedAt < 0 || cache.fetchedAt + refresh > 8.64e15 ||
      !Array.isArray(cache.reports) || cache.reports.length < 1 || cache.reports.length > 2) return null;
  if (!cache.reports.every((r) => r && r.code === code && plainName(r.name) &&
      Number.isSafeInteger(r.officialStatus) && noticeText(r.noticeNumber) &&
      r.id === code + ':' + r.noticeNumber && dateOnly(r.reportDate) &&
      (r.reportUrl === null || officialLink(r.reportUrl) === r.reportUrl) &&
      safeOptionalText(r.locationDesc, 320) &&
      (r.elevation === undefined || Number.isFinite(r.elevation)) &&
      safeOptionalText(r.periodText, 320) &&
      safeOptionalText(r.author, 160) &&
      safeOptionalText(r.visualText, 400) &&
      (r.seismicSummary === undefined || (Array.isArray(r.seismicSummary) && r.seismicSummary.length <= 4 && r.seismicSummary.every(s => typeof s === 'string' && s.length <= 220))) &&
      safeOptionalText(r.recommendation, 1800))) return null;
  return {
    fetchedAt: cache.fetchedAt,
    reports: cache.reports.map((r) => {
      const next = {
        id: r.id, code: r.code, name: r.name, officialStatus: r.officialStatus,
        noticeNumber: r.noticeNumber, reportDate: r.reportDate, reportUrl: r.reportUrl,
      };
      if (r.locationDesc) next.locationDesc = r.locationDesc;
      if (Number.isFinite(r.elevation)) next.elevation = r.elevation;
      if (r.periodText) next.periodText = r.periodText;
      if (r.author) next.author = r.author;
      if (r.visualText) next.visualText = r.visualText;
      if (r.seismicSummary?.length) next.seismicSummary = [...r.seismicSummary];
      if (r.recommendation) next.recommendation = r.recommendation;
      return next;
    }),
  };
}
function retryAfter(value, now) {
  if (!value) return 0;
  const time = /^\d{1,10}$/.test(value)
    ? now + Number(value) * 1000
    : (/^[A-Za-z]{3}, .+ GMT$/.test(value) ? Date.parse(value) : 0);
  return Number.isSafeInteger(time) && time > now && time <= 8.64e15 ? time : 0;
}

async function request(transport, target, method, now, token) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  try {
    const result = await transport(target, {
      method, headers, redirect: 'error', signal: AbortSignal.timeout(8_000), cache: 'no-store',
    });
    if (!result.ok) {
      await result.body?.cancel().catch(() => {});
      return { status: result.status, retryAt: retryAfter(result.headers.get('Retry-After'), now()) };
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of result.body ?? []) {
      bytes += chunk.length;
      if (bytes > 2_000_000) throw new Error('MAGMA: respons terlalu besar.');
      chunks.push(chunk);
    }
    return { status: result.status, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    // Never log fetch errors, request URLs, response bodies, or headers.
    return { status: 0 };
  }
}

function vault(appId, secret) {
  const key = scryptSync(secret, 'Sambung Desa MAGMA bearer v1:' + appId, 32);
  return {
    seal(token) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url');
    },
    unseal(saved) {
      if (typeof saved !== 'string') return null;
      try {
        const bytes = Buffer.from(saved, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        decipher.setAuthTag(bytes.subarray(12, 28));
        const token = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
        return tokenText(token) ? token : null;
      } catch {
        // On secret rotation, keep the rate ledger but don't reuse an old token.
        return null;
      }
    },
  };
}

async function ensureBearerToken(state, save, clock, { appId, secret, bearer, transport, now }) {
  let token = bearer.unseal(state.token);
  if (token) return { token, reason: null };
  if (state.loginBlockedUntil > clock || (state.loginAt !== null && state.loginAt > clock - hour)) {
    return { token: null, reason: 'login_cooldown' };
  }
  state.loginAt = clock;
  await save(state); // Reserve the attempt before any I/O with the source.
  const target = new URL('/data/api/login/stakeholder', origin);
  target.searchParams.set('app_id', appId);
  target.searchParams.set('secret_key', secret);
  const login = await request(transport, target, 'POST', now);
  state.loginAt = Math.max(clock, now());
  const value = login.data;
  if (login.status !== 200 || value?.type !== 'Bearer' || !tokenText(value?.token)) {
    if (login.status === 429 && login.retryAt) state.loginBlockedUntil = login.retryAt;
    await save(state);
    return { token: null, reason: 'authentication_unavailable' };
  }
  token = value.token;
  state.token = bearer.seal(token);
  // Don't infer a timezone from expired_at. Only the upstream API validates the bearer.
  await save(state);
  return { token, reason: null };
}

export function createMagmaReader({ appId, secret, code, store, transport = fetch, now = Date.now }) {
  if (!plainCredential(appId) || !plainCredential(secret) || !volcanoCode(code)) {
    throw new Error('Konfigurasi MAGMA tidak lengkap.');
  }
  const bearer = vault(appId, secret);
  let pending = null;
  let lastCache = null;

  async function read() {
    const fallback = (reason) => response(lastCache ? 'stale' : 'unavailable', lastCache, reason);
    try {
      return await store.run(async (state, save) => {
        const clock = now();
        lastCache = safeCache(state.cache, code);
        if (lastCache && clock >= lastCache.fetchedAt && clock - lastCache.fetchedAt < refresh) {
          return response('fresh', lastCache);
        }
        const attempts = state.dataAttempts.filter((time) => time > clock - day);
        if (state.dataBlockedUntil > clock || attempts.length >= localDailyBudget ||
            (attempts.length && Math.max(...attempts) > clock - refresh)) return fallback('read_cooldown');

        const auth = await ensureBearerToken(state, save, clock, { appId, secret, bearer, transport, now });
        if (!auth.token) return fallback(auth.reason);

        const readAt = now();
        state.dataAttempts = [...attempts, readAt];
        await save(state);
        const target = new URL('/data/api/v2/volcano/var/' + code, origin);
        const result = await request(transport, target, 'GET', now, auth.token);
        if (result.status === 401 || result.status === 403) {
          state.token = null;
          await save(state);
          return fallback('authentication_unavailable');
        }
        if (result.status === 429) {
          state.dataBlockedUntil = Math.max(result.retryAt ?? 0, readAt + refresh);
          await save(state);
          return fallback('read_cooldown');
        }
        if (result.status !== 200) return fallback('source_unavailable');

        try {
          const cached = { fetchedAt: now(), reports: reportPayload(result.data, code) };
          state.cache = cached;
          await save(state);
          lastCache = cached;
          return response('fresh', cached);
        } catch {
          return fallback('source_unavailable');
        }
      });
    } catch {
      return fallback('local_unavailable');
    }
  }

  return function getMagma() {
    if (!pending) pending = read().finally(() => { pending = null; });
    return pending;
  };
}

const processQueues = new Map();

function serializeStore(store, queueKey) {
  if (!queueKey) return store;
  return {
    run(action) {
      const prev = processQueues.get(queueKey) ?? Promise.resolve();
      const next = prev.catch(() => {}).then(() => store.run(action));
      processQueues.set(queueKey, next);
      return next;
    },
  };
}

export function createMagmaV2Client({ appId, secret, defaultCode = null, store, transport = fetch, now = Date.now }) {
  if (!plainCredential(appId) || !plainCredential(secret)) {
    throw new Error('Konfigurasi MAGMA tidak lengkap.');
  }
  const bearer = vault(appId, secret);
  let instanceQueue = Promise.resolve();
  const safeStore = {
    run(action) {
      const next = instanceQueue.catch(() => {}).then(() => store.run(action));
      instanceQueue = next;
      return next;
    },
  };
  const varCache = new Map();
  const varPending = new Map();
  const visualCache = new Map();
  const visualPending = new Map();
  const visualImgCache = new Map();
  let listCache = null;
  let listPending = null;
  let hazardCache = null;
  let hazardPending = null;

  async function authedGet(pathname) {
    let gate;
    try {
      gate = await safeStore.run(async (state, save) => {
        const clock = now();
        if (state.dataBlockedUntil > clock) return { ok: false, reason: 'read_cooldown' };
        const auth = await ensureBearerToken(state, save, clock, { appId, secret, bearer, transport, now });
        if (!auth.token) return { ok: false, reason: auth.reason };
        return { ok: true, token: auth.token };
      });
    } catch {
      return { ok: false, reason: 'local_unavailable' };
    }
    if (!gate.ok) return gate;

    const result = await request(transport, new URL(pathname, origin), 'GET', now, gate.token);
    if (result.status === 401 || result.status === 403) {
      await safeStore.run(async (state, save) => {
        state.token = null;
        await save(state);
      }).catch(() => {});
      return { ok: false, reason: 'authentication_unavailable' };
    }
    if (result.status === 429) {
      await safeStore.run(async (state, save) => {
        state.dataBlockedUntil = Math.max(result.retryAt ?? 0, now() + refresh);
        await save(state);
      }).catch(() => {});
      return { ok: false, reason: 'read_cooldown' };
    }
    if (result.status !== 200) return { ok: false, reason: 'source_unavailable' };
    return { ok: true, data: result.data };
  }

  async function readVolcanoVar(targetCode) {
    if (!volcanoCode(targetCode)) return disabledMagma('configuration_incomplete');
    const existing = varCache.get(targetCode) ?? null;
    const clock = now();
    if (existing && clock >= existing.fetchedAt && clock - existing.fetchedAt < refresh) {
      return response('fresh', existing);
    }
    const res = await authedGet('/data/api/v2/volcano/var/' + targetCode);
    if (!res.ok) return response(existing ? 'stale' : 'unavailable', existing, res.reason);
    try {
      const cached = { fetchedAt: now(), reports: reportPayload(res.data, targetCode) };
      varCache.set(targetCode, cached);
      return response('fresh', cached);
    } catch {
      return response(existing ? 'stale' : 'unavailable', existing, 'source_unavailable');
    }
  }

  async function readVolcanoList() {
    const clock = now();
    if (listCache && clock >= listCache.fetchedAt && clock - listCache.fetchedAt < 6 * hour) {
      return { mode: 'magma', status: 'fresh', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: new Date(listCache.fetchedAt).toISOString(), expiresAt: new Date(listCache.fetchedAt + 6 * hour).toISOString(), volcanoes: listCache.volcanoes, reason: null };
    }
    const res = await authedGet('/data/api/v2/volcano/list');
    if (!res.ok || !Array.isArray(res.data)) {
      return { mode: 'magma', status: listCache ? 'stale' : 'unavailable', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: listCache ? new Date(listCache.fetchedAt).toISOString() : null, expiresAt: listCache ? new Date(listCache.fetchedAt + 6 * hour).toISOString() : null, volcanoes: listCache?.volcanoes ?? [], reason: res.reason ?? 'source_unavailable' };
    }
    const volcanoes = res.data
      .filter(v => v && volcanoCode(v.ga_code) && plainName(v.ga_nama_gapi) && Number.isSafeInteger(v.ga_status))
      .map(v => ({
        code: v.ga_code,
        name: v.ga_nama_gapi.trim(),
        regency: cleanPlain(v.ga_kab_gapi, 120),
        province: cleanPlain(v.ga_prov_gapi, 120),
        status: v.ga_status,
        elevation: Number.isFinite(v.ga_elev_gapi) ? v.ga_elev_gapi : null,
        lat: Number.isFinite(v.ga_lat_gapi) ? v.ga_lat_gapi : null,
        lng: Number.isFinite(v.ga_lon_gapi) ? v.ga_lon_gapi : null,
        sinceDate: dateOnly(v.since?.date) ? v.since.date : null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'id'));
    listCache = { fetchedAt: now(), volcanoes };
    return { mode: 'magma', status: 'fresh', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: new Date(listCache.fetchedAt).toISOString(), expiresAt: new Date(listCache.fetchedAt + 6 * hour).toISOString(), volcanoes, reason: null };
  }

  async function readCrossHazards() {
    const clock = now();
    const ttl = 15 * minute;
    if (hazardCache && clock >= hazardCache.fetchedAt && clock - hazardCache.fetchedAt < ttl) {
      return { mode: 'magma', status: 'fresh', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: new Date(hazardCache.fetchedAt).toISOString(), expiresAt: new Date(hazardCache.fetchedAt + ttl).toISOString(), ...hazardCache.data, reason: null };
    }
    const [volcDash, landRes, eqRes] = await Promise.all([
      authedGet('/data/api/v2/geohazard-dashboard/gunung-api'),
      authedGet('/data/api/v2/ground-movement/latest'),
      authedGet('/data/api/v2/earthquake-tsunami/latest'),
    ]);
    if (!volcDash.ok && !landRes.ok && !eqRes.ok) {
      return { mode: 'magma', status: hazardCache ? 'stale' : 'unavailable', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: hazardCache ? new Date(hazardCache.fetchedAt).toISOString() : null, expiresAt: hazardCache ? new Date(hazardCache.fetchedAt + ttl).toISOString() : null, ...(hazardCache?.data ?? { volcanoLevels: [], groundMovement: null, earthquake: null }), reason: volcDash.reason ?? 'source_unavailable' };
    }
    const volcanoLevels = volcDash.ok && Array.isArray(volcDash.data?.latest)
      ? volcDash.data.latest
          .filter(item => item && Number.isSafeInteger(item.level) && typeof item.status === 'string' && Number.isSafeInteger(item.jumlah))
          .map(item => ({
            level: item.level,
            status: cleanPlain(item.status, 60),
            count: item.jumlah,
            volcanoes: Array.isArray(item.daftar_gunungapi) ? item.daftar_gunungapi.map(n => cleanPlain(n, 80)).filter(Boolean).slice(0, 60) : [],
          }))
      : (hazardCache?.data?.volcanoLevels ?? []);
    const gmLap = landRes.ok ? landRes.data?.data?.laporan : null;
    const groundMovement = gmLap && typeof gmLap.judul === 'string'
      ? {
          id: cleanPlain(gmLap.id, 80),
          title: cleanPlain(gmLap.judul, 240),
          datetime: cleanPlain(gmLap.local_datetime, 40),
          reporter: cleanPlain(gmLap.pelapor, 120),
          summary: cleanPlain(gmLap.deskripsi, 360),
          url: officialLink(landRes.data?.data?.share?.url ?? gmLap.url),
        }
      : (hazardCache?.data?.groundMovement ?? null);
    const eqData = eqRes.ok ? eqRes.data?.data : null;
    const earthquake = eqData && typeof eqData.judul === 'string'
      ? {
          id: cleanPlain(eqData.id, 80),
          title: cleanPlain(eqData.judul, 240),
          datetime: cleanPlain(eqData.local_datetime, 40),
          magnitude: Number.isFinite(eqData.magnitude) ? eqData.magnitude : null,
          depthKm: Number.isFinite(eqData.kedalaman) ? eqData.kedalaman : null,
          location: cleanPlain(eqData.lokasi, 220),
          nearestCity: cleanPlain(eqData.kota_terdekat, 140),
          intensity: cleanPlain(eqData.intensitas, 60),
          tsunamiPotential: typeof eqData.berpotensi_tsunami === 'boolean' ? eqData.berpotensi_tsunami : null,
          summary: cleanPlain(eqData.deskripsi, 360),
          recommendation: cleanPlain(eqData.rekomendasi, 420),
          url: officialLink(eqData.share?.url ?? eqData.url),
        }
      : (hazardCache?.data?.earthquake ?? null);
    hazardCache = { fetchedAt: now(), data: { volcanoLevels, groundMovement, earthquake } };
    return { mode: 'magma', status: 'fresh', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: new Date(hazardCache.fetchedAt).toISOString(), expiresAt: new Date(hazardCache.fetchedAt + ttl).toISOString(), ...hazardCache.data, reason: null };
  }

  async function readVolcanoVisual(targetCode) {
    const key = volcanoCode(targetCode) ? targetCode : 'ALL';
    const existing = visualCache.get(key) ?? null;
    const ttl = 2 * minute;
    const clock = now();
    if (existing && clock >= existing.fetchedAt && clock - existing.fetchedAt < ttl) {
      return { mode: 'magma', status: 'fresh', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: new Date(existing.fetchedAt).toISOString(), expiresAt: new Date(existing.fetchedAt + ttl).toISOString(), cameras: existing.cameras, reason: null };
    }
    const qs = key === 'ALL' ? 'page=0&size=12' : `volcano_code=${key}&page=0&size=12`;
    const res = await authedGet('/data/api/v2/volcano/visual?' + qs);
    const list = res.ok && Array.isArray(res.data?.data?.data) ? res.data.data.data : null;
    if (!list) {
      return { mode: 'magma', status: existing ? 'stale' : 'unavailable', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: existing ? new Date(existing.fetchedAt).toISOString() : null, expiresAt: existing ? new Date(existing.fetchedAt + ttl).toISOString() : null, cameras: existing?.cameras ?? [], reason: res.reason ?? 'source_unavailable' };
    }
    const cameras = list
      .filter(c => c && typeof c.id === 'string' && plainName(c.volcano_name) && Array.isArray(c.urls))
      .map(c => {
        const imageUrls = c.urls.map(officialVisualImageLink).filter(Boolean);
        return {
          id: cleanPlain(c.id, 60),
          code: volcanoCode(c.volcano_code) ? c.volcano_code : key,
          name: cleanPlain(c.volcano_name, 120),
          station: cleanPlain(c.station, 40) ?? '-',
          sensor: cleanPlain(c.sensor, 32) ?? 'CCTV',
          capturedAt: cleanPlain(c.captured_at, 40),
          imageUrl: imageUrls[0] ?? null,
        };
      })
      .filter(c => c.imageUrl)
      .slice(0, 12);
    const next = { fetchedAt: now(), cameras };
    if (visualCache.size >= 24) {
      const oldest = visualCache.keys().next().value;
      if (oldest) visualCache.delete(oldest);
    }
    visualCache.set(key, next);
    return { mode: 'magma', status: 'fresh', source: MAGMA_SOURCE, sourceUrl: portal, disclaimer, fetchedAt: new Date(next.fetchedAt).toISOString(), expiresAt: new Date(next.fetchedAt + ttl).toISOString(), cameras, reason: null };
  }

  async function fetchVisualImage(rawUrl) {
    const safeUrl = officialVisualImageLink(rawUrl);
    if (!safeUrl) return { ok: false, status: 400 };
    const existing = visualImgCache.get(safeUrl);
    const clock = now();
    if (existing && clock >= existing.fetchedAt && clock - existing.fetchedAt < 2 * minute) {
      return { ok: true, contentType: existing.contentType, buffer: existing.buffer };
    }
    let token = null;
    try {
      const gate = await safeStore.run(async (state, save) => {
        const auth = await ensureBearerToken(state, save, now(), { appId, secret, bearer, transport, now });
        return auth.token;
      });
      token = gate;
    } catch { /* Fallback unauthenticated fetch for public camera images. */ }

    const headers = { Accept: 'image/*' };
    if (token) headers.Authorization = 'Bearer ' + token;
    try {
      const res = await transport(new URL(safeUrl), {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
        cache: 'no-store',
      });
      const ct = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!res.ok || !['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(ct)) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, status: 503 };
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of res.body ?? []) {
        bytes += chunk.length;
        if (bytes > 3_000_000) {
          await res.body?.cancel().catch(() => {});
          return { ok: false, status: 502 };
        }
        chunks.push(chunk);
      }
      const buffer = Buffer.concat(chunks);
      if (visualImgCache.size >= 24) {
        const oldest = visualImgCache.keys().next().value;
        if (oldest) visualImgCache.delete(oldest);
      }
      visualImgCache.set(safeUrl, { fetchedAt: now(), contentType: ct === 'image/jpg' ? 'image/jpeg' : ct, buffer });
      return { ok: true, contentType: ct === 'image/jpg' ? 'image/jpeg' : ct, buffer };
    } catch {
      return { ok: false, status: 503 };
    }
  }

  return {
    enabled: true,
    defaultCode: volcanoCode(defaultCode) ? defaultCode : null,
    getVolcanoVar(targetCode) {
      if (!varPending.has(targetCode)) {
        const p = readVolcanoVar(targetCode).finally(() => varPending.delete(targetCode));
        varPending.set(targetCode, p);
      }
      return varPending.get(targetCode);
    },
    getVolcanoList() {
      if (!listPending) listPending = readVolcanoList().finally(() => { listPending = null; });
      return listPending;
    },
    getCrossHazards() {
      if (!hazardPending) hazardPending = readCrossHazards().finally(() => { hazardPending = null; });
      return hazardPending;
    },
    getVolcanoVisual(targetCode = 'ALL') {
      const key = volcanoCode(targetCode) ? targetCode : 'ALL';
      if (!visualPending.has(key)) {
        const p = readVolcanoVisual(key).finally(() => visualPending.delete(key));
        visualPending.set(key, p);
      }
      return visualPending.get(key);
    },
    getVisualImage(rawUrl) {
      return fetchVisualImage(rawUrl);
    },
  };
}

export function configureMagma(env = process.env) {
  if (env.MAGMA_ENABLED !== 'true') return async () => disabledMagma();
  const { MAGMA_APP_ID: appId, MAGMA_SECRET_KEY: secret } = env;
  const code = canonicalVolcanoCode(env.MAGMA_VOLCANO_CODE);
  if (!plainCredential(appId) || !plainCredential(secret) || !volcanoCode(code)) {
    return async () => disabledMagma('configuration_incomplete');
  }
  const teamKey = createHash('sha256').update(appId).digest('hex');
  const store = serializeStore(createMagmaStateStore(join(homedir(), '.sambungdesa-magma'), teamKey), teamKey);
  return createMagmaReader({ appId, secret, code, store });
}

export function configureMagmaV2(env = process.env, sharedStore = null) {
  if (env.MAGMA_ENABLED !== 'true') {
    return {
      enabled: false,
      defaultCode: null,
      getVolcanoVar: async () => disabledMagma(),
      getVolcanoList: async () => ({ ...disabledMagma(), volcanoes: [] }),
      getCrossHazards: async () => ({ ...disabledMagma(), volcanoLevels: [], groundMovement: null, earthquake: null }),
      getVolcanoVisual: async () => ({ ...disabledMagma(), cameras: [] }),
      getVisualImage: async () => ({ ok: false, status: 503 }),
    };
  }
  const { MAGMA_APP_ID: appId, MAGMA_SECRET_KEY: secret } = env;
  const code = canonicalVolcanoCode(env.MAGMA_VOLCANO_CODE);
  if (!plainCredential(appId) || !plainCredential(secret)) {
    return {
      enabled: false,
      defaultCode: null,
      getVolcanoVar: async () => disabledMagma('configuration_incomplete'),
      getVolcanoList: async () => ({ ...disabledMagma('configuration_incomplete'), volcanoes: [] }),
      getCrossHazards: async () => ({ ...disabledMagma('configuration_incomplete'), volcanoLevels: [], groundMovement: null, earthquake: null }),
      getVolcanoVisual: async () => ({ ...disabledMagma('configuration_incomplete'), cameras: [] }),
      getVisualImage: async () => ({ ok: false, status: 503 }),
    };
  }
  const teamKey = createHash('sha256').update(appId).digest('hex');
  const store = sharedStore ?? serializeStore(createMagmaStateStore(join(homedir(), '.sambungdesa-magma'), teamKey), teamKey);
  const client = createMagmaV2Client({ appId, secret, defaultCode: code, store });
  if (!sharedStore || !volcanoCode(code)) return client;
  const defaultVar = createMagmaReader({ appId, secret, code, store });
  return {
    ...client,
    getVolcanoVar(targetCode) {
      return targetCode === code ? defaultVar() : client.getVolcanoVar(targetCode);
    },
  };
}
