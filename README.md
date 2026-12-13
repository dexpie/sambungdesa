# Sambung Desa

Tim Sarmintong · MAGMA API Hackathon 2026

Sambung Desa membantu posko menemukan koordinator dusun yang belum mengonfirmasi buletin terbaru. Laporan MAGMA Indonesia, PVMBG menjadi rujukan petugas. Setiap konfirmasi hanya berlaku untuk versi yang diterima.

[Repositori kode sumber](https://github.com/dexpie/sambungdesa) · [Daftar komponen dan lisensi](docs/MAGMA.md#inventaris-dan-bukti-uji)

## Coba alur utama

Setelah aplikasi berjalan, buka **Beranda → Coba demo** atau [demo lokal](http://127.0.0.1:4173/?view=demo). Pada situs daring tambahkan `?view=demo` ke URL utama. Latihan ini menggunakan data fiktif dan tidak mengubah catatan bersama.

1. Ketiga dusun sudah mengonfirmasi A. Terbitkan B dan lihat hitungannya kembali ke nol.
2. Setelah dua konfirmasi masuk, pilih koordinator yang perlu dihubungi. Dusun Selatan masih di A.
3. Beralih peran menjadi koordinator Selatan dan konfirmasikan B. Hitungan berubah menjadi tiga dari tiga.

Konfirmasi hanya menunjukkan penerimaan oleh koordinator. Informasi masih perlu diteruskan kepada warga. Aplikasi ini bukan kanal peringatan resmi PVMBG.

## Pilih jalur masuk

| Pengguna | Cara masuk | Kegiatan |
| --- | --- | --- |
| Warga | Cari kabar dusun, tanpa login | Pilih wilayah dan salin ringkasan untuk keluarga |
| Petugas | Posko, masukkan kode pada versi daring | Pantau konfirmasi, bagikan QR dan periksa riwayat |
| Koordinator | Buka tautan atau pindai QR dari posko | Baca dan konfirmasi satu versi untuk satu dusun |
| Penilai | Coba demo, tanpa login | Jalankan latihan terpisah tanpa mengubah sesi bersama |

Kode petugas berlaku di tab saat ini. Pemegang tautan QR dapat mengonfirmasi tanpa akun pribadi. Mode lokal membuka semua peran untuk latihan. Mode daring memerlukan konfigurasi terpisah pada [panduan Vercel](docs/VERCEL.md). Gunakan data fiktif.

## Fitur utama

1. **Operasi Posko & Peta Interaktif:**
   - Pelacakan terpisah antara Buletin A dan Buletin B (atau rujukan MAGMA) dengan tiga status jelas: **Sudah konfirmasi**, **Masih di A**, dan **Belum konfirmasi**, tersinkronisasi waktu nyata via **Server-Sent Events (`/api/simulation/events`)**.
   - Peta **Leaflet** (`BSD-2-Clause`) dengan tile **OpenStreetMap**, cadangan kontur **Natural Earth** offline, overlay **WMS GeoServer resmi PVMBG (`/api/magma/wms`)**, dan pemeriksaan titik lokasi KRB langsung dari peta.
   - Pengelolaan dusun dinamis dan preset wilayah (Merapi, Semeru) dengan prioritas KRB otomatis serta panel geser rincian dan draf pesan siap salin.
2. **MAGMA & CCTV (Integrasi Baca-Saja PVMBG):**
   - **Feed CAP & Detail XML (`/api/magma/feed`, `/api/magma/cap-detail`):** membaca peringatan VEN & VONA terbaru beserta poligon bahaya dan instruksi resmi PVMBG untuk langsung dirujuk ke posko.
   - **Laporan VAR, Daftar Gunung Api, Multibencana, & Kamera CCTV (`/api/magma/var`, `/api/magma/volcanoes`, `/api/magma/hazards`, `/api/magma/visual`):** backend lokal mengakses layanan V2 melalui HTTPS. Ketersediaan kamera mengikuti sumber.
3. **Koordinator Dusun:**
   - Lembar penerimaan per dusun dan per versi yang memperingatkan otomatis bila koordinator memilih versi lama.
4. **Simulasi Gunung 3D & Estimasi Waktu Aliran (`Model 3D`):**
   - Model topografi stratovolcano 3D interaktif berbasis **Three.js** (`MIT`, di-vendor lokal di `public/vendor/three/`) dengan kontur elevasi, pemodelan lembah menuju lokasi dusun, mode belah ruang magma (*cutaway*), serta simulasi waktu tempuh aliran **Leleran Lava (jam)**, **Lahar Hujan**, dan **Awan Panas Guguran (APG)** untuk skenario edukasi kesiapsiagaan (bukan prakiraan resmi PVMBG).
5. **Pantau Publik Luar Wilayah (`Pantau Publik`, `GET /api/public/impact` & `?view=publik`):**
   - Tampilan baca-saja untuk keluarga, relawan, dan masyarakat di luar area terdampak guna melihat agregat jumlah **warga terdampak, mengungsi, perlu penjangkauan, serta rincian per dusun** secara waktu nyata via SSE, lengkap dengan pencarian, salin ringkasan keluarga, serta pratinjau lintas wilayah (`Gunung Ranum`, `Merapi`, `Semeru`). Posko memperbarui angka warga via `POST /api/simulation/dusun/impact`.

## Teknologi, instalasi, dan uji

- **Runtime & Frontend:** Node.js 22+ (ESM `.mjs`, `leaflet@1.9.4` & `three@0.187.0` tanpa dependensi npm turunan), HTML5, CSS3, ES module vanilla, OpenStreetMap (`ODbL`), serta kontur kepulauan Natural Earth (`CC0`).

```powershell
git clone https://github.com/dexpie/sambungdesa.git
cd sambungdesa
npm.cmd ci
npm.cmd test
npm.cmd run build
npm.cmd start
```

Buka `http://127.0.0.1:4173`. Untuk mengaktifkan endpoint terautentikasi `/api/v2/*`, salin `.env.example` menjadi `.env`, isi kredensial resmi tim, set `MAGMA_ENABLED=true`, lalu jalankan `node --env-file=.env server.mjs`. Detail aturan API, inventaris komponen/lisensi, bukti audit dependensi, serta pengungkapan penggunaan AI tercantum di [docs/MAGMA.md](docs/MAGMA.md).

Panduan QR koordinator dan hosting Vercel tersedia di [docs/VERCEL.md](docs/VERCEL.md).
