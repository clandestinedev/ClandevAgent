# Backend ClandevAgent

Sejak 28 Desember 2026, APK 1.0.5 memakai Worker `clandevagent-api` di `https://agent-api.clandev.id/api/v1`. Layanan aplikasi tetap berjalan saat laptop mati. Hanya tautan unduhan APK bertiket yang memerlukan tunnel laptop. Situs utama `clandev.id` dikelola terpisah.

## Mengetahui backend yang aktif

```bash
curl -fsS https://agent-api.clandev.id/health
curl -fsS https://agent-api.clandev.id/api/v1/health
```

| Respons dari `/api/v1/health` | Layanan yang menjawab |
| --- | --- |
| `{"status":"ok"}` | Worker lama meneruskan permintaan ke FastAPI dan PostgreSQL melalui VPC dan Cloudflare Tunnel. Laptop harus tetap menyala dan terhubung ke internet. |
| `"runtime":"workers"`, `"database":"d1"`, `"storage":"durable_objects"` | Worker baru memeriksa D1 dan SQLite di Durable Objects. API aplikasi berjalan di Cloudflare. Hanya unduhan APK bertiket yang masih memakai tunnel. |

`/health` hanya memeriksa proses. Pada Worker baru, periksa pula `email_configured`, `model_configured` dan `workers_ai_configured`. Nilai `true` menunjukkan konfigurasi tersedia. Uji pengiriman OTP dan chat secara terpisah untuk memastikan layanan eksternal berfungsi.

### Model dan pencarian web

Clandev Free mencoba TokenRouter terlebih dahulu. Jika penyedia menolak permintaan, membatasi kuota, atau gagal terhubung sebelum jawaban mulai dikirim, Worker dapat memakai [Llama 3.3 70B di Workers AI](https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/) melalui binding `AI`. Inference memakai [kuota Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/). Jalur cadangan ini hanya berlaku untuk model bawaan. Permintaan Custom AI dan permintaan yang dihentikan pengguna tidak dialihkan.

Jika Tavily menolak kunci dengan HTTP 401, perbarui `TAVILY_API_KEY` di Worker Secrets untuk `clandevagent-api` atau jalankan `node_modules/.bin/wrangler secret put TAVILY_API_KEY` dari `deploy/cloudflare` dan masukkan nilai baru melalui prompt Wrangler. Verifikasi melalui chat dengan pencarian web yang mengembalikan sumber. Chat biasa dapat digunakan selama pencarian web dinonaktifkan.

## Backend Cloudflare

Kode ada di `deploy/cloudflare`. D1 menyimpan akun, sesi, dan permintaan kode verifikasi. Satu Durable Object `Workspace` per akun menyimpan percakapan, memori, konfigurasi AI, dokumen, dan proyek. Alarm memproses pekerjaan Drop Doc dan Code Agent. Aktivitas Code Agent bisa dibaca ulang melalui SSE dengan `after_seq`.

Worker memeriksa sintaks JavaScript dan JSON serta referensi berkas lokal HTML. Eksekusi Docker dinonaktifkan. Endpoint `/code/runtime` mengembalikan `enabled: false`. Pratinjau web tetap dijalankan di aplikasi. Perubahan dari AI harus ditinjau sebelum diterapkan. Penghapusan memerlukan `approve_destructive: true`. Jika isi berkas berubah sejak usulan dibuat, penerapan atau pembatalan akan mengembalikan HTTP 409.

### Pengujian lokal

Wrangler dan Miniflare di berkas lock memerlukan Node.js 22.19.0 atau lebih baru. Tes lokal menggunakan Node.js 26. Dari root repositori, jalankan perintah berikut.

```bash
cd deploy/cloudflare
npm ci
npm test
```

Tes membangun bundle dengan `wrangler deploy --dry-run` lalu menjalankannya di Miniflare pada loopback. D1, SQLite, dan alarm memakai data sementara. Tes menggantikan panggilan email dan AI dengan respons lokal. Tes tidak menerbitkan Worker atau mengirim email keluar.

### Persiapan dan peralihan

1. Dari `deploy/cloudflare`, periksa akun dengan `node_modules/.bin/wrangler whoami` dan catat versi aktif dari `node_modules/.bin/wrangler deployments list`. Pastikan nama Worker, domain, binding `DB`, dan layanan VPC di `wrangler.jsonc` sesuai dengan tujuan.
2. Periksa `node_modules/.bin/wrangler d1 migrations list DB --remote`. Bila ada migrasi tertunda, tinjau berkas SQL lalu jalankan `node_modules/.bin/wrangler d1 migrations apply DB --remote`. Migrasi skema ini tidak menyalin data PostgreSQL. Periksa ulang jumlah akun, sesi, kode aktif, dan berkas di mesin asal sebelum mengalihkan layanan. Jika ada data pengguna, siapkan pemindahan data dan verifikasi akses terlebih dahulu.
3. Periksa nama secret dengan `node_modules/.bin/wrangler secret list`. Kelola secret di Worker `clandevagent-api`. Jangan mengunggah seluruh `apps/backend/.env`. Pertahankan `WORKSPACE_KEY` agar kunci AI pengguna yang sudah tersimpan tetap dapat dibaca.

   | Secret | Kegunaan |
   | --- | --- |
   | `WORKSPACE_KEY` | Proteksi kode OTP, tautan unduhan, dan kunci model pribadi |
   | `RESEND_API_KEY` | Pengiriman OTP dari domain yang sesuai dengan `EMAIL_FROM` |
   | `DEFAULT_AI_API_KEY` | Model bawaan untuk chat, Drop Doc, dan Code Agent |
   | `TAVILY_API_KEY` | Pencarian web opsional |

4. Setelah konfigurasi lengkap dan tes lulus, jalankan `npm run deploy`. Periksa kedua endpoint di atas. Pastikan APK dapat memuat akun, menerima respons chat, dan membuka kembali riwayat. Periksa kembali aplikasi dengan koneksi seluler saat laptop tidak terhubung.
5. Jika ada masalah, pertahankan data D1 dan Durable Objects. Memulihkan versi yang meneruskan permintaan ke FastAPI hanya cocok jika data yang masuk sejak peralihan sudah diperhitungkan. PostgreSQL dan D1 tidak disinkronkan otomatis.

Batas autentikasi Worker adalah 20 permintaan POST per menit per IP. Permintaan OTP untuk alamat dan tujuan yang sama memiliki jeda 60 detik.

## Pemeriksaan layanan di mesin asal

```bash
systemctl --user status clandevagent-{postgres,api,tunnel}.service
loginctl show-user "$USER" -p Linger
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/api/v1/health
journalctl --user -u clandevagent-api -u clandevagent-tunnel -n 30
```

FastAPI berjalan di `127.0.0.1:8000`. PostgreSQL hanya mendengarkan di loopback pada port 55432. Layanan systemd dimulai saat boot bila akun pengguna mengaktifkan linger.

## Layanan di mesin asal

Unit di `systemd/` memakai lokasi repo `~/ClandevAgents`, virtualenv `apps/backend/.venv`, dan klaster PostgreSQL yang sudah diinisialisasi di `~/.local/share/clandevagent/postgres`. Unit API menjalankan migrasi sebelum startup dan memaksa mode produksi. Simpan rahasia di `apps/backend/.env` dengan izin 600. `APP_ENCRYPTION_KEY` harus berupa kunci Fernet yang valid. Jika instalasi lama menggunakan `ENCRYPTION_KEY`, pertahankan nilai yang dipakai untuk mengenkripsi data lama sebelum beralih ke nama baru.

`cloudflared` berada di `~/.local/share/clandevagent/cloudflared`. Wrangler mengambil kredensial tunnel dari akun Cloudflare yang sudah masuk. Untuk memasang ulang unit dari root repo setelah semua prasyarat tersedia, jalankan perintah berikut.

```bash
npm ci --prefix deploy/cloudflare
install -D -m 600 -t ~/.config/systemd/user deploy/systemd/*.service
systemctl --user daemon-reload
systemctl --user enable --now clandevagent-{postgres,api,tunnel}.service
```

Setelah mengubah FastAPI atau `.env`, jalankan `systemctl --user restart clandevagent-api.service`. Tunnel mengikuti restart API. Mengubah `.env` lokal tidak memperbarui secret di Worker.

## Unduhan APK publik

[Halaman unduhan](https://clandev.id/id/products/clandevagent) dan [tautan APK](https://clandev.id/clandevagent.apk) memakai berkas rilis di GitHub. Keduanya dapat digunakan saat laptop mati. Verifikasi tanda tangan dan checksum sebelum merilis APK baru. Sesuaikan versi dan alamat berkas di situs setiap kali menerbitkan versi baru.

## Mengirim APK uji dengan tautan sementara

Dari root repo, jalankan `bash deploy/share-apk.sh` setelah build lokal. Skrip menerima path APK opsional, memverifikasi rilis, lalu menyalin satu APK ke direktori `android-updates` dalam `STORAGE_LOCAL_DIR` pada mesin API. Tautan yang dihasilkan berlaku 24 jam sejak salinan dibuat. Siapa pun yang memiliki tautan dapat mengunduh APK selama masa berlaku. Simpan tautan secara privat. Salinan lokal tetap ada setelah kedaluwarsa dan dapat dihapus untuk mencabut akses lebih awal.
