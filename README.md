# ClandevAgent

Workspace AI pribadi untuk **Android & iOS** (React Native + Expo + TypeScript) dengan backend **FastAPI + PostgreSQL**. Fitur utama: streaming chat multi-provider, model gratis bawaan untuk semua user, Drop Doc, Custom Doc, Code Workspace dengan Code Agent event-driven, Memory, Custom AI, Personalization, dan Bahasa Indonesia/English.

> Login satu-satunya adalah **Google Sign-In**. Tidak ada login developer, tidak ada data demo, dan tidak ada seed data di repo ini.

---

## 1. Fitur

| Area | Implementasi |
|---|---|
| **Design system** | Dark premium: `#0B0B0F` background, `#16161E` surface, `#20202B` elevated, `#8B5CF6` primary, `#B49AFF` glow, `#F5F3FF` text, `#A5A1B5` secondary, `#30303D` border. Font Inter + JetBrains Mono, radius 12–14, padding 13. Logo resmi Clandev dari SVG inline `https://clandev.id` di `apps/mobile/src/components/ui/Logo.tsx` dan `assets/brand/clandev-mark.svg`. |
| **Auth** | Splash → Google Login → workspace. Access JWT 30 menit + refresh token opaque 30 hari yang dirotasi setiap refresh, disimpan sebagai hash di `auth_sessions`, dicabut saat logout. Token mobile di `expo-secure-store` (web: `localStorage`). Semua query difilter `user_id`. |
| **Model gratis bawaan** | Setiap user yang login otomatis mendapat satu konfigurasi model server-managed bernama **Clandev Free** (`deepseek/deepseek-v4.1-flash-1214-free`, provider OpenAI-compatible) tanpa perlu memasukkan API key. Kredensial hanya ada di `apps/backend/.env` (`DEFAULT_AI_*`), dienkripsi Fernet per user di database, tidak pernah dikembalikan API, dan tidak bisa diedit/dihapus user. User tetap bisa menambah Custom AI sendiri. |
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
│   │   │       └── generation.py    # generation manager + SSE events
│   │   ├── alembic/versions/
│   │   │   ├── 50f787cf64f3_initial_schema.py
│   │   │   ├── 4c29ad9f8881_code_agent_activity_system.py
│   │   │   └── 8f3a1c7d2b90_builtin_free_model.py   # ai_configs.is_system
│   │   ├── tests/                   # 49 integration/unit tests + fake provider lokal (khusus test)
│   │   ├── .env.example
│   │   ├── requirements.txt
│   │   └── alembic.ini
│   └── mobile/                      # Expo SDK 58 + expo-router + TypeScript
│       ├── src/app/                 # 18 layar + route group (tabs)
│       ├── src/components/          # UI primitives, sheets, code workspace, dll.
│       ├── src/hooks/               # useModelConfigs, useCodeAgent, dll.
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
- **Google Cloud OAuth Client IDs** untuk login (Web + iOS/Android sesuai target build).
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
#   GOOGLE_CLIENT_IDS=<web-client-id>.apps.googleusercontent.com,<android-client-id>.apps.googleusercontent.com
#   DEFAULT_AI_API_KEY=<API key provider untuk model gratis bawaan>
#   DEFAULT_AI_BASE_URL=https://api.tokenrouter.com/v1
#   DEFAULT_AI_MODEL_ID=deepseek/deepseek-v4.1-flash-1214-free

alembic upgrade head
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Cek: `http://127.0.0.1:8000/health` → `{"status":"ok"}`. Swagger (`/docs`) hanya aktif saat `APP_ENV != production`.

**Model default gratis:** saat login Google, startup server, dan akses pertama `/ai-configs`, backend memanggil `ensure_default_ai_config()` untuk membuat/menyinkronkan satu baris `ai_configs` dengan `is_system=true` milik user. API key dienkripsi Fernet sebelum disimpan; response API hanya berisi `has_api_key: true`, tidak pernah key/ciphertext. Konfigurasi ini diurutkan pertama di daftar model dan dilindungi di endpoint `PATCH`/`DELETE` (`403 system_config_locked`).

Database dev mulai kosong (tidak ada seed). Jalankan create user lewat login Google di aplikasi.

### 4.3 Mobile (Expo)

```bash
cd apps/mobile
npm install
cp .env.example .env
# Edit .env:
#   EXPO_PUBLIC_API_URL=http://<host-backend>:8000/api/v1
#   EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=...
#   EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=...
#   EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID=...

npx expo start          # Expo Go / dev server
npx expo start --web --port 8081
```

- Web/simulator: `EXPO_PUBLIC_API_URL=http://127.0.0.1:8000/api/v1`.
- Emulator Android: `http://10.0.2.2:8000/api/v1`.
- Perangkat fisik: `http://<IP-LAN-backend>:8000/api/v1` (jaringan sama) atau backend HTTPS publik. Build rilis Android sudah mengizinkan HTTP lokal lewat plugin `expo-build-properties` (`usesCleartextTraffic`); gunakan HTTPS untuk produksi.

---

## 5. Google Authentication (produksi)

Login hanya lewat Google ID token:

1. Buat OAuth 2.0 Client ID di Google Cloud Console:
   - **Web application** — untuk web dan sebagai audience token web.
   - **Android** — package name `id.clandev.agent` + SHA-1 fingerprint signing key APK.
   - **iOS** — bundle ID `id.clandev.agent`.
2. Isi `GOOGLE_CLIENT_IDS` di backend dengan daftar client ID yang diizinkan sebagai audience ID token (dipisah koma, boleh lebih dari satu).
3. Isi `EXPO_PUBLIC_GOOGLE_*_CLIENT_ID` di mobile. Untuk build APK Android, `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` wajib diisi dan package + SHA-1 harus terdaftar di Google Cloud.
4. Aplikasi mengirim `id_token` ke `POST /api/v1/auth/google`; backend memverifikasi tanda tangan, issuer, expiry, audience, lalu membuat/menemukan user dan sesi.

Jika client ID belum diisi, layar login menampilkan pesan konfigurasi belum lengkap dan tidak ada jalur login lain. Server production menolak start jika `GOOGLE_CLIENT_IDS` kosong.

---

## 6. Custom AI & keamanan kredensial

- Provider yang didukung: `openai_compatible`, `anthropic`, `gemini`.
- API key user disimpan terenkripsi Fernet (`APP_ENCRYPTION_KEY`) di `ai_configs.api_key_encrypted`; serializer hanya mengembalikan `has_api_key`.
- Field `api_key` tidak pernah dikembalikan, tidak dicatat ke log; pesan error provider disanitasi (`redact`) agar key tidak bocor.
- Base URL AI wajib HTTPS dan host harus resolve ke IP publik. `ALLOW_PRIVATE_AI_ENDPOINTS=true` hanya untuk test otomatis yang memakai mock loopback.
- User tidak bisa membaca/mengubah resource user lain (semua query memfilter `user_id`).
- File access memakai token bertanda tangan berbatas waktu.
- Production safety check (`APP_ENV=production`) mewajibkan `JWT_SECRET` kuat, `APP_ENCRYPTION_KEY`, `GOOGLE_CLIENT_IDS`, `ALLOW_PRIVATE_AI_ENDPOINTS=false`, dan `DEFAULT_AI_*` lengkap bila `DEFAULT_AI_ENABLED=true`.

---

## 7. Build APK Android

APK rilis dibangun dari native project hasil prebuild (folder `android/` tidak di-commit):

```bash
# 1. Prasyarat: JDK 17 + Android SDK; set JAVA_HOME dan ANDROID_HOME
cd apps/mobile
npm install
npx expo prebuild --platform android --clean --no-install

# 2. Build release dengan URL backend yang akan dipakai perangkat
cd android
EXPO_PUBLIC_API_URL=https://api.example.com/api/v1 ./gradlew assembleRelease --no-daemon
# Hasil: app/build/outputs/apk/release/app-release.apk
```

Catatan build & signing:
- Build release di repo ini memakai `-PreactNativeArchitectures=arm64-v8a` (satu ABI, APK ~41 MB) dan `--max-workers=1` dengan heap Gradle 1536 MB karena mesin build hanya punya RAM 8 GB. Semua arsitektur bisa dibangun dengan menghapus flag arsitektur tersebut.
- Template Gradle Expo menandatangani release dengan debug keystore. Untuk distribusi nyata, generate keystore sendiri dan arahkan `signingConfigs.release` di `android/app/build.gradle` (file `*.keystore`/`*.jks` sudah di-ignore).
- Alternatif cloud: `npx eas-cli build -p android --profile preview` setelah login Expo dan mengatur `EXPO_PUBLIC_API_URL`, client ID Google, serta signing credentials di EAS.

Build rilis yang diunggah ke GitHub:

- Repo: `https://github.com/clandestinedev/ClandevAgent`
- APK: lihat tab **Releases** repo tersebut (asset `ClandevAgent-1.0.0.apk`).
- Spesifikasi hasil build: `id.clandev.agent`, versionName `1.0.0`, versionCode `1`, targetSdk 36, minSdk 24, ABI `arm64-v8a`, ditandatangani APK Signature Scheme v2 (release key lokal di luar repo).
- SHA-1 sertifikat signing (untuk mendaftarkan Android OAuth client di Google Cloud): `8A:A8:E1:27:06:CC:D5:4D:02:7B:E0:13:52:42:C9:AE:FB:72:0F:E9`.
- SHA-256 file APK: `2122e8637bd51285fdfc81b484f6ccb8ac35e4cd1c19de034a69f3a3b90b1488`.
- APK tersebut dibangun dengan `EXPO_PUBLIC_API_URL=http://192.168.45.154:8000/api/v1` (backend lokal di LAN yang sama saat build) dan belum berisi Google client ID. Untuk login nyata di perangkat, isi client ID Google (Web/Android + SHA-1 di atas) lalu rebuild, dan pastikan backend dapat dijangkau dari perangkat.

---

## 8. Menjalankan test

### Backend

```bash
cd apps/backend
.venv/bin/pytest
```

Status saat rilis ini: **50 passed**. Test memakai PostgreSQL test nyata (`clandevagent_test`) dan fake provider HTTP/SSE lokal di `tests/fake_provider.py` (hanya untuk test, bukan bagian alur produksi). Helper `login_user()` di `tests/conftest.py` membuat user + sesi langsung di database test lalu memakai token JWT asli; tidak ada endpoint login developer. Test mencakup:

- Auth: rotasi refresh token, revoke saat logout, isolasi data antar-user, endpoint `/auth/dev` sudah tidak ada.
- Keamanan: validasi base URL anti-SSRF, redaksi secret di log, dan production safety check (wajib `GOOGLE_CLIENT_IDS`, `APP_ENCRYPTION_KEY`, `DEFAULT_AI_*`).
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

### Build & verifikasi APK

- `gradle assembleRelease` selesai dengan `BUILD SUCCESSFUL` (648 actionable tasks).
- `apksigner verify` lulus untuk APK Signature Scheme v2; sertifikat `CN=ClandevAgent` (SHA-1 di atas).
- `aapt2 dump badging` mengonfirmasi package `id.clandev.agent`, versionName `1.0.0`, targetSdk 36, native-code `arm64-v8a`.
- Bundle JavaScript di dalam APK berisi `http://192.168.45.154:8000/api/v1` dan manifest memiliki `usesCleartextTraffic=true` untuk pengujian LAN.
- Login end-to-end dengan model default gratis nyata sudah diuji manual lewat backend + tokenrouter: `GET /ai-configs` membuat `Clandev Free`, lalu `POST /chats/{id}/messages` SSE HTTP 200 mengembalikan jawaban `halo`.

### Belum diuji / butuh lingkungan tambahan

- **Google Sign-In nyata** (butuh OAuth Client IDs + SHA-1 Android terdaftar; APK rilis ini belum berisi client ID).
- **Instalasi & login pada perangkat Android fisik** (APK sudah berhasil di-build dan ditandatangani; tidak ada perangkat `adb` yang terhubung di lingkungan build sehingga instalasi fisik belum diuji).
- **Build iOS** (butuh macOS/Xcode + Apple signing).
- **Provider AI eksternal** dengan API key produksi user; adapter OpenAI-compatible/Anthropic/Gemini diuji lewat fake provider HTTP/SSE. Model default gratis sudah diuji manual terhadap endpoint publik `api.tokenrouter.com` (streaming 200) dan lewat fake provider pada test otomatis.
- **Web search Tavily**, **S3/MinIO**, **runtime Docker** (butuh layanan/kredensial nyata).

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
