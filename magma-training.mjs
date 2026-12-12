import { DUSUN } from './public/domain.mjs';

const isReportId = (value) => typeof value === 'string' && /^[A-Z0-9]{2,10}:\d{1,24}$/.test(value);

export function createMagmaTraining(now = () => new Date().toISOString()) {
  let knownIds = [];
  let availableFrom = NaN;
  let availableUntil = NaN;
  const confirmed = new Map();

  function observe(payload) {
    const ids = payload?.mode === 'magma' && Array.isArray(payload.reports)
      ? payload.reports.slice(0, 2).map((r) =>
        (r?.id === r?.code + ':' + r?.noticeNumber && isReportId(r?.id)) ? r.id : null)
      : [];
    const valid = ids.length > 0 && ids.every(Boolean) && new Set(ids).size === ids.length;
    if (valid) knownIds = ids;
    if (valid && payload.status === 'fresh') {
      availableFrom = Date.parse(payload.fetchedAt);
      availableUntil = Date.parse(payload.expiresAt);
    } else {
      availableFrom = NaN;
      availableUntil = NaN;
    }
  }

  function summary(at = now()) {
    const stamp = Date.parse(at);
    const canConfirm = knownIds.length > 0 && stamp >= availableFrom && stamp < availableUntil;
    const activeReportId = canConfirm ? knownIds[0] : null;
    const latestKnownReportId = knownIds[0] ?? null;
    const counts = { current: 0, old: 0, none: 0 };
    const rows = DUSUN.map(({ id, name }) => {
      const currentAt = confirmed.get(activeReportId)?.get(id) ?? null;
      let previousAt = null, previousReportId = null;
      for (const [reportId, entries] of confirmed) {
        const previous = entries.get(id);
        if (reportId === activeReportId || !previous) continue;
        if (!previousAt || Date.parse(previous) >= Date.parse(previousAt)) {
          previousAt = previous;
          previousReportId = reportId;
        }
      }
      const status = currentAt ? 'current' : previousAt ? 'old' : 'none';
      counts[status]++;
      return { id, name, status, currentAt, previousAt, previousReportId };
    });
    return { canConfirm, activeReportId, latestKnownReportId, rows, counts };
  }

  function confirm({ reportId, dusunId }) {
    const at = now();
    const current = summary(at);
    if (!isReportId(reportId) || !DUSUN.some(({ id }) => id === dusunId)) {
      return { status: 400, error: 'Nomor laporan atau dusun latihan tidak valid.', trainingReceipts: current };
    }
    if (!current.canConfirm || !knownIds.includes(reportId)) {
      return { status: 409, error: 'Muat laporan MAGMA yang masih segar sebelum meneruskan latihan.', trainingReceipts: current };
    }
    if (!confirmed.has(reportId)) {
      // Limit only the local training history; keep IDs in the current snapshot.
      while (confirmed.size >= 16) {
        const oldest = [...confirmed.keys()].find((id) => !knownIds.includes(id));
        if (!oldest) break;
        confirmed.delete(oldest);
      }
      confirmed.set(reportId, new Map());
    }
    const receipts = confirmed.get(reportId);
    if (!receipts.has(dusunId)) receipts.set(dusunId, at);
    return { status: 200, trainingReceipts: summary(at) };
  }

  return { observe, summary, confirm };
}
