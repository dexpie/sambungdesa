import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export const newMagmaState = () => ({
  version: 1,
  token: null,
  loginAt: null,
  loginBlockedUntil: 0,
  dataAttempts: [],
  dataBlockedUntil: 0,
  cache: null,
});

const isTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;

function parseState(data) {
  if (data === null || typeof data !== 'object' || data.version !== 1 ||
      !(data.token === null || (typeof data.token === 'string' && data.token.length <= 8192)) ||
      !(data.loginAt === null || isTime(data.loginAt)) || !isTime(data.loginBlockedUntil) ||
      !Array.isArray(data.dataAttempts) || data.dataAttempts.length > 100 || !data.dataAttempts.every(isTime) ||
      !isTime(data.dataBlockedUntil) ||
      !(data.cache === null || (typeof data.cache === 'object' && isTime(data.cache.fetchedAt) &&
          Array.isArray(data.cache.reports) && data.cache.reports.length > 0 && data.cache.reports.length <= 2))) {
    throw new Error('Penyimpanan MAGMA tidak valid.');
  }
  return data;
}

export function validateMagmaState(data) {
  return parseState(data);
}

export function createMagmaStateStore(dir, teamKey) {
  if (!isAbsolute(dir) || !/^[a-f0-9]{64}$/.test(teamKey)) {
    throw new Error('Lokasi penyimpanan MAGMA tidak valid.');
  }
  const ledger = join(dir, teamKey + '.json');
  const lock = join(dir, teamKey + '.lock');

  return {
    async run(action) {
      try { await mkdir(dir, { mode: 0o700 }); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      const info = await lstat(dir);
      const samePath = process.platform === 'win32'
        ? (await realpath(dir)).toLowerCase() === dir.toLowerCase()
        : await realpath(dir) === dir;
      if (!info.isDirectory() || info.isSymbolicLink() || !samePath ||
          (process.platform !== 'win32' && (info.mode & 0o077))) {
        throw new Error('Folder penyimpanan MAGMA harus privat.');
      }

      // One ledger/lock per App ID, shared by the source and dist processes.
      // A crash leaves a lock; fail closed rather than guessing another process is dead.
      const lease = await open(lock, 'wx', 0o600);
      try {
        let current;
        try {
          const status = await lstat(ledger);
          if (!status.isFile() || status.isSymbolicLink() || status.size > 128_000 ||
              (process.platform !== 'win32' && (status.mode & 0o077))) {
            throw new Error('File penyimpanan MAGMA tidak privat atau tidak valid.');
          }
          current = parseState(JSON.parse(await readFile(ledger, 'utf8')));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          current = newMagmaState();
        }

        async function save(next) {
          parseState(next);
          const staging = ledger + '.' + randomBytes(12).toString('hex') + '.tmp';
          let made = false;
          try {
            const handle = await open(staging, 'wx', 0o600);
            made = true;
            try {
              await handle.writeFile(JSON.stringify(next));
              await handle.sync();
            } finally { await handle.close(); }
            await rename(staging, ledger);
            made = false;
          } finally {
            if (made) await unlink(staging).catch(() => {});
          }
        }

        return await action(current, save);
      } finally {
        await lease.close();
        await unlink(lock);
      }
    },
  };
}
