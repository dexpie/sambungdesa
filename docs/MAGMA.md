# Sambung Desa: integrasi MAGMA hanya-baca

**Sumber data:** [MAGMA Indonesia](https://magma.esdm.go.id/), PVMBG. **Sambung Desa bukan kanal peringatan resmi.** Untuk informasi tindakan atau peringatan, gunakan kanal resmi. Versi A/B dan Gunung Ranum tetap latihan fiktif, tidak mengambil data dari MAGMA.

## Pemakaian lokal

1. Tanpa konfigurasi, `npm.cmd start` mengaktifkan simulasi dan akses ke layanan publik MAGMA. API V2 dengan kredensial tetap nonaktif. `GET /api/magma/volcano` memberi `disabled`, tanpa akses ke penyedia.
2. Aktifkan hanya setelah tim berhak memakai API, menetapkan kode gunung dari dokumentasi, dan mengecek kuota resminya. Simpan App ID dan Secret Key tim di environment proses backend atau berkas `.env` privat di komputer itu. Salin `.env.example` sebagai pola; isi sendiri dan jangan kirim nilai melalui chat, commit, log, atau browser.
3. Di berkas lokal, isi `MAGMA_APP_ID`, `MAGMA_SECRET_KEY`, dan `MAGMA_VOLCANO_CODE`, lalu ubah `MAGMA_ENABLED=true`. Gunakan satu proses backend dan satu ledger untuk kredensial tim. Untuk Windows yang diuji, jalankan:

```powershell
node --env-file=.env server.mjs
```

Untuk hasil build, pakai `node --env-file=.env dist/server.mjs` dari akar proyek. Build hanya menyalin file yang diizinkan, bukan `.env`, cache privat, atau kredensial. App mendengarkan `127.0.0.1`; hentikan proses lokal lama sendiri bila memakai port yang sama.

## Vercel

Untuk deployment serverless, jalankan juga `docs/vercel-magma.sql` pada proyek Supabase yang sama, lalu isi environment variable server `MAGMA_ENABLED=true`, `MAGMA_APP_ID`, `MAGMA_SECRET_KEY`, dan `MAGMA_VOLCANO_CODE`. Kode Merapi pada API adalah `MER`. Simpan kredensial hanya di Production. Vercel memakai tabel ledger bersama dengan pembaruan revisi atomik; bearer disimpan terenkripsi dengan kunci turunan dari kredensial. Cache laporan VAR bawaan dan batas 24 pembacaan per 24 jam dibagi antar-instance. Jika pembaruan ledger bersamaan terjadi, permintaan gagal dengan aman dan bisa dicoba lagi setelah beberapa detik; permintaan login tidak diulang dalam satu jam.

## Sumber dan kuota

- Acuan skema: [MAGMA OPEN API V2](https://documenter.getpostman.com/view/8106830/2sBY4Mu1rW). Untuk endpoint publik tanpa kredensial, backend memakai `/data/api/public/cap/feed`, `/data/api/public/cap/ven/:uuid`, `/data/api/public/cap/vona/:notice`, dan `/data/api/public/geohazard/my-location`. Saat kredensial V2 diaktifkan, backend memakai `POST /data/api/login/stakeholder` serta membaca `GET /data/api/v2/volcano/var/:code`, `/data/api/v2/volcano/list`, `/data/api/v2/geohazard-dashboard/gunung-api`, `/data/api/v2/ground-movement/latest`, dan `/data/api/v2/earthquake-tsunami/latest` pada host HTTPS `vsi.esdm.go.id`. Login mengikuti query `app_id` dan `secret_key` yang didokumentasikan. URL login, header otorisasi dan isi balasan autentikasi tidak dicatat atau dikirim ke UI; redirect tidak diikuti. Jangan aktifkan log HTTP rinci pada jalur ini.
- Bearer dipakai ulang. Maksimal satu percobaan login per jam, termasuk bila gagal; upaya dicatat sebelum permintaan. Nilai `expired_at` tanpa zona waktu tidak diperlakukan sebagai waktu setempat. Backend tidak mencoba ulang langsung jika ditolak; 401/403 meniadakan bearer untuk baca berikutnya, dan 429 menghormati `Retry-After`.
- Penyedia hanya dihubungi saat diminta dan cache sudah tidak berlaku. Permintaan bersamaan berbagi satu penyegaran. Batas lokal baca: minimal 5 menit antarupaya, maksimal 24 upaya dalam jendela 24 jam berjalan. Ini batas aplikasi, bukan klaim kuota MAGMA. Jika kuota resmi salah satu endpoint lebih rendah, jangan aktifkan sebelum batas backend disesuaikan. Tidak ada polling upstream latar belakang.
- Pada backend lokal, ledger tersimpan di `.sambungdesa-magma` dalam folder home akun server; jangan bagikan folder tersebut atau mengubah izin aksesnya agar orang lain bisa membaca/menulis. Bearer disimpan terenkripsi, App ID/Secret Key tidak disimpan di ledger, dan cache serta batas upaya bertahan saat restart. Satu kunci file hanya membatasi proses pada mesin yang sama. Bila proses mati dan meninggalkan `.lock`, pastikan tidak ada backend yang masih berjalan sebelum administrasi lock; jangan hapus ledger untuk mencoba ulang login. Deployment Vercel memakai ledger bersama Supabase pada bagian di atas.

## Tampilan dan batas

- `GET /api/magma/volcano` tanpa parameter: `fresh` dan `stale` memakai 200, `disabled` dan `unavailable` memakai 503. Semuanya membawa label sumber dan disclaimer. `fetchedAt` adalah waktu pengambilan backend, `expiresAt` batas cache 5 menit, bukan masa berlaku laporan. Setelah lewat batas atau bila pembaruan gagal, tampilkan **data cache kedaluwarsa** dengan waktunya; jangan tampilkan sebagai kondisi terkini.
- Maksimal dua laporan, mengikuti urutan terbaru dari sumber. ID adalah kode gunung + nomor pemberitahuan; tanggal MAGMA dipertahankan sebagai tanggal tanpa jam tebakan. `officialStatus` adalah angka yang dikirim MAGMA, tanpa penilaian atau status gabungan. Tautan laporan hanya untuk host resmi ESDM yang diizinkan.
- **Latihan penerimaan berbasis nomor laporan:** ringkasan `trainingReceipts` mengikuti `code:notice` laporan terbaru dalam cache yang masih segar. `POST /api/magma/confirm-training` menerima `reportId` dan `dusunId` dari daftar dusun aktif di posko, hanya untuk dua ID yang sudah dimuat. POST tidak memanggil MAGMA. Klik ganda mempertahankan waktu pertama; konfirmasi lama tidak dihitung ke ID baru. Saat cache habis, tombol dinonaktifkan dan riwayat masih ditampilkan sebagai lama. Selain itu, status simulasi posko persisten disimpan terpisah di `~/.sambungdesa-posko.json` pada mesin server lokal (ketika `stateFile` aktif) tanpa mengirim data ke PVMBG.
- Tidak ada unggah, autentikasi peran, pemberitahuan ke dusun atau operasi kedaruratan nyata. Jangan meneruskan server lewat tunnel atau proxy publik. Demo online kelak memerlukan HTTPS, autentikasi/otorisasi operator, pembatasan akses dan kuota bersama; tidak ada demo online yang dibuat di tahap ini.

## Inventaris dan bukti uji

| Komponen | Versi / sumber | Lisensi / catatan |
| --- | --- | --- |
| Sambung Desa | 0.1.0, kode proyek ini | Kode proyek; lisensi publik belum ditetapkan |
| Leaflet | 1.9.4 ([`leafletjs.com`](https://leafletjs.com/)), di-vendor lokal di `public/vendor/leaflet/` | BSD-2-Clause (0 dependensi npm turunan) |
| Three.js | 0.187.0 ([`threejs.org`](https://threejs.org/)), di-vendor lokal di `public/vendor/three/` | MIT (0 dependensi npm turunan) |
| Node.js dan modul bawaan | v24.11.1 saat uji; [rilis Node.js](https://github.com/nodejs/node/tree/v24.11.1) | [Lisensi Node.js dan komponen bawaannya](https://github.com/nodejs/node/blob/v24.11.1/LICENSE) |
| OpenStreetMap (tile opsional) | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Open Database License (ODbL) |
| Kontur Kepulauan Indonesia (`public/indonesia-map.mjs`) | Natural Earth 110m (`IDN.geo.json`) | Public Domain (CC0 / Natural Earth) |
| Panduan desain & skill browser | panduan lokal dan [`heydamir/unslop`](https://github.com/heydamir/unslop) oleh Damir Sokolovsky | Apache 2.0, MIT, dan CC-BY-4.0 (tidak masuk runtime aplikasi) |
| QR Code Generator | [qrcode-generator 2.0.4](https://www.npmjs.com/package/qrcode-generator/v/2.0.4), `public/qrcode.mjs` | [MIT](../public/qrcode-LICENSE.txt) |
| Plus Jakarta Sans Variable | [Fontsource 5.3.1](https://fontsource.org/fonts/plus-jakarta-sans) | [SIL OFL 1.1](../public/jakarta-LICENSE.txt) |
| Lucide Static | [0.468.0](https://lucide.dev), SVG tertanam | [ISC dan MIT](../public/lucide-LICENSE.txt) |
| Penyimpanan daring opsional | [Supabase REST](https://supabase.com/docs/guides/api), jalur `/rest/v1`, tanpa SDK | Ketentuan layanan Supabase |
| Hosting opsional | [Vercel](https://vercel.com), layanan terkelola tanpa versi tetap | Ketentuan layanan Vercel |
| MAGMA OPEN API V2 | Dokumen resmi di atas (endpoint publik `/cap/feed`, `/cap/ven`, `/cap/vona`, `/geohazard/my-location`, `/geohazard/map-layer/wms`, `/geohazard/map-layer/layers`; endpoint `/api/v2/*` termasuk `volcano/list`, `volcano/var`, `volcano/visual`, `geohazard-dashboard/gunung-api`, `ground-movement/latest`, `earthquake-tsunami/latest`) | Akses dan batas mengikuti ketentuan penyedia |

Versi dependensi terkunci di package-lock.json. [Hasil audit daring](npm-audit-online.json) diperoleh dengan `npm.cmd audit --omit=dev --json`. `npm.cmd test` memakai respons MAGMA rekaan, transport mock, dan HTTP loopback tanpa panggilan nyata ke MAGMA.

**Penggunaan AI:** Dot, subagen Astra, dan Antigravity membantu perancangan ulang antarmuka, implementasi integrasi endpoint publik MAGMA (CAP Feed dan Location Awareness), dokumentasi, serta penyusunan/pemeriksaan tes. Uji langsung pada 12 Desember 2026 mencakup laporan VAR Merapi melalui backend lokal. Aplikasi belum mendapat pengesahan sebagai layanan kebencanaan resmi.

## Tampilan dan aksesibilitas
Halaman awal Warga memisahkan pencarian dusun dari total wilayah. Pada HP gunakan navigasi bawah. Ikon matahari atau bulan mengganti tema pada perangkat ini. Koordinator dapat masuk melalui tautan QR yang dibuat posko. Di versi daring buka Posko untuk masuk sebagai petugas. Coba latihan tidak mengubah catatan bersama.

- Codex membantu desain, ilustrasi desa SVG, pengembangan tema, penyesuaian navigasi dan pengujian browser lokal. Angka dan ilustrasi latihan bukan data kejadian nyata.


## Produksi demo

Video Sambung Desa mengikuti percakapan fiktif antara petugas posko dan Pak Budi, koordinator Dusun Selatan. Tampilan diambil dari prototipe lokal dan simulasi layar ponsel. Feed MAGMA Indonesia dari PVMBG direkam pada 13 Desember 2026. Gunung Ranum, tokoh, dan angka penerimaan buletin merupakan contoh latihan. Perbandingan waktu pencarian dusun adalah usulan uji lapangan.

Codex membantu penyusunan naskah, ilustrasi, animasi, musik instrumental, penyuntingan, dan pemeriksaan teknis video. Dialog dan narasi berbahasa Indonesia menggunakan suara sintetis bawaan F1 dan M1 dari [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) dengan [lisensi BigScience Open RAIL-M](https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE). Paket [supertonic 1.3.1](https://pypi.org/project/supertonic/1.3.1/) berlisensi MIT. Tim menggunakan Praat melalui Parselmouth untuk mengatur intonasi, lalu menyelaraskan jeda dialog dan animasi. Alat produksi video terpisah dari aplikasi dan tidak diperlukan untuk menjalankan web.
