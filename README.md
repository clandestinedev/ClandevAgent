# ClandevAgent

[Unduh untuk Android](https://clandev.id/id/products/clandevagent) · [GitHub Releases](https://github.com/clandestinedev/ClandevAgent/releases/latest)

Workspace AI pribadi untuk **Android & iOS** (React Native + Expo + TypeScript). API publik berjalan di **Cloudflare Workers, D1, dan Durable Objects**. FastAPI dan PostgreSQL tetap tersedia untuk pengembangan lokal. Aplikasi mendukung streaming chat multi-provider, model gratis bawaan untuk semua user, Drop Doc, Custom Doc, Code Workspace dengan Code Agent event-driven, Memory, Custom AI, Personalization, dan Bahasa Indonesia/English.

> Registrasi dan login satu-satunya memakai **email**: pendaftaran email + password + kode verifikasi 6 digit via **Resend**, lalu login dengan email + password (atau kode email). Tidak ada Google OAuth, tidak ada login developer, tidak ada data/akun demo, dan tidak ada seed data di repo ini.

---

## 1. Fitur

| Area | Implementasi |
|---|---|
| **Design system** | Dark premium: `#0B0B0F` background, `#16161E` surface, `#20202B` elevated, `#8B5CF6` primary, `#B49AFF` glow, `#F5F3FF` text, `#A5A1B5` secondary, `#30303D` border. Font Inter + JetBrains Mono, radius 12–14, padding 13. Logo resmi Clandev dari SVG inline `https://clandev.id` di `apps/mobile/src/components/ui/Logo.tsx` dan `assets/brand/clandev-mark.svg`. |
| **Auth** | Splash → Login/Daftar dengan email → workspace. Registrasi memakai email + password; password di-hash scrypt (salt acak) dan disimpan setelah kode verifikasi 6 digit via Resend (`POST /auth/register/request` → `POST /auth/register/verify`). Login memakai `POST /auth/login` (email + password); login dengan kode email tetap tersedia untuk akun lama (`POST /auth/email/request` → `POST /auth/email/verify`). Kode disimpan sebagai hash HMAC-SHA256, sekali pakai, berlaku 10 menit, cooldown kirim ulang 60 detik, maksimum 5 percobaan salah. Access token berlaku 30 menit dan refresh token 30 hari. Worker menyimpan hash kedua token di D1. FastAPI lokal menggunakan JWT untuk access token. Refresh memperbarui pasangan token dan logout mencabut sesi. Token mobile di `expo-secure-store` (web: `localStorage`). Worker menyimpan data setiap akun di Durable Object terpisah. |
| **Model gratis bawaan** | Setiap user yang login otomatis mendapat satu konfigurasi model server-managed bernama **Clandev Free** (`deepseek/deepseek-v4.1-flash-1214-free`, provider OpenAI-compatible) tanpa perlu memasukkan API key. Kunci model bawaan disimpan di Worker Secrets untuk produksi dan `apps/backend/.env` untuk pengembangan lokal. Workers AI menjadi cadangan jika penyedia utama gagal sebelum mengirim teks. User tetap bisa menambah Custom AI sendiri. |
| **Chat** | New Chat minimalis, riwayat + pencarian, streaming SSE, Stop, regenerate, upload gambar/dokumen (PDF, DOCX, TXT, CSV, XLSX), Markdown + code block + copy, Sources (web search), pembuatan gambar, pemilih model. |
| **Custom AI** | Banyak konfigurasi per user: nama, provider (OpenAI-compatible/Anthropic/Gemini), base URL, API key, model ID, kemampuan (`streaming`, `vision`, `web_search`, `image_generation`, `code`, `agent_tools`), test connection, edit, delete. Base URL divalidasi anti-SSRF. |
| **Drop Doc** | Upload sumber → pilih template Custom Doc → AI membaca struktur → mapping per blok → `needs_input` ditandai → pratinjau/edit → export DOCX/PDF. |
| **Custom Doc** | Upload satu atau beberapa template sekaligus, nama/kategori/deskripsi, pratinjau struktur, edit metadata, ganti file, hapus, favorit, default. |
| **Code Workspace** | 4 tab mobile: AI Chat, Editor, Files, Preview. Project + starter web/Python/kosong, file explorer, editor dengan syntax highlighting, autosave, AI assistant multi-file, diff review, apply/reject/undo, export ZIP, live preview sandbox, runtime Docker opsional. |
| **Code Agent Activity** | Event nyata via SSE: planning, membaca file, menulis/mengedit kode (streaming delta), testing, debugging, updating preview, selesai/gagal/dihentikan. Panel aktivitas berupa bottom sheet (`CodeActivitySheet`) dan bar ringkas (`CodeActivityBar`) yang hanya tampil saat ada pekerjaan aktif/menunggu persetujuan. Penghapusan file wajib approval. Fallback ke chat coding biasa jika `agent_tools` + `code` tidak aktif. |
| **Settings** | Profile, Language (ID/EN mengubah seluruh UI + status aktivitas), Memory, Custom AI, Custom Doc, Personalization, Logout. |
| **Navigasi** | Bottom nav datar 56dp: Chat, Drop Doc, Code, Settings. Custom Doc diakses dari Settings dan Drop Doc. |

---

## 2. Struktur project

```text
ClandevAgents/
├── apps/
│   ├── backend/                     # FastAPI + SQLAlchemy async + Alembic
│   │   ├── app/
│   │   │   ├── api/routes/          # auth, users, ai_configs, chats, files, memories,
│   │   │   │                        # templates, drop_doc, code
│   │   │   ├── core/                # config, security (Fernet/JWT), urls (anti-SSRF), errors, logging
│   │   │   ├── db/                  # models, session
│   │   │   └── services/
│   │   │       ├── ai/              # adapter OpenAI-compatible / Anthropic / Gemini + defaults.py
│   │   │       ├── documents/       # ekstraksi PDF/DOCX/XLSX, export DOCX/PDF
│   │   │       ├── code_agent*.py   # Code Agent event-driven + tools
│   │   │       ├── code*.py         # Code Workspace, changeset, runtime, preview
│   │   │       ├── dropdoc.py       # Drop Doc worker
│   │   │       ├── email_otp.py     # OTP email + pengiriman Resend
│   │   │       ├── passwords.py     # hash/verifikasi password scrypt
│   │   │       └── generation.py    # generation manager + SSE events
│   │   ├── alembic/versions/
│   │   │   ├── 50f787cf64f3_initial_schema.py
│   │   │   ├── 4c29ad9f8881_code_agent_activity_system.py
│   │   │   ├── 8f3a1c7d2b90_builtin_free_model.py   # ai_configs.is_system
│   │   │   ├── d2b7e4a91c63_email_otp_login.py      # email_login_codes + google_sub nullable
│   │   │   └── f4c8a2d6e1b7_email_password_registration.py  # password_hash + purpose/password_hash OTP
│   │   ├── tests/                   # Integration/unit tests + fake provider lokal (khusus test)
│   │   ├── .env.example
│   │   ├── requirements.txt
│   │   └── alembic.ini
│   └── mobile/                      # Expo SDK 58 + expo-router + TypeScript
│       ├── src/app/                 # 18 layar + route group (tabs)
│       ├── src/components/          # UI primitives, sheets, code workspace, dll.
│       ├── src/hooks/               # useModelConfigs, useCodeAgent, useKeyboardVisible, dll.
│       ├── src/i18n/                # id.ts, en.ts
│       ├── src/lib/                 # api, errors, storage, format, preview
│       ├── src/store/               # auth, toast
│       ├── src/theme/tokens.ts      # design tokens
│       ├── assets/                  # ikon & brand
│       ├── app.json
│       ├── .env.example
│       └── package.json
├── docker-compose.yml               # PostgreSQL 18 + MinIO opsional
├── .gitignore
└── README.md
```

Folder `android/`, `ios/`, `node_modules/`, `.venv/`, `dist/`, `.expo/`, dan file `.env` tidak di-commit.

---

## 3. Prasyarat

- **Node.js** 20+ (diuji Node 26) dan npm.
- **Python** 3.12+ (diuji Python 3.14).
- **PostgreSQL** 14+ (diuji PostgreSQL 18; tersedia via `docker compose`).
- **Docker** (opsional: MinIO untuk S3, runtime Python sandbox Code Workspace).
- **Resend** untuk registrasi/login email: domain pengirim terverifikasi di Resend + API key dengan akses kirim email untuk domain tersebut (lihat bagian 5).
- Untuk build APK lokal: **JDK 17**, **Android SDK** (platform/build-tools sesuai default Expo SDK 58: compileSdk 37.0, build-tools 37.0.0, NDK 27.1.12297006, CMake 3.22.1), atau akun **EAS Build**.

---

## 4. Menjalankan project

### 4.1 Infrastruktur

```bash
# Dari root repo
docker compose up -d postgres
# Opsional untuk object storage S3-compatible (MinIO):
# docker compose up -d minio minio-init
```

`docker-compose.yml` default: PostgreSQL di `localhost:5432` (`clandev` / `clandev_dev_pw` / db `clandevagent`).

### 4.2 Backend (FastAPI)

```bash
cd apps/backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

cp .env.example .env
# Edit .env:
#   DATABASE_URL=postgresql+asyncpg://clandev:clandev_dev_pw@127.0.0.1:5432/clandevagent
#   JWT_SECRET=$(openssl rand -hex 48)
#   APP_ENCRYPTION_KEY=$(python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())")
#   RESEND_API_KEY=re_<send-only key untuk domain pengirim>
#   EMAIL_FROM=noreply@clandev.id
#   EMAIL_ALLOWED_DOMAINS=   # kosong = semua email valid; isi domain dipisah koma untuk membatasi
#   DEFAULT_AI_API_KEY=<API key provider untuk model gratis bawaan>
#   DEFAULT_AI_BASE_URL=https://api.tokenrouter.com/v1
#   DEFAULT_AI_MODEL_ID=deepseek/deepseek-v4.1-flash-1214-free

alembic upgrade head
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Cek: `http://127.0.0.1:8000/health` → `{"status":"ok"}`. Swagger (`/docs`) hanya aktif saat `APP_ENV != production`.

**Model default gratis:** saat registrasi/login email (password ataupun OTP), startup server, dan akses pertama `/ai-configs`, backend memanggil `ensure_default_ai_config()` untuk membuat/menyinkronkan satu baris `ai_configs` dengan `is_system=true` milik user. API key dienkripsi Fernet sebelum disimpan; response API hanya berisi `has_api_key: true`, tidak pernah key/ciphertext. Konfigurasi ini diurutkan pertama di daftar model dan dilindungi di endpoint `PATCH`/`DELETE` (`403 system_config_locked`).

Database dev mulai kosong (tidak ada seed/demo). Akun dibuat lewat registrasi email di aplikasi; akun lama tetap dipertahankan saat migration.

### 4.3 Mobile (Expo)

```bash
cd apps/mobile
npm install
cp .env.example .env
# Edit .env:
#   EXPO_PUBLIC_API_URL=http://<host-backend>:8000/api/v1
# Registrasi/login email memakai kode verifikasi dari backend (Resend); tidak ada API key di mobile.

npx expo start          # Expo Go / dev server
npx expo start --web --port 8081
```

- Web/simulator: `EXPO_PUBLIC_API_URL=http://127.0.0.1:8000/api/v1`.
- Emulator Android: `http://10.0.2.2:8000/api/v1`.
- Saat pengembangan, perangkat fisik bisa memakai `http://<IP-LAN-backend>:8000/api/v1` di jaringan yang sama atau URL HTTPS publik.
- Mulai versi 1.0.5, build rilis memakai `https://agent-api.clandev.id/api/v1`. Variabel `EXPO_PUBLIC_API_URL` hanya berlaku saat pengembangan. Rilis Android menolak HTTP tanpa TLS. Perbarui APK lama agar alamat LAN yang tertanam ikut berubah.
- Jika koneksi gagal saat membuka aplikasi, pilih **Coba lagi** untuk memulihkan sesi. Kegagalan jaringan saat memperbarui token tidak menghapus sesi.

Implementasi Cloudflare Workers di `deploy/cloudflare` memakai D1 dan Durable Objects. Jalankan `npm --prefix deploy/cloudflare test` untuk menguji API di Miniflare. Lihat [panduan pengoperasian backend](deploy/README.md) untuk memeriksa versi yang aktif di domain, konfigurasi layanan, dan langkah peralihan dari FastAPI.

### 4.4 Keyboard & layout Android

- APK memakai targetSdk 36 (edge-to-edge wajib di Android 15/16). Manifest `MainActivity` diset ke `adjustNothing` lewat config plugin `apps/mobile/plugins/withKeyboardLayout.js`; window tidak di-resize/di-pan sistem, sehingga tidak ada pergeseran ganda. Layar chat/form/modal yang membutuhkan avoidance memakai `KeyboardAvoidingView behavior="padding"` (Android & iOS), sementara `ScreenScroll` auth di Android tidak menambah wrapper KAV lagi.
- Composer chat (`ChatComposer`) tetap berada di atas keyboard; saat keyboard terbuka `bottomInset` safe-area dinonaktifkan agar tidak ada jarak ganda dan `BottomTabBar` disembunyikan sementara lewat `useKeyboardVisible()`, lalu kembali setelah keyboard ditutup.
- Focus input auth: state `focused` yang memicu re-render komponen `Input` saat keyboard muncul dihapus; re-render fokus tersebut menyebabkan focus loss/focus jump ke field berikutnya dan sesi IME ditutup (`HIDE_SOFT_INPUT_CLOSE_CURRENT_SESSION`). `Input` tetap `forwardRef` dan seluruh area field (termasuk ikon) menjadi area fokus `TextInput`; auto-focus timer/focus-next race di layar auth dihapus.
- ScrollView yang berisi input memakai `removeClippedSubviews={false}`; field verifikasi dapat difokus dengan tap biasa.
- Form dan modal yang berisi input teks (auth/registrasi, Custom AI, Custom Doc, Personalization, Memory sheet, Model picker sheet, Drop Doc, Code chat, History) sudah diaudit dan memakai keyboard avoidance; tidak ada kartu/tombol dekoratif tambahan.

---

## 5. Registrasi & Login Email (verification code via Resend)

Registrasi dan login memakai email. Password user di-hash dengan **scrypt** (salt acak) dan hanya disimpan setelah kode verifikasi email 6 digit berhasil diverifikasi. Akun lama yang belum punya password tetap bisa login memakai kode email; saat registrasi email yang sama, password akan ditambahkan tanpa menghapus data user tersebut.

1. Verifikasi domain pengirim di [Resend Domains](https://resend.com/domains) (DNS SPF/DKIM/MX sesuai panduan Resend).
2. Buat API key Resend dengan akses kirim untuk domain tersebut, lalu isi `RESEND_API_KEY`, `EMAIL_FROM`, dan `EMAIL_FROM_NAME` di `apps/backend/.env`.
   - `EMAIL_FROM` wajib memakai domain yang terverifikasi di Resend **dan** diizinkan oleh API key tersebut. Key restricted dari Resend akan menolak `from` domain lain dengan `403`.
   - `EMAIL_ALLOWED_DOMAINS` default kosong (semua alamat email valid); isi `gmail.com,googlemail.com` untuk membatasi ke Gmail.
   - `EMAIL_CODE_TTL_MINUTES=10`, `EMAIL_CODE_RESEND_SECONDS=60`, `EMAIL_CODE_MAX_ATTEMPTS=5` dapat diatur.
3. Alur API:
   - **Registrasi**: `POST /api/v1/auth/register/request` `{ "email": "...", "password": "..." }` → validasi password (8–128 karakter, huruf + angka), simpan hash password sementara di `email_login_codes` dengan `purpose='register'`, kirim kode 6 digit via Resend. Lalu `POST /api/v1/auth/register/verify` `{ "email": "...", "code": "123456" }` → tabel `users.password_hash` diisi, user + model gratis dibuat/diaktivasi, sesi langsung diterbitkan.
   - **Login password**: `POST /api/v1/auth/login` `{ "email": "...", "password": "..." }` → verifikasi scrypt dan menerbitkan access JWT + refresh token.
   - **Login kode email**: `POST /api/v1/auth/email/request` `{ "email": "..." }` → respons generik (tidak membocorkan apakah akun ada), lalu `POST /api/v1/auth/email/verify` `{ "email": "...", "code": "123456" }`.
4. Kode OTP hanya disimpan sebagai hash HMAC-SHA256, tidak bisa dipakai ulang, kedaluwarsa setelah 10 menit, dan dikunci setelah 5 percobaan salah. Permintaan berulang dalam 60 detik ditolak dengan `429 code_rate_limited`.
5. Endpoint lama `/auth/google` dan `/auth/dev` sudah dihapus dan mengembalikan `404`. Kolom legacy `users.google_sub` dipertahankan nullable dan `users.password_hash` nullable agar data akun lama tetap kompatibel tanpa dihapus.
6. Server production menolak start jika `RESEND_API_KEY` atau `EMAIL_FROM` kosong/tidak valid. API key Resend hanya ada di backend, tidak pernah dikirim ke mobile.

Catatan deployment saat ini: API key Resend yang tersedia di environment build dibatasi ke domain `clandestinehq.com`, sehingga `apps/backend/.env` memakai `EMAIL_FROM=noreply@clandestinehq.com`. Untuk mengirim dari `noreply@clandev.id`, buat API key baru di Resend yang di-scope ke domain `clandev.id` lalu ubah `EMAIL_FROM` dan `RESEND_API_KEY`.

---

## 6. Custom AI & keamanan kredensial

- Provider yang didukung: `openai_compatible`, `anthropic`, `gemini`.
- API key user disimpan terenkripsi Fernet (`APP_ENCRYPTION_KEY`) di `ai_configs.api_key_encrypted`; serializer hanya mengembalikan `has_api_key`.
- Field `api_key` tidak pernah dikembalikan, tidak dicatat ke log; pesan error provider disanitasi (`redact`) agar key tidak bocor.
- Base URL AI wajib HTTPS dan host harus resolve ke IP publik. `ALLOW_PRIVATE_AI_ENDPOINTS=true` hanya untuk test otomatis yang memakai mock loopback.
- User tidak bisa membaca/mengubah resource user lain (semua query memfilter `user_id`).
- File access memakai token bertanda tangan berbatas waktu.
- Production safety check (`APP_ENV=production`) mewajibkan `JWT_SECRET` kuat, `APP_ENCRYPTION_KEY`, `RESEND_API_KEY`, `EMAIL_FROM`, `ALLOW_PRIVATE_AI_ENDPOINTS=false`, dan `DEFAULT_AI_*` lengkap bila `DEFAULT_AI_ENABLED=true`. API key Resend (`re_...`) disamarkan dari log.

---

## 7. Build APK Android

### Build lokal

Siapkan `JAVA_HOME` dan `ANDROID_HOME`. Ekspor empat variabel berikut dari konfigurasi lokal di luar repo.

- `CLANDEVAGENT_KEYSTORE_FILE` berisi path absolut ke keystore rilis.
- `CLANDEVAGENT_KEYSTORE_PASSWORD`, `CLANDEVAGENT_KEY_ALIAS`, dan `CLANDEVAGENT_KEY_PASSWORD` harus sesuai dengan kunci rilis sebelumnya.

Expo membuat ulang folder `android/` saat prebuild. Plugin `withAndroidReleaseSigning` memasang konfigurasi Gradle untuk membaca variabel tersebut saat build lokal. Kunci debug tetap dipakai untuk varian debug. EAS mengelola signing sendiri.

```bash
cd apps/mobile
npm ci
npx expo prebuild --platform android --clean --no-install
./android/gradlew -p android :app:assembleRelease --no-daemon --no-parallel --max-workers=1 \
  -PreactNativeArchitectures=arm64-v8a,armeabi-v7a,x86_64
npm run apk:verify
```

APK ada di `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`. Pengaturan `useLegacyPackaging` mengompresi library native sehingga Android mengekstraknya saat instalasi. Verifikasi memeriksa sertifikat rilis, alignment, manifest, versi, kedua ABI ARM, dan alamat HTTPS API, lalu mencetak SHA-256 file.

Untuk APK yang lebih kecil khusus HP ARM, gunakan `-PreactNativeArchitectures=arm64-v8a,armeabi-v7a`. Untuk memeriksa salinan APK dari perangkat, jalankan `npm run apk:verify -- /path/ke/file.apk` dari `apps/mobile`.

### Jika Android menolak instalasi

Bandingkan ukuran dan SHA-256 file di perangkat dengan file hasil build. Untuk melihat kode kesalahan lengkap dengan perangkat uji yang terhubung, jalankan dari `apps/mobile`.

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

Jika muncul `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, periksa apakah versi yang sudah terpasang memakai sertifikat lain. Untuk `INSTALL_FAILED_VERSION_DOWNGRADE`, gunakan build dengan `versionCode` yang lebih tinggi. Hindari mencopot aplikasi sebelum mencadangkan data lokal.

### Rilis Android 1.0.6

[Unduh APK Android ARM](https://github.com/clandestinedev/ClandevAgent/releases/download/v1.0.6/ClandevAgent-1.0.6-arm.apk) · [Catatan rilis dan checksum](https://github.com/clandestinedev/ClandevAgent/releases/tag/v1.0.6)

Buka APK di perangkat Android ARM dan pilih **Perbarui** jika versi lama masih terpasang. Paket `id.clandev.agent` memakai `versionCode` 7 dan sertifikat rilis yang sama dengan versi 1.0.5. Aplikasi memakai API HTTPS publik sehingga ponsel dapat terhubung lewat Wi-Fi atau data seluler.

---

## 8. Menjalankan test

### Backend

```bash
cd apps/backend
.venv/bin/pytest
```

Sebanyak **58 tes** lulus pada versi 1.0.5. Test memakai PostgreSQL test nyata (`clandevagent_test`) dan fake provider HTTP/SSE lokal di `tests/fake_provider.py` (hanya untuk test, bukan bagian alur produksi). Helper `login_user()` di `tests/conftest.py` membuat user + sesi langsung di database test lalu memakai token JWT asli; tidak ada endpoint login developer. Test mencakup:

- Auth: registrasi email + password + kode verifikasi (hash scrypt, kode HMAC, single-use, expiry, batas percobaan, rate limit/cooldown), login email + password, upgrade akun OTP lama tanpa kehilangan data, OTP email request/verify, rotasi refresh token, revoke saat logout, isolasi data antar-user, endpoint `/auth/google` dan `/auth/dev` sudah tidak ada.
- Keamanan: validasi base URL anti-SSRF, redaksi secret di log (termasuk API key Resend `re_...`), dan production safety check (wajib `RESEND_API_KEY`/`EMAIL_FROM`, `APP_ENCRYPTION_KEY`, `DEFAULT_AI_*`).
- Model default gratis: provisioning otomatis, enkripsi Fernet tersimpan, tidak bocor di response, terkunci dari edit/delete, langsung bisa dipakai chat SSE, dan tiap user punya baris sendiri.
- CRUD Custom AI + test connection + sanitasi error provider.
- Chat streaming SSE, stop, regenerate, upload PDF/DOCX/XLSX, riwayat, web search, image generation.
- Drop Doc, Custom Doc, Memory, Templates.
- Code Workspace: project, file, AI changeset, diff, apply/undo, export ZIP.
- Code Agent: event SSE lengkap, streaming delta, approval hapus file, debug loop nyata (`node --check`), batas iterasi, cancel, retry, fallback chat coding, Anthropic/Gemini compatibility.

### Mobile

```bash
cd apps/mobile
npx tsc --noEmit
npx expo export --platform web
```

Status: `tsc --noEmit` lulus dan `expo export --platform web` sukses.

**Android E2E (emulator Android 15 AOSP ATD x86_64, release APK):** lulus (`ANDROID_E2E_PASS`, GitHub Actions run `51947573625`):
- Tap field email di layar login: keyboard muncul dan tetap terbuka (`keyboard_visible=True`).
- Registrasi email: tap email membuka keyboard, password diketik, tombol kirim kode dapat di-tap di atas keyboard, kode verifikasi dari email uji (Resend capture) diketik, registrasi terverifikasi dan masuk ke layar Chat.
- Chat: saat keyboard terbuka composer terlihat di atas keyboard (EditText bottom `1488`, send button bottom `1486`, tools row bottom `1586`, keyboard top `1625`), tab bar `Drop Doc`/`Settings` tersembunyi sementara dan kembali setelah keyboard ditutup.
- Kirim pesan `Halo e2e chat` dari keyboard terbuka berhasil dan balasan asisten streaming muncul.

### Verifikasi Cloudflare Workers pada 28 Desember 2026

- Semua 18 tes Worker lulus. Uji produksi di `agent-api.clandev.id` mencakup login dengan akun sementara, rotasi token, pemuatan ulang riwayat, respons chat bertahap, dan pembuatan proyek web. Akun uji dihapus setelah pemeriksaan.
- Saat tunnel laptop dihentikan, `/api/v1/health` tetap menjawab HTTP 200 dengan D1 dan Durable Objects. Login untuk alamat uji yang belum terdaftar menghasilkan HTTP 401. Tunnel diaktifkan kembali untuk unduhan APK.
- Resend menerima permintaan OTP untuk alamat simulasi. Penerimaan di kotak masuk fisik belum diuji dalam rilis ini.

### Build dan verifikasi APK 1.0.5

- APK ARM `id.clandev.agent` memakai `versionCode` 6, ABI `arm64-v8a` dan `armeabi-v7a`, serta sertifikat rilis yang sama dengan APK 1.0.4. Verifikasi tanda tangan v1, v2, v3 dan alignment lulus.
- Bundle memakai `https://agent-api.clandev.id/api/v1`. Uji HTTP melalui domain mengembalikan 200 untuk pemeriksaan database dan 401 untuk login dengan akun uji yang tidak terdaftar.
- SHA-256 berkas lokal `ClandevAgent-1.0.5-arm.apk` berukuran 33.186.264 byte adalah `45cd8014e479369960282650c4b1cac7915992420c3a259cb321dc0081ec0718`.

### Build & verifikasi APK 1.0.4

- Build lokal untuk `id.clandev.agent` memakai `versionCode` 5, minSdk 24, targetSdk 36 dan sertifikat yang sama dengan rilis 1.0.3.
- Di emulator Android 15 Google ATD x86_64, APK 1.0.3 gagal dengan `INSTALL_FAILED_NO_MATCHING_ABIS`. APK 1.0.4 dengan kedua ABI ARM dan x86_64 berhasil dipasang, dibuka sampai formulir login, lalu dipasang ulang dengan `adb install --no-streaming -r`. Penyebab penolakan pada perangkat fisik belum terkonfirmasi.
- `npm run apk:verify` lulus. Kedua ABI ARM memuat 28 library native terkompresi dan manifest memakai `extractNativeLibs=true`. Pemeriksaan juga menolak salinan terpotong dan APK dengan sertifikat debug.
- `apksigner verify --min-sdk-version 23 --verbose` memverifikasi tanda tangan v1, v2 dan v3. Angka 23 hanya untuk menguji v1.

### Pengujian sebelumnya pada versi 1.0.3

- Manifest `MainActivity` memakai `windowSoftInputMode=adjustNothing`; bundle JavaScript berisi `http://192.168.45.154:8000/api/v1`, endpoint `/auth/register/request`, `/auth/register/verify`, `/auth/login`, `/auth/email/request`, `/auth/email/verify`, serta `usesCleartextTraffic=true` untuk pengujian LAN.
- Pengiriman email OTP nyata lewat endpoint `POST /auth/email/request` ke alamat Gmail pengguna sudah diterima Resend (`200`), dan rate limit 60 detik mengembalikan `429 code_rate_limited`; pengiriman email tujuan `register` ke `delivered@resend.dev` juga diterima Resend.
- Login end-to-end dengan model default gratis nyata sudah diuji manual lewat backend + tokenrouter: `GET /ai-configs` membuat `Clandev Free`, lalu `POST /chats/{id}/messages` SSE HTTP 200 mengembalikan jawaban `halo`.

### Belum diuji / butuh lingkungan tambahan

- **Verifikasi kode OTP langsung dari inbox email nyata** (pengiriman email OTP nyata ke alamat Gmail pengguna sudah diterima Resend `200`, dan alur registrasi + verifikasi diuji di emulator memakai email capture; kode belum dibaca manual dari inbox Gmail untuk login di perangkat fisik). API key Resend yang tersedia saat build di-scope ke domain `clandestinehq.com`, sehingga pengirim aktif `noreply@clandestinehq.com`; untuk pengirim `noreply@clandev.id` diperlukan API key Resend yang di-scope ke domain `clandev.id`.
- **Instalasi dan login versi 1.0.5 pada perangkat Android fisik**. Versi 1.0.4 sudah terpasang di TECNO melalui USB. Saat build 1.0.5, perangkat tidak terhubung ke ADB.
- **Build iOS** (butuh macOS/Xcode + Apple signing).
- **Provider AI eksternal** dengan API key produksi user; adapter OpenAI-compatible/Anthropic/Gemini diuji lewat fake provider HTTP/SSE. Model default gratis sudah diuji manual terhadap endpoint publik `api.tokenrouter.com` (streaming 200) dan lewat fake provider pada test otomatis.
- **Pencarian web** masih memerlukan kunci Tavily yang valid. Layanan mengembalikan HTTP 401 pada pengujian 28 Desember 2026.
- **S3/MinIO dan runtime Docker** memerlukan lingkungan lokal yang sesuai.

---

## 9. Code Agent Activity System

### Status yang didukung (ID / EN)

| Aktivitas | English | Bahasa Indonesia | Kapan muncul (nyata) |
|---|---|---|---|
| thinking | Thinking… | Mikir dulu… | Worker menyiapkan tugas |
| working | Working… | Lagi ngerjain… | Aktivitas generik / fallback |
| planning | Planning… | Lagi nyusun rencana… | Model diminta menyusun rencana terstruktur |
| reading_files | Reading files… | Lagi baca file… | Backend membaca file project dari DB |
| analyzing_code | Analyzing code… | Lagi analisis kode… | Inspeksi deterministik tipe project, entry, ketersediaan test |
| creating_files | Creating files… | Lagi bikin file… | Model menulis file baru (streaming delta) |
| editing_code | Editing code… | Lagi ngedit kode… | Model mengubah file / usulan chat coding |
| searching | Searching… | Lagi nyari sumber… | Hanya jika tool pencarian benar-benar dijalankan |
| installing_dependencies | Installing dependencies… | Lagi pasang dependency… | Disiapkan untuk tool instalasi dependency nyata |
| building | Building… | Lagi build project… | `compose_live_preview` benar-benar membangun bundle preview web |
| testing | Testing… | Lagi ngetes… | Validasi referensi lokal + `node --check` nyata, atau runtime Python sandbox |
| debugging | Debugging… | Lagi benerin error… | Hanya setelah test nyata gagal dan model diminta memperbaiki |
| updating_preview | Updating preview… | Lagi update preview… | Saat apply berhasil dan bundle preview diperbarui |
| terminal | Completed / Failed / Stopped | Selesai / Gagal / Dihentikan | Status akhir run (`completed`, `failed`, `cancelled`) |

### Arsitektur singkat

- Backend: `app/services/code_agent.py` + `code_agent_tools.py`. Run disimpan di `code_agent_runs`, event di `code_agent_events` (dengan sequence + replay SSE), usulan perubahan di `code_changes`/`code_changesets`.
- Endpoint: `POST /api/v1/code/projects/{project_id}/agent/runs`, `GET /api/v1/code/projects/{project_id}/agent/runs`, `GET /api/v1/code/agent/runs/{id}`, `GET /api/v1/code/agent/runs/{id}/events?after_seq=` (SSE + replay), `POST /api/v1/code/agent/runs/{id}/cancel`, `POST /api/v1/code/agent/runs/{id}/retry`, serta apply/reject/undo changeset.
- Agent memakai protokol tool JSON provider-agnostik di atas `complete()`/`stream_chat()`; streaming kode dikirim sebagai event `delta`.
- Startup recovery: run yatim ditandai gagal/dipulihkan; reconnect SSE 5x di mobile.
- Penghapusan file selalu butuh persetujuan eksplisit (`approve_destructive`) sebelum apply.
- Jika model tidak punya kemampuan `agent_tools` + `code`, backend memakai fallback chat coding biasa dan memberi tahu keterbatasannya.

---

## 10. Lisensi & kredit

- Logo dan nama **Clandev** adalah milik Clandev (`https://clandev.id`).
- Dibangun dengan [Expo](https://expo.dev), [React Native](https://reactnative.dev), [FastAPI](https://fastapi.tiangolo.com), [SQLAlchemy](https://www.sqlalchemy.org), [PostgreSQL](https://www.postgresql.org), serta pustaka open-source lain yang tercantum di `requirements.txt` dan `package.json`.
