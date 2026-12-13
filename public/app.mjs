import {initialState, acknowledge, publishB, dashboard, DUSUN} from './domain.mjs';
import qrcode from './qrcode.mjs';
let staffKey='';
const authHeaders=()=>staffKey?{Authorization:'Bearer '+staffKey}:{};
import { INDONESIA_RINGS, VOLCANO_COORDS } from './indonesia-map.mjs';
import { BUILTIN_VOLCANO_PROFILES, formatDurationId, sampleFlowFrontAtTime, simulateFlowScenario } from './volcano-sim.mjs';
import { createVolcano3DView } from './volcano-3d.mjs';

const $ = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

let data = null;
let currentRole = 'posko';
let guided = false;
let busy = false;
let offline = false;
let requested = 0;
let applied = 0;
let sseActive = false;

const filterKeys = ['all', 'needs', 'current'];
const rosterRows = new Map();
let rosterFilter = 'all';
let selectedDusunId = null;

const PRIORITY_WEIGHT = { high: 0, medium: 1, low: 2, standard: 3 };
const PRIORITY_LABEL = {
  high: 'KRB tinggi',
  medium: 'KRB sedang',
  low: 'Risiko rendah',
};

function el(tag, text, className) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (className) n.className = className;
  return n;
}

function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

function timeNode(iso) {
  const n = document.createElement('time');
  n.dateTime = iso;
  n.className = 'stamp';
  n.textContent = clock.format(new Date(iso)) + ' WIB';
  return n;
}

function setOptions(select, options, preferred) {
  const existing = [...select.options].map(o => `${o.value}:${o.textContent}`);
  const incoming = options.map(o => `${o.id}:${o.label}`);
  if (existing.length === incoming.length && existing.every((v, i) => v === incoming[i])) {
    if (preferred !== undefined && [...select.options].some(o => o.value === preferred)) select.value = preferred;
    return;
  }
  const prev = select.value;
  select.replaceChildren(...options.map(o => new Option(o.label, o.id)));
  const pick = preferred ?? prev;
  if ([...select.options].some(o => o.value === pick)) select.value = pick;
}

let toastTimer = null;
function report(text = '', isError = false) {
  const box = $('message');
  box.className = isError ? 'toast-bar error' : 'toast-bar';
  setText(box, text);
  if (toastTimer !== null) clearTimeout(toastTimer);
  if (text) {
    toastTimer = setTimeout(() => {
      toastTimer = null;
      setText(box, '');
    }, 3200);
  }
}

function updateSseBadge(connected) {
  sseActive = connected;
  const dot = $('sse-dot');
  const txt = $('sse-text');
  if (dot) dot.dataset.state = connected ? 'live' : 'offline';
  if (txt) setText(txt, connected ? 'Terhubung' : 'Terputus');
}

function connection(isDown) {
  if (offline === isDown) return;
  offline = isDown;
  const bar = $('connection');
  bar.hidden = !isDown;
  if (isDown) setText(bar, 'Koneksi terputus. Menampilkan catatan terakhir');
  controls();
  renderInlineInspector();
}

function statusTextFor(row, active = data?.state.active) {
  if (row.status === 'current') return 'Sudah ' + active;
  if (row.status === 'old') return 'Masih di A';
  return 'Menunggu';
}

function buildReminderDraft(row, active) {
  const refNote = data?.magmaReference ? ` Rujukan: ${data.magmaReference.label}.` : '';
  const krbNote = row.priority === 'high' || row.priority === 'medium' ? ` Zona: ${row.hazardSummary}.` : '';
  if (row.status === 'old') {
    return `[SIMULASI SAMBUNG DESA]\nHalo Koordinator ${row.name}, mohon konfirmasi Buletin ${active}. Catatan A sudah masuk, tetapi versi ${active} belum dikonfirmasi.${refNote}${krbNote}`;
  }
  return `[SIMULASI SAMBUNG DESA]\nHalo Koordinator ${row.name}, mohon catat penerimaan Buletin ${active}.${refNote}${krbNote}`;
}

function currentStep() {
  if (!data) return 1;
  if (data.state.active === 'B') return 3;
  return data.summary.counts.current === data.dusun.length ? 2 : 1;
}

function nextDusun() {
  if (!data) return null;
  const rows = data.summary.rows
    .filter(r => r.status !== 'current')
    .sort((a, b) => (PRIORITY_WEIGHT[a.priority] ?? 3) - (PRIORITY_WEIGHT[b.priority] ?? 3));
  return rows[0] ? data.dusun.find(d => d.id === rows[0].id) ?? null : null;
}

function hasAnyConfirmation() {
  if (!data) return false;
  return data.state.active === 'B' || Object.keys(data.state.acknowledgements.A).length > 0;
}

function controls() {
  const locked = busy || offline || !data;
  $('insp-ack-btn').disabled = locked;
  $('next').disabled = locked;
  $('publish').disabled = locked;
  $('publish-early').disabled = locked;
  $('reset').disabled = locked || !hasAnyConfirmation();
  $('preset-select').disabled = locked;

  if (!data) {
    $('dusun-select').disabled = true;
    $('version-select').disabled = true;
    $('confirm').disabled = true;
    return;
  }

  $('dusun-select').disabled = locked;
  $('version-select').disabled = locked;
  const version = $('version-select').value;
  const dusunId = $('dusun-select').value;
  const alreadyAcked = Boolean(data.state.acknowledgements[version]?.[dusunId]);
  $('confirm').disabled = locked || !version || !dusunId || alreadyAcked;
}

/* ---------------- LEAFLET FULL-BLEED MAP & HUD ---------------- */
const INDONESIA_BOUNDS = [[-11.2, 95.0], [6.0, 141.0]];
const JAVA_BALI_BOUNDS = [[-9.1, 105.0], [-5.8, 115.8]];
const JABAR_BOUNDS = [[-7.65, 106.2], [-6.1, 108.6]];

let leafletMap = null;
let osmEnabled = true;
let wmsEnabled = false;
let offlineBaseGroup = null;
let osmTileLayer = null;
let wmsOverlayLayer = null;
let vectorGroup = null;
let capSelectedCoords = null;
let selectedCapEntry = null;
let selectedCapDetail = null;
let mapPinCoords = null;

function ensureLeafletMap() {
  const container = $('indonesia-map');
  if (!container || typeof window.L === 'undefined') return null;
  if (leafletMap) return leafletMap;

  leafletMap = window.L.map(container, {
    zoomControl: false,
    attributionControl: false,
    minZoom: 4,
    maxZoom: 16,
  });

  const offlinePane = leafletMap.createPane('offlineFallbackPane');
  offlinePane.style.zIndex = '150';
  const osmPane = leafletMap.createPane('osmDarkPane');
  osmPane.style.zIndex = '200';
  const wmsPane = leafletMap.createPane('wmsOverlayPane');
  wmsPane.style.zIndex = '220';

  offlineBaseGroup = window.L.layerGroup();
  for (const ring of INDONESIA_RINGS) {
    window.L.polygon(
      ring.map(([lng, lat]) => [lat, lng]),
      {
        pane: 'offlineFallbackPane',
        color: '#52525b',
        weight: 1,
        opacity: 0.9,
        fillColor: '#1b1b20',
        fillOpacity: 1,
        interactive: false,
      },
    ).addTo(offlineBaseGroup);
  }
  offlineBaseGroup.addTo(leafletMap);

  osmTileLayer = window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    pane: 'osmDarkPane',
    attribution: 'OpenStreetMap',
  });
  if (osmEnabled) osmTileLayer.addTo(leafletMap);

  wmsOverlayLayer = window.L.tileLayer.wms('/api/magma/wms', {
    layers: 'stakeholder_pvmbg:Jabar_Zonasi',
    format: 'image/png',
    transparent: true,
    version: '1.1.1',
    tiled: true,
    opacity: 0.48,
    pane: 'wmsOverlayPane',
    attribution: 'PVMBG WMS',
  });
  if (wmsEnabled) wmsOverlayLayer.addTo(leafletMap);

  vectorGroup = window.L.layerGroup().addTo(leafletMap);

  leafletMap.fitBounds(INDONESIA_BOUNDS, { padding: [16, 16] });

  leafletMap.on('click', async ev => {
    const lat = Number(ev.latlng.lat.toFixed(4));
    const lng = Number(ev.latlng.lng.toFixed(4));
    if (lat < -11.5 || lat > 6.5 || lng < 94.5 || lng > 141.5) return;

    mapPinCoords = { lat, lng };
    renderMap();

    const hoverLabel = $('map-hover-coords');
    if (hoverLabel) setText(hoverLabel, `Memeriksa KRB ${lat}, ${lng}`);

    $('loc-lat').value = String(lat);
    $('loc-lng').value = String(lng);

    const locPayload = await submitLocationCheck();
    if (locPayload && leafletMap) {
      const h = locPayload.hazards ?? {};
      const area = [locPayload.area?.kabKota, locPayload.area?.provinsi].filter(Boolean).join(', ') || 'Wilayah Indonesia';
      const bits = [
        h.volcano ? `KRB ${h.volcano.name ?? 'Gunung Api'} level ${h.volcano.krbLevel ?? '-'}` : null,
        h.groundMovement ? `Gerakan tanah: ${h.groundMovement.level}` : null,
        h.earthquake ? h.earthquake.className : null,
        h.tsunami ? `Tsunami: ${h.tsunami.level}` : null,
      ].filter(Boolean);
      const msg = bits.length ? bits.join(' · ') : 'Di luar zona bahaya terpetakan PVMBG';
      if (hoverLabel) setText(hoverLabel, `${area} (${lat}, ${lng}): ${msg}`);
      window.L.popup()
        .setLatLng([lat, lng])
        .setContent(`<strong>${area}</strong><br><span class="muted">${lat}, ${lng}</span><br>${msg}<br><small>Sumber: MAGMA Indonesia, PVMBG</small>`)
        .openOn(leafletMap);
    }
  });

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      if (leafletMap && currentRole === 'posko') leafletMap.invalidateSize({ animate: false });
    });
    ro.observe(container);
  }

  return leafletMap;
}

function renderMap() {
  if ($('posko-map').offsetWidth===0) return;
  const map = ensureLeafletMap();
  if (!map || !vectorGroup) return;
  vectorGroup.clearLayers();

  for (const ring of selectedCapDetail?.polygons ?? []) {
    window.L.polygon(ring, {
      color: '#f97316',
      weight: 1.5,
      fillColor: '#f97316',
      fillOpacity: 0.24,
    }).addTo(vectorGroup);
  }

  const seenVolc = new Set();
  for (const entry of capState.payload?.entries ?? []) {
    const key = entry.volcano.toLowerCase();
    const coords = VOLCANO_COORDS[key];
    if (!coords || seenVolc.has(key)) continue;
    seenVolc.add(key);
    const selected = selectedCapEntry?.id === entry.id;
    const marker = window.L.circleMarker(coords, {
      radius: selected ? 8 : 6,
      color: '#0a0a0b',
      weight: 1.5,
      fillColor: selected ? '#f97316' : '#fbbf24',
      fillOpacity: 0.95,
    });
    marker.bindTooltip(`${entry.volcano} (${entry.officialStatusText || entry.eventLabel})`, { direction: 'top' });
    marker.on('click', ev => {
      window.L.DomEvent.stopPropagation(ev);
      void selectCapEntry(entry);
      showRole('magma');
      setMagmaSubtab('cap');
    });
    marker.addTo(vectorGroup);
  }

  for (const row of data?.summary.rows ?? []) {
    if (row.lat === null || row.lng === null) continue;
    const high = row.priority === 'high';
    const marker = window.L.circleMarker([row.lat, row.lng], {
      radius: high ? 7.5 : 5.5,
      color: '#0a0a0b',
      weight: 1.5,
      fillColor: high ? '#f97316' : '#f4f4f5',
      fillOpacity: 0.95,
    });
    const tag = row.priority === 'high' ? ' · KRB Tinggi' : '';
    marker.bindTooltip(`${row.name} (${statusTextFor(row)})${tag}`, { direction: 'top' });
    marker.on('click', ev => {
      window.L.DomEvent.stopPropagation(ev);
      selectDusun(row.id);
    });
    marker.addTo(vectorGroup);
  }

  const pin = mapPinCoords ?? capSelectedCoords;
  if (pin) {
    window.L.circleMarker([pin.lat, pin.lng], {
      radius: 9,
      color: '#ff8a3d',
      weight: 2,
      fillColor: '#f97316',
      fillOpacity: 0.22,
      interactive: false,
    }).addTo(vectorGroup);
    window.L.circleMarker([pin.lat, pin.lng], {
      radius: 3.5,
      color: '#0a0a0b',
      weight: 1,
      fillColor: '#ff8a3d',
      fillOpacity: 1,
      interactive: false,
    }).addTo(vectorGroup);
  }
}

function fitPresetBounds(presetId) {
  if (!leafletMap) return;
  leafletMap.closePopup();
  const pts = (data?.dusun ?? []).filter(d => d.lat !== null && d.lng !== null).map(d => [d.lat, d.lng]);
  if (pts.length >= 2) {
    leafletMap.fitBounds(pts, { padding: [48, 48], maxZoom: 11 });
  } else if (presetId === 'ranum') {
    leafletMap.fitBounds(INDONESIA_BOUNDS, { padding: [16, 16] });
  }
}

/* ---------------- DOCK RENDERING & INLINE INSPECTOR ---------------- */
function setDockTab(tab) {
  for (const k of ['roster', 'add', 'log']) {
    const active = k === tab;
    $('dock-tab-' + k).setAttribute('aria-selected', String(active));
    $('dock-pane-' + k).hidden = !active;
  }
}

function sortedRosterRows() {
  if (!data) return [];
  const weight = { old: 0, none: 1, current: 2 };
  return data.summary.rows.slice().sort((a, b) => {
    if (data.state.active === 'B') {
      const sw = weight[a.status] - weight[b.status];
      if (sw !== 0) return sw;
    }
    return (PRIORITY_WEIGHT[a.priority] ?? 3) - (PRIORITY_WEIGHT[b.priority] ?? 3);
  });
}

function selectDusun(id) {
  selectedDusunId = id;
  setDockTab('roster');
  renderRoster();
  renderInlineInspector();
  const row = data?.summary.rows.find(r => r.id === id);
  if (row && row.lat !== null && row.lng !== null && leafletMap) {
    leafletMap.panTo([row.lat, row.lng], { animate: true });
  }
}

function renderInlineInspector() {
  const wrap = $('inline-inspector');
  if (!wrap || !data) {
    if (wrap) wrap.hidden = true;
    return;
  }
  const rows = sortedRosterRows();
  if (!rows.length) {
    wrap.hidden = true;
    return;
  }
  if (!selectedDusunId || !rows.some(r => r.id === selectedDusunId)) {
    selectedDusunId = rows[0].id;
  }
  const record = rows.find(r => r.id === selectedDusunId);
  wrap.hidden = false;

  const active = data.state.active;
  setText($('insp-title'), record.name);
  setText($('insp-sector'), record.areaLabel ? `${record.sector} · ${record.areaLabel}` : record.sector);

  const st = $('insp-status');
  st.className = 'status-text ' + record.status;
  setText(st, statusTextFor(record));

  const coordNote = record.lat !== null && record.lng !== null ? ` (${record.lat}, ${record.lng})` : '';
  setText($('insp-krb'), (record.hazardSummary || 'Tanpa koordinat lokasi') + coordNote);

  $('insp-history').replaceChildren(
    ...['A', 'B'].map(ver => {
      const box = el('div');
      const at = data.state.acknowledgements[ver][record.id];
      const dd = el('dd');
      if (at) dd.append(timeNode(at));
      else dd.textContent = ver === 'B' && active === 'A' ? 'Belum terbit' : 'Belum';
      box.append(el('dt', 'Buletin ' + ver), dd);
      return box;
    }),
  );

  const needs = record.status !== 'current' && !offline;
  const ackBtn = $('insp-ack-btn');
  ackBtn.hidden = !needs;
  ackBtn.disabled = busy || offline;
  $('insp-copy-btn').hidden = !needs;
  $('insp-remove-btn').hidden = data.dusun.length <= 1;
  setText($('insp-feedback'), needs ? '' : `Buletin ${active} sudah dikonfirmasi`);

  const pop = record.population ?? 0;
  const aff = record.affected ?? 0;
  const evac = record.evacuated ?? 0;
  setText(
    $('insp-impact-summary'),
    `${aff.toLocaleString('id-ID')} terdampak · ${evac.toLocaleString('id-ID')} mengungsi / ${pop.toLocaleString('id-ID')}`,
  );
  const impForm = $('insp-impact-form');
  if (impForm && !impForm.contains(document.activeElement)) {
    $('insp-imp-pop').value = String(pop);
    $('insp-imp-aff').value = String(aff);
    $('insp-imp-evac').value = String(evac);
  }
}

function renderPosko() {
  const step = currentStep();
  const next = nextDusun();
  const { state, bulletins, summary, dusun, persistent, presetId, magmaReference } = data;
  const active = state.active;
  const b = bulletins.find(item => item.id === active);

  setText($('bulletin-name'), b.title);
  $('bulletin-name').hidden = !magmaReference || active !== 'B';
  setText($('issue-code'), 'Buletin ' + active);
  $('issue-code').dataset.version = active;
  setText($('version-tag'), magmaReference && active === 'B' ? 'Buletin B (MAGMA)' : 'Buletin ' + active);
  $('active-info').replaceChildren(document.createTextNode('Terbit '), timeNode(b.issuedAt));

  const count = summary.counts.current;
  const total = dusun.length;
  const pct = total ? Math.round((count / total) * 100) : 0;

  setText($('ratio-text'), `${count}/${total}`);
  setText($('nav-count-posko'), `${count}/${total}`);
  setText($('nav-count-publik'), (summary.impactTotals?.affected ?? 0).toLocaleString('id-ID'));
  $('progress-bar').setAttribute('aria-valuenow', String(count));
  $('progress-bar').setAttribute('aria-valuemax', String(total));
  $('progress-fill').style.width = pct + '%';
  $('received-meter').style.width=pct+'%';

  setText($('sb-count-ok'), String(summary.counts.current));
  setText($('sb-count-old'), String(summary.counts.old));
  setText($('sb-count-none'), String(summary.counts.none));


  setText($('posko-title'), count === total ? 'Semua dusun sudah menerima' :
    count === 0 ? 'Belum ada konfirmasi' : (total - count) + ' dusun perlu dihubungi');
  const guidance = step === 2
    ? 'Semua dusun menerima A. Terbitkan B untuk mencoba pembaruan. Konfirmasi A tetap tersimpan.'
    : next
      ? count + ' dari ' + total + ' dusun sudah menerima buletin ' + active + '. ' + (active === 'A' ? 'Mulai dari ' + next.name + ' untuk mencoba peran koordinator.' : 'Konfirmasi A tetap tercatat terpisah.')
      : 'Semua dusun sudah mengonfirmasi buletin terbaru. Lihat log untuk memeriksa waktunya.';
  setText($('receipt-guide'), guidance);
  $('next').hidden = !next;
  setText($('next'), next ? 'Buka ' + next.name : '');
  $('publish').hidden = step !== 2;
  $('publish-early').hidden = step !== 1;

  const needList = summary.rows
    .filter(r => r.status !== 'current')
    .sort((a, b) => (PRIORITY_WEIGHT[a.priority] ?? 3) - (PRIORITY_WEIGHT[b.priority] ?? 3));
  const showFollowup = active === 'B' && needList.length > 0;
  $('followup-banner').hidden = !showFollowup;
  if (showFollowup) {
    setText(
      $('followup-names'),
      needList.map(r => `${r.name} (${r.status === 'old' ? 'masih di A' : 'belum'}${r.priority === 'high' ? ', KRB tinggi' : ''})`).join(', '),
    );
  }

  if (data.presets?.length) {
    const opts = [
      ...data.presets.map(p => ({ id: p.id, label: p.label })),
      ...(presetId === 'custom' ? [{ id: 'custom', label: 'Wilayah khusus' }] : []),
    ];
    setOptions($('preset-select'), opts, presetId ?? 'ranum');
    $('preset-select').value = presetId ?? 'ranum';
  }

  setText($('storage-note'), persistent ? 'Tersimpan otomatis di sesi server lokal' : 'Tersimpan di memori sesi');

  renderSteps(step);
  renderActivityLog();
  renderRoster();
  renderInlineInspector();
  renderMap();
}

function renderRoster() {
  if (!data) return;
  const rows = sortedRosterRows();
  if (rows.length && (!selectedDusunId || !rows.some(r => r.id === selectedDusunId))) {
    selectedDusunId = rows[0].id;
  }

  const listView = $('rows');
  const counts = { all: rows.length, current: data.summary.counts.current };
  counts.needs = counts.all - counts.current;

  const validIds = new Set(rows.map(r => r.id));
  for (const [id, entry] of rosterRows.entries()) {
    if (!validIds.has(id)) {
      entry.item.remove();
      rosterRows.delete(id);
    }
  }

  for (const [index, row] of rows.entries()) {
    if (!rosterRows.has(row.id)) {
      const item = el('li');
      const btn = el('button', undefined, 'dusun-row');
      btn.type = 'button';
      btn.onclick = () => selectDusun(row.id);

      const main = el('span', undefined, 'row-main');
      const name = el('span', row.name, 'row-name');
      const sector = el('span', '', 'row-sector');
      main.append(name, sector);

      const right = el('span', undefined, 'row-right');
      const st = el('span', '', 'status-text');
      const prio = el('span', '', 'row-priority-tag');
      right.append(st, prio);

      btn.append(main, right);
      item.append(btn);
      rosterRows.set(row.id, { item, btn, name, sector, st, prio });
    }

    const refs = rosterRows.get(row.id);
    setText(refs.name, row.name);
    const affLabel = row.affected > 0 ? ` · ${row.affected.toLocaleString('id-ID')} terdampak` : '';
    setText(refs.sector, (row.areaLabel ? `${row.sector} · ${row.areaLabel}` : row.sector) + affLabel);
    refs.st.className = 'status-text ' + row.status;
    setText(refs.st, statusTextFor(row));
    const pText = PRIORITY_LABEL[row.priority] ?? '';
    refs.prio.hidden = !pText;
    setText(refs.prio, pText);
    refs.btn.setAttribute('aria-current', String(selectedDusunId === row.id));

    const match =
      rosterFilter === 'all' ||
      (rosterFilter === 'needs' && row.status !== 'current') ||
      (rosterFilter === 'current' && row.status === 'current');
    refs.item.hidden = !match;

    const currentNode = listView.children[index];
    if (currentNode !== refs.item) listView.insertBefore(refs.item, currentNode ?? null);
  }

  const labels = {
    all: `Semua (${counts.all})`,
    needs: `Menunggu (${counts.needs})`,
    current: `Selesai (${counts.current})`,
  };
  for (const key of filterKeys) {
    setText($('filter-' + key), labels[key]);
    $('filter-' + key).setAttribute('aria-pressed', String(rosterFilter === key));
  }

  const visibleCount = rows.filter(r => !rosterRows.get(r.id).item.hidden).length;
  $('empty-filter').hidden = visibleCount > 0;
  if (!visibleCount) {
    setText(
      $('empty-filter'),
      rosterFilter === 'needs' ? 'Semua dusun sudah mengonfirmasi buletin aktif' : 'Belum ada dusun selesai',
    );
  }
}

function renderSteps(step) {
  setText($('guide-step'), `Langkah ${step} dari 3`);
  const list = [
    ['step-a', 'state-a', 'number-a', '1', step === 1, step > 1],
    ['step-publish', 'state-publish', 'number-publish', '2', step === 2, step > 2],
    ['step-b', 'state-b', 'number-b', '3', step === 3, false],
  ];
  for (const [id, stId, numId, fallback, active, done] of list) {
    const item = $(id);
    if (!item) continue;
    item.dataset.state = done ? 'done' : active ? 'current' : 'upcoming';
    if (active) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
    setText($(numId), done ? '✓' : fallback);
    if ($(stId)) setText($(stId), done ? 'Selesai: ' : active ? 'Aktif: ' : 'Berikutnya: ');
  }
}

function renderActivityLog() {
  const entries = data.dusun.flatMap(({id, name}) =>
    ['A', 'B'].flatMap(version => {
      const at = data.state.acknowledgements[version]?.[id];
      return at ? [{ dusunName: name, version, at }] : [];
    })
  ).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const current=data.state.active;
  const waiting=data.summary.rows.filter(r=>r.status!=='current');
  const count=data.dusun.length-waiting.length;
  $('review').replaceChildren(
    el('h2','Hasil latihan · Buletin '+current),
    el('p',count+' dari '+data.dusun.length+' koordinator sudah mengonfirmasi ('+Math.round(count/data.dusun.length*100)+'%).'),
    el('p',waiting.length?'Perlu dihubungi: '+waiting.map(r=>r.name+(r.status==='old'?' (baru menerima A)':'')).join(', ')+'.':'Semua dusun sudah mengonfirmasi.'),
    el('p','Catatan latihan posko. Konfirmasi koordinator tidak menunjukkan seluruh warga telah membaca pesan.','muted'));
  setText($('log-count'), String(entries.length));
  $('empty-log').hidden = entries.length > 0;
  $('activity-log').replaceChildren(
    ...entries.map(item => {
      const li = el('li');
      const left = el('span');
      left.append(el('strong', item.dusunName), document.createTextNode(' konfirmasi ' + item.version));
      li.append(left, timeNode(item.at));
      return li;
    }),
  );
}

async function copyText(content, feedbackEl) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(content);
    setText(feedbackEl, 'Pesan disalin');
  } catch {
    setText(feedbackEl, 'Clipboard tidak tersedia di konteks ini');
  }
}

/* ---------------- KOORDINATOR DUSUN ---------------- */
function renderQuickDusun() {
  if (!data) return;
  const selectedId = $('dusun-select').value;
  $('quick-dusun').replaceChildren(
    ...data.summary.rows.map(row => {
      const li = el('li');
      const btn = el('button', undefined, 'quick-dusun-btn');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(row.id === selectedId));
      btn.onclick = () => {
        $('dusun-select').value = row.id;
        coordinator();
      };
      const left = el('span', undefined, 'row-main');
      left.append(el('span', row.name, 'row-name'), el('span', row.sector ?? '', 'row-sector'));
      const right = el('span', undefined, 'row-right');
      right.append(el('span', statusTextFor(row), 'status-text ' + row.status));
      btn.append(left, right);
      li.append(btn);
      return li;
    }),
  );
}

function coordinator() {
  if (!data) return;
  const version = $('version-select').value;
  const id = $('dusun-select').value;
  const b = data.bulletins.find(item => item.id === version);
  const d = data.dusun.find(item => item.id === id);
  if (!b || !d) return;

  const at = data.state.acknowledgements[version][id];
  const line = el('p', undefined, 'bulletin-line');
  line.append(el('strong', d.name+' · '+b.title), timeNode(b.issuedAt));
  const example = !data.magmaReference && b.summary.startsWith('Simulasi:');
  const summaryBox = el('p', example ? (version==='A' ? 'Ini pesan pertama dari posko. Tekan tombol di bawah jika dusunmu sudah menerima pesan ini.' : 'Ada pembaruan dari posko. Konfirmasikan lagi meskipun kamu sudah menerima pesan A.') : b.summary, 'bulletin-body-box');
  const nodes = [line, summaryBox];

  if (version !== data.state.active) {
    nodes.push(el('p', `Versi lama: mengonfirmasi ${version} tidak dihitung untuk Buletin ${data.state.active}`, 'warn-strip'));
  }
  if (at) {
    const receipt = el('p', 'Tercatat ', 'bulletin-line');
    receipt.append(timeNode(at));
    nodes.push(receipt);
  }

  $('bulletin').replaceChildren(...nodes);
  setText($('confirm'), at ? '✓ Penerimaan tercatat' : 'Saya sudah menerima buletin '+version);
  renderQuickDusun();
  controls();
}

function render() {
  if (!data) return;
  const { state, dusun, bulletins } = data;
  renderPosko();
  setOptions($('dusun-select'), dusun.map(d => ({ id: d.id, label: d.name })), dusun[0].id);
  const versions = bulletins.filter(b => b.id === 'A' || state.active === 'B').slice().reverse();
  setOptions(
    $('version-select'),
    versions.map(b => ({
      id: b.id,
      label: `Buletin ${b.id}${b.id === state.active ? ' (aktif)' : ' (versi lama)'}`,
    })),
    state.active,
  );
  coordinator();
  syncSim3DWithSession();
  if (currentRole === 'publik' && publikPresetChoice === 'active') void loadPublicImpact();
}

function applySimulationData(next) {
  if (data && data.revision === next.revision && JSON.stringify(data.state) === JSON.stringify(next.state) && data.dusun.length === next.dusun.length) {
    return;
  }
  const previousActive = data?.state.active;
  const previousPreset = data?.presetId;
  data = next;
  if (previousActive && previousActive !== next.state.active) rosterFilter = 'all';
  if (previousPreset && previousPreset !== next.presetId) sim3dManualVolcano = false;
  render();
  if (previousPreset && previousPreset !== next.presetId) fitPresetBounds(next.presetId);
}

/* ---------------- ROLE SWITCHING & SSE ---------------- */
function showRole(role, target = null) {
  if(document.body.classList.contains('viewer') && ['posko','dusun'].includes(role)){
    $('extras').close();
    $(role==='posko'?'login':'coordinator-entry').showModal();
    return;
  }
  const returningToSim = currentRole === 'magma' && role !== 'magma';
  if (currentRole === 'sim3d' && role !== 'sim3d') {
    stopSim3DPlayback();
    volcano3D?.setVisible(false);
  }
  currentRole = role;
  document.body.classList.toggle('citizen',role==='publik');
  guided = Boolean(target);

  $('extras').close();
  $('tools-tab').setAttribute('aria-pressed',String(['sim3d','magma'].includes(role)));
  for (const name of ['home','posko', 'magma', 'dusun', 'sim3d', 'publik']) {
    $(name).hidden = name !== role;
    $(name + '-tab').setAttribute('aria-pressed', String(name === role));
  }

  if (role === 'posko' && $('map-toggle').getAttribute('aria-expanded')==='true') {
    requestAnimationFrame(() => {
      ensureLeafletMap()?.invalidateSize({ animate: false });
      renderMap();
    });
  }
  if (role === 'magma') {
    expireMagmaIfNeeded();
    expireFeedIfNeeded();
    if (capState.status === 'idle' && !capBusy) void loadCapFeed();
    if (!capabilitiesLoaded) void loadCapabilities();
  }
  if (role === 'sim3d') {
    if (!capabilitiesLoaded) void loadCapabilities();
    ensureSim3D();
    syncSim3DWithSession();
    requestAnimationFrame(() => volcano3D?.setVisible(true));
  }
  if (role === 'publik') {
    void loadPublicImpact();
  }
  if (role === 'dusun' && data) {
    if (target) $('dusun-select').value = target.id;
    $('version-select').value = data.state.active;
    coordinator();
  }
  document.body.dataset.page=role;
  if(document.activeElement!==document.body) $(role + '-title').focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (returningToSim) void refresh();
}

function connectSimulationStream() {
  if (typeof window.EventSource !== 'function') return;
  try {
    const es = new EventSource('/api/simulation/events');
    es.addEventListener('open', () => updateSseBadge(true));
    es.addEventListener('state', ev => {
      try {
        const next = JSON.parse(ev.data);
        connection(false);
        updateSseBadge(true);
        applySimulationData(next);
      } catch { /* Ignore malformed SSE frame. */ }
    });
    es.addEventListener('error', () => updateSseBadge(false));
  } catch {
    updateSseBadge(false);
  }
}

async function fetchState(endpoint = '', payload = null) {
  const seq = ++requested;
  const config = { cache: 'no-store', signal: AbortSignal.timeout(8000) };
  if (payload !== null) {
    Object.assign(config, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(payload),
    });
  }
  const res = await fetch('/api/simulation' + endpoint, config);
  const next = await res.json();
  if (!res.ok) throw new Error(next.error || 'Gagal menyimpan catatan');
  if (seq < applied) return;
  applied = seq;
  connection(false);
  applySimulationData(next);
}

async function mutate(endpoint, payload, success) {
  if (busy || offline || !data) return;
  busy = true;
  controls();
  try {
    await fetchState('/' + endpoint, payload);
    const returning = endpoint === 'ack' && currentRole === 'dusun' && guided;
    if (returning || endpoint === 'reset' || endpoint === 'publish') {
      rosterFilter = 'all';
      selectedDusunId = nextDusun()?.id ?? payload.dusunId ?? null;
      setDockTab('roster');
      renderRoster();
      renderInlineInspector();
    }
    if (returning) {
      showRole('posko');
      success='Konfirmasi tercatat. Kembali ke tampilan posko.';
    }
    report(success);
  } catch (error) {
    if (error.name === 'TypeError' || error.name === 'TimeoutError') connection(true);
    report(offline ? 'Koneksi terputus' : error.message, true);
  } finally {
    busy = false;
    controls();
  }
}

/* ---------------- MAGMA & CCTV ---------------- */
const magmaPortal = 'https://magma.esdm.go.id/';
const allowedMagmaHosts = new Set(['magma.esdm.go.id', 'vsi.esdm.go.id', 'magma.vsi.esdm.go.id']);

function setMagmaSubtab(sub) {
  for (const key of ['cap', 'var', 'loc']) {
    const active = key === sub;
    $('magma-sub-' + key).setAttribute('aria-selected', String(active));
    $('magma-pane-' + key).hidden = !active;
  }
}

function officialMagmaHref(value) {
  if (typeof value !== 'string' || value.length > 1024) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && allowedMagmaHosts.has(url.hostname) && !url.username && !url.password && !url.port
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function instant(value) {
  return (
    typeof value === 'string' &&
    value.length <= 35 &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function reportDateOnly(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

let capBusy = false;
let capDeadline = null;
let capState = { status: 'idle', payload: null };

function clearCapDeadline() {
  if (capDeadline !== null) clearTimeout(capDeadline);
  capDeadline = null;
}

function expireFeedIfNeeded() {
  if (capState.status === 'fresh' && capState.payload && Date.now() >= Date.parse(capState.payload.expiresAt)) {
    clearCapDeadline();
    capState.status = 'stale';
    renderCapFeed('stale', capState.payload);
  }
}

function scheduleCapDeadline() {
  if (capState.status !== 'fresh' || !capState.payload) return;
  const delay = Math.max(1, Math.min(2_147_483_647, Date.parse(capState.payload.expiresAt) - Date.now()));
  capDeadline = setTimeout(() => {
    capDeadline = null;
    expireFeedIfNeeded();
  }, delay);
}

function renderCapFeed(status, payload = null) {
  clearCapDeadline();
  if (status === 'fresh' && payload && Date.now() >= Date.parse(payload.expiresAt)) status = 'stale';
  capState = { status, payload };
  const banner = $('cap-status');
  banner.dataset.state = status;
  const texts = {
    idle: 'Siap memuat feed CAP PVMBG',
    loading: 'Memuat feed CAP PVMBG',
    unavailable: 'Feed CAP belum tersedia',
    fresh: 'Feed CAP PVMBG aktif',
    stale: 'Salinan cache kedaluwarsa',
  };
  setText(banner, texts[status] ?? '');

  const visible = (status === 'fresh' || status === 'stale') && payload?.entries?.length;
  $('cap-cache').hidden = !visible;
  $('cap-fetched').replaceChildren(...(visible ? [timeNode(payload.fetchedAt)] : []));
  $('cap-expires').replaceChildren(...(visible ? [timeNode(payload.expiresAt)] : []));
  setText($('nav-count-cap'), String(payload?.entries?.length ?? 0));

  $('cap-entries').replaceChildren(
    ...(visible
      ? payload.entries.map(item => {
          const li = el('li');
          const btn = el('button', undefined, 'feed-row');
          btn.type = 'button';
          btn.setAttribute('aria-current', String(selectedCapEntry?.id === item.id));
          btn.onclick = () => void selectCapEntry(item);

          const leftCol = el('span', undefined, 'feed-kind-col');
          leftCol.append(el('span', item.kind, 'feed-kind'));
          if (item.officialStatusText) leftCol.append(el('span', item.officialStatusText, 'feed-level'));

          const rightCol = el('span', undefined, 'feed-body-col');
          rightCol.append(
            el('span', `${item.volcano} · ${item.eventLabel}`, 'feed-volcano'),
            el('span', item.summary, 'feed-summary'),
          );
          const tm = timeNode(item.updatedAt);
          tm.className = 'feed-time stamp';
          rightCol.append(tm);

          btn.append(leftCol, rightCol);
          li.append(btn);
          return li;
        })
      : []),
  );
  scheduleCapDeadline();
  renderMap();
  if (visible && !selectedCapEntry) void selectCapEntry(payload.entries[0]);
}

async function selectCapEntry(entry) {
  selectedCapEntry = entry;
  selectedCapDetail = null;
  renderCapFeed(capState.status, capState.payload);

  const coords = VOLCANO_COORDS[entry.volcano.toLowerCase()];
  if (coords) capSelectedCoords = { lat: coords[0], lng: coords[1] };

  $('map-insp-empty').hidden = true;
  $('map-insp-body').hidden = false;
  setText($('map-insp-kicker'), `${entry.kind} · ${entry.officialStatusText || entry.eventLabel}`);
  setText($('map-insp-title'), `${entry.volcano} (${entry.eventLabel})`);
  setText($('map-insp-summary'), entry.summary || 'Memuat rincian resmi PVMBG');
  $('map-insp-params').replaceChildren();
  $('map-insp-instruction').hidden = true;

  const feedHref = officialMagmaHref(entry.link);
  $('map-insp-link').hidden = !feedHref;
  if (feedHref) $('map-insp-link').href = feedHref;

  const bridgeBtn = $('map-insp-bridge');
  bridgeBtn.hidden = false;
  bridgeBtn.onclick = () =>
    void bridgeToPosko({
      refId: entry.id.split(':').pop() ?? entry.id,
      title: `${entry.volcano} (${entry.eventLabel})`,
      summary: (selectedCapDetail?.description || entry.summary || entry.eventLabel).slice(0, 560),
      officialStatus: entry.officialStatusText || entry.kind,
    });

  const parts = entry.id.split(':');
  const kind = parts[2];
  const rawId = parts[3];
  if ((kind === 'ven' || kind === 'vona') && rawId) {
    try {
      const res = await fetch('/api/magma/cap-detail?' + new URLSearchParams({ kind, id: rawId }), {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const body = await res.json();
        if (body.detail && selectedCapEntry?.id === entry.id) {
          selectedCapDetail = body.detail;
          if (body.detail.center) capSelectedCoords = body.detail.center;
          if (body.detail.areaDesc) setText($('map-insp-title'), `${entry.volcano} · ${body.detail.areaDesc}`);
          if (body.detail.description) setText($('map-insp-summary'), body.detail.description);
          $('map-insp-params').replaceChildren(
            ...Object.entries(body.detail.parameters ?? {}).map(([k, v]) => {
              const span = el('span');
              span.append(document.createTextNode(k + ': '), el('strong', v));
              return span;
            }),
          );
          if (body.detail.instruction) {
            setText($('map-insp-instruction'), body.detail.instruction);
            $('map-insp-instruction').hidden = false;
          }
          const webHref = officialMagmaHref(body.detail.webUrl) ?? feedHref;
          if (webHref) {
            $('map-insp-link').href = webHref;
            $('map-insp-link').hidden = false;
          }
          renderMap();
        }
      }
    } catch { /* Keep summary fallback. */ }
  }
}

async function bridgeToPosko(payload) {
  if (busy || offline) return;
  busy = true;
  controls();
  try {
    await fetchState('/reference', payload);
    report('Rujukan MAGMA diterapkan ke Buletin B');
    showRole('posko');
  } catch (err) {
    report(err.message, true);
  } finally {
    busy = false;
    controls();
  }
}

async function loadCapFeed() {
  if (capBusy) return;
  capBusy = true;
  $('cap-load').disabled = true;
  renderCapFeed('loading');
  try {
    const res = await fetch('/api/magma/feed', {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    const body = await res.json();
    if (!res.ok || body.mode !== 'magma-public' || !Array.isArray(body.entries)) {
      renderCapFeed('unavailable');
    } else {
      renderCapFeed(body.status, body);
    }
  } catch {
    renderCapFeed('unavailable');
  } finally {
    capBusy = false;
    $('cap-load').disabled = false;
  }
}

/* Location Check */
let locBusy = false;
let lastLocPayload = null;

function hazardRow(title, text) {
  const row = el('div');
  row.append(el('dt', title), el('dd', text));
  return row;
}

function renderLocationResult(payload) {
  lastLocPayload = payload;
  $('loc-copy-status').textContent = '';
  const area = payload.area ?? {};
  const label = [area.kabKota, area.provinsi].filter(Boolean).join(', ') || 'Wilayah Indonesia';
  setText($('loc-area-name'), label);
  setText($('loc-area-coords'), `${payload.coordinates.lat}, ${payload.coordinates.lng}`);

  const h = payload.hazards ?? {};
  $('loc-hazards').replaceChildren(
    hazardRow(
      'KRB Gunung Api',
      h.volcano ? `${h.volcano.name ?? 'Gunung Api'} (KRB ${h.volcano.krbLevel ?? '-'}): ${h.volcano.remark ?? ''}` : 'Di luar zona KRB',
    ),
    ...(h.volcanoAdvisory ? [hazardRow('Pemodelan', `${h.volcanoAdvisory.name ?? ''}: ${h.volcanoAdvisory.remark ?? ''}`)] : []),
    hazardRow(
      'Gerakan Tanah',
      h.groundMovement ? `Zona ${h.groundMovement.level ?? '-'}: ${h.groundMovement.description ?? ''}` : 'Di luar zona kerentanan',
    ),
    hazardRow('KRB Gempabumi', h.earthquake ? `${h.earthquake.className ?? ''}` : 'Di luar zona KRB'),
    hazardRow('KRB Tsunami', h.tsunami ? `${h.tsunami.level ?? ''} (${h.tsunami.region ?? ''})` : 'Di luar zona KRB'),
  );
  $('loc-result').hidden = false;
  mapPinCoords = payload.coordinates;
  renderMap();
}

async function submitLocationCheck(event) {
  if (event) event.preventDefault();
  if (locBusy) return null;
  const latStr = $('loc-lat').value.trim();
  const lngStr = $('loc-lng').value.trim();
  const lat = Number(latStr);
  const lng = Number(lngStr);
  const statusEl = $('loc-status');

  if (!latStr || !lngStr || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -11.5 || lat > 6.5 || lng < 94.5 || lng > 141.5) {
    statusEl.dataset.state = 'unavailable';
    setText(statusEl, 'Koordinat di luar rentang Indonesia');
    return null;
  }

  locBusy = true;
  $('loc-submit').disabled = true;
  mapPinCoords = { lat, lng };
  renderMap();
  statusEl.dataset.state = 'loading';
  setText(statusEl, `Memeriksa zona PVMBG ${latStr}, ${lngStr}`);

  try {
    const res = await fetch('/api/magma/location?' + new URLSearchParams({ lat: String(lat), lng: String(lng) }), {
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    const body = await res.json();
    if (!res.ok || body.mode !== 'magma-public' || !body.hazards) {
      statusEl.dataset.state = 'unavailable';
      setText(statusEl, body.error || 'Profil lokasi tidak tersedia');
      return null;
    }
    statusEl.dataset.state = body.status;
    setText(statusEl, body.status === 'stale' ? 'Salinan cache kedaluwarsa' : 'Data KRB resmi dimuat');
    renderLocationResult(body);
    return body;
  } catch {
    statusEl.dataset.state = 'unavailable';
    setText(statusEl, 'Gagal menghubungi MAGMA');
    return null;
  } finally {
    locBusy = false;
    $('loc-submit').disabled = false;
  }
}

/* Capabilities, V2 VAR, Multibencana, CCTV */
let capabilitiesLoaded = false;
let magmaV2Enabled = false;
let v2VolcanoesByCode = new Map();
let magmaBusy = false;
let magmaDeadline = null;
let magmaView = { status: 'idle', payload: null };
let trainingBusy = false;
let trainingRequiresReload = false;

async function loadCapabilities() {
  capabilitiesLoaded = true;
  try {
    const res = await fetch('/api/magma/capabilities', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const cap = await res.json();
    magmaV2Enabled = Boolean(cap.magmaV2Enabled);
    if (magmaV2Enabled) {
      $('national-watch').hidden = false;
      const listRes = await fetch('/api/magma/volcanoes', { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
      if (listRes.ok) {
        const listBody = await listRes.json();
        if (Array.isArray(listBody.volcanoes) && listBody.volcanoes.length) {
          v2VolcanoesByCode = new Map(listBody.volcanoes.map(v => [v.code, v]));
          setOptions(
            $('v2-volcano-select'),
            listBody.volcanoes.map(v => ({ id: v.code, label: `${v.name} (${v.code}) · Level ${v.status}` })),
            cap.defaultVolcanoCode ?? listBody.volcanoes[0].code,
          );
          $('v2-volcano-picker').hidden = false;
          $('v2-volcano-select').onchange = () => {
            const picked = v2VolcanoesByCode.get($('v2-volcano-select').value);
            if (picked && Number.isFinite(picked.lat) && Number.isFinite(picked.lng)) {
              mapPinCoords = { lat: picked.lat, lng: picked.lng };
              renderMap();
            }
            if (magmaView.status === 'fresh' || magmaView.status === 'stale') {
              void loadMagma();
            }
          };
          renderSim3DOptions();
          if (currentRole === 'sim3d') rebuildSim3DScenario();
        }
      }
    }
  } catch { /* Optional capability check. */ }
}

async function loadVisualCameras(code = null) {
  if (!magmaV2Enabled) return;
  const targetCode = code ?? (!$('v2-volcano-picker').hidden ? $('v2-volcano-select').value : 'ALL');
  const btn = $('v2-visual-load');
  btn.disabled = true;
  $('v2-visual-section').hidden = false;
  $('v2-visual-grid').replaceChildren();
  const switchCamera = $('v2-visual-all');
  switchCamera.hidden = $('v2-volcano-picker').hidden && targetCode === 'ALL';
  switchCamera.disabled = true;
  setText(switchCamera, targetCode === 'ALL' ? 'Kamera gunung pilihan' : 'Lihat CCTV Indonesia');
  switchCamera.onclick = () => void loadVisualCameras(targetCode === 'ALL' ? null : 'ALL');
  $('v2-visual-section').scrollIntoView({block:'center'});
  const area = targetCode === 'ALL' ? 'Indonesia' : v2VolcanoesByCode.get(targetCode)?.name || targetCode;
  const statusEl = $('v2-visual-status');
  statusEl.hidden = false;
  setText(statusEl, `Memuat gambar kamera ${area}�`);

  try {
    const res = await fetch('/api/magma/visual?' + new URLSearchParams({ code: targetCode }), {
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    const body = await res.json();
    if (!res.ok || !Array.isArray(body.cameras)) throw new Error();
    const cams = body.cameras;
    if (!cams.length) {
      $('v2-visual-grid').replaceChildren();
      setText(statusEl, `MAGMA belum menyediakan gambar untuk ${area}.`);
      return;
    }
    setText(statusEl, `${area} � ${cams.length} gambar dari MAGMA${body.status === 'stale' ? ' (tersimpan)' : ''}. Waktu pengambilan tertera di tiap gambar.`);
    $('v2-visual-grid').replaceChildren(
      ...cams.map(cam => {
        const card = el('figure', undefined, 'visual-card');
        const img = el('img');
        img.loading = 'lazy';
        img.src = '/api/magma/visual-image?' + new URLSearchParams({ url: cam.imageUrl });
        img.alt = `${cam.name} stasiun ${cam.station} (${cam.sensor})`;
        img.addEventListener('error', () => {
          img.replaceWith(el('div', 'Citra stasiun tidak tersedia sementara', 'visual-fallback'));
        });
        const cap = el('figcaption', undefined, 'visual-meta');
        cap.append(
          el('strong', `${cam.name} · ${cam.station} (${cam.sensor})`),
          el('span', `${cam.capturedAt ?? ''} · MAGMA Indonesia, PVMBG`),
        );
        card.append(img, cap);
        return card;
      }),
    );
  } catch {
    setText(statusEl, 'Gambar gagal dimuat. Coba lagi nanti.');
  } finally {
    $('v2-visual-all').disabled = false;
    btn.disabled = false;
  }
}

async function loadCrossHazards() {
  if (!magmaV2Enabled) return;
  const btn = $('v2-hazards-load');
  $('v2-hazards-section').hidden = false;
  setText($('v2-hazards-body'), 'Memuat ringkasan Indonesia�');
  $('v2-hazards-section').scrollIntoView({block:'center'});
  btn.disabled = true;
  try {
    const res = await fetch('/api/magma/hazards', { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error();
    const h = await res.json();
    const parts = [];
    if (Array.isArray(h.volcanoLevels) && h.volcanoLevels.length) {
      parts.push(
        el(
          'p',
          'Status gunung api: ' +
            h.volcanoLevels.map(l => `${l.status}: ${l.count}${l.level >= 3 && l.volcanoes?.length ? ' (' + l.volcanoes.join(', ') + ')' : ''}`).join(' | '),
        ),
      );
    }
    if (h.groundMovement) {
      const p = el('p', `Gerakan tanah: ${h.groundMovement.title}`);
      const href = officialMagmaHref(h.groundMovement.url);
      if (href) {
        const a = el('a', 'Lihat detail');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        p.append(' ', a);
      }
      parts.push(p);
    }
    if (h.earthquake) {
      const p = el('p', `Gempa bumi: ${h.earthquake.title} (M ${h.earthquake.magnitude ?? '-'})`);
      const href = officialMagmaHref(h.earthquake.url);
      if (href) {
        const a = el('a', 'Lihat detail');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        p.append(' ', a);
      }
      parts.push(p);
    }
    $('v2-hazards-body').replaceChildren(...parts);
    if (!parts.length) setText($('v2-hazards-body'), 'Belum ada ringkasan dari MAGMA.');
  } catch {
    setText($('v2-hazards-body'), 'Ringkasan gagal dimuat. Coba lagi nanti.');
  } finally {
    btn.disabled = false;
  }
}

function readMagmaPayload(payload, httpStatus) {
  if (!payload || payload.mode !== 'magma' || !Array.isArray(payload.reports)) throw new Error('Invalid MAGMA response');
  const { status, reports, fetchedAt, expiresAt, sourceUrl } = payload;
  if (httpStatus === 503 && (status === 'disabled' || status === 'unavailable')) return { status, payload: { sourceUrl } };
  const validRecord = r =>
    r &&
    typeof r.name === 'string' &&
    Boolean(r.name.trim()) &&
    r.name.length <= 160 &&
    typeof r.code === 'string' &&
    /^[A-Z0-9]{2,10}$/.test(r.code) &&
    Number.isSafeInteger(r.officialStatus) &&
    typeof r.noticeNumber === 'string' &&
    /^\d{1,24}$/.test(r.noticeNumber) &&
    r.id === r.code + ':' + r.noticeNumber &&
    reportDateOnly(r.reportDate);
  if (
    httpStatus !== 200 ||
    (status !== 'fresh' && status !== 'stale') ||
    !instant(fetchedAt) ||
    !instant(expiresAt) ||
    Date.parse(expiresAt) <= Date.parse(fetchedAt) ||
    reports.length < 1 ||
    reports.length > 2 ||
    !reports.every(validRecord)
  ) {
    throw new Error('Invalid MAGMA data');
  }
  const training = readTrainingReceipts(payload.trainingReceipts);
  return {
    status,
    payload: {
      fetchedAt,
      expiresAt,
      sourceUrl,
      reports,
      training,
      loadedActiveId: training?.activeReportId ?? null,
    },
  };
}

function magmaRow(record) {
  const li = el('li', undefined, 'var-item');
  const head = el('div', undefined, 'panel-card-head');
  head.append(el('h3', `${record.name} (${record.code})`), el('span', `Status ${record.officialStatus}`, 'warn-text'));
  li.append(head);

  const kv = el('dl', undefined, 'kv-table');
  const d1 = el('div');
  d1.append(el('dt', 'Nomor laporan'), el('dd', record.noticeNumber, 'stamp'));
  const d2 = el('div');
  d2.append(el('dt', 'Tanggal'), el('dd', record.reportDate, 'stamp'));
  kv.append(d1, d2);
  li.append(kv);

  if (record.periodText) li.append(el('p', record.periodText, 'muted'));
  if (record.visualText) li.append(el('p', 'Visual: ' + record.visualText));
  if (Array.isArray(record.seismicSummary) && record.seismicSummary.length) {
    li.append(el('p', 'Kegempaan: ' + record.seismicSummary.join('; '), 'muted'));
  }
  if (record.recommendation) li.append(el('pre', record.recommendation, 'code-prose'));

  const rowActions = el('div', undefined, 'action-row');
  const bridge = el('button', 'Jadikan rujukan posko', 'btn-secondary bridge-btn');
  bridge.type = 'button';
  bridge.onclick = () =>
    void bridgeToPosko({
      refId: record.id,
      title: `${record.name} (${record.noticeNumber})`,
      summary: (record.visualText || record.periodText || 'Laporan VAR PVMBG').slice(0, 560),
      officialStatus: 'Status ' + record.officialStatus,
    });
  rowActions.append(bridge);

  const href = officialMagmaHref(record.reportUrl);
  if (href) {
    const link = el('a', 'Buka di MAGMA', 'btn-secondary');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    rowActions.append(link);
  }
  li.append(rowActions);
  return li;
}

function clearMagmaDeadline() {
  if (magmaDeadline !== null) clearTimeout(magmaDeadline);
  magmaDeadline = null;
}

function scheduleMagmaDeadline() {
  const { status, payload } = magmaView;
  if (status !== 'fresh') return;
  const delay = Math.max(1, Math.min(2_147_483_647, Date.parse(payload.expiresAt) - Date.now()));
  magmaDeadline = setTimeout(() => {
    magmaDeadline = null;
    expireMagmaIfNeeded();
  }, delay);
}

function renderMagma(status, payload = null) {
  clearMagmaDeadline();
  if (status === 'fresh' && Date.now() >= Date.parse(payload.expiresAt)) status = 'stale';
  magmaView = { status, payload };
  const banner = $('magma-status');
  banner.dataset.state = status;
  const words = {
    idle: 'Siap memuat laporan VAR PVMBG',
    loading: 'Memuat laporan VAR MAGMA',
    disabled: 'Kredensial V2 belum aktif di .env server',
    unavailable: 'Laporan VAR belum tersedia',
    fresh: 'Laporan VAR resmi dimuat',
    stale: 'Salinan cache kedaluwarsa',
  };
  setText(banner, words[status] ?? '');
  $('magma-source').href = officialMagmaHref(payload?.sourceUrl) ?? magmaPortal;
  const visible = status === 'fresh' || status === 'stale';
  $('magma-cache').hidden = !visible;
  $('magma-results').hidden = !visible;
  $('magma-fetched').replaceChildren(...(visible ? [timeNode(payload.fetchedAt)] : []));
  $('magma-expires').replaceChildren(...(visible ? [timeNode(payload.expiresAt)] : []));
  $('magma-reports').replaceChildren(...(visible ? payload.reports.map(magmaRow) : []));
  scheduleMagmaDeadline();
  renderMagmaTraining();
}

function expireMagmaIfNeeded() {
  const { status, payload } = magmaView;
  if (status === 'fresh' && Date.now() >= Date.parse(payload.expiresAt)) {
    clearMagmaDeadline();
    magmaView.status = 'stale';
    $('magma-status').dataset.state = 'stale';
    setText($('magma-status'), 'Salinan cache kedaluwarsa');
    renderMagmaTraining();
  }
}

async function loadMagma() {
  if (magmaBusy || trainingBusy || currentRole !== 'magma') return;
  magmaBusy = true;
  trainingRequiresReload = false;
  $('magma-report-choice').value = '';
  $('magma-dusun-choice').value = '';
  trainingFeedback();
  $('magma-load').disabled = true;
  renderMagma('loading');

  try {
    const selectedCode = !$('v2-volcano-picker').hidden ? $('v2-volcano-select').value : '';
    const picked = selectedCode ? v2VolcanoesByCode.get(selectedCode) : null;
    if (picked && Number.isFinite(picked.lat) && Number.isFinite(picked.lng)) {
      mapPinCoords = { lat: picked.lat, lng: picked.lng };
      renderMap();
    }
    const endpoint = selectedCode ? '/api/magma/var?' + new URLSearchParams({ code: selectedCode }) : magmaV2Enabled ? '/api/magma/var' : '/api/magma/volcano';
    const res = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    const result = readMagmaPayload(await res.json(), res.status);
    renderMagma(result.status, result.payload);

  } catch {
    renderMagma('unavailable');
  } finally {
    magmaBusy = false;
    updateMagmaActions();
  }
}

/* Training receipts */
const reportIdPattern = /^[A-Z0-9]{2,10}:\d{1,24}$/;
const isReportId = id => typeof id === 'string' && reportIdPattern.test(id);
const receiptNotice = id => (isReportId(id) ? id.slice(id.indexOf(':') + 1) : null);

function readTrainingReceipts(value) {
  if (!value || typeof value.canConfirm !== 'boolean' || !Array.isArray(value.rows) || value.rows.length !== 3 || !value.counts) return null;
  const { canConfirm, activeReportId, latestKnownReportId, rows, counts } = value;
  if (!(activeReportId === null || isReportId(activeReportId)) || !(latestKnownReportId === null || isReportId(latestKnownReportId))) return null;
  if ((canConfirm ? !activeReportId || activeReportId !== latestKnownReportId : activeReportId !== null)) return null;
  return {
    canConfirm,
    activeReportId,
    latestKnownReportId,
    counts,
    rows: rows.map(r => ({ id: r.id, name: r.name, receipt: r.receipt, status: r.status })),
  };
}

function trainingFeedback(text = '', isError = false) {
  const box = $('magma-training-feedback');
  setText(box, text);
  box.style.color = isError ? 'var(--danger)' : '';
}

function readTrainingChoice() {
  const payload = magmaView.payload;
  const training = payload?.training;
  if (!training?.canConfirm || trainingRequiresReload || magmaView.status !== 'fresh') return null;
  const reportId = $('magma-report-choice').value;
  const dusunId = $('magma-dusun-choice').value;
  const reportItem = payload.reports.find(r => r.id === reportId);
  const dusunItem = training.rows.find(r => r.id === dusunId);
  if (!reportItem || !dusunItem) return null;
  return {
    report: reportItem,
    dusun: dusunItem,
    recorded: reportId === training.activeReportId && Boolean(dusunItem.receipt) && dusunItem.status === 'current',
  };
}

function updateMagmaActions() {
  $('magma-load').disabled = magmaBusy || trainingBusy;
  const choice = readTrainingChoice();
  const blocked = magmaBusy || trainingBusy || magmaView.status !== 'fresh' || trainingRequiresReload || !magmaView.payload?.training?.canConfirm;
  $('magma-report-choice').disabled = blocked;
  $('magma-dusun-choice').disabled = blocked;
  $('magma-confirm').disabled = blocked || !choice || choice.recorded;
  const hint = $('magma-training-hint');
  if (!hint) return;
  hint.hidden = !choice || !choice.recorded;
  if (choice?.recorded) setText(hint, `Sudah tercatat no. ${choice.report.noticeNumber}`);
}

function renderMagmaTraining() {
  const section = $('magma-training');
  const training = magmaView.payload?.training;
  if ((magmaView.status !== 'fresh' && magmaView.status !== 'stale') || !training) {
    section.hidden = true;
    updateMagmaActions();
    return;
  }
  section.hidden = false;
  const activeNotice = receiptNotice(training.activeReportId);
  $('magma-training-count').hidden = !training.canConfirm;
  if (training.canConfirm) setText($('magma-training-count'), `${training.counts.current}/3`);
  setText($('magma-training-version'), activeNotice ? `No. aktif: ${activeNotice}` : 'Data kedaluwarsa');

  $('magma-training-rows').replaceChildren(
    ...training.rows.map(row => {
      const li = el('li');
      const right = el('span', row.status === 'current' ? `No. ${receiptNotice(row.receipt?.reportId)}` : 'Belum');
      li.append(el('span', row.name), right);
      return li;
    }),
  );

  const formOpen = magmaView.status === 'fresh' && training.canConfirm && !trainingRequiresReload;
  $('magma-confirm-form').hidden = !formOpen;
  $('magma-training-blocked').hidden = formOpen;
  if (formOpen) {
    setOptions($('magma-report-choice'), magmaView.payload.reports.map(r => ({ id: r.id, label: `No. ${r.noticeNumber}` })), training.activeReportId);
    setOptions($('magma-dusun-choice'), training.rows.map(r => ({ id: r.id, label: r.name })));
  } else {
    setText($('magma-training-blocked'), 'Muat ulang laporan VAR untuk mencatat latihan');
  }
  updateMagmaActions();
}

async function confirmMagmaTraining(event) {
  event.preventDefault();
  if (magmaBusy || trainingBusy || currentRole !== 'magma') return;
  expireMagmaIfNeeded();
  const choice = readTrainingChoice();
  if (!choice || choice.recorded) return;
  trainingBusy = true;
  updateMagmaActions();
  trainingFeedback('Mencatat');
  try {
    const res = await fetch('/api/magma/confirm-training', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ reportId: choice.report.id, dusunId: choice.dusun.id }),
      signal: AbortSignal.timeout(8_000),
    });
    const out = await res.json();
    const snapshot = out?.mode === 'magma-training' ? readTrainingReceipts(out.trainingReceipts) : null;
    if (snapshot) magmaView.payload.training = snapshot;
    if (res.status === 200 && snapshot) {
      trainingFeedback(`${choice.dusun.name} dicatat untuk no. ${choice.report.noticeNumber}`);
    } else {
      trainingRequiresReload = true;
      trainingFeedback('Muat ulang laporan VAR', true);
    }
  } catch {
    trainingRequiresReload = true;
    trainingFeedback('Gagal mencatat', true);
  } finally {
    trainingBusy = false;
    expireMagmaIfNeeded();
    renderMagmaTraining();
  }
}

/* ---------------- WIRE CONTROLS & NAVIGATION ---------------- */
$('layer-osm-btn').onclick = () => {
  const map = ensureLeafletMap();
  osmEnabled = !osmEnabled;
  $('layer-osm-btn').setAttribute('aria-pressed', String(osmEnabled));
  if (!map || !osmTileLayer) return;
  if (osmEnabled) osmTileLayer.addTo(map);
  else map.removeLayer(osmTileLayer);
};

$('layer-wms-btn').onclick = () => {
  const map = ensureLeafletMap();
  wmsEnabled = !wmsEnabled;
  $('layer-wms-btn').setAttribute('aria-pressed', String(wmsEnabled));
  if (!map || !wmsOverlayLayer) return;
  if (wmsEnabled) {
    wmsOverlayLayer.addTo(map);
    map.fitBounds(JABAR_BOUNDS, { padding: [16, 16] });
  } else {
    map.removeLayer(wmsOverlayLayer);
  }
};

$('map-zoom-in').onclick = () => ensureLeafletMap()?.zoomIn();
$('map-zoom-out').onclick = () => ensureLeafletMap()?.zoomOut();
$('map-focus-java').onclick = () => ensureLeafletMap()?.fitBounds(JAVA_BALI_BOUNDS, { padding: [16, 16] });
$('map-focus-idn').onclick = () => ensureLeafletMap()?.fitBounds(INDONESIA_BOUNDS, { padding: [16, 16] });

for (const k of ['roster', 'add', 'log']) {
  $('dock-tab-' + k).onclick = () => setDockTab(k);
}
for (const key of ['cap', 'var', 'loc']) {
  $('magma-sub-' + key).onclick = () => setMagmaSubtab(key);
}

$('add-dusun-form').onsubmit = async event => {
  event.preventDefault();
  if (busy || offline) return;
  const name = $('add-dusun-name').value.trim();
  const sector = $('add-dusun-sector').value.trim();
  const lat = $('add-dusun-lat').value.trim();
  const lng = $('add-dusun-lng').value.trim();
  const popRaw = $('add-dusun-pop')?.value.trim() ?? '';
  const affRaw = $('add-dusun-aff')?.value.trim() ?? '';
  if (!name) return;
  const population = popRaw ? Number(popRaw) : 0;
  const affected = affRaw ? Number(affRaw) : 0;
  setText($('add-dusun-feedback'), 'Menyimpan');
  try {
    await fetchState('/dusun', { name, sector, lat: lat || null, lng: lng || null, population, affected, evacuated: 0 });
    $('add-dusun-form').reset();
    selectedDusunId = data.dusun[data.dusun.length - 1]?.id ?? selectedDusunId;
    setDockTab('roster');
    renderRoster();
    renderInlineInspector();
    report(`${name} ditambahkan`);
  } catch (err) {
    setText($('add-dusun-feedback'), err.message);
  }
};

$('insp-impact-form').onsubmit = async event => {
  event.preventDefault();
  if (busy || offline || !selectedDusunId) return;
  const population = Number($('insp-imp-pop').value);
  const affected = Number($('insp-imp-aff').value);
  const evacuated = Number($('insp-imp-evac').value);
  if (affected > population || evacuated > affected || population < 0 || affected < 0 || evacuated < 0) {
    setText($('insp-feedback'), 'Periksa: 0 <= mengungsi <= terdampak <= total warga');
    return;
  }
  await mutate('dusun/impact', { dusunId: selectedDusunId, population, affected, evacuated }, 'Jumlah warga diperbarui');
};

$('preset-select').onchange = async () => {
  const presetId = $('preset-select').value;
  if (presetId === 'custom') return;
  selectedDusunId = null;
  await mutate('preset', { presetId }, 'Wilayah diperbarui');
};

$('insp-ack-btn').onclick = () => {
  const target = data?.dusun.find(d => d.id === selectedDusunId);
  if (target) showRole('dusun', target);
};

$('insp-copy-btn').onclick = async () => {
  const record = data?.summary.rows.find(r => r.id === selectedDusunId);
  if (!record) return;
  await copyText(buildReminderDraft(record, data.state.active), $('insp-feedback'));
};

$('insp-remove-btn').onclick = async () => {
  const target = data?.dusun.find(d => d.id === selectedDusunId);
  if (target && window.confirm(`Hapus ${target.name}?`)) {
    await mutate('dusun/remove', { dusunId: target.id }, `${target.name} dihapus`);
  }
};

$('cap-load').onclick = loadCapFeed;
$('location-form').onsubmit = submitLocationCheck;
$('loc-copy-brief').onclick = async () => {
  if (!lastLocPayload) return;
  const h = lastLocPayload.hazards ?? {};
  const area = [lastLocPayload.area?.kabKota, lastLocPayload.area?.provinsi].filter(Boolean).join(', ');
  const text = [
    '[DRAF KESIAPSIAGAAN POSKO - BUKAN PERINGATAN RESMI PVMBG]',
    `Sumber: MAGMA Indonesia, PVMBG (${clock.format(new Date(lastLocPayload.fetchedAt))} WIB)`,
    `Wilayah: ${area} (${lastLocPayload.coordinates.lat}, ${lastLocPayload.coordinates.lng})`,
    `- Gunung Api: ${h.volcano ? h.volcano.name + ' KRB ' + h.volcano.krbLevel : 'Di luar KRB'}`,
    `- Gerakan Tanah: ${h.groundMovement ? h.groundMovement.level : 'Di luar kerentanan'}`,
  ].join('\n');
  await copyText(text, $('loc-copy-status'));
};

for (const btn of document.querySelectorAll('.text-chip')) {
  btn.onclick = () => {
    $('loc-lat').value = btn.dataset.lat;
    $('loc-lng').value = btn.dataset.lng;
    void submitLocationCheck();
  };
}

$('magma-confirm-form').onsubmit = confirmMagmaTraining;
$('magma-report-choice').onchange = $('magma-dusun-choice').onchange = () => {
  trainingFeedback();
  updateMagmaActions();
};
$('magma-load').onclick = loadMagma;
for (const [id, load] of [['v2-visual-load', () => loadVisualCameras('ALL')], ['v2-hazards-load', loadCrossHazards]]) {
  const panel = $(id).parentElement;
  panel.addEventListener('toggle', () => {
    if (panel.open && !$(id).disabled) void load();
  });
}

document.addEventListener('visibilitychange', () => {
  expireMagmaIfNeeded();
  expireFeedIfNeeded();
});
window.addEventListener('focus', () => {
  expireMagmaIfNeeded();
  expireFeedIfNeeded();
});

for (const key of filterKeys) {
  $('filter-' + key).onclick = () => {
    rosterFilter = key;
    renderRoster();
  };
}

$('map-toggle').onclick = () => {
  const open = $('map-toggle').getAttribute('aria-expanded') !== 'true';
  $('map-toggle').setAttribute('aria-expanded', String(open));
  setText($('map-toggle'), open ? 'Tutup peta wilayah' : 'Buka peta wilayah');
  if (open) requestAnimationFrame(() => {
    ensureLeafletMap()?.invalidateSize({ animate: false });
    fitPresetBounds(data?.presetId);
    renderMap();
    $('posko-map').scrollIntoView({block: 'nearest'});
  });
};
$('home-tab').onclick=()=>{report();showRole('home');};
$('tools-tab').onclick=()=>$('extras').showModal();
$('go-public').onclick=()=>{showRole('publik');$('publik-search').focus();};
$('posko-tab').onclick = () => { report(); showRole('posko'); };
$('magma-tab').onclick = () => { report(); showRole('magma'); };
$('dusun-tab').onclick = () => { report(); showRole('dusun'); };
$('sim3d-tab').onclick = () => { report(); showRole('sim3d'); };
$('publik-tab').onclick = () => { report(); showRole('publik'); };

/* ---------------- PANTAU PUBLIK LUAR WILAYAH ---------------- */
let publikPresetChoice = 'active';
let publikPayload = null;

let publicRequest=0, visibleRows=[];
async function loadPublicImpact() {
  const seq=++publicRequest;
  try {
    const query = publikPresetChoice !== 'active' ? '?' + new URLSearchParams({ preset: publikPresetChoice }) : '';
    const res=await fetch('/api/public/impact'+query,{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!res.ok) throw Error();
    const payload=await res.json();
    if(seq!==publicRequest)return;
    publikPayload=payload;
    renderPublik();
    $('citizen-loading').hidden=true;
    $('load-problem').hidden=true;
    $('citizen-results').hidden=false;
  }catch{
    if(seq!==publicRequest)return;
    $('citizen-loading').hidden=true;
    $('load-problem').hidden=false;
    $('citizen-results').hidden=true;
    setText($('publik-updated'),'belum tersedia');
    setText($('publik-sync-pill'),'');
  }
}
$('retry-public').onclick=loadPublicImpact;
$('big-type').onclick=()=>{
  const on=$('publik').classList.toggle('larger');
  $('big-type').setAttribute('aria-pressed',String(on));
  setText($('big-type'),on?'Ukuran biasa':'Perbesar teks');
};
$('clear-search').onclick=()=>{$('publik-search').value='';renderPublik();$('publik-search').focus();};
function renderPublik() {
  if (!publikPayload) return;
  const p = publikPayload;
  const regionSelect = $('publik-region-select');
  if (p.presets?.length) {
    const opts = [
      { id: 'active', label: p.isLiveSession ? 'Posko · '+p.regionLabel : 'Kembali ke posko' },
      ...p.presets.filter(item=>!(p.isLiveSession && publikPresetChoice==='active' && item.label===p.regionLabel)).map(item => ({ id: item.id, label: item.label })),
    ];
    setOptions(regionSelect, opts, publikPresetChoice);
  }

  const totals = p.impactTotals ?? { population: 0, affected: 0, evacuated: 0, remainingAtRisk: 0 };
  const pctAff = totals.population > 0 ? Math.round((totals.affected / totals.population) * 100) : 0;
  setText($('publik-affected'), totals.affected.toLocaleString('id-ID'));
  setText($('publik-affected-pct'), `${pctAff}% dari warga terdata`);
  setText($('publik-evacuated'), totals.evacuated.toLocaleString('id-ID'));
  setText($('publik-remaining'), totals.remainingAtRisk.toLocaleString('id-ID'));
  setText($('publik-population'), totals.population.toLocaleString('id-ID'));
  setText($('publik-dusun-total'), `${p.rows?.length ?? 0} dusun terpantau`);
  setText($('publik-attribution'),'Angka simulasi posko · Rujukan MAGMA Indonesia, PVMBG · Bukan kanal peringatan resmi PVMBG.');
  setText($('publik-sync-pill'), p.isLiveSession ? '' : 'Contoh wilayah');

  if (p.generatedAt) $('publik-updated').replaceChildren(timeNode(p.generatedAt));

  const q = ($('publik-search')?.value ?? '').trim().toLowerCase();
  const filtered = (p.rows ?? [])
    .slice()
    .sort((a, b) => {
      const pa = PRIORITY_WEIGHT[a.priority] ?? 3;
      const pb = PRIORITY_WEIGHT[b.priority] ?? 3;
      if (pa !== pb) return pa - pb;
      return (b.affected ?? 0) - (a.affected ?? 0);
    })
    .filter(r => !q || `${r.name}`.toLowerCase().includes(q));

  visibleRows=filtered;
  $('clear-search').hidden=!q;
  $('share-resident').hidden=!filtered.length;
  setText($('total-region'),'Jumlah seluruh wilayah · '+p.regionLabel);
  setText($('publik-subtitle'),q?filtered.length+' dusun ditemukan':'Kabar dari '+filtered.length+' dusun');
  $('publik-empty').hidden = filtered.length > 0;
  $('publik-rows').replaceChildren(
    ...filtered.map(r => {
      const li = el('li');
      const top = el('div', undefined, 'publik-row-top');
      const titleCol = el('div', undefined, 'publik-row-title');
      titleCol.append(
        el('strong', r.name),
        el('span', r.areaLabel ? `${r.sector} · ${r.areaLabel}` : r.sector, 'muted'),
      );

      const badgeRow = el('div', undefined, 'action-row');
      const ack = r.bulletinStatus === 'current' ? 'Koordinator sudah menerima pesan terbaru'
        : r.bulletinStatus === 'old' ? 'Koordinator baru menerima pesan sebelumnya' : 'Belum ada konfirmasi dari koordinator';
      badgeRow.append(el('span',ack,'status-text '+r.bulletinStatus));
      top.append(titleCol);
      const nums=el('dl',undefined,'family-counts');
      for(const [label,value] of [['Terdampak',r.affected],['Mengungsi',r.evacuated],['Belum mengungsi',r.remainingAtRisk]]){
        const item=el('div');
        item.append(el('dt',label),el('dd',Number(value).toLocaleString('id-ID')));
        nums.append(item);
      }
      titleCol.append(badgeRow);
      li.append(top,nums);
      if(r.impactUpdatedAt)li.append(el('span','Laporan dicatat '+clock.format(new Date(r.impactUpdatedAt))+' WIB','muted'));
      return li;
    }),
  );

  const activeB = p.bulletins?.find(b => b.id === p.activeVersion);

  const tableRows = [
    ['Wilayah pantauan', p.regionLabel],
    ['Buletin posko aktif', activeB ? `${activeB.id} (${activeB.title})` : p.activeVersion],
    ['Dusun sudah terima', `${p.counts?.current ?? 0} dari ${p.rows?.length ?? 0} dusun`],

  ];
  if (p.magmaReference?.label) {
    tableRows.push(['Rujukan MAGMA posko', `${p.magmaReference.label} (${p.magmaReference.officialStatus || 'MAGMA'})`]);
  }
  $('publik-status-table').replaceChildren(
    ...tableRows.map(([k, v]) => {
      const box = el('div');
      box.append(el('dt', k), el('dd', v));
      return box;
    }),
  );
  setText(
    $('publik-magma-note'),
    p.magmaReference
      ? `Terhubung ke rujukan resmi ${p.magmaReference.source}.`
      : 'Laporan gunung api berasal dari MAGMA Indonesia, PVMBG. Jumlah warga berasal dari latihan posko.',
  );
}

$('publik-region-select').onchange = () => {
  publikPresetChoice = $('publik-region-select').value;
  $('publik-search').value='';
  $('citizen-results').hidden=true;
  $('citizen-loading').hidden=false;
  publikPayload=null;
  void loadPublicImpact();
};
$('publik-search').oninput = renderPublik;
$('publik-open-3d').onclick = () => showRole('sim3d');
$('publik-open-magma').onclick = () => showRole('magma');
$('publik-copy-link').onclick = async () => {
  const url = new URL(window.location.href);
  url.search = '?view=publik' + (publikPresetChoice && publikPresetChoice !== 'active' ? '&preset=' + encodeURIComponent(publikPresetChoice) : '');
  const q=$('publik-search').value.trim();
  if(q)url.searchParams.set('dusun',q);
  url.hash='';
  await copyResident(url.toString());
};
async function copyResident(text){
  try {await navigator.clipboard.writeText(text);report('Sudah disalin. Tempel di pesan keluarga.');}
  catch {window.prompt('Salin teks berikut secara manual',text);}
}
$('publik-copy-summary').onclick=async()=>{
  if(!publikPayload||!visibleRows.length)return;
  await copyResident(['LATIHAN SAMBUNG DESA · Data contoh, bukan laporan kejadian nyata.',
    publikPayload.regionLabel+' · Disalin '+clock.format(new Date())+' WIB',
    ...visibleRows.map(r=>r.name+' — '+r.affected+' terdampak, '+r.evacuated+' sudah mengungsi, '+r.remainingAtRisk+' belum mengungsi.'),
    'Sumber angka: simulasi posko. Bukan peringatan resmi PVMBG.'].join('\n'));
};

/* ---------------- 3D VOLCANO & FLOW SIMULATION ---------------- */
let volcano3D = null;
let sim3dScenario = null;
let sim3dRegime = 'lava';
let sim3dIntensity = 'medium';
let sim3dVolcanoCode = 'RANUM';
let sim3dManualVolcano = false;
let sim3dCutaway = false;
let sim3dTimeHours = 0;
let sim3dPlaying = false;
let sim3dSpeedMult = 30;
let sim3dSelectedTarget = null;
let sim3dPlayTimer = null;
let sim3dLastTick = 0;
let sim3dUserScrubbed = false;

function presetDefaultVolcanoCode(presetId) {
  if (presetId === 'merapi') return 'MER';
  if (presetId === 'semeru') return 'SMR';
  return 'RANUM';
}

function renderSim3DOptions() {
  const select = $('sim3d-volcano-select');
  if (!select) return;
  const opts = [
    { id: 'RANUM', label: 'Gunung Ranum (Simulasi latihan · 2.400 m)' },
    { id: 'MER', label: 'Merapi · Magelang / DIY (2.968 m)' },
    { id: 'SMR', label: 'Semeru · Lumajang (3.676 m)' },
  ];
  const seen = new Set(opts.map(o => o.id));
  for (const v of v2VolcanoesByCode.values()) {
    if (!Number.isFinite(v.lat) || !Number.isFinite(v.lng)) continue;
    if (seen.has(v.code)) {
      const target = opts.find(o => o.id === v.code);
      if (target) target.label = `${v.name} (${v.code}) · Level ${v.status} · ${v.elevation ?? '-'} m`;
      continue;
    }
    opts.push({
      id: v.code,
      label: `${v.name} (${v.code}) · Level ${v.status} · ${v.elevation ?? '-'} m`,
    });
  }
  const preferred = opts.some(o => o.id === sim3dVolcanoCode) ? sim3dVolcanoCode : presetDefaultVolcanoCode(data?.presetId);
  setOptions(select, opts, preferred);
  sim3dVolcanoCode = select.value;
}

function ensureSim3D() {
  if (volcano3D) return volcano3D;
  volcano3D = createVolcano3DView({
    canvas: $('sim3d-canvas'),
    labelLayer: $('sim3d-labels'),
    onSelectTarget: targetId => {
      sim3dSelectedTarget = targetId;
      renderSim3DRoster();
      volcano3D?.setSelectedTarget(targetId);
    },
  });
  $('sim3d-fallback').hidden = Boolean(volcano3D.supported);
  return volcano3D;
}

function updateSim3DClockAndSlider() {
  if (!sim3dScenario) return;
  setText($('sim3d-clock'), 't = ' + formatDurationId(sim3dTimeHours));
  const slider = $('sim3d-time-slider');
  const maxH = Math.max(0.05, sim3dScenario.maxHours);
  const pct = Math.max(0, Math.min(100, (sim3dTimeHours / maxH) * 100));
  if (document.activeElement !== slider) slider.value = pct.toFixed(1);
}

function renderSim3DRoster() {
  if (!sim3dScenario) return;
  const list = $('sim3d-eta-list');
  const { paths } = sim3dScenario;
  if (!sim3dSelectedTarget || !paths.some(p => p.targetId === sim3dSelectedTarget)) {
    sim3dSelectedTarget = paths[0]?.targetId ?? null;
  }

  list.replaceChildren(
    ...paths.map(path => {
      const sample = sampleFlowFrontAtTime(path, sim3dTimeHours);
      const li = el('li');
      const btn = el('button', undefined, 'dusun-row');
      btn.type = 'button';
      btn.setAttribute('aria-current', String(sim3dSelectedTarget === path.targetId));

      const left = el('span', undefined, 'row-main');
      left.append(
        el('span', path.name, 'row-name'),
        el('span', `${path.pathLengthKm} km lembah · d elev ${(path.startElevM - path.endElevM).toLocaleString('id-ID')} m`, 'row-sector'),
      );

      const right = el('span', undefined, 'row-right');
      const eta = el('span', undefined, 'eta-time stamp');
      if (sample.reached) {
        eta.dataset.state = 'arrived';
        setText(eta, `Tiba (${formatDurationId(path.etaHours)})`);
      } else if (sample.progress > 0.05) {
        eta.dataset.state = 'approaching';
        setText(eta, `Sisa ${formatDurationId(sample.etaRemainingHours)}`);
      } else {
        setText(eta, `ETA ${formatDurationId(path.etaHours)}`);
      }
      right.append(
        eta,
        el('span', `~${path.avgSpeedKmh} km/jam`, 'muted'),
      );

      btn.append(left, right);
      btn.onclick = () => {
        sim3dSelectedTarget = path.targetId;
        renderSim3DRoster();
        volcano3D?.setSelectedTarget(path.targetId);
      };
      li.append(btn);
      return li;
    }),
  );

  const selected = paths.find(p => p.targetId === sim3dSelectedTarget) ?? paths[0];
  if (selected) {
    const provText = selected.isRealCoordinate
      ? 'Jarak lurus ' + selected.straightDistKm + ' km dihitung dari koordinat nyata dusun & puncak.'
      : selected.farFromSelectedVolcano
        ? 'Dusun berjarak ' + selected.farDistanceKm + ' km dari gunung dipilih; proyeksi latihan ' + selected.straightDistKm + ' km dipakai.'
        : 'Sektor latihan Gunung Ranum (' + selected.straightDistKm + ' km dari kawah).';
    setText(
      $('sim3d-route-note'),
      `${selected.name}: elevasi ${selected.startElevM} -> ${selected.endElevM} m mdpl, laju rata-rata ${selected.avgSpeedKmh} km/jam (${formatDurationId(selected.etaHours)}). ${provText}`,
    );
  }
}

function rebuildSim3DScenario() {
  if (!data) return;
  const presetId = data.presetId ?? 'ranum';
  const v2Volc = v2VolcanoesByCode.get(sim3dVolcanoCode) ?? null;
  const fallbackVolc = BUILTIN_VOLCANO_PROFILES[sim3dVolcanoCode] ?? null;
  const selectedVolcano = v2Volc ?? fallbackVolc;

  sim3dScenario = simulateFlowScenario({
    presetId,
    volcano: sim3dVolcanoCode === 'RANUM' ? null : selectedVolcano,
    dusunList: data.dusun ?? [],
    regimeId: sim3dRegime,
    intensityId: sim3dIntensity,
  });

  const p = sim3dScenario.profile;
  setText($('sim3d-title'), p.name);
  setText(
    $('sim3d-magma-badge'),
    p.officialStatus ? `MAGMA Level ${p.officialStatus} (resmi)` : 'Simulasi latihan posko',
  );
  setText(
    $('sim3d-elev-info'),
    `${p.name} · Puncak ${p.summitM.toLocaleString('id-ID')} m mdpl · Eksagerasi 2.55x`,
  );
  setText($('sim3d-regime-summary'), sim3dScenario.regime.shortLabel);

  if (!sim3dUserScrubbed) {
    sim3dTimeHours = Number((sim3dScenario.maxHours * 0.24).toFixed(3));
  } else {
    sim3dTimeHours = Math.min(sim3dTimeHours, sim3dScenario.maxHours);
  }

  updateSim3DClockAndSlider();
  renderSim3DRoster();
  if (volcano3D) {
    volcano3D.updateScenario(sim3dScenario, { selectedId: sim3dSelectedTarget });
    volcano3D.setTimeHours(sim3dTimeHours);
  }
}

function syncSim3DWithSession() {
  if (!data) return;
  if (!sim3dManualVolcano) {
    sim3dVolcanoCode = presetDefaultVolcanoCode(data.presetId);
  }
  renderSim3DOptions();
  if (currentRole === 'sim3d' || volcano3D) {
    rebuildSim3DScenario();
  }
}

function stopSim3DPlayback() {
  sim3dPlaying = false;
  if (sim3dPlayTimer !== null) {
    clearInterval(sim3dPlayTimer);
    sim3dPlayTimer = null;
  }
  setText($('sim3d-play'), 'Putar aliran');
}

function startSim3DPlayback() {
  if (!sim3dScenario) return;
  if (sim3dTimeHours >= sim3dScenario.maxHours * 0.99) {
    sim3dTimeHours = 0;
  }
  sim3dPlaying = true;
  sim3dUserScrubbed = true;
  setText($('sim3d-play'), 'Jeda');
  sim3dLastTick = performance.now();
  if (sim3dPlayTimer !== null) clearInterval(sim3dPlayTimer);
  sim3dPlayTimer = setInterval(() => {
    if (!sim3dPlaying || !sim3dScenario) return;
    const nowMs = performance.now();
    const dtSec = Math.min(0.15, (nowMs - sim3dLastTick) / 1000);
    sim3dLastTick = nowMs;
    // Scale simulation step comfortably so both 10-min APG and 18-hour lava complete visually smoothly
    const baseSpanRate = sim3dScenario.maxHours / 14;
    const speedFactor = sim3dSpeedMult / 30;
    sim3dTimeHours += dtSec * baseSpanRate * speedFactor;
    if (sim3dTimeHours >= sim3dScenario.maxHours) {
      sim3dTimeHours = sim3dScenario.maxHours;
      stopSim3DPlayback();
    }
    updateSim3DClockAndSlider();
    renderSim3DRoster();
    volcano3D?.setTimeHours(sim3dTimeHours);
  }, 60);
}

$('sim3d-volcano-select').onchange = () => {
  sim3dVolcanoCode = $('sim3d-volcano-select').value;
  sim3dManualVolcano = true;
  sim3dUserScrubbed = false;
  stopSim3DPlayback();
  rebuildSim3DScenario();
};

for (const btn of document.querySelectorAll('.sim3d-regime-btn')) {
  btn.onclick = () => {
    sim3dRegime = btn.dataset.regime;
    for (const b of document.querySelectorAll('.sim3d-regime-btn')) {
      b.setAttribute('aria-pressed', String(b === btn));
    }
    sim3dUserScrubbed = false;
    stopSim3DPlayback();
    rebuildSim3DScenario();
  };
}

for (const btn of document.querySelectorAll('.sim3d-int-btn')) {
  btn.onclick = () => {
    sim3dIntensity = btn.dataset.intensity;
    for (const b of document.querySelectorAll('.sim3d-int-btn')) {
      b.setAttribute('aria-pressed', String(b === btn));
    }
    stopSim3DPlayback();
    rebuildSim3DScenario();
  };
}

$('sim3d-play').onclick = () => {
  if (sim3dPlaying) stopSim3DPlayback();
  else startSim3DPlayback();
};

$('sim3d-speed').onclick = () => {
  const cycle = [10, 30, 180];
  const nextIdx = (cycle.indexOf(sim3dSpeedMult) + 1) % cycle.length;
  sim3dSpeedMult = cycle[nextIdx];
  setText($('sim3d-speed'), sim3dSpeedMult + 'x');
};

$('sim3d-reset').onclick = () => {
  stopSim3DPlayback();
  sim3dUserScrubbed = true;
  sim3dTimeHours = 0;
  updateSim3DClockAndSlider();
  renderSim3DRoster();
  volcano3D?.setTimeHours(0);
};

$('sim3d-time-slider').oninput = () => {
  if (!sim3dScenario) return;
  stopSim3DPlayback();
  sim3dUserScrubbed = true;
  const pct = Number($('sim3d-time-slider').value) / 100;
  sim3dTimeHours = Number((pct * sim3dScenario.maxHours).toFixed(3));
  updateSim3DClockAndSlider();
  renderSim3DRoster();
  volcano3D?.setTimeHours(sim3dTimeHours);
};

$('sim3d-cutaway-btn').onclick = () => {
  sim3dCutaway = !sim3dCutaway;
  $('sim3d-cutaway-btn').setAttribute('aria-pressed', String(sim3dCutaway));
  volcano3D?.setCutaway(sim3dCutaway);
};

$('sim3d-cam-oblique').onclick = () => {
  $('sim3d-cam-oblique').setAttribute('aria-pressed', 'true');
  $('sim3d-cam-top').setAttribute('aria-pressed', 'false');
  volcano3D?.setCameraView('oblique');
};

$('sim3d-cam-top').onclick = () => {
  $('sim3d-cam-oblique').setAttribute('aria-pressed', 'false');
  $('sim3d-cam-top').setAttribute('aria-pressed', 'true');
  volcano3D?.setCameraView('top');
};

$('next').onclick = () => {
  const target = nextDusun();
  if (!target || busy || offline) return;
  report();
  showRole('dusun', target);
};
$('version-select').onchange = coordinator;
$('dusun-select').onchange = coordinator;

const publish = () => mutate('publish', { version: 'B' }, 'Buletin B terbit');
$('publish').onclick = () => (currentStep() === 2 ? publish() : undefined);
$('publish-early').onclick = () => (currentStep() === 1 ? publish() : undefined);
$('reset').onclick = () => {
  if (window.confirm('Mulai kembali dari Buletin A?')) {
    return mutate('reset', {}, 'Latihan dimulai ulang');
  }
};
$('confirm').onclick = () => {
  if (!data || $('confirm').disabled) return;
  const version = $('version-select').value;
  const dusunId = $('dusun-select').value;
  const d = data.dusun.find(item => item.id === dusunId);
  if (d) return mutate('ack', { version, dusunId }, `${d.name} mencatat Buletin ${version}`);
};

async function refresh() {
  if (busy) return;
  const seq = requested + 1;
  try {
    await fetchState();
  } catch {
    if (seq >= applied) connection(true);
  }
}

function applyTheme(light){
  document.documentElement.dataset.theme=light?'light':'dark';
  const name=light?'Gunakan tema gelap':'Gunakan tema terang';
  $('theme-switch').setAttribute('aria-label',name);
  $('theme-switch').title=name;
  document.querySelector('meta[name="theme-color"]').content=light?'#faf9f6':'#101011';
}
try{applyTheme(localStorage.getItem('sd-theme')==='light');}catch{applyTheme(false);}
$('theme-switch').onclick=()=>{
  applyTheme(document.documentElement.dataset.theme!=='light');
  try{localStorage.setItem('sd-theme',document.documentElement.dataset.theme);}catch{}
};
$('print-review').onclick=()=>window.print();
const access = await fetch('/api/access').then(r=>r.json()).catch(()=>({admin:false,hosted:true}));
function applyAccess(admin){
  document.body.classList.toggle('viewer',!admin);
  $('logout').hidden=!admin || !access.hosted;
  $('preset-select').hidden=!admin;
  $('dusun-tab').hidden=false;
}
applyAccess(access.admin);
$('logout').onclick=()=>{
  staffKey='';
  applyAccess(false);
  showRole('home');
  report('Akses petugas berakhir.');
};
$('login').onclose=()=>{$('staff-code').value='';$('login-status').textContent='';};
$('cancel-login').onclick=()=>{$('staff-code').value='';$('login').close();};
$('login-form').onsubmit=async e=>{
  e.preventDefault();
  const key=$('staff-code').value;
  $('staff-code').value='';
  const valid=await fetch('/api/access',{headers:{Authorization:'Bearer '+key}}).then(r=>r.json()).catch(()=>null);
  if(!valid?.admin){setText($('login-status'),'Kode tidak cocok atau jaringan terputus.');return;}
  staffKey=key;applyAccess(true);$('login').close();showRole('posko');void refresh();
};
$('invite').onclick=async()=>{
  const d=data.dusun.find(x=>x.id===selectedDusunId);
  if(!d)return;
  try{
    const response=await fetch('/api/simulation/invite',{method:'POST',headers:{'Content-Type':'application/json',...authHeaders()},body:JSON.stringify({dusunId:d.id})});
    const info=await response.json();
    if(!response.ok)throw new Error(info.error);
    const url=location.origin+'/terima.html#'+info.token;
    const qr=qrcode(0,'M');qr.addData(url);qr.make();
    $('qr-picture').src=qr.createDataURL(5,20);
    setText($('qr-title'),d.name+' · Buletin '+info.version);
    setText($('qr-note'),(access.hosted?'Pindai dengan HP koordinator. ':'Demo lokal hanya bisa dibuka di perangkat ini. ')+'Berlaku 30 menit atau sampai skenario berubah. Siapa pun yang memegang tautan dapat mengonfirmasi. Bagikan hanya ke koordinator.');
    $('qr-link').href=url;
    setText($('qr-copy'),'Salin tautan');
    $('qr-copy').onclick=()=>copyText(url,$('qr-copy'));
    $('invite-box').showModal();
  }catch(e){report(e.message,true);}
};
if(!access.hosted)connectSimulationStream();
else setText($('sse-text'),'Pembaruan otomatis');
void refresh();

const startParams = new URLSearchParams(window.location.search);
const startPreset = startParams.get('preset');
if (startPreset && ['ranum', 'merapi', 'semeru'].includes(startPreset)) {
  publikPresetChoice = startPreset;
}
$('publik-search').value=(startParams.get('dusun')||'').slice(0,60);
const requestedView=startParams.get('view');
const startView=['posko','magma','sim3d','publik','dusun'].includes(requestedView)
  ? requestedView
  : startParams.has('dusun') || startPreset ? 'publik' : 'home';
if(!access.admin && ['posko','dusun'].includes(startView))showRole('home');
showRole(startView);
setInterval(() => {
  if (!sseActive && currentRole !== 'magma') void refresh();
}, 5000);



// A private rehearsal, independent of the shared posko session.
$('end-tour').onclick=()=>$('tour').close();
$('try-demo').onclick=()=>{
  let state=initialState();
  const root=$('tour-body');
  const receive=(d)=>{state=acknowledge(state,d.id,state.active,new Date().toISOString());};
  const button=(text,fn)=>{
    const b=el('button',text,'btn-primary');
    b.onclick=fn;root.append(b);
  };
  function step(title,explanation){
    root.replaceChildren(el('strong','Latihan pribadi · Gunung Ranum','accent-label'),el('h2',title),el('p',explanation));
    for(const r of dashboard(state).rows) {
      const row=el('p',r.name,'tour-row');
      row.append(el('strong',r.status==='old'?'Baru A':r.status==='none'?'Belum dikonfirmasi':'Sudah menerima '+state.active));
      root.append(row);
    }
  }
  DUSUN.forEach(receive);
  step('Tiga dusun sudah menerima A','Kamu petugas posko. Ada pembaruan yang perlu disampaikan. Terbitkan buletin B dan lihat apakah konfirmasi lama ikut dihitung. Ini latihan tanpa pengiriman pesan sungguhan.');
  button('Terbitkan buletin B',()=>{
    state=publishB(state);
    step('Belum ada konfirmasi untuk B','Ketiga dusun sudah menerima A. Untuk B, hitungannya kembali ke nol. Sekarang lihat dua konfirmasi masuk.');
    button('Lihat konfirmasi masuk',()=>{
    DUSUN.slice(0,2).forEach(receive);
    step('Siapa yang perlu dihubungi?','Dua koordinator sudah menerima B. Pilih dusun yang baru menerima A.');
    const feedback=el('p');feedback.setAttribute('role','status');root.append(feedback);
    for(const d of DUSUN)button(d.name,()=>{
      if(state.acknowledgements.B[d.id]){setText(feedback,d.name+' sudah menerima B. Coba pilih yang masih di A.');return;}
      step('Hubungi Dusun Selatan','Posko perlu memastikan pesan baru sampai. Sekarang coba jadi koordinator Selatan yang baru menerima B.');
      button('Saya sudah menerima B',()=>{
        receive(d);
        step('Semua dusun sudah menerima B','Sebelum tindak lanjut, 2 dari 3 dusun mengonfirmasi B. Sesudahnya, 3 dari 3. Konfirmasi A tetap tersimpan terpisah.');
        button('Selesai',()=>$('tour').close());
      });
    });
  });
  });
  $('tour').showModal();
};

if(requestedView==='demo')$('try-demo').click();
