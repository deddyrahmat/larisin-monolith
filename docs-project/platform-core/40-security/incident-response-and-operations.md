---
title: Incident Response, Readiness Gate, dan Operasional Produksi
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/main.ts
  - src/core/database/database-pool.helper.ts
  - src/core/database/prisma-client.factory.ts
  - src/core/interceptors/ResponseInterceptor.ts
  - src/core/security/api-rate-limit.guard.ts
  - src/modules/notification/service/redis.service.ts
  - scripts/push-schemas.mjs
  - .env.example
  - package.json
---

# Incident Response, Readiness Gate, dan Operasional Produksi

Dokumen ini memodernisasi panduan operasional dan kesiapan rilis produksi dari arsip legacy ke arsitektur aktual **Larisin Modular Monolith** (NestJS 12 + Fastify + 9 database PostgreSQL + Redis + External File Gateway). Seluruh langkah di bawah ini berlaku langsung tanpa ketergantungan pada infrastruktur lawas yang sudah dipensiunkan.

---

## 1. Dev-to-Prod Readiness Gate (Modular Monolith)

Sebelum kode di-merge dan dirilis ke lingkungan staging atau produksi, seluruh kriteria berikut wajib lolos verifikasi:

### A. Fondasi Kode & Build

- [ ] **Typecheck & Lint Bersih**: `npm run typecheck` (`tsc --noEmit`) dan `npm run lint` (`oxlint --type-aware src/ test/`) lulus tanpa error.
- [ ] **Prisma Client & Build Sinkron**: `npm run build` (`npm run prisma:generate && nest build`) berhasil memproduksi `dist/` bersih untuk ke-9 Prisma schema.
- [ ] **Unit Test Lulus**: Seluruh suite `node:test` pada `src/**/*.spec.ts` lulus (lihat perintah eksekusi di [Testing & Scripts Reference](../50-guides/testing-and-scripts-reference.md)).

### B. Keamanan & Konfigurasi Produksi

- [ ] **Secrets Produksi Terpasang (Bukan Default Dev)**: `JWT_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_SECRET`, `INTERNAL_SERVICE_KEY`, `INTERNAL_ENCRYPTION_KEY`, dan `OTP_SECRET_SALT` wajib diisi nilai acak kuat (minimal 32 byte) — dilarang memakai nilai fallback kode.
- [ ] **Midtrans Production Fail-Closed**: Pastikan `MIDTRANS_ENV=production`, `MIDTRANS_IRIS_MODE=production`, `MIDTRANS_IRIS_AUTO_APPROVE=false` (Dual-Control Finance di IRIS Portal), serta `MIDTRANS_IRIS_MERCHANT_KEY` terisi.
- [ ] **CORS & Origin Firewall**: `CORS_ORIGINS` / `FRONTEND_URL` / `STOREFRONT_URL` / `B2B_FRONTEND_URL` hanya berisi domain HTTPS produksi. Pastikan port monolith tidak terekspos langsung ke internet publik tanpa Cloudflare/Nginx.
- [ ] **File Gateway Token Terisolasi**: Seluruh 7 env token (`BLOG_`, `CHAT_`, `PRODUCT_`, `REVIEW_`, `USER_`, `VENDOR_`, `ORDER_FILE_GATEWAY_TOKEN`) terisi unik per modul.
- [ ] **Audit Kontrol Keamanan P0**: Pastikan remediasi P0 pada [Security Controls](./security-controls.md#4-backlog-keamanan-dan-tech-debt-platform-core-p0p3) (WebSocket CORS dan `PermissionsGuard` Step 5) telah diverifikasi sebelum publikasi trafik produksi penuh.

### C. Database, Connection Pool & Resiliensi

- [ ] **Tanpa `push-schemas.mjs` di Produksi**: Perubahan skema produksi wajib menggunakan migrasi terversi (`prisma migrate deploy`) dengan pola *Expand and Contract* (tidak langsung menghapus kolom aktif). Jangan jalankan `scripts/push-schemas.mjs` di produksi karena mengandung flag `--accept-data-loss`.
- [ ] **Budget Connection Pool Terukur**: Jumlah total `DB_POOL_MAX_*` dikali jumlah replica aplikasi tidak boleh melampaui `max_connections` PostgreSQL (sisakan minimal 20% headroom untuk admin/backup). Perhitungkan duplikasi 5× `UserPrismaService` hingga temuan P1 #7 direfaktor.
- [ ] **Region Master Data Mandiri**: Pastikan `REGION_DATA_SOURCE=DATABASE` agar checkout tidak bergantung pada API eksternal `wilayah.id`.
- [ ] **Redis Aktif**: Pastikan Redis tersedia untuk sesi auth, blacklist/rotasi refresh token, kehadiran WebSocket, dan *distributed rate limiting*.

---

## 2. Production Cloudflare & Nginx Checklist

| Lapisan | Pengaturan Wajib | Alasan Operasional |
| :--- | :--- | :--- |
| **VPS Firewall (UFW / Security Group)** | Hanya izinkan trafik masuk ke port monolith (`8000`/`8010`) dari reverse proxy Nginx lokal (`127.0.0.1`) atau subnet Cloudflare. | Mencegah bypass Cloudflare dan pemalsuan header `CF-Connecting-IP`. |
| **Nginx Reverse Proxy** | Set `proxy_set_header X-Real-IP $remote_addr;`, `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, dukungan upgrade WebSocket (`Upgrade`, `Connection "upgrade"`), serta `client_max_body_size 55m;` (selaras dengan batas `50MB` Fastify Multipart). | Menjaga resolusi IP akurat pada `resolveTrustedClientIp` dan kelancaran unggah video multipart serta Socket.IO. |
| **Cloudflare WAF** | Aktifkan *Bot Fight Mode*, proteksi L7 pada `/api/v1/auth/*` dan `/api/v1/orders`, serta pastikan `TRUST_TRUE_CLIENT_IP` tetap nonaktif kecuali pada paket Cloudflare Enterprise. | Mencegah *credential stuffing* dan spoofing header `True-Client-IP`. |
| **Header Observabilitas** | Teruskan `X-Request-ID` / `X-Trace-Id` dari edge proxy ke backend dan pertahankan `X-Response-Time` untuk pemantauan latensi. | Memudahkan korelasi log antara Nginx, Fastify (`ResponseInterceptor`), dan laporan error klien. |

---

## 3. Target Platform SLI / SLO

Pemantauan kesehatan platform mengacu pada *Service Level Indicators (SLI)* dan *Service Level Objectives (SLO)* berikut:

| Indikator (SLI) | Sumber Pengukuran | Target SLO | Ambang Eskalasi |
| :--- | :--- | :--- | :--- |
| **Availability API Inti** (`/auth`, `/products`, `/orders`, `/payments`) | Status 2xx–4xx (non-5xx) pada Nginx/Cloudflare | `>= 99.9%` bulanan | Error 5xx `> 1%` selama 5 menit berturut-turut |
| **Latensi Baca Katalog (`p95`)** | Header `X-Response-Time` (`ResponseInterceptor`) | `< 150 ms` | Log `[SLOW REQUEST]` (`>= 1000 ms`) melonjak |
| **Latensi Query Database** | `attachQueryPerformanceLogger()` (`DB_SLOW_QUERY_THRESHOLD_MS=150`) | `>= 99%` query `< 150 ms` | Lonjakan log `[SLOW QUERY - <Module>]` |
| **Keberhasilan Webhook Midtrans** | Response `200 OK` pada `/api/v1/payments/webhook` & `/webhook/iris` | `>= 99.95%` | Kegagalan validasi signature/timeout beruntun |
| **Ketersediaan Redis** | Status koneksi `RedisService` (`client.status === 'ready'`) | `>= 99.9%` | Muncul log fallback in-memory pada `ApiRateLimitGuard` / `MediaUploadRateLimiter` |

---

## 4. Runbook Graceful Shutdown

Monolith mengaktifkan `app.enableShutdownHooks()` di `src/main.ts:104` agar setiap `SIGTERM` atau `SIGINT` (misalnya saat rolling deploy atau restart container) menutup koneksi secara tertib tanpa meninggalkan socket menggantung (*dangling connections*) di PostgreSQL maupun Redis:

```mermaid
sequenceDiagram
    participant OS as "Docker / Systemd (SIGTERM)"
    participant Nest as "NestFastifyApplication"
    participant WS as "SocketIoAdapter"
    participant DB as "9x PrismaService + pg.Pool"
    participant Redis as "RedisService"

    OS->>Nest: Kirim SIGTERM (grace period >= 30s)
    Nest->>Nest: Berhenti menerima request HTTP baru
    Nest->>WS: close(server) — tutup koneksi Socket.IO
    Nest->>DB: onModuleDestroy() -> closePrismaAndPool()
    DB->>DB: prisma.$disconnect() & pool.end() via Promise.allSettled
    Nest->>Redis: onModuleDestroy() -> client & subscriber disconnect
    Nest-->>OS: Proses keluar bersih (exit code 0)
```

### Aturan Operasional Restart / Deploy

1. **Jangan gunakan `kill -9` (`SIGKILL`)** kecuali proses benar-benar hang melewati grace period 30 detik. `SIGKILL` memutus `closePrismaAndPool()` (`src/core/database/prisma-client.factory.ts:49-77`) sehingga koneksi PostgreSQL tertahan hingga timeout idle.
2. **Verifikasi log shutdown**: Pastikan tidak muncul error `[Prisma:<Module>] Error disconnecting` atau `[DatabasePool:<Module>] Error closing pg pool`.
3. **Verifikasi koneksi pasca-restart**: Periksa `pg_stat_activity` di PostgreSQL untuk memastikan jumlah koneksi aktif kembali normal (tidak terjadi penumpukan sesi *idle*).

---

## 5. Klasifikasi & Runbook Tanggap Insiden (SEV-1 / SEV-2 / SEV-3)

### Klasifikasi Tingkat Keparahan

| Level | Kriteria Dampak | Contoh Kasus di Larisin Monolith | SLA Respon Awal |
| :---: | :--- | :--- | :---: |
| **SEV-1 (Kritis)** | Fungsi inti lumpuh total; transaksi gagal, pembayaran tidak tercatat, atau terjadi kebocoran keamanan aktif. | Monolith crash-loop (502), PostgreSQL *too many connections* (`53300`), webhook Midtrans gagal total, atau kebocoran secret JWT. | **`< 10 menit`** |
| **SEV-2 (Tinggi)** | Fitur penting terganggu tetapi transaksi inti tetap berjalan. | Redis restart/down (rate limiter jatuh ke in-memory & sesi terganggu), File Gateway timeout saat upload media, atau WebSocket chat terputus. | **`< 30 menit`** |
| **SEV-3 (Rendah)** | Degradasi parsial atau masalah minor yang tidak memblokir transaksi. | Query laporan admin lambat (`> 1000 ms`), anomali pagination blog/review, atau glitch kosmetik. | **`1 × 24 jam`** |

### Prinsip Utama SEV-1: Mitigate First, Debug Later

```mermaid
flowchart TD
    D["1. Deteksi & Alert<br/>(Monitoring 5xx / Slow Log / Laporan User)"] --> T["2. Triage & Tetapkan Severity<br/>(Tunjuk Incident Commander)"]
    T --> M["3. Mitigasi Cepat (Prioritas #1)<br/>(Rollback versi stabil / Restart aman / Toggle env darurat)"]
    M --> V["4. Verifikasi Pemulihan<br/>(Error 5xx < 0.1%, Checkout & Login Normal)"]
    V --> P["5. Blameless Post-Mortem<br/>(RCA 5 Whys & Action Items dalam 48 jam)"]
```

### Playbook Cepat Masalah Produksi Umum

1. **Error `502 Bad Gateway` / Monolith Crash Loop**:
   - Periksa log terakhir proses (`docker logs --tail 200 <container>` atau `journalctl`).
   - Cek apakah terjadi fatal bootstrap error (env wajib hilang seperti `FILE_GATEWAY_BASE_URL` atau kegagalan koneksi DB) atau error unhandled pada `RedisService` subscriber.
   - Jika terjadi segera setelah rilis baru, lakukan **rollback ke artifact/image rilis sebelumnya** secara langsung.
2. **PostgreSQL `FATAL: sorry, too many clients already` (Error `53300`)**:
   - Inspeksi `SELECT datname, state, count(*) FROM pg_stat_activity GROUP BY 1, 2;` di PostgreSQL.
   - Ingat bahwa saat ini terdapat **13 `pg.Pool`** (termasuk 5× `UserPrismaService`). Turunkan sementara `DB_POOL_MAX_DEFAULT` dan `DB_POOL_MAX_USER` di `.env`, lalu lakukan graceful restart monolith.
3. **Lonjakan Error `429 Too Many Requests` pada Pengguna Sah**:
   - Periksa log `resolveTrustedClientIp` dan pastikan header `CF-Connecting-IP` atau `X-Real-IP` benar-benar diteruskan Nginx (jangan sampai seluruh user terbaca sebagai IP proxy `127.0.0.1` atau `172.x.x.x`).
   - Jika ada promo flash-sale yang memicu batas `public_read` (`240/60s`) atau `transactional_write` (`30/60s`), naikkan sementara `API_RATE_LIMIT_*_MAX` atau gunakan kill-switch darurat `API_RATE_LIMIT_ENABLED=false` hanya selama investigasi singkat dengan Cloudflare WAF tetap aktif.
4. **Redis Tidak Tersedia (`ECONNREFUSED` / Timeout)**:
   - `ApiRateLimitGuard` dan `MediaUploadRateLimiter` otomatis beralih ke fallback in-memory FIFO, namun autentikasi sesi (`AuthSessionStore`), OTP, dan chat presence akan terganggu.
   - Pulihkan layanan Redis segera dan pantau memori Redis (`maxmemory` & kebijakan eviction).
5. **External File Gateway Down / Timeout (`502` / `504`)**:
   - Endpoint unggah media (`/api/v1/media/upload/*`) akan gagal, tetapi aset yang sudah berada di MinIO/CDN tetap dapat diakses langsung oleh frontend.
   - Verifikasi status layanan File Gateway (`FILE_GATEWAY_BASE_URL`) dan validitas token modul terkait.

---

## 6. Template Blameless Post-Mortem

Setiap insiden SEV-1 atau SEV-2 wajib diikuti evaluasi *blameless* (fokus pada perbaikan sistem dan proses, bukan menyalahkan individu) maksimal 48 jam setelah pemulihan, lalu diarsipkan di `99-history/`:

```markdown
# Incident Post-Mortem: <Judul Insiden Singkat>

- **Tanggal & Durasi**: YYYY-MM-DD HH:MM – HH:MM WIB (Total: XX menit)
- **Severity**: SEV-1 / SEV-2
- **Incident Commander**: @handle
- **Dampak Pengguna**: <Persentase error, endpoint terdampak, transaksi tertunda>

## 1. Kronologi Singkat (Timeline WIB)

- `HH:MM` — Alert / deteksi awal muncul.
- `HH:MM` — Triage selesai, mitigasi dimulai.
- `HH:MM` — Rollback / perbaikan aktif, error rate turun ke normal.

## 2. Root Cause Analysis (5 Whys)

1. Mengapa gejala utama terjadi? ...
2. Mengapa hal tersebut bisa lolos? ...
3. ...

## 3. Apa yang Berjalan Baik vs Perlu Diperbaiki

- **Berjalan Baik**: ...
- **Perlu Diperbaiki**: ...

## 4. Action Items Pencegahan

| Aksi Konkret | Pemilik | Target Selesai | Tiket / PR |
| :--- | :--- | :--- | :--- |
| <Contoh: Tambah CI gate & perbaiki guard> | `@handle` | YYYY-MM-DD | `#123` |
```

---

## Dokumen Terkait

- [Rate Limiting & Cyber Defense](./rate-limiting-and-cyber-defense.md)
- [Security Controls & Tech Debt Backlog](./security-controls.md)
- [Database Pooling & Performance](../10-data-model/database-pooling-and-performance.md)
- [Testing & Scripts Reference](../50-guides/testing-and-scripts-reference.md)
