---
title: Rate Limiting 3 Lapis dan Pertahanan Siber (Cyber Defense)
module: platform-core
doc_type: reference
status: stable
owner: "@platform-eng"
last_reviewed: 2026-11-28
source_of_truth:
  - src/core/security/api-rate-limit.guard.ts
  - src/core/http/client-ip.util.ts
  - src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts
  - src/core/exceptions/GlobalExceptionFilter.ts
  - src/app.module.ts
  - src/main.ts
  - src/modules/notification/notification.module.ts
  - src/modules/notification/controller/otp.controller.ts
---

# Rate Limiting 3 Lapis dan Pertahanan Siber (Cyber Defense)

Dokumen ini menjadi acuan resmi arsitektur *rate limiting*, *anti-IP-spoofing*, dan penanganan respons `429 Too Many Requests` di **Larisin Modular Monolith** berdasarkan kode aktual di `src/core/security/api-rate-limit.guard.ts` dan `src/core/http/client-ip.util.ts`.

---

## 1. Strategi Pertahanan 3 Lapis (Defense-in-Depth)

Untuk menjaga ketersediaan sistem (*availability*) sekaligus menangkal DDoS L7, scraping katalog/harga, *credential stuffing*, *voucher farming*, dan *flash-sale stock hoarding*, Larisin menerapkan tiga lapisan proteksi yang saling melengkapi:

```mermaid
flowchart LR
    Client["Browser / Mobile / Bot"] --> L1["Layer 1: Cloudflare WAF<br/>(Origin Firewall + CF-Connecting-IP)"]
    L1 --> L2["Layer 2: Next.js Edge Middleware<br/>(Storefront & Blog Anti-Scraper)"]
    L1 --> L3["Layer 3: NestJS ApiRateLimitGuard<br/>(Redis Atomic INCR + FIFO Fallback)"]
    L2 --> L3
    L3 --> MediaRL["MediaUploadRateLimiter<br/>(15 req/60s per user)"]
    L3 --> OtpRL["ThrottlerGuard<br/>(5 req/60s di OtpController)"]
```

| Lapisan | Lokasi Implementasi | Peran Utama |
| :--- | :--- | :--- |
| **Layer 1 (Edge CDN / WAF)** | Cloudflare (`larisin.projectsdeddy.my.id`) & Origin Firewall VPS | Menahan serangan volumetrik L7 DDoS, bot farm, dan menimpa header `CF-Connecting-IP` secara otoritatif sebelum trafik mencapai VPS. |
| **Layer 2 (Next.js Edge Middleware)** | Repositori B2C Frontend (`b2c-workspace/packages/utils/src/rate-limit.ts` pada aplikasi `storefront` dan `blog`) | Memblokir AI scraper parasit, memisahkan aset statis serta *prefetch* dari kuota navigasi user, dan menyajikan respons `429` terstandarisasi (JSON/RSC atau HTML Bahasa Indonesia CSP-safe). |
| **Layer 3 (Backend Distributed Guard)** | `src/core/security/api-rate-limit.guard.ts` | Proteksi otoritatif berbasis **Redis** (`INCR`/`EXPIRE` lintas replica) dengan **bounded FIFO in-memory fallback** (`20.000` key) untuk seluruh endpoint HTTP `/api/v1/*`. |

---

## 2. Tier Rate Limiting Backend (`ApiRateLimitGuard`)

`ApiRateLimitGuard` didaftarkan secara global melalui `APP_GUARD` di `src/app.module.ts` (baris `47-50`). Untuk setiap request HTTP (konteks non-HTTP seperti WebSocket langsung di-bypass pada `context.getType() !== 'http'`), fungsi `classifyApiRateLimitTier(method, rawUrl)` mengelompokkan rute ke dalam **5 kategori** berikut:

| Tier | Default Kuota (`60s`) | Env Override | Cakupan Endpoint di Kode Aktual |
| :--- | :---: | :--- | :--- |
| **`skip`** | Tanpa batas | `@SkipRateLimit()` | Method `OPTIONS`, serta path persis `/health`, `/api/v1/health`, `/metrics`, `/api/v1/metrics`. |
| **`auth_sensitive`** | `25 req / 60s` | `API_RATE_LIMIT_AUTH_MAX` | Path yang mengandung `/auth/login`, `/auth/register`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-otp`, `/auth/send-otp`, `/auth/resend-otp`, `/auth/refresh`, `/auth/sso-handoff`. |
| **`transactional_write`** | `30 req / 60s` | `API_RATE_LIMIT_TRANSACTIONAL_MAX` | Method tulis (`POST`, `PUT`, `PATCH`, `DELETE`) pada path yang mengandung `/vouchers`, `/promos`, `/orders`, `/checkout`, `/payments`, `/withdrawals`, `/vendors/register`. |
| **`mutation`** | `90 req / 60s` | `API_RATE_LIMIT_MUTATION_MAX` | Seluruh method tulis lainnya (`cart`, `wishlist`, `reviews`, `profile`, `chat`, dll.). |
| **`public_read`** | `240 req / 60s` | `API_RATE_LIMIT_PUBLIC_READ_MAX` | Seluruh method baca (`GET`, `HEAD`) untuk katalog, pencarian, detail produk, daftar order, dll. |

### Konfigurasi Global dan Decorator Override

- **Window durasi global**: `API_RATE_LIMIT_WINDOW_SEC` (default `60` detik).
- **Toggle darurat (emergency kill-switch)**: `API_RATE_LIMIT_ENABLED=false` menonaktifkan `ApiRateLimitGuard` seluruhnya (hanya untuk debugging lokal atau mitigasi insiden darurat).
- **Override per handler/controller**:
  - `@RateLimitTier('auth_sensitive' | 'transactional_write' | 'mutation' | 'public_read')` memaksa klasifikasi tier spesifik.
  - `@SkipRateLimit()` mengecualikan endpoint tertentu dari `ApiRateLimitGuard`.

> [!WARNING] Implementation Note
> **Urutan Eksekusi Global `APP_GUARD` Membuat Keying Per-User Menjadi Dead Code**
>
> Di `src/app.module.ts:47-50`, `ApiRateLimitGuard` terdaftar sebagai global `APP_GUARD`. Dalam siklus hidup NestJS, global guard dieksekusi **SEBELUM** route-level `@UseGuards(JwtAuthGuard)`. Akibatnya, saat `ApiRateLimitGuard.canActivate()` mengecek `request.user?.sub || request.user?.id` (`src/core/security/api-rate-limit.guard.ts:183-186`), properti `request.user` selalu bernilai `undefined` kecuali diisi oleh middleware upstream.
>
> **Dampak nyata saat ini:**
> - Format key per-user (`ratelimit:api:${tier}:u:${verifiedUserId}:${clientIp}`) tidak pernah tercapai pada alur autentikasi NestJS standar.
> - **100% trafik HTTP menggunakan key berbasis IP murni**: `ratelimit:api:${tier}:ip:${clientIp}`.
> - User yang berbagi NAT/Wi-Fi kantor yang sama akan berbagi satu kuota IP untuk seluruh endpoint terautentikasi.
> - Lihat tindak lanjut remediasi P1 pada [Security Controls & Tech Debt Backlog](./security-controls.md#4-backlog-keamanan-dan-tech-debt-platform-core-p0p3).

### Rate Limiter Sekunder yang Berjalan Terpisah

Selain `ApiRateLimitGuard` global, terdapat dua mekanisme pembatasan trafik terpisah di monolith:

1. **`MediaUploadRateLimiter`** (`src/core/infrastructure/file-gateway/media-upload-rate-limiter.service.ts`):
   - Kuota default **`15 req / 60s` per `userId`** (`ratelimit:media-upload:${userId}`).
   - Dipanggil eksplisit setelah `JwtAuthGuard` pada endpoint unggah media (`/api/v1/media/upload/:context`, `/api/v1/users/:userId/media/avatar`, `/api/v1/vendors/*/media/*`), sehingga benar-benar berbasis `userId` terverifikasi.
   - Menggunakan Redis `INCR`/`EXPIRE` dengan fallback in-memory FIFO terbatas (`FALLBACK_MAX_KEYS = 10_000`).
2. **`ThrottlerModule` + `ThrottlerGuard`** (`src/modules/notification/notification.module.ts:18` & `src/modules/notification/controller/otp.controller.ts:15`):
   - Dikonfigurasi dengan batas **`5 req / 60_000ms`** khusus untuk `OtpController` bersama `InternalAuthGuard`.

---

## 3. Hardening Keamanan Siber (Anti-Bypass)

### 3.1 Anti-IP-Spoofing (`resolveTrustedClientIp`)

Fungsi `resolveTrustedClientIp(request, env)` di `src/core/http/client-ip.util.ts` membersihkan format kandidat IP (`normalizeIpCandidate`: menghapus port IPv4, kurung IPv6 `[::1]:443`, prefiks `::ffff:`, serta menolak panjang `> 64` karakter atau karakter ilegal/CRLF) lalu mengevaluasi sumber IP dengan urutan prioritas ketat:

1. **`cf-connecting-ip`** — Sumber otoritatif tertinggi saat berada di belakang Cloudflare.
2. **`true-client-ip`** — **Hanya dipercaya jika `TRUST_TRUE_CLIENT_IP=true`** (khusus paket Cloudflare Enterprise; di paket Free/Pro header ini dapat dipalsukan klien).
3. **`x-real-ip`** — Header yang ditetapkan oleh reverse proxy Nginx internal.
4. **Hop paling kanan pada `x-forwarded-for`** — Memilih indeks `Math.max(0, hops.length - trustedHops)` berdasarkan `TRUSTED_PROXY_HOPS` (default `1`). Sistem **tidak pernah** mengambil indeks `0` (kiri) karena dapat disuntikkan langsung oleh penyerang.
5. **`request.ip` (Fastify dengan `trustProxy: true`)** → fallback ke `request.socket.remoteAddress` → fallback akhir `'unknown'`.

### 3.2 Anti-State-Wipe dan Bounded FIFO Fallback

Saat Redis mati atau sedang restart (`client.status !== 'ready'` atau terjadi exception), `ApiRateLimitGuard` **tidak pernah fail-open**. Sistem otomatis berpindah ke `fallbackBuckets` in-memory (`Map<string, MemoryCounter>`) dengan kapasitas maksimum **`FALLBACK_MAX_KEYS = 20_000`** (`src/core/security/api-rate-limit.guard.ts:35,275-290`):

- Jika kapasitas `20.000` tercapai, guard pertama-tama menghapus seluruh entri yang sudah kedaluwarsa (`entry.expiresAt <= now`).
- Jika masih penuh, guard menerapkan **eviction FIFO 10% tertua** (`2.000` key) dan **tidak pernah memanggil `Map.clear()`**, sehingga penyerang tidak dapat menghapus daftar ban global dengan membanjiri key acak (*key-flooding attack*).

### 3.3 Anti-Cookie-Forgery & Anti-Prefetch-Spoofing (Layer 2 Next.js)

Pada lapisan Next.js Edge Middleware (`b2c-workspace/packages/utils/src/rate-limit.ts`), dua pertahanan tambahan ditegakkan sebelum request diteruskan ke backend:

- **Anti-Cookie-Forgery**: Sub-bucket sesi tetap dibatasi oleh *Hard Per-IP Ceiling* (`RATE_LIMIT_IP_HARD_MAX`), sehingga rotasi cookie palsu (`lrs_b2c_at=random-*`) tetap ditolak pada batas IP.
- **Anti-Prefetch-Spoofing**: Tier `prefetch` hanya berlaku untuk request non-API bermetode `GET`/`HEAD` yang membawa sinyal prefetch sah (`next-router-prefetch: 1` + `rsc: 1`, atau `sec-purpose: prefetch`) dan tetap tunduk pada batas IP.
- **Halaman HTML `429` CSP-Safe**: Halaman recovery tidak menggunakan `<meta http-equiv="refresh">`, inline `<script>`, atau atribut `onclick` untuk mematuhi strict CSP sekaligus mencegah *thundering herd* akibat auto-reload massal.

---

## 4. Kontrak Header dan Payload `429` (RFC 9110)

Setiap respons HTTP dari monolith yang melalui `ApiRateLimitGuard` menyertakan header berikut (dan seluruhnya sudah didaftarkan pada `exposedHeaders` CORS di `src/main.ts:86-93`):

| Header HTTP | Kapan Dikirim | Makna |
| :--- | :--- | :--- |
| `X-RateLimit-Limit` | Setiap request non-skip | Batas kuota maksimum pada tier rute terkait. |
| `X-RateLimit-Remaining` | Setiap request non-skip | Sisa kuota pada jendela waktu berjalan (`>= 0`). |
| `X-RateLimit-Reset` | Setiap request non-skip | Unix timestamp (detik) saat kuota akan di-reset. |
| `Retry-After` | Saat status `429` | Jumlah detik tunggu sebelum klien boleh mencoba lagi (dijamin juga oleh `GlobalExceptionFilter` di `src/core/exceptions/GlobalExceptionFilter.ts:156-169`). |

Contoh respons JSON standar saat kuota terlampaui:

```json
{
  "success": false,
  "statusCode": 429,
  "message": "Terlalu banyak permintaan. Silakan coba lagi dalam 42 detik.",
  "data": null,
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "details": {
      "retryAfterSeconds": 42,
      "tier": "transactional_write"
    }
  },
  "meta": {
    "timestamp": "2026-11-28T03:00:00.000Z",
    "path": "/api/v1/orders",
    "requestId": "req-1a2b3c4d"
  }
}
```

Untuk standar konsumsi header `Retry-After` dan larangan *auto-retry* di klien frontend (`retryable: false`), rujuk [Universal Media & API Client Standards](../60-frontend-integration/universal-media-and-api-client-standards.md).

---

## 5. Checklist Konfigurasi Produksi (Cloudflare & Nginx)

1. **Origin Firewall VPS**: Kunci port aplikasi backend (`8000` / `PORT` produksi) serta aplikasi Next.js (`3000`/`3001`) agar **hanya menerima koneksi dari IP Cloudflare atau reverse proxy Nginx internal**. Tanpa origin firewall, penyerang dapat menembak IP VPS secara langsung dan memalsukan header `CF-Connecting-IP`.
2. **Cloudflare WAF & Rate Limiting Rules**: Aktifkan *Bot Fight Mode* dan tambahkan aturan batas request di edge Cloudflare khusus untuk `/api/v1/auth/*` dan `/api/v1/orders`.
3. **Konfigurasi `TRUSTED_PROXY_HOPS` dan `TRUST_TRUE_CLIENT_IP`**:
   - Biarkan `TRUST_TRUE_CLIENT_IP` tidak aktif (`false`/kosong) pada Cloudflare Free/Pro.
   - Sesuaikan `TRUSTED_PROXY_HOPS` dengan jumlah reverse proxy yang Anda kendalikan (misalnya `1` untuk Nginx tunggal di depan Fastify).
4. **Redis High Availability**: Pastikan Redis berjalan stabil di produksi agar seluruh replica monolith berbagi counter terdistribusi, bukan mengandalkan fallback in-memory per proses.

---

## Dokumen Terkait

- [Security Controls & Tech Debt Backlog](./security-controls.md)
- [Incident Response & Operations Runbook](./incident-response-and-operations.md)
- [ADR-0002: Three-Layer Rate Limiting & External File Gateway](../90-decisions/ADR-0002-three-layer-rate-limiting-and-external-file-gateway.md)
- [Universal Media & API Client Standards](../60-frontend-integration/universal-media-and-api-client-standards.md)
