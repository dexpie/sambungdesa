export const MAGMA_SOURCE = 'MAGMA Indonesia, PVMBG';
const ORIGIN = 'https://vsi.esdm.go.id';
const PORTAL = 'https://magma.esdm.go.id/';
const DISCLAIMER = 'Sambung Desa bukan kanal peringatan resmi.';
const OFFICIAL_HOSTS = new Set(['vsi.esdm.go.id', 'magma.esdm.go.id', 'magma.vsi.esdm.go.id']);
const FEED_TTL = 5 * 60_000;
const LOCATION_TTL = 15 * 60_000;
const ERROR_COOLDOWN = 15_000;
const MAX_XML_BYTES = 256_000;
const MAX_JSON_BYTES = 256_000;
const MAX_WMS_BYTES = 1_000_000;
const WMS_TTL = 5 * 60_000;

export function parseWmsParams(searchParams) {
  if (!searchParams) return null;
  const layers = String(searchParams.get('layers') ?? '').trim();
  if (!/^(?:pmbgi|stakeholder_pvmbg):[A-Za-z0-9_-]{1,64}$/.test(layers)) return null;
  const bboxRaw = String(searchParams.get('bbox') ?? '').trim();
  const bboxParts = bboxRaw.split(',');
  if (bboxParts.length !== 4 || bboxParts.some(p => !/^-?\d+(?:\.\d+)?$/.test(p.trim()))) return null;
  const bboxNums = bboxParts.map(Number);
  if (!bboxNums.every(n => Number.isFinite(n) && Math.abs(n) <= 2.5e7)) return null;
  const width = Number(searchParams.get('width') ?? '256');
  const height = Number(searchParams.get('height') ?? '256');
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 64 || width > 512 || height < 64 || height > 512) {
    return null;
  }
  const srs = String(searchParams.get('srs') ?? 'EPSG:3857').trim().toUpperCase();
  if (srs !== 'EPSG:3857' && srs !== 'EPSG:4326') return null;
  return {
    layers,
    bbox: bboxNums.join(','),
    width: String(width),
    height: String(height),
    srs,
    styles: '',
    format: 'image/png',
    transparent: 'true',
    version: '1.1.1',
    tiled: 'true',
  };
}

export function officialLink(value) {
  if (typeof value !== 'string' || value.length > 1024) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && OFFICIAL_HOSTS.has(url.hostname) &&
        !url.username && !url.password && !url.port) return url.href;
  } catch { /* Reject malformed or non-official links. */ }
  return null;
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0?39;/g, "'")
    .replace(/&deg;/g, '°')
    .replace(/&ndash;/g, '-')
    .replace(/&mdash;/g, ' - ')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isSafeInteger(code) && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isSafeInteger(code) && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function cleanText(value, maxLen = 400) {
  if (typeof value !== 'string') return '';
  const stripped = decodeEntities(value).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return stripped.length > maxLen ? stripped.slice(0, maxLen - 1).trimEnd() + '…' : stripped;
}

function tagText(block, tagName) {
  const match = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i').exec(block);
  return match ? match[1] : '';
}

function splitCapTitle(rawTitle) {
  const parts = rawTitle.split(/\s*[\u2014\u2013]\s*/).map(s => s.trim()).filter(Boolean);
  if (parts.length >= 3) {
    return { volcano: parts[0], eventLabel: parts[1], officialStatusText: parts.slice(2).join(' - ') };
  }
  if (parts.length === 2) {
    return { volcano: parts[0], eventLabel: parts[1], officialStatusText: '' };
  }
  return { volcano: rawTitle, eventLabel: 'Peringatan MAGMA', officialStatusText: '' };
}

export function parseCapFeed(xml, limit = 5) {
  if (typeof xml !== 'string' || !xml.includes('<feed')) {
    throw new Error('Format feed CAP tidak dikenali.');
  }
  const feedUpdatedRaw = cleanText(tagText(xml.split('<entry')[0], 'updated'), 40);
  const feedUpdatedAt = Number.isFinite(Date.parse(feedUpdatedRaw)) ? new Date(feedUpdatedRaw).toISOString() : null;
  const entries = [];
  const entryRegex = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = entryRegex.exec(xml)) !== null && entries.length < limit) {
    const block = match[1];
    const id = cleanText(tagText(block, 'id'), 160);
    const titleRaw = cleanText(tagText(block, 'title'), 200);
    const updatedRaw = cleanText(tagText(block, 'updated'), 40);
    const summary = cleanText(tagText(block, 'summary'), 420);
    const linkMatch = /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/i.exec(block);
    const link = officialLink(linkMatch ? decodeEntities(linkMatch[1]) : null);
    if (!id || !titleRaw || !Number.isFinite(Date.parse(updatedRaw))) continue;
    const { volcano, eventLabel, officialStatusText } = splitCapTitle(titleRaw);
    const kind = id.includes(':vona:') ? 'VONA' : id.includes(':ven:') ? 'VEN' : 'CAP';
    entries.push({
      id,
      kind,
      volcano,
      eventLabel,
      officialStatusText,
      updatedAt: new Date(updatedRaw).toISOString(),
      summary,
      link,
    });
  }
  if (!entries.length) throw new Error('Feed CAP tidak memuat entri.');
  return { feedUpdatedAt, entries };
}

export function parseCoordinate(latRaw, lngRaw) {
  if (typeof latRaw !== 'string' || typeof lngRaw !== 'string') return null;
  if (!/^-?\d{1,3}(?:\.\d{1,7})?$/.test(latRaw.trim()) || !/^-?\d{1,3}(?:\.\d{1,7})?$/.test(lngRaw.trim())) {
    return null;
  }
  const lat = Number(latRaw.trim());
  const lng = Number(lngRaw.trim());
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -11.5 || lat > 6.5 || lng < 94.5 || lng > 141.5) return null;
  return { lat: Number(lat.toFixed(4)), lng: Number(lng.toFixed(4)) };
}

export function parseCapDetailId(kind, id) {
  if (kind === 'ven' && typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return { kind: 'ven', id: id.toLowerCase(), path: `/data/api/public/cap/ven/${id.toLowerCase()}` };
  }
  if (kind === 'vona' && typeof id === 'string' && /^[A-Z0-9]{4,32}$/.test(id)) {
    return { kind: 'vona', id, path: `/data/api/public/cap/vona/${id}` };
  }
  return null;
}

export function parseCapAlertXml(xml) {
  if (typeof xml !== 'string' || !xml.includes('<alert')) {
    throw new Error('Format detail CAP tidak dikenali.');
  }
  const headline = cleanText(tagText(xml, 'headline'), 220);
  const description = cleanText(tagText(xml, 'description'), 600);
  const rawInstruction = decodeEntities(tagText(xml, 'instruction'))
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .slice(0, 8)
    .join('\n');
  const instruction = rawInstruction.length > 1600 ? rawInstruction.slice(0, 1599).trimEnd() + '…' : rawInstruction;
  const webUrl = officialLink(cleanText(tagText(xml, 'web'), 1024));
  const areaDesc = cleanText(tagText(xml, 'areaDesc'), 180);
  const effectiveRaw = cleanText(tagText(xml, 'effective'), 40);
  const expiresRaw = cleanText(tagText(xml, 'expires'), 40);
  const effectiveAt = Number.isFinite(Date.parse(effectiveRaw)) ? new Date(effectiveRaw).toISOString() : null;
  const expiresAt = Number.isFinite(Date.parse(expiresRaw)) ? new Date(expiresRaw).toISOString() : null;

  const parameters = {};
  const paramRegex = /<parameter>[\s\S]*?<valueName>([^<]+)<\/valueName>[\s\S]*?<value>([^<]*)<\/value>[\s\S]*?<\/parameter>/gi;
  let pm;
  while ((pm = paramRegex.exec(xml)) !== null && Object.keys(parameters).length < 12) {
    const k = cleanText(pm[1], 60);
    const v = cleanText(pm[2], 140);
    if (k && v) parameters[k] = v;
  }

  const polygons = [];
  const polyRegex = /<polygon>([\s\S]*?)<\/polygon>/gi;
  let ym;
  while ((ym = polyRegex.exec(xml)) !== null && polygons.length < 4) {
    const pts = ym[1]
      .trim()
      .split(/\s+/)
      .map(pair => {
        const [la, ln] = pair.split(',').map(Number);
        return Number.isFinite(la) && Number.isFinite(ln) && la >= -11.5 && la <= 6.5 && ln >= 94.5 && ln <= 141.5
          ? [Number(la.toFixed(4)), Number(ln.toFixed(4))]
          : null;
      })
      .filter(Boolean);
    if (pts.length >= 3) polygons.push(pts.slice(0, 48));
  }

  let center = null;
  if (polygons.length) {
    const flat = polygons[0];
    const sum = flat.reduce((acc, [la, ln]) => [acc[0] + la, acc[1] + ln], [0, 0]);
    center = { lat: Number((sum[0] / flat.length).toFixed(4)), lng: Number((sum[1] / flat.length).toFixed(4)) };
  } else {
    const circ = cleanText(tagText(xml, 'circle'), 80);
    const cm = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(circ);
    if (cm) {
      const la = Number(cm[1]), ln = Number(cm[2]);
      if (Number.isFinite(la) && Number.isFinite(ln)) center = { lat: Number(la.toFixed(4)), lng: Number(ln.toFixed(4)) };
    }
  }

  return { headline, description, instruction, webUrl, areaDesc, effectiveAt, expiresAt, parameters, polygons, center };
}

export function parseLocationPayload(payload) {
  if (!payload || payload.success !== true || !payload.data || typeof payload.data !== 'object') {
    throw new Error('Respons zona bahaya tidak valid.');
  }
  const d = payload.data;
  const area = {
    provinsi: cleanText(d.provinsi, 120) || null,
    kabKota: cleanText(d.kab_kota, 120) || null,
  };
  const volcano = d.volcano && typeof d.volcano === 'object' ? {
    name: cleanText(d.volcano.namobj, 120) || null,
    krbLevel: Number.isSafeInteger(d.volcano.indga) ? d.volcano.indga : null,
    remark: cleanText(d.volcano.remark, 320) || null,
  } : null;
  const volcanoAdvisory = d.volcano_advisory && typeof d.volcano_advisory === 'object' ? {
    name: cleanText(d.volcano_advisory.namobj, 120) || null,
    remark: cleanText(d.volcano_advisory.remark, 360) || null,
  } : null;
  const groundMovement = d.ground_movement && typeof d.ground_movement === 'object' ? {
    level: cleanText(d.ground_movement.unsur, 60) || null,
    description: cleanText(d.ground_movement.keterangan, 360) || null,
    region: cleanText(d.ground_movement.wilayah, 100) || null,
    zone: cleanText(d.ground_movement.zona, 40) || null,
  } : null;
  const earthquake = d.earthquake && typeof d.earthquake === 'object' ? {
    className: cleanText(d.earthquake.kelas, 120) || null,
    description: cleanText(d.earthquake.namobj, 320) || null,
  } : null;
  const tsunami = d.tsunami && typeof d.tsunami === 'object' ? {
    level: cleanText(d.tsunami.unsur, 80) || null,
    region: cleanText(d.tsunami.wilayah, 120) || null,
    year: cleanText(String(d.tsunami.tahun ?? ''), 20) || null,
  } : null;
  return {
    area,
    hazards: { volcano, volcanoAdvisory, groundMovement, earthquake, tsunami },
  };
}

async function readBoundedText(transport, target, accept, maxBytes) {
  const res = await transport(target, {
    method: 'GET',
    headers: { Accept: accept },
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
    cache: 'no-store',
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, text: null };
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of res.body ?? []) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error('Respons MAGMA terlalu besar.');
    }
    chunks.push(chunk);
  }
  return { status: res.status, text: Buffer.concat(chunks).toString('utf8') };
}

export function createPublicMagmaService({ transport = fetch, now = Date.now } = {}) {
  let feedCache = null;
  let feedLastAttempt = 0;
  let feedPending = null;

  const locationCache = new Map();
  const locationAttemptAt = new Map();
  let locationWindow = [];
  const locationPending = new Map();

  const detailCache = new Map();
  const detailPending = new Map();
  const wmsCache = new Map();
  let layersCache = null;

  function buildFeedResponse(status, cache, reason = null) {
    return {
      mode: 'magma-public',
      source: MAGMA_SOURCE,
      sourceUrl: PORTAL,
      disclaimer: DISCLAIMER,
      status,
      fetchedAt: cache ? new Date(cache.fetchedAt).toISOString() : null,
      expiresAt: cache ? new Date(cache.fetchedAt + FEED_TTL).toISOString() : null,
      feedUpdatedAt: cache?.feedUpdatedAt ?? null,
      entries: cache?.entries ?? [],
      reason,
    };
  }

  function buildLocationResponse(status, coords, cache, reason = null) {
    return {
      mode: 'magma-public',
      source: MAGMA_SOURCE,
      sourceUrl: PORTAL,
      disclaimer: DISCLAIMER,
      status,
      coordinates: coords,
      fetchedAt: cache ? new Date(cache.fetchedAt).toISOString() : null,
      expiresAt: cache ? new Date(cache.fetchedAt + LOCATION_TTL).toISOString() : null,
      area: cache?.area ?? null,
      hazards: cache?.hazards ?? null,
      reason,
    };
  }

  async function refreshFeed() {
    const clock = now();
    if (feedCache && clock >= feedCache.fetchedAt && clock - feedCache.fetchedAt < FEED_TTL) {
      return buildFeedResponse('fresh', feedCache);
    }
    if (feedLastAttempt && clock - feedLastAttempt < ERROR_COOLDOWN) {
      return buildFeedResponse(feedCache ? 'stale' : 'unavailable', feedCache, 'read_cooldown');
    }
    feedLastAttempt = clock;
    try {
      const { status, text } = await readBoundedText(
        transport,
        new URL('/data/api/public/cap/feed', ORIGIN),
        'application/atom+xml, application/xml, text/xml',
        MAX_XML_BYTES,
      );
      if (status !== 200 || !text) {
        return buildFeedResponse(feedCache ? 'stale' : 'unavailable', feedCache, 'source_unavailable');
      }
      const parsed = parseCapFeed(text);
      feedCache = { fetchedAt: now(), ...parsed };
      return buildFeedResponse('fresh', feedCache);
    } catch {
      return buildFeedResponse(feedCache ? 'stale' : 'unavailable', feedCache, 'source_unavailable');
    }
  }

  async function refreshLocation(coords) {
    const key = `${coords.lat.toFixed(4)},${coords.lng.toFixed(4)}`;
    const existing = locationCache.get(key);
    const clock = now();
    if (existing && clock >= existing.fetchedAt && clock - existing.fetchedAt < LOCATION_TTL) {
      return buildLocationResponse('fresh', coords, existing);
    }
    const lastKeyAttempt = locationAttemptAt.get(key) ?? 0;
    if (lastKeyAttempt && clock - lastKeyAttempt < 1200) {
      return buildLocationResponse(existing ? 'stale' : 'unavailable', coords, existing, 'read_cooldown');
    }
    locationWindow = locationWindow.filter(ts => clock - ts < 60_000);
    if (locationWindow.length >= 30) {
      return buildLocationResponse(existing ? 'stale' : 'unavailable', coords, existing, 'read_cooldown');
    }
    if (locationAttemptAt.size >= 64) {
      const oldestAttemptKey = locationAttemptAt.keys().next().value;
      if (oldestAttemptKey) locationAttemptAt.delete(oldestAttemptKey);
    }
    locationAttemptAt.set(key, clock);
    locationWindow.push(clock);
    try {
      const target = new URL('/data/api/public/geohazard/my-location', ORIGIN);
      target.searchParams.set('lat', String(coords.lat));
      target.searchParams.set('lng', String(coords.lng));
      const { status, text } = await readBoundedText(transport, target, 'application/json', MAX_JSON_BYTES);
      if (status === 429) {
        return buildLocationResponse(existing ? 'stale' : 'unavailable', coords, existing, 'read_cooldown');
      }
      if (status !== 200 || !text) {
        return buildLocationResponse(existing ? 'stale' : 'unavailable', coords, existing, 'source_unavailable');
      }
      const parsed = parseLocationPayload(JSON.parse(text));
      const next = { fetchedAt: now(), ...parsed };
      if (locationCache.size >= 64) {
        const oldestKey = locationCache.keys().next().value;
        if (oldestKey) locationCache.delete(oldestKey);
      }
      locationCache.set(key, next);
      return buildLocationResponse('fresh', coords, next);
    } catch {
      return buildLocationResponse(existing ? 'stale' : 'unavailable', coords, existing, 'source_unavailable');
    }
  }

  return {
    getFeed() {
      if (!feedPending) feedPending = refreshFeed().finally(() => { feedPending = null; });
      return feedPending;
    },
    getLocation(coords) {
      const key = `${coords.lat.toFixed(4)},${coords.lng.toFixed(4)}`;
      if (!locationPending.has(key)) {
        const p = refreshLocation(coords).finally(() => { locationPending.delete(key); });
        locationPending.set(key, p);
      }
      return locationPending.get(key);
    },
    getCapDetail(spec) {
      const key = `${spec.kind}:${spec.id}`;
      const existing = detailCache.get(key);
      const clock = now();
      if (existing && clock >= existing.fetchedAt && clock - existing.fetchedAt < LOCATION_TTL) {
        return Promise.resolve({
          mode: 'magma-public', source: MAGMA_SOURCE, sourceUrl: PORTAL, disclaimer: DISCLAIMER,
          status: 'fresh', fetchedAt: new Date(existing.fetchedAt).toISOString(),
          expiresAt: new Date(existing.fetchedAt + LOCATION_TTL).toISOString(), detail: existing.detail, reason: null,
        });
      }
      if (!detailPending.has(key)) {
        const p = (async () => {
          try {
            const { status, text } = await readBoundedText(
              transport,
              new URL(spec.path, ORIGIN),
              'application/xml, text/xml',
              MAX_XML_BYTES,
            );
            if (status !== 200 || !text) {
              return {
                mode: 'magma-public', source: MAGMA_SOURCE, sourceUrl: PORTAL, disclaimer: DISCLAIMER,
                status: existing ? 'stale' : 'unavailable',
                fetchedAt: existing ? new Date(existing.fetchedAt).toISOString() : null,
                expiresAt: existing ? new Date(existing.fetchedAt + LOCATION_TTL).toISOString() : null,
                detail: existing?.detail ?? null, reason: 'source_unavailable',
              };
            }
            const detail = parseCapAlertXml(text);
            const next = { fetchedAt: now(), detail };
            if (detailCache.size >= 32) {
              const firstKey = detailCache.keys().next().value;
              if (firstKey) detailCache.delete(firstKey);
            }
            detailCache.set(key, next);
            return {
              mode: 'magma-public', source: MAGMA_SOURCE, sourceUrl: PORTAL, disclaimer: DISCLAIMER,
              status: 'fresh', fetchedAt: new Date(next.fetchedAt).toISOString(),
              expiresAt: new Date(next.fetchedAt + LOCATION_TTL).toISOString(),
              detail, reason: null,
            };
          } catch {
            return {
              mode: 'magma-public', source: MAGMA_SOURCE, sourceUrl: PORTAL, disclaimer: DISCLAIMER,
              status: existing ? 'stale' : 'unavailable',
              fetchedAt: existing ? new Date(existing.fetchedAt).toISOString() : null,
              expiresAt: existing ? new Date(existing.fetchedAt + LOCATION_TTL).toISOString() : null,
              detail: existing?.detail ?? null, reason: 'source_unavailable',
            };
          }
        })().finally(() => { detailPending.delete(key); });
        detailPending.set(key, p);
      }
      return detailPending.get(key);
    },
    async getWmsLayers() {
      const clock = now();
      if (layersCache && clock >= layersCache.fetchedAt && clock - layersCache.fetchedAt < 6 * 60 * 60_000) {
        return layersCache.data;
      }
      const fallback = {
        workspaces: ['pmbgi', 'stakeholder_pvmbg'],
        knownLayers: ['stakeholder_pvmbg:Jabar_Zonasi'],
      };
      try {
        const { status, text } = await readBoundedText(
          transport,
          new URL('/data/api/public/geohazard/map-layer/layers', ORIGIN),
          'application/json',
          MAX_JSON_BYTES,
        );
        if (status !== 200 || !text) return fallback;
        const parsed = JSON.parse(text);
        const ws = Array.isArray(parsed?.data?.workspaces)
          ? parsed.data.workspaces.filter(w => typeof w === 'string' && /^[a-z0-9_]{1,40}$/i.test(w))
          : fallback.workspaces;
        const extra = Array.isArray(parsed?.data?.layers)
          ? parsed.data.layers.filter(l => typeof l === 'string' && /^(?:pmbgi|stakeholder_pvmbg):[A-Za-z0-9_-]{1,64}$/.test(l))
          : [];
        const result = {
          workspaces: ws.length ? ws : fallback.workspaces,
          knownLayers: Array.from(new Set([...extra, 'stakeholder_pvmbg:Jabar_Zonasi'])),
        };
        layersCache = { fetchedAt: now(), data: result };
        return result;
      } catch {
        return fallback;
      }
    },
    async getWmsTile(params) {
      const cacheKey = `${params.layers}|${params.srs}|${params.width}x${params.height}|${params.bbox}`;
      const existing = wmsCache.get(cacheKey);
      const clock = now();
      if (existing && clock >= existing.fetchedAt && clock - existing.fetchedAt < WMS_TTL) {
        return { ok: true, contentType: existing.contentType, buffer: existing.buffer };
      }
      try {
        const target = new URL('/data/api/public/geohazard/map-layer/wms', ORIGIN);
        target.searchParams.set('service', 'WMS');
        target.searchParams.set('request', 'GetMap');
        target.searchParams.set('layers', params.layers);
        target.searchParams.set('styles', params.styles);
        target.searchParams.set('format', params.format);
        target.searchParams.set('transparent', params.transparent);
        target.searchParams.set('version', params.version);
        target.searchParams.set('tiled', params.tiled);
        target.searchParams.set('width', params.width);
        target.searchParams.set('height', params.height);
        target.searchParams.set('srs', params.srs);
        target.searchParams.set('bbox', params.bbox);

        const res = await transport(target, {
          method: 'GET',
          headers: { Accept: 'image/png' },
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
          cache: 'no-store',
        });
        const ct = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        if (!res.ok || !ct.startsWith('image/png')) {
          await res.body?.cancel().catch(() => {});
          return { ok: false, status: 503 };
        }
        const chunks = [];
        let bytes = 0;
        for await (const chunk of res.body ?? []) {
          bytes += chunk.length;
          if (bytes > MAX_WMS_BYTES) {
            await res.body?.cancel().catch(() => {});
            return { ok: false, status: 502 };
          }
          chunks.push(chunk);
        }
        const buffer = Buffer.concat(chunks);
        if (wmsCache.size >= 96) {
          const oldest = wmsCache.keys().next().value;
          if (oldest) wmsCache.delete(oldest);
        }
        wmsCache.set(cacheKey, { fetchedAt: now(), contentType: 'image/png', buffer });
        return { ok: true, contentType: 'image/png', buffer };
      } catch {
        return { ok: false, status: 503 };
      }
    },
  };
}
