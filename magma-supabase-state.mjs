import { newMagmaState, validateMagmaState } from './magma-state.mjs';

const validBase = (value) => typeof value === 'string' && /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(value);

export function createSupabaseMagmaStateStore({ base, key, transport = fetch }) {
  if (!validBase(base) || typeof key !== 'string' || key.length < 32) {
    throw new Error('Penyimpanan bersama MAGMA tidak terkonfigurasi.');
  }
  const root = new URL(base);

  async function request(method, revision = null, payload = null) {
    const target = new URL('/rest/v1/sambung_desa_magma_state', root);
    target.searchParams.set('id', 'eq.1');
    if (revision !== null) target.searchParams.set('revision', 'eq.' + revision);
    target.searchParams.set('select', 'revision,state');
    const response = await transport(target, {
      method,
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', Prefer: 'return=representation' } : {}),
      },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(6_000),
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Penyimpanan bersama MAGMA tidak tersedia.');
    }
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('Penyimpanan bersama MAGMA tidak valid.');
    return rows;
  }

  return {
    async run(action) {
      const rows = await request('GET');
      const row = rows[0];
      if (!row || !Number.isSafeInteger(row.revision) || row.revision < 0) {
        throw new Error('Baris status MAGMA belum disiapkan.');
      }
      let revision = row.revision;
      const current = validateMagmaState(row.state ?? newMagmaState());

      async function save(next) {
        validateMagmaState(next);
        if (Buffer.byteLength(JSON.stringify(next)) > 24_000) {
          throw new Error('Cache MAGMA terlalu besar.');
        }
        const updated = await request('PATCH', revision, { revision: revision + 1, state: next });
        if (updated.length !== 1) throw new Error('Status MAGMA berubah bersamaan.');
        revision++;
      }

      return action(current, save);
    },
  };
}
