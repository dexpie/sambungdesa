import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const output = new URL('dist/', root);
const assets = [
  'public/jakarta.woff2','public/desa.svg','public/jakarta-LICENSE.txt','public/lucide-LICENSE.txt',
  'server.mjs', 'invites.mjs', 'public/qrcode.mjs', 'public/qrcode-LICENSE.txt', 'public/terima.html', 'public/terima.mjs',
  'magma.mjs',
  'magma-public.mjs',
  'magma-state.mjs',
  'magma-training.mjs',
  'posko-store.mjs',
  'public/index.html',
  'public/app.mjs',
  'public/style.css',
  'public/icon.svg',
  'public/domain.mjs',
  'public/indonesia-map.mjs',
  'public/volcano-sim.mjs',
  'public/volcano-3d.mjs',
  'public/vendor/three/three.module.js',
  'public/vendor/three/three.core.js',
  'public/vendor/three/OrbitControls.js',
  'public/vendor/three/LICENSE',
  'public/vendor/leaflet/leaflet.js',
  'public/vendor/leaflet/leaflet.css',
  'public/vendor/leaflet/LICENSE',
  'public/vendor/leaflet/images/layers.png',
  'public/vendor/leaflet/images/layers-2x.png',
  'public/vendor/leaflet/images/marker-icon.png',
  'public/vendor/leaflet/images/marker-icon-2x.png',
  'public/vendor/leaflet/images/marker-shadow.png',
];

async function statIfPresent(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

const source = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const files = await Promise.all(assets.map(async (name) =>
  [name, await readFile(new URL(name, root))],
));
files.push(['package.json', JSON.stringify({
  name: source.name,
  version: source.version,
  private: true,
  type: 'module',
  scripts: { start: 'node server.mjs' },
  engines: source.engines,
}, null, 2) + '\n']);

const readme = [
  '# Sambung Desa (hasil build)',
  '',
  'Butuh Node.js 20+. Tidak perlu npm install.',
  'Dari folder ini, jalankan node server.mjs lalu buka http://127.0.0.1:4173.',
  'Hentikan server dengan Ctrl+C.',
  '',
  'Khusus simulasi lokal: satu posko, tiga dusun fiktif dan dua buletin.',
  'MAGMA nonaktif secara default; aktifkan hanya dengan konfigurasi privat server yang sah. Tidak ada file env yang disalin.',
  'Data konfirmasi latihan hilang saat server dimulai ulang.',
  '',
].join('\n');
files.push(['README.md', readme]);

// Jangan mengikuti symlink/junction keluar dari folder build.
for (const name of ['dist', 'dist/public', 'dist/public/vendor', 'dist/public/vendor/three', 'dist/public/vendor/leaflet', 'dist/public/vendor/leaflet/images']) {
  const path = new URL(name, root);
  const info = await statIfPresent(path);
  if (!info) await mkdir(path);
  else if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error('Lokasi build bukan folder biasa: ' + fileURLToPath(path));
  }
}

for (const [name] of files) {
  const path = new URL(name, output);
  const info = await statIfPresent(path);
  if (info && (!info.isFile() || info.nlink > 1)) {
    throw new Error('Lokasi file build tidak aman ditimpa: ' + fileURLToPath(path));
  }
}
for (const [name, content] of files) {
  await writeFile(new URL(name, output), content);
}
console.log('Build siap di dist/. Jalankan: node dist/server.mjs');

