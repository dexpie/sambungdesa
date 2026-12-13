# Vercel dan Supabase

Gunakan satu proyek Supabase khusus Sambung Desa. Jalankan `docs/vercel.sql` dan `docs/vercel-magma.sql` di SQL Editor. Tabel pertama menyimpan sesi latihan bersama; tabel kedua menyimpan cache dan ledger API V2. Gunakan data fiktif untuk catatan dusun. Server mengakses kedua tabel dengan service role dan pengecekan revisi.

Di Vercel pilih root proyek, preset Other dan pengaturan vercel.json. Pasang variabel server berikut di dashboard Vercel sebelum deploy.

- SUPABASE_URL berisi URL proyek https://<project-ref>.supabase.co
- SUPABASE_SERVICE_ROLE_KEY berisi kunci service_role JWT untuk proyek latihan
- SD_STAFF_KEY berisi rahasia acak khusus petugas minimal 32 karakter. Bisa dibuat lokal dengan perintah node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
- MAGMA_ENABLED bernilai `true`
- MAGMA_APP_ID dan MAGMA_SECRET_KEY dari kredensial tim MAGMA
- MAGMA_VOLCANO_CODE berisi kode gunung untuk VAR bawaan, misalnya `MER` untuk Merapi

Isi kredensial MAGMA hanya di environment **Production** Vercel. Jangan gunakan kunci MAGMA untuk petugas. Jangan unggah `.env`, dan jangan pasang kunci di frontend. Cache bearer terenkripsi di database bersama dan ledger revisi bersama membatasi login ke paling banyak satu permintaan per jam, juga saat Vercel menjalankan beberapa instance. Pembacaan VAR bawaan memakai cache lima menit. Hindari menekan tombol muat berulang kali; tunggu hasil atau pesan cache. Vercel menggunakan pembaruan sesi 5 detik, lokal memakai SSE. Jangan mengandalkan penyimpanan file lokal pada Vercel.

Setelah deploy HTTPS, buka **Lainnya → Laporan resmi MAGMA → VAR & CCTV**, pilih gunung, lalu muat laporan. Pastikan sumber, waktu pembaruan, dan status resmi tampil. Jangan tampilkan laporan cache lama seolah-olah masih terkini. Warga dapat membaca simulasi, termasuk ringkasan dan data dusun. Petugas memilih Posko, lalu memasukkan kode akses. Untuk mengakhiri sesi, pilih Lainnya lalu Keluar dari akses petugas. Kode hanya ada di memori tab sampai halaman dimuat ulang. Pilih dusun lalu Bagikan QR koordinator. Buka tautan dari perangkat kedua. QR memberi hak konfirmasi satu dusun dan versi selama 30 menit. Mengganti versi, mengubah daftar dusun, mereset latihan atau mengganti rujukan membatalkan QR. Tautan dapat digunakan siapa pun yang memegangnya dan tidak membuktikan identitas. Konfirmasi harus tercatat tepat sekali. Cek perubahan dari posko dan penolakan QR setelah pindah versi. QR localhost hanya untuk uji di perangkat yang sama.

Mode daring memerlukan verifikasi langsung setelah deploy. Tes otomatis menyimulasikan PostgREST. Mode lokal adalah sandbox latihan lokal tanpa autentikasi petugas. Jangan mengekspos port lokal melalui tunnel.

Komponen tambahan meliputi qrcode-generator 2.0.4 (Kazuhiko Arase, MIT, https://github.com/kazuhikoarase/qrcode-generator), Node.js dan PostgREST melalui Supabase (https://github.com/PostgREST/postgrest, MIT, versi layanan mengikuti penyedia). Vercel adalah opsi hosting. Alternatif lokal menggunakan Node.js dan penyimpanan file. Codex membantu implementasi QR, pemisahan akses, dan tes adapter.

