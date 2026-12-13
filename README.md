# Sambung Desa

**Tim Sarmintong** · MAGMA API Hackathon 2026

**Dusun mana yang belum mengonfirmasi buletin terbaru?**

Sambung Desa adalah aplikasi web untuk memantau penerimaan buletin gunung api di setiap dusun. Petugas posko dapat memeriksa laporan MAGMA Indonesia, membagikan buletin kepada koordinator dusun, dan melihat siapa yang perlu dihubungi kembali.

[Repositori kode sumber](https://github.com/dexpie/sambungdesa) · [Cara mencoba](#cara-mencoba) · [Instalasi lokal](#instalasi-lokal) · [Komponen dan lisensi](docs/MAGMA.md#inventaris-dan-bukti-uji)

## Masalah yang ingin diselesaikan

Pagi hari, koordinator Dusun Selatan membalas “Sudah diterima.” Beberapa saat kemudian, posko menerbitkan pembaruan. Di grup percakapan, petugas harus menelusuri pesan satu per satu untuk memastikan apakah balasan tadi merujuk pada buletin lama atau yang terbaru.

Sambung Desa mencatat **dusun dan versi buletin** pada setiap konfirmasi. Ketika buletin B terbit, riwayat A tetap tersimpan. Petugas bisa langsung melihat dusun yang masih perlu dihubungi untuk B.

## Cara mencoba

Buka **Beranda → Coba demo**. Jika aplikasi belum berjalan, ikuti [instalasi lokal](#instalasi-lokal) lalu buka [demo di komputer ini](http://127.0.0.1:4173/?view=demo). Latihan pribadi ini tidak memerlukan akun atau kredensial MAGMA dan tidak mengubah catatan bersama.

1. **Terbitkan buletin B.** Tiga dusun sudah mengonfirmasi A. Saat B terbit, hitungan untuk B dimulai dari nol.
2. **Pilih Lihat konfirmasi masuk.** Koordinator Utara dan Tengah sudah menerima B. Pilih **Dusun Selatan** karena balasannya masih untuk A.
3. **Pilih Saya sudah menerima B** sebagai koordinator Selatan. Sekarang ketiga koordinator sudah mengonfirmasi B.

> Gunung Ranum, dua versi buletin, dan angka dalam latihan ini bersifat fiktif. Konfirmasi menunjukkan bahwa koordinator telah menerima pesan. Posko masih perlu memastikan informasi diteruskan kepada warga.

## Fitur utama dan cara kerja

| Pengguna | Cara masuk | Yang bisa dilakukan |
| --- | --- | --- |
| Petugas posko | Buka **Posko**. Versi daring meminta kode petugas. | Periksa status tiap dusun, bagikan tautan atau kode QR, catat tindak lanjut, dan tinjau riwayat konfirmasi. |
| Koordinator dusun | Buka tautan atau pindai kode QR dari petugas. | Periksa nama dusun dan versi buletin, lalu konfirmasikan penerimaan dari ponsel tanpa membuat akun. |
| Warga dan keluarga | Pilih **Cari kabar dusun** tanpa perlu login. | Cari dusun, lihat ringkasan warga terdampak dan mengungsi, lalu pilih **Salin kabar untuk keluarga**. |

Petugas juga dapat melihat lokasi dusun di peta dan memeriksa informasi Kawasan Rawan Bencana (KRB). Model gunung api 3D tersedia untuk latihan kesiapsiagaan. Estimasi dalam model hanya untuk pembelajaran dan tidak boleh digunakan sebagai prakiraan kejadian.

## Pemanfaatan API MAGMA

Di **Lainnya → Laporan resmi MAGMA**, petugas dapat membaca laporan dari [MAGMA Indonesia](https://magma.esdm.go.id/) yang dikelola PVMBG. Petugas memeriksa sumber dan waktu laporan, membuka dokumen asli, lalu memilih **Jadikan rujukan posko** jika laporan sesuai dengan wilayahnya.

- **Layanan publik** menyediakan daftar dan rincian peringatan CAP, termasuk informasi erupsi dan pemberitahuan untuk penerbangan. Aplikasi juga menggunakan layanan lokasi dan lapisan peta untuk pemeriksaan KRB.
- **API V2 dengan kredensial tim** menyediakan akses tambahan ke daftar gunung api, laporan aktivitas, informasi multibencana, dan citra kamera sesuai ketersediaan sumber.
- **Server** menangani permintaan ke MAGMA, menyimpan hasil sementara, dan memakai kembali token login. Kredensial disimpan dalam variabel lingkungan server.

Aplikasi hanya membaca data MAGMA. Konfirmasi dusun dicatat oleh Sambung Desa dan tidak dikirim ke MAGMA. Untuk peringatan dan arahan resmi, ikuti informasi PVMBG. Lihat [rincian integrasi dan batas akses](docs/MAGMA.md).

## Teknologi yang digunakan

| Bagian | Teknologi |
| --- | --- |
| Antarmuka | HTML, CSS, JavaScript ES Modules, Plus Jakarta Sans, Lucide |
| Server lokal | Node.js, HTTP, Server-Sent Events untuk pembaruan status |
| Peta dan simulasi | Leaflet, OpenStreetMap, Natural Earth, Three.js |
| Kode QR | qrcode-generator |
| Opsi penerapan daring | Vercel dan Supabase melalui PostgREST |

Versi, sumber, dan lisensi tersedia di [inventaris komponen](docs/MAGMA.md#inventaris-dan-bukti-uji).

## Instalasi lokal

Siapkan Git, Node.js, dan npm. Proyek ini diuji dengan Node.js 24.11.1. Jalankan perintah berikut di PowerShell.

~~~powershell
git clone https://github.com/dexpie/sambungdesa.git
cd sambungdesa
npm.cmd ci
npm.cmd start
~~~

Buka [http://127.0.0.1:4173](http://127.0.0.1:4173) dan pilih **Coba demo**. Biarkan terminal terbuka selama menggunakan aplikasi. Tekan Ctrl+C untuk menghentikan server.

Jika menggunakan ZIP, ekstrak arsip dan buka terminal di folder yang berisi `package.json`. Mulai dari `npm.cmd ci`. Di macOS atau Linux, gunakan `npm` sebagai pengganti `npm.cmd`.

Untuk menjalankan pengujian dan membuat paket aplikasi di folder `dist`, gunakan perintah berikut.

~~~powershell
npm.cmd test
npm.cmd run build
~~~

### Konfigurasi opsional

- **API V2.** Ikuti [panduan konfigurasi server](docs/MAGMA.md#pemakaian-lokal). Gunakan `.env.example` sebagai pola dan simpan nilai asli di `.env` lokal. Jangan sertakan berkas tersebut dalam repositori atau ZIP. Setelah konfigurasi selesai, hentikan server biasa dan jalankan `node --env-file=.env server.mjs`.
- **Akses daring.** Mode lokal membuka semua peran untuk latihan. Ikuti [panduan Vercel dan Supabase](docs/VERCEL.md) untuk menyiapkan akses petugas dan penyimpanan bersama.
