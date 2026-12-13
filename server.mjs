import {invitations} from './invites.mjs';
import {randomUUID} from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BULLETINS, publishB, acknowledge } from './public/domain.mjs';
import { configureMagma, configureMagmaV2, disabledMagma, unavailableMagma } from './magma.mjs';
import { createPublicMagmaService, MAGMA_SOURCE, parseCapDetailId, parseCoordinate, parseWmsParams } from './magma-public.mjs';
import { createMagmaTraining } from './magma-training.mjs';
import {
  PRESET_CLUSTERS,
  buildDashboard,
  classifyHazardPriority,
  initialPoskoSession,
  isIsoStamp,
  parseImpactInput,
  slugifyDusunId,
  validateSession,
} from './posko-store.mjs';

const files = new Map([
  ['/jakarta.woff2',['jakarta.woff2','font/woff2']],
  ['/desa.svg',['desa.svg','image/svg+xml']],
  ['/domain.mjs',['domain.mjs','text/javascript']],
  ['/qrcode.mjs',['qrcode.mjs','text/javascript']],
  ['/terima.html',['terima.html','text/html']],
  ['/terima.mjs',['terima.mjs','text/javascript']],
  ['/', ['index.html', 'text/html']],
  ['/app.mjs', ['app.mjs', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  ['/indonesia-map.mjs', ['indonesia-map.mjs', 'text/javascript']],
  ['/volcano-sim.mjs', ['volcano-sim.mjs', 'text/javascript']],
  ['/volcano-3d.mjs', ['volcano-3d.mjs', 'text/javascript']],
  ['/vendor/three/three.module.js', ['vendor/three/three.module.js', 'text/javascript']],
  ['/vendor/three/three.core.js', ['vendor/three/three.core.js', 'text/javascript']],
  ['/vendor/three/OrbitControls.js', ['vendor/three/OrbitControls.js', 'text/javascript']],
  ['/vendor/leaflet/leaflet.js', ['vendor/leaflet/leaflet.js', 'text/javascript']],
  ['/vendor/leaflet/leaflet.css', ['vendor/leaflet/leaflet.css', 'text/css']],
  ['/vendor/leaflet/images/layers.png', ['vendor/leaflet/images/layers.png', 'image/png']],
  ['/vendor/leaflet/images/layers-2x.png', ['vendor/leaflet/images/layers-2x.png', 'image/png']],
  ['/vendor/leaflet/images/marker-icon.png', ['vendor/leaflet/images/marker-icon.png', 'image/png']],
  ['/vendor/leaflet/images/marker-icon-2x.png', ['vendor/leaflet/images/marker-icon-2x.png', 'image/png']],
  ['/vendor/leaflet/images/marker-shadow.png', ['vendor/leaflet/images/marker-shadow.png', 'image/png']],
]);

const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

function json(res, status, data, extra = {}) {
  res.writeHead(status, { ...headers, ...extra, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function body(req) {
  const mediaType = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') throw new Error('Permintaan harus berupa JSON.');
  if (req.body !== undefined) {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString() : typeof req.body==='string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw)>4096) throw new Error('Permintaan terlalu besar.');
    const parsed=JSON.parse(raw);
    if(!parsed || typeof parsed!=='object' || Array.isArray(parsed))throw new Error('Format tidak valid.');
    return parsed;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new Error('Permintaan terlalu besar.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Format tidak valid.');
  return data;
}

function localRequest(req) {
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(req.headers.host ?? '') &&
    !req.headers.forwarded &&
    !req.headers['x-forwarded-for'] &&
    (!req.headers.origin || req.headers.origin === 'http://' + req.headers.host)
  );
}

async function readSavedState(stateFile) {
  if (!stateFile) return initialPoskoSession();
  try {
    const raw = JSON.parse(await readFile(stateFile, 'utf8'));
    return validateSession(raw);
  } catch {
    return initialPoskoSession();
  }
}

async function writeSavedState(stateFile, session) {
  if (!stateFile) return;
  try {
    await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });
    const tmp = stateFile + '.tmp';
    await writeFile(tmp, JSON.stringify(session), { mode: 0o600 });
    await rename(tmp, stateFile);
  } catch {
    /* Keep in-memory state if local disk write fails. */
  }
}

function acknowledgeForSession(session, dusunId, version, at) {
  if (!session.dusun.some(d => d.id === dusunId)) throw new RangeError('Dusun tidak dikenal.');
  if (!session.bulletins.some(b => b.id === version)) throw new RangeError('Versi buletin tidak dikenal.');
  if (version === 'B' && session.state.active !== 'B') throw new RangeError('Buletin B belum terbit.');
  if (!isIsoStamp(at)) throw new TypeError('Waktu konfirmasi harus berupa tanggal ISO dengan zona waktu.');
  const receipts = session.state.acknowledgements[version];
  if (Object.hasOwn(receipts, dusunId)) return session.state;
  return {
    ...session.state,
    acknowledgements: {
      ...session.state.acknowledgements,
      [version]: { ...receipts, [dusunId]: at },
    },
  };
}

export function createApp({
  now = () => new Date().toISOString(),
  magma = async () => disabledMagma(),
  magmaV2 = {
    enabled: false,
    defaultCode: null,
    getVolcanoVar: async () => disabledMagma(),
    getVolcanoList: async () => ({ ...disabledMagma(), volcanoes: [] }),
    getCrossHazards: async () => ({ ...disabledMagma(), volcanoLevels: [], groundMovement: null, earthquake: null }),
    getVolcanoVisual: async () => ({ ...disabledMagma(), cameras: [] }),
    getVisualImage: async () => ({ ok: false, status: 503 }),
  },
  publicMagma = createPublicMagmaService(),
  stateFile = null,
  initialSavedState = null,
  hosted = null,
} = {}) {
  let session = initialSavedState ? validateSession(initialSavedState) : initialPoskoSession();
  let revision = hosted?.revision ?? 0;
  let epoch = hosted?.epoch ?? randomUUID();
  const links = invitations(hosted?.secret);
  const training = createMagmaTraining(now);
  const sseClients = new Set();

  const snapshot = () => ({
    state: session.state,
    revision,
    summary: buildDashboard(session),
    dusun: session.dusun,
    bulletins: session.bulletins,
    presetId: session.presetId,
    magmaReference: session.magmaReference,
    presets: Object.values(PRESET_CLUSTERS).map(p => ({ id: p.id, label: p.label })),
    mode: 'simulation',
    persistent: Boolean(stateFile || hosted),
  });

  function broadcastSimulation() {
    if (!sseClients.size) return;
    const frame = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
    for (const client of sseClients) {
      if (!client.writableEnded) client.write(frame);
    }
  }

  const httpServer = createServer(async (req, res) => {
    const url = req.url ?? '/';
    const path = url.split('?')[0];
    const method = req.method;

    if (!hosted && path.startsWith('/api/') && !localRequest(req)) {
      return json(res, 403, { error: 'Endpoint demo hanya tersedia dari perangkat lokal.' });
    }

    const admin = !hosted || req.headers.authorization === 'Bearer ' + hosted.secret;
    if (path === '/api/access') return json(res,200,{admin,hosted:Boolean(hosted)});
    if (hosted && path === '/api/simulation/events') return json(res,404,{});
    if (hosted && method === 'POST' && !admin && !['/api/simulation/ack','/api/receipt'].includes(path))
      return json(res,403,{error:'Hanya petugas posko yang dapat melakukan ini.'});
    if (path === '/api/receipt' && method === 'POST') {
      try {
        const claim = links.read((await body(req)).token,epoch);
        const d = session.dusun.find(item=>item.id===claim?.id);
        if (!d || claim.version!==session.state.active) return json(res,410,{error:'Minta QR terbaru dari posko.'});
        return json(res,200,{name:d.name, dusunId:d.id, bulletin:session.bulletins.find(b=>b.id===claim.version), received:Boolean(session.state.acknowledgements[claim.version][d.id])});
      } catch { return json(res,400,{error:'QR tidak valid.'}); }
    }
    if (path === '/api/magma/capabilities') {
      if (method !== 'GET') return json(res, 405, { error: 'Gunakan GET.' }, { Allow: 'GET' });
      return json(res, 200, { magmaV2Enabled: Boolean(magmaV2.enabled), defaultVolcanoCode: magmaV2.defaultCode ?? null });
    }

    if (path === '/api/magma/feed') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint feed MAGMA hanya baca.' }, { Allow: 'GET' });
      const feedParams = new URL(url, 'http://127.0.0.1').searchParams;
      if ([...feedParams].some(([name, value]) => name !== 'sdpath' || value !== 'magma/feed')) {
        return json(res, 400, { error: 'Parameter tidak diterima.' });
      }
      try {
        const result = await publicMagma.getFeed();
        return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, result);
      } catch {
        return json(res, 503, {
          mode: 'magma-public',
          source: MAGMA_SOURCE,
          sourceUrl: 'https://magma.esdm.go.id/',
          disclaimer: 'Sambung Desa bukan kanal peringatan resmi.',
          status: 'unavailable',
          fetchedAt: null,
          expiresAt: null,
          feedUpdatedAt: null,
          entries: [],
          reason: 'local_unavailable',
        });
      }
    }

    if (path === '/api/magma/cap-detail') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint detail CAP hanya baca.' }, { Allow: 'GET' });
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const spec = parseCapDetailId(parsedUrl.searchParams.get('kind'), parsedUrl.searchParams.get('id'));
      if (!spec) return json(res, 400, { error: 'Parameter detail CAP tidak valid.' });
      try {
        const result = await publicMagma.getCapDetail(spec);
        return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, result);
      } catch {
        return json(res, 503, {
          mode: 'magma-public',
          source: MAGMA_SOURCE,
          sourceUrl: 'https://magma.esdm.go.id/',
          disclaimer: 'Sambung Desa bukan kanal peringatan resmi.',
          status: 'unavailable',
          detail: null,
          reason: 'local_unavailable',
        });
      }
    }

    if (path === '/api/magma/location') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint lokasi MAGMA hanya baca.' }, { Allow: 'GET' });
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const coords = parseCoordinate(parsedUrl.searchParams.get('lat'), parsedUrl.searchParams.get('lng'));
      if (!coords) {
        return json(res, 400, { error: 'Koordinat tidak valid. Gunakan lat (-11.5..6.5) dan lng (94.5..141.5).' });
      }
      try {
        const result = await publicMagma.getLocation(coords);
        return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, result);
      } catch {
        return json(res, 503, {
          mode: 'magma-public',
          source: MAGMA_SOURCE,
          sourceUrl: 'https://magma.esdm.go.id/',
          disclaimer: 'Sambung Desa bukan kanal peringatan resmi.',
          status: 'unavailable',
          coordinates: coords,
          fetchedAt: null,
          expiresAt: null,
          area: null,
          hazards: null,
          reason: 'local_unavailable',
        });
      }
    }

    if (path === '/api/magma/volcano') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint MAGMA hanya baca.' }, { Allow: 'GET' });
      if (url.includes('?')) return json(res, 400, { error: 'Parameter tidak diterima.' });
      try {
        const result = await magma();
        training.observe(result);
        return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, {
          ...result,
          trainingReceipts: training.summary(),
        });
      } catch {
        const result = unavailableMagma();
        training.observe(result);
        return json(res, 503, { ...result, trainingReceipts: training.summary() });
      }
    }

    if (path === '/api/magma/var') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint MAGMA hanya baca.' }, { Allow: 'GET' });
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const code = parsedUrl.searchParams.get('code') ?? magmaV2.defaultCode ?? '';
      if (!/^[A-Z0-9]{2,10}$/.test(code)) return json(res, 400, { error: 'Kode gunung tidak valid.' });
      try {
        const result = await magmaV2.getVolcanoVar(code);
        training.observe(result);
        return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, {
          ...result,
          trainingReceipts: training.summary(),
        });
      } catch {
        const result = unavailableMagma();
        return json(res, 503, { ...result, trainingReceipts: training.summary() });
      }
    }

    if (path === '/api/magma/volcanoes') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint MAGMA hanya baca.' }, { Allow: 'GET' });
      if (url.includes('?')) return json(res, 400, { error: 'Parameter tidak diterima.' });
      const result = await magmaV2.getVolcanoList();
      return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, result);
    }

    if (path === '/api/magma/hazards') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint MAGMA hanya baca.' }, { Allow: 'GET' });
      if (url.includes('?')) return json(res, 400, { error: 'Parameter tidak diterima.' });
      const result = await magmaV2.getCrossHazards();
      return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, result);
    }

    if (path === '/api/magma/visual') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint visual MAGMA hanya baca.' }, { Allow: 'GET' });
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const code = (parsedUrl.searchParams.get('code') ?? 'ALL').trim().toUpperCase();
      if (code !== 'ALL' && !/^[A-Z0-9]{2,10}$/.test(code)) {
        return json(res, 400, { error: 'Kode gunung visual tidak valid.' });
      }
      const result = await (magmaV2.getVolcanoVisual?.(code) ?? Promise.resolve({ ...disabledMagma(), cameras: [] }));
      return json(res, result.status === 'fresh' || result.status === 'stale' ? 200 : 503, result);
    }

    if (path === '/api/magma/visual-image') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint gambar visual hanya baca.' }, { Allow: 'GET' });
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const rawUrl = parsedUrl.searchParams.get('url') ?? '';
      const img = await (magmaV2.getVisualImage?.(rawUrl) ?? Promise.resolve({ ok: false, status: 503 }));
      if (!img.ok) return json(res, img.status ?? 503, { error: 'Gambar kamera visual tidak tersedia.' });
      res.writeHead(200, {
        ...headers,
        'Cache-Control': 'public, max-age=120',
        'Content-Type': img.contentType,
      });
      return res.end(img.buffer);
    }

    if (path === '/api/magma/wms-layers') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint layer WMS hanya baca.' }, { Allow: 'GET' });
      const info = await (publicMagma.getWmsLayers?.() ?? Promise.resolve({ workspaces: ['pmbgi', 'stakeholder_pvmbg'], knownLayers: ['stakeholder_pvmbg:Jabar_Zonasi'] }));
      return json(res, 200, { mode: 'magma-public', source: MAGMA_SOURCE, sourceUrl: 'https://magma.esdm.go.id/', ...info });
    }

    if (path === '/api/magma/wms') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint WMS hanya baca.' }, { Allow: 'GET' });
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const wmsParams = parseWmsParams(parsedUrl.searchParams);
      if (!wmsParams) return json(res, 400, { error: 'Parameter WMS tidak valid.' });
      const tile = await (publicMagma.getWmsTile?.(wmsParams) ?? Promise.resolve({ ok: false, status: 503 }));
      if (!tile.ok) return json(res, tile.status ?? 503, { error: 'Tile WMS PVMBG tidak tersedia.' });
      res.writeHead(200, {
        ...headers,
        'Cache-Control': 'public, max-age=300',
        'Content-Type': tile.contentType,
      });
      return res.end(tile.buffer);
    }

    if (path === '/api/public/impact') {
      if (method !== 'GET') return json(res, 405, { error: 'Endpoint publik hanya mendukung GET.' }, { Allow: 'GET' });
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const requestedPreset = parsedUrl.searchParams.get('preset');
      if (requestedPreset && requestedPreset !== 'active' && !Object.hasOwn(PRESET_CLUSTERS, requestedPreset)) {
        return json(res, 400, { error: 'Preset wilayah tidak dikenal.' });
      }
      const useLive = !requestedPreset || requestedPreset === 'active' || requestedPreset === session.presetId;
      const targetSession = useLive
        ? session
        : {
            state: { active: 'A', acknowledgements: { A: {}, B: {} } },
            dusun: PRESET_CLUSTERS[requestedPreset].dusun,
            bulletins: BULLETINS,
            presetId: requestedPreset,
            magmaReference: null,
          };
      const dash = buildDashboard(targetSession);
      const regionLabel =
        Object.hasOwn(PRESET_CLUSTERS, targetSession.presetId)
          ? PRESET_CLUSTERS[targetSession.presetId].label
          : 'Wilayah Posko Kustom';
      return json(res, 200, {
        mode: 'public-impact',
        isLiveSession: useLive,
        presetId: targetSession.presetId,
        regionLabel,
        activeVersion: dash.active,
        counts: dash.counts,
        impactTotals: dash.impactTotals,
        rows: dash.rows.map(r => ({
          id: r.id,
          name: r.name,
          sector: r.sector,
          lat: r.lat,
          lng: r.lng,
          priority: r.priority,
          hazardSummary: r.hazardSummary,
          areaLabel: r.areaLabel,
          population: r.population,
          affected: r.affected,
          evacuated: r.evacuated,
          remainingAtRisk: r.remainingAtRisk,
          impactUpdatedAt: r.impactUpdatedAt,
          impactNote: r.impactNote,
          bulletinStatus: r.status,
        })),
        magmaReference: targetSession.magmaReference,
        bulletins: targetSession.bulletins,
        attribution: 'Catatan Posko Lokal / Simulasi (bukan data korban resmi BNPB/BPBD)',
        geohazardSource: MAGMA_SOURCE,
        disclaimer: 'Angka warga terdampak dicatat oleh operator posko/simulasi dan bukan data resmi korban bencana nasional maupun kanal peringatan resmi PVMBG.',
        generatedAt: now(),
        presets: Object.values(PRESET_CLUSTERS).map(p => ({ id: p.id, label: p.label })),
      });
    }

    if (path === '/api/simulation/events') {
      if (method !== 'GET') return json(res, 405, { error: 'Gunakan GET untuk SSE.' }, { Allow: 'GET' });
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive',
      });
      sseClients.add(res);
      res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
      const keepAlive = setInterval(() => {
        if (!res.writableEnded) res.write(': keepalive\n\n');
      }, 25_000);
      keepAlive.unref();
      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(res);
      });
      return;
    }

    if (path === '/api/magma/confirm-training') {
      if (method !== 'POST') return json(res, 405, { error: 'Gunakan POST untuk mencatat latihan.' }, { Allow: 'POST' });
      const mode = 'magma-training';
      try {
        if (url.includes('?')) throw new Error('Parameter tidak diterima.');
        const { status, ...result } = training.confirm(await body(req));
        return json(res, status, { mode, ...result });
      } catch {
        return json(res, 400, { mode, error: 'Konfirmasi latihan tidak valid.', trainingReceipts: training.summary() });
      }
    }

    try {
      if (method === 'GET' && path === '/api/simulation') return json(res, 200, snapshot());

      if (method === 'POST' && path.startsWith('/api/simulation/')) {
        const data = await body(req);

        if (path === '/api/simulation/invite') {
          if (!session.dusun.some(d=>d.id===data.dusunId)) return json(res,400,{error:'Dusun tidak dikenal.'});
          return json(res,200,{token:links.issue(data.dusunId,session.state.active,epoch),version:session.state.active});
        }
        if (path === '/api/simulation/ack' && (!admin || Object.hasOwn(data,'token'))) {
          const claim = links.read(data.token,epoch);
          if (!claim || claim.id!==data.dusunId || claim.version!==data.version || claim.version!==session.state.active)
            return json(res,403,{error:'QR tidak sesuai atau sudah kedaluwarsa. Minta QR terbaru.'});
        }
        if (path === '/api/simulation/publish') {
          if (data.version !== 'B') return json(res, 400, { error: 'Hanya Buletin B yang dapat diterbitkan.' });
          session = { ...session, state: publishB(session.state) };
        } else if (path === '/api/simulation/ack') {
          if (!session.dusun.some(d => d.id === data.dusunId) || !session.bulletins.some(b => b.id === data.version)) {
            return json(res, 400, { error: 'Dusun atau versi tidak dikenal.' });
          }
          if (data.version === 'B' && session.state.active !== 'B') {
            return json(res, 409, { error: 'Buletin B belum diterbitkan.' });
          }
          session = { ...session, state: acknowledgeForSession(session, data.dusunId, data.version, now()) };
        } else if (path === '/api/simulation/reset') {
          session = {
            ...session,
            state: { active: 'A', acknowledgements: { A: {}, B: {} } },
            bulletins: BULLETINS.map(b => ({ ...b })),
            magmaReference: null,
          };
        } else if (path === '/api/simulation/dusun') {
          if (session.dusun.length >= 12) {
            return json(res, 400, { error: 'Maksimal 12 dusun dalam satu sesi posko.' });
          }
          const name = typeof data.name === 'string' ? data.name.trim() : '';
          if (!name || name.length > 60) {
            return json(res, 400, { error: 'Nama dusun harus 1 sampai 60 karakter.' });
          }
          const sector = typeof data.sector === 'string' && data.sector.trim() ? data.sector.trim().slice(0, 100) : 'Wilayah dusun';
          let coords = null;
          if (data.lat !== undefined && data.lat !== '' && data.lat !== null && data.lng !== undefined && data.lng !== '' && data.lng !== null) {
            coords = parseCoordinate(String(data.lat), String(data.lng));
            if (!coords) return json(res, 400, { error: 'Koordinat dusun di luar rentang Indonesia.' });
          }
          let priority = 'standard';
          let hazardSummary = 'Tanpa koordinat lokasi (profil KRB belum diperiksa).';
          let areaLabel = null;
          if (coords) {
            try {
              const loc = await publicMagma.getLocation(coords);
              const classified = classifyHazardPriority(loc);
              priority = classified.priority;
              hazardSummary = classified.hazardSummary;
              areaLabel = classified.areaLabel;
            } catch {
              hazardSummary = 'Koordinat tersimpan; gagal memeriksa zona bahaya PVMBG.';
            }
          }
          const impact = parseImpactInput({
            population: data.population ?? 0,
            affected: data.affected ?? 0,
            evacuated: data.evacuated ?? 0,
            impactNote: data.impactNote,
          });
          if (!impact) {
            return json(res, 400, { error: 'Jumlah warga tidak valid (harus 0 <= mengungsi <= terdampak <= populasi <= 500000).' });
          }
          const existingIds = new Set(session.dusun.map(d => d.id));
          const id = slugifyDusunId(name, existingIds);
          session = {
            ...session,
            presetId: 'custom',
            dusun: [
              ...session.dusun,
              {
                id,
                name,
                sector,
                lat: coords?.lat ?? null,
                lng: coords?.lng ?? null,
                priority,
                hazardSummary,
                areaLabel,
                ...impact,
                impactUpdatedAt: impact.population > 0 || impact.affected > 0 ? now() : null,
              },
            ],
          };
        } else if (path === '/api/simulation/dusun/impact') {
          const target = session.dusun.find(d => d.id === data.dusunId);
          if (!target) return json(res, 400, { error: 'Dusun tidak ditemukan.' });
          const impact = parseImpactInput(data);
          if (!impact) {
            return json(res, 400, { error: 'Jumlah warga tidak valid (0 <= mengungsi <= terdampak <= populasi <= 500000).' });
          }
          const stampedAt = now();
          session = {
            ...session,
            dusun: session.dusun.map(d => (d.id === target.id ? { ...d, ...impact, impactUpdatedAt: stampedAt } : d)),
          };
        } else if (path === '/api/simulation/dusun/remove') {
          if (session.dusun.length <= 1) return json(res, 400, { error: 'Minimal harus tersisa satu dusun di posko.' });
          if (!session.dusun.some(d => d.id === data.dusunId)) return json(res, 400, { error: 'Dusun tidak ditemukan.' });
          const nextA = { ...session.state.acknowledgements.A };
          const nextB = { ...session.state.acknowledgements.B };
          delete nextA[data.dusunId];
          delete nextB[data.dusunId];
          session = {
            ...session,
            presetId: 'custom',
            dusun: session.dusun.filter(d => d.id !== data.dusunId),
            state: { active: session.state.active, acknowledgements: { A: nextA, B: nextB } },
          };
        } else if (path === '/api/simulation/preset') {
          const preset = typeof data.presetId === 'string' && Object.hasOwn(PRESET_CLUSTERS, data.presetId)
            ? PRESET_CLUSTERS[data.presetId]
            : null;
          if (!preset) return json(res, 400, { error: 'Preset wilayah tidak dikenal.' });
          const enriched = await Promise.all(
            preset.dusun.map(async d => {
              if (d.lat === null || d.lng === null) return { ...d };
              try {
                const loc = await publicMagma.getLocation({ lat: d.lat, lng: d.lng });
                const classified = classifyHazardPriority(loc);
                return { ...d, priority: classified.priority, hazardSummary: classified.hazardSummary, areaLabel: classified.areaLabel };
              } catch {
                return { ...d };
              }
            }),
          );
          session = {
            state: { active: 'A', acknowledgements: { A: {}, B: {} } },
            dusun: enriched,
            bulletins: BULLETINS.map(b => ({ ...b })),
            presetId: preset.id,
            magmaReference: null,
          };
        } else if (path === '/api/simulation/reference') {
          const refId = typeof data.refId === 'string' ? data.refId.trim().slice(0, 120) : '';
          const title = typeof data.title === 'string' ? data.title.trim().slice(0, 140) : '';
          const summary = typeof data.summary === 'string' ? data.summary.trim().slice(0, 600) : '';
          const officialStatus = typeof data.officialStatus === 'string' ? data.officialStatus.trim().slice(0, 100) : '';
          if (!refId || !title || !summary) {
            return json(res, 400, { error: 'Data rujukan MAGMA tidak lengkap.' });
          }
          const referenceSummary = `[Rujukan lokal ${refId}${officialStatus ? ' / ' + officialStatus : ''}] ${summary}`;
          // Repeating a click must not invalidate receipts for identical content.
          if (session.state.active === 'B' && session.magmaReference?.refId === refId &&
              session.magmaReference.label === title && session.magmaReference.officialStatus === officialStatus &&
              session.bulletins[1]?.summary === referenceSummary) {
            return json(res, 200, snapshot());
          }
          const issuedAt = now();
          const bulletins = [
            session.bulletins[0],
            {
              id: 'B',
              title: 'Rujukan MAGMA: ' + title,
              issuedAt,
              summary: referenceSummary,
              sourceRef: MAGMA_SOURCE,
            },
          ];
          session = {
            ...session,
            bulletins,
            magmaReference: { refId, label: title, officialStatus, source: MAGMA_SOURCE, linkedAt: issuedAt },
            state: {
              active: 'B',
              acknowledgements: {
                A: { ...session.state.acknowledgements.A },
                B: {},
              },
            },
          };
        } else {
          return json(res, 404, { error: 'Tidak ditemukan.' });
        }

        if (!['/api/simulation/ack','/api/simulation/dusun/impact'].includes(path)) epoch=randomUUID();
        if (hosted && !(await hosted.commit(session,epoch))) return json(res,409,{error:'Ada pembaruan lain. Muat ulang lalu coba lagi.'});
        revision++;
        await writeSavedState(stateFile, session);
        broadcastSimulation();
        return json(res, 200, snapshot());
      }

      if (method === 'GET' && files.has(path)) {
        const [name, mime] = files.get(path);
        const bytes = await readFile(new URL('./public/' + name, import.meta.url));
        const contentType = mime.startsWith('text/') || mime === 'image/svg+xml' ? mime + '; charset=utf-8' : mime;
        res.writeHead(200, { ...headers, 'Content-Type': contentType });
        return res.end(bytes);
      }

      return json(res, 404, { error: 'Tidak ditemukan.' });
    } catch {
      if (path.startsWith('/api/simulation/') && method === 'POST') {
        return json(res, 400, { error: 'Permintaan simulasi tidak dapat diproses.' });
      }
      return json(res, 500, { error: 'Kesalahan server lokal.' });
    }
  });

  httpServer.on('close', () => {
    for (const client of sseClients) {
      if (!client.writableEnded) client.end();
    }
    sseClients.clear();
  });

  return httpServer;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT ?? 4173);
  const stateFile = join(homedir(), '.sambungdesa-magma', 'sim-state.json');
  const initialSavedState = await readSavedState(stateFile);
  createApp({
    magma: configureMagma(),
    magmaV2: configureMagmaV2(),
    stateFile,
    initialSavedState,
  }).listen(port, '127.0.0.1', () => console.log('Sambung Desa: http://127.0.0.1:' + port));
}
